package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"flag"
	"fmt"
	"log"
	"os"
	"os/signal"
	"strconv"
	"strings"
	"syscall"
	"time"

	"github.com/Azure/azure-sdk-for-go/sdk/azidentity"
	"github.com/Azure/azure-sdk-for-go/sdk/messaging/azservicebus"
	"github.com/twmb/franz-go/pkg/kgo"
)

// Only the VPS has this file. Never log the config or message bodies.
type config struct {
	Namespace, Topic, Subscription   string
	TenantID, ClientID, ClientSecret string
}

var peek = flag.Bool("peek", false, "inspect one message without publishing or completing it")
var dataset = flag.String("dataset", "785", "Dataudveksleren SIRI dataset for this receiver")

var netex = flag.Bool("netex", false, "refresh the DSB rail timetable daily")
var delays = flag.Bool("delays", false, "publish recent DSB stop delays for the map")
var history = flag.Bool("history", false, "publish historical stop offsets for the delay map")
var netexOnce = flag.Bool("netex-once", false, "refresh the DSB rail timetable once")
var netexImport = flag.String("netex-import", "", "import one NeTEx ZIP and exit")

func main() {
	flag.Parse()
	ctx, stop := signal.NotifyContext(context.Background(), os.Interrupt, syscall.SIGTERM)
	defer stop()
	var err error
	if *history {
		err = runHistory(ctx)
	} else if *delays {
		err = runDelays(ctx)
	} else if *netex || *netexOnce || *netexImport != "" {
		err = runTimetable(ctx, *netexOnce, *netexImport)
	} else {
		err = run(ctx)
	}
	if err != nil && ctx.Err() == nil {
		log.Fatal(err)
	}
}

func receiverConfig(id string) string {
	switch id {
	case "785":
		return "/run/dsb/azure.json"
	case "787", "789", "800", "801":
		return "/run/dsb/azure-" + id + ".json"
	}
	return ""
}

// Old records predate the optional regional receivers and belong to DSB.
func recordDataset(r *kgo.Record) string {
	for _, h := range r.Headers {
		if h.Key == "siri-dataset" {
			return string(h.Value)
		}
	}
	return "785"
}

func readConfig(path string) (config, error) {
	data, err := os.ReadFile(path)
	if err != nil {
		return config{}, err
	}
	var cfg config
	if err := json.Unmarshal(data, &cfg); err != nil {
		return config{}, errors.New("invalid Azure config")
	}
	return cfg, nil
}

func regionalConfig(primary, cfg config) (config, error) {
	if cfg.Namespace == "" {
		cfg.Namespace = primary.Namespace
	}
	if cfg.Topic == "" || cfg.Subscription == "" ||
		(strings.EqualFold(cfg.Namespace, primary.Namespace) && strings.EqualFold(cfg.Topic, primary.Topic) &&
			strings.EqualFold(cfg.Subscription, primary.Subscription)) {
		return config{}, errors.New("regional receiver requires a distinct topic and subscription pair")
	}
	if cfg.ClientID == "" && cfg.TenantID == "" && cfg.ClientSecret == "" {
		cfg.ClientID, cfg.TenantID, cfg.ClientSecret = primary.ClientID, primary.TenantID, primary.ClientSecret
	} else if cfg.ClientID == "" || cfg.TenantID == "" || cfg.ClientSecret == "" {
		return config{}, errors.New("incomplete regional credentials")
	}
	return cfg, nil
}

func run(ctx context.Context) error {
	path := receiverConfig(*dataset)
	if path == "" {
		return errors.New("unsupported SIRI dataset")
	}
	cfg, err := readConfig(path)
	if err != nil {
		return err
	}
	if *dataset != "785" {
		primary, err := readConfig(receiverConfig("785"))
		if err != nil {
			return err
		}
		cfg, err = regionalConfig(primary, cfg)
		if err != nil {
			return err
		}
	}
	cred, err := azidentity.NewClientSecretCredential(cfg.TenantID, cfg.ClientID, cfg.ClientSecret, nil)
	if err != nil {
		return fmt.Errorf("invalid Azure credentials")
	}
	bus, err := azservicebus.NewClient(cfg.Namespace, cred, nil)
	if err != nil {
		return fmt.Errorf("invalid Service Bus namespace")
	}
	defer bus.Close(context.Background())
	// The default receiver mode is PeekLock. An unfinished message can be redelivered.
	receiver, err := bus.NewReceiverForSubscription(cfg.Topic, cfg.Subscription, nil)
	if err != nil {
		return fmt.Errorf("cannot open subscription")
	}
	defer receiver.Close(context.Background())

	if *peek {
		messages, err := receiver.PeekMessages(ctx, 1, nil)
		if err != nil {
			return fmt.Errorf("peek failed (%T)", err)
		}
		if len(messages) == 0 {
			log.Print("No queued messages")
			return nil
		}
		body := payload(messages[0])
		if len(body) == 0 {
			return fmt.Errorf("unsupported or empty body")
		}
		log.Printf("Peeked %d bytes, XML prefix present: %t", len(body), bytes.HasPrefix(bytes.TrimSpace(body), []byte("<")))
		return nil
	}

	kafka, err := kgo.NewClient(
		kgo.WithHooks(&batchBytes),
		kgo.SeedBrokers("kafka:9092"),
		kgo.RequiredAcks(kgo.AllISRAcks()),
		kgo.ProducerBatchCompression(kgo.GzipCompression()),
		kgo.ProducerBatchMaxBytes(8<<20),
		kgo.RecordDeliveryTimeout(20*time.Second),
	)
	if err != nil {
		return err
	}
	defer kafka.Close()
	if err := kafka.Ping(ctx); err != nil {
		return fmt.Errorf("Kafka unavailable: %w", err)
	}

	log.Print("Waiting for Service Bus messages")
	metrics := ingestMetrics{started: time.Now()}
	metrics.listen()
	count := 0
	for {
		messages, err := receiver.ReceiveMessages(ctx, 1, nil)
		if err != nil {
			return fmt.Errorf("Service Bus receive failed (%s)", serviceBusError(err))
		}
		for _, m := range messages {
			metrics.received.Add(1)
			begin := time.Now()
			size, err := forward(ctx, kafka, receiver, m, *dataset)
			if err != nil {
				var busErr *azservicebus.Error
				if errors.As(err, &busErr) && busErr.Code == azservicebus.CodeLockLost {
					log.Print("Service Bus message lock lost after Kafka publish; redelivery may produce a duplicate")
					continue
				}
				return err
			}
			metrics.publishNanos.Add(uint64(time.Since(begin)))
			metrics.bodyBytes.Add(uint64(size))
			metrics.latestEnqueue.Store(m.EnqueuedTime.UnixMilli())
			metrics.latestCompletion.Store(time.Now().UnixMilli())
			metrics.completed.Add(1)
			count++
			if count == 1 || count%100 == 0 {
				log.Printf("Published and completed %d messages since startup", count)
			}
		}
	}
}

// Report only SDK-defined codes and types, never error text that might contain credentials.
func serviceBusError(err error) string {
	var busErr *azservicebus.Error
	if errors.As(err, &busErr) {
		switch busErr.Code {
		case azservicebus.CodeUnauthorizedAccess, azservicebus.CodeConnectionLost, azservicebus.CodeLockLost, azservicebus.CodeTimeout, azservicebus.CodeNotFound, azservicebus.CodeClosed:
			return fmt.Sprintf("%T, code=%s", err, busErr.Code)
		}
	}
	return fmt.Sprintf("%T", err)
}

// AMQP can carry XML as binary data sections or as a string value.
func payload(m *azservicebus.ReceivedMessage) []byte {
	if len(m.Body) > 0 || m.RawAMQPMessage == nil {
		return m.Body
	}
	body := m.RawAMQPMessage.Body
	if len(body.Data) > 0 {
		return bytes.Join(body.Data, nil)
	}
	switch value := body.Value.(type) {
	case string:
		return []byte(value)
	case []byte:
		return value
	}
	return nil
}

// Small interfaces let tests simulate a broker failure without a live subscription.
type producer interface {
	ProduceSync(context.Context, ...*kgo.Record) kgo.ProduceResults
}
type settler interface {
	CompleteMessage(context.Context, *azservicebus.ReceivedMessage, *azservicebus.CompleteMessageOptions) error
}

func forward(ctx context.Context, kafka producer, receiver settler, m *azservicebus.ReceivedMessage, id string) (int, error) {
	if m.SequenceNumber == nil || m.EnqueuedTime == nil {
		return 0, fmt.Errorf("missing Service Bus metadata")
	}
	body := payload(m)
	if len(body) == 0 {
		return 0, fmt.Errorf("unsupported or empty message body")
	}
	// Preserve the original XML. Headers let us replay updates in their original time frame.
	record := &kgo.Record{
		Topic: "dsb.raw",
		Key:   []byte(strconv.FormatInt(*m.SequenceNumber, 10)),
		Value: body,
		Headers: []kgo.RecordHeader{
			{Key: "message-id", Value: []byte(m.MessageID)},
			{Key: "enqueued-at", Value: []byte(m.EnqueuedTime.UTC().Format(time.RFC3339Nano))},
		},
	}
	// Azure sequence numbers are scoped to a subscription. Preserve legacy DSB keys.
	if id != "785" {
		record.Key = append([]byte(id+":"), record.Key...)
		record.Headers = append(record.Headers, kgo.RecordHeader{Key: "siri-dataset", Value: []byte(id)})
	}
	// Order matters. If Kafka fails, leave the Azure message unacknowledged.
	if err := kafka.ProduceSync(ctx, record).FirstErr(); err != nil {
		return 0, fmt.Errorf("Kafka publish failed: %w", err)
	}
	if err := receiver.CompleteMessage(ctx, m, nil); err != nil {
		return 0, fmt.Errorf("Service Bus completion failed (%s), duplicate possible: %w", serviceBusError(err), &settlementError{err})
	}
	return len(body), nil
}

// Preserve the SDK error for classification without exposing its text in logs.
type settlementError struct{ err error }

func (e *settlementError) Error() string { return "settlement error" }
func (e *settlementError) Unwrap() error { return e.err }
