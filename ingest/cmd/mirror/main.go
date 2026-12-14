// Command mirror copies committed records from two single-partition topics.
// The source client never produces, joins a group or commits offsets.
package main

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/json"
	"flag"
	"io"
	"log"
	"net"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"time"

	"github.com/twmb/franz-go/pkg/kgo"
	"github.com/twmb/franz-go/pkg/kmsg"
)

const checkpoint = "dsbtrack-source-offset"
const local = "127.0.0.1:19092"

func check(err error) {
	if err != nil {
		log.Fatal(err)
	}
}

func client(opts ...kgo.Opt) *kgo.Client {
	c, err := kgo.NewClient(opts...)
	check(err)
	return c
}

// Each connection uses an SSH stdio forward. No local production listener.
func tunnel(host, ip string) kgo.Opt {
	return kgo.Dialer(func(ctx context.Context, _, _ string) (net.Conn, error) {
		if ctx.Err() != nil {
			return nil, ctx.Err()
		}
		a, b := net.Pipe()
		cmd := exec.Command("ssh", "-o", "BatchMode=yes", "-o", "ConnectTimeout=10", "-W", net.JoinHostPort(ip, "9092"), host)
		cmd.Stdin, cmd.Stdout, cmd.Stderr = b, b, os.Stderr
		if err := cmd.Start(); err != nil {
			a.Close()
			b.Close()
			return nil, err
		}
		go func() {
			_ = cmd.Wait()
			b.Close()
		}()
		return a, nil
	})
}

func offset(c *kgo.Client, topic string, when int64) int64 {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	req := kmsg.NewPtrListOffsetsRequest()
	req.IsolationLevel = 1
	p := kmsg.NewListOffsetsRequestTopicPartition()
	p.Timestamp = when
	req.Topics = []kmsg.ListOffsetsRequestTopic{{Topic: topic, Partitions: []kmsg.ListOffsetsRequestTopicPartition{p}}}
	res, err := req.RequestWith(ctx, c)
	check(err)
	part := res.Topics[0].Partitions[0]
	if part.ErrorCode != 0 || part.Offset < 0 {
		log.Fatalf("%s offset lookup failed: %+v", topic, part)
	}
	return part.Offset
}

func read(c *kgo.Client, topic string, start, end int64, visit func([]*kgo.Record)) {
	if start >= end {
		return
	}
	c.AddConsumePartitions(map[string]map[int32]kgo.Offset{topic: {0: kgo.NewOffset().At(start)}})
	defer c.RemoveConsumePartitions(map[string][]int32{topic: {0}})
	for start < end {
		ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
		f := c.PollRecords(ctx, 2000)
		cancel()
		if errs := f.Errors(); len(errs) > 0 {
			log.Fatal(errs[0])
		}
		records := f.Records()
		if len(records) == 0 {
			log.Fatalf("No progress at %s offset %d", topic, start)
		}
		data := records[:0]
		for _, r := range records {
			if r.Topic != topic || r.Partition != 0 || r.Offset < start {
				log.Fatal("Unexpected record outside requested range")
			}
			start = r.Offset + 1
			if r.Offset >= end {
				break
			}
			if !r.Attrs.IsControl() {
				data = append(data, r)
			}
		}
		if len(data) > 0 {
			visit(data)
		}
	}
}

func sourceOffset(r *kgo.Record) int64 {
	h := r.Headers
	if len(h) == 0 || h[len(h)-1].Key != checkpoint {
		log.Fatal("Local topic contains non-mirror records")
	}
	n, err := strconv.ParseInt(string(h[len(h)-1].Value), 10, 64)
	check(err)
	return n
}

func syncTopic(src, dst *kgo.Client, topic string) {
	first, end := offset(src, topic, -2), offset(src, topic, -1)
	base := offset(dst, topic, -1)
	start := first
	if base > offset(dst, topic, -2) {
		read(dst, topic, base-1, base, func(rs []*kgo.Record) { start = sourceOffset(rs[0]) + 1 })
	}
	if start < first || start > end {
		log.Fatalf("%s checkpoint %d outside retained range [%d,%d]", topic, start, first, end)
	}
	log.Printf("%s source [%d,%d), local start %d", topic, start, end, base)
	expected, actual := sha256.New(), sha256.New()
	count := int64(0)
	read(src, topic, start, end, func(rs []*kgo.Record) {
		for i, r := range rs {
			h := append(r.Headers, kgo.RecordHeader{Key: checkpoint, Value: []byte(strconv.FormatInt(r.Offset, 10))})
			rs[i] = &kgo.Record{Topic: topic, Timestamp: r.Timestamp, Key: r.Key, Value: r.Value, Headers: h}
			digest(expected, rs[i])
		}
		ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
		defer cancel()
		check(dst.ProduceSync(ctx, rs...).FirstErr())
		count += int64(len(rs))
	})
	if offset(dst, topic, -1) != base+count {
		log.Fatal("Unexpected local end offset. Run only one mirror at a time.")
	}
	read(dst, topic, base, base+count, func(rs []*kgo.Record) {
		for _, r := range rs {
			digest(actual, r)
		}
	})
	if !bytes.Equal(expected.Sum(nil), actual.Sum(nil)) {
		log.Fatal("Local verification failed")
	}
	log.Printf("%s verified %d records, local end %d", topic, count, base+count)
}

func digest(h io.Writer, r *kgo.Record) {
	check(json.NewEncoder(h).Encode([]any{r.Timestamp.UnixMilli(), r.Key, r.Value, r.Headers}))
}

func main() {
	host := flag.String("host", "", "production SSH destination")
	follow := flag.Bool("follow", false, "repeat snapshots until interrupted")
	flag.Parse()
	if *host == "" {
		*host = os.Getenv("DSB_MIRROR_SSH_HOST")
	}
	if *host == "" || strings.HasPrefix(*host, "-") || strings.ContainsAny(*host, " \t\r\n") {
		log.Fatal("set DSB_MIRROR_SSH_HOST or pass -host user@host")
	}
	out, err := exec.Command("ssh", "-o", "BatchMode=yes", *host, "cd /home/Github/dsbtrack-build/current && docker compose exec -T kafka hostname -i").Output()
	check(err)
	ip := strings.TrimSpace(string(out))
	if net.ParseIP(ip) == nil {
		log.Fatalf("Unexpected Kafka address %q", ip)
	}
	opts := []kgo.Opt{kgo.FetchIsolationLevel(kgo.ReadCommitted()), kgo.KeepControlRecords(),
		kgo.ConsumeResetOffset(kgo.NoResetOffset()), kgo.FetchMaxPartitionBytes(8 << 20)}
	src := client(append(opts, kgo.SeedBrokers("kafka:9092"), tunnel(*host, ip))...)
	defer src.Close()
	dst := client(append(opts, kgo.SeedBrokers(local), kgo.ProducerBatchMaxBytes(8<<20))...)
	defer dst.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	meta, err := kmsg.NewPtrMetadataRequest().RequestWith(ctx, dst)
	check(err)
	if meta.ClusterID == nil || *meta.ClusterID != "aelZzL3DQ4yY7hE0wPmOFw" {
		log.Fatal("Destination is not the local mirror cluster")
	}
	for {
		for _, topic := range []string{"dsb.raw", "dsb.netex.changes"} {
			syncTopic(src, dst, topic)
		}
		if !*follow {
			return
		}
		time.Sleep(10 * time.Second)
	}
}
