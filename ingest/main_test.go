package main

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/Azure/azure-sdk-for-go/sdk/messaging/azservicebus"
	"github.com/twmb/franz-go/pkg/kgo"
)

func TestKafkaBatchBytes(t *testing.T) {
	var b kafkaBatchBytes
	for _, n := range []int{200, 300} {
		b.OnProduceBatchWritten(kgo.BrokerMetadata{}, "dsb.raw", 0, kgo.ProduceBatchMetrics{
			NumRecords: 2, CompressedBytes: n, UncompressedBytes: 1500,
		})
	}
	if got := b.Load(); got != 622 {
		t.Fatalf("batch bytes %d, want compressed records plus two headers", got)
	}
}

type fake struct {
	record                  *kgo.Record
	publishErr, completeErr error
	completed               bool
}

func (f *fake) ProduceSync(_ context.Context, records ...*kgo.Record) kgo.ProduceResults {
	f.record = records[0]
	return kgo.ProduceResults{{Record: f.record, Err: f.publishErr}}
}
func (f *fake) CompleteMessage(context.Context, *azservicebus.ReceivedMessage, *azservicebus.CompleteMessageOptions) error {
	if f.record == nil {
		panic("completed before publishing")
	}
	f.completed = true
	return f.completeErr
}
func TestForward(t *testing.T) {
	seq := int64(42)
	now := time.Now()
	m := &azservicebus.ReceivedMessage{SequenceNumber: &seq, EnqueuedTime: &now, MessageID: "test", Body: []byte("<Siri/>")}
	ctx := context.Background()
	f := &fake{}
	if _, err := forward(ctx, f, f, m, "785"); err != nil {
		t.Fatal(err)
	}
	r := f.record
	if !f.completed || r.Topic != "dsb.raw" || string(r.Key) != "42" || string(r.Value) != "<Siri/>" || string(r.Headers[0].Value) != "test" || string(r.Headers[1].Value) != now.UTC().Format(time.RFC3339Nano) {
		t.Fatal("incorrect forwarding")
	}
	f = &fake{publishErr: errors.New("offline")}
	if _, err := forward(ctx, f, f, m, "785"); err == nil || f.completed {
		t.Fatal("must not complete on publish failure")
	}
	f = &fake{completeErr: errors.New("lock lost")}
	if _, err := forward(ctx, f, f, m, "785"); err == nil || !f.completed {
		t.Fatal("must report settlement failure")
	}
	f = &fake{}
	if _, err := forward(ctx, f, f, &azservicebus.ReceivedMessage{}, "785"); err == nil || f.record != nil || f.completed {
		t.Fatal("must reject missing metadata")
	}
}

func TestRegionalForward(t *testing.T) {
	seq, now := int64(42), time.Now()
	m := &azservicebus.ReceivedMessage{SequenceNumber: &seq, EnqueuedTime: &now, Body: []byte("<Siri/>")}
	f := &fake{}
	if _, err := forward(context.Background(), f, f, m, "789"); err != nil {
		t.Fatal(err)
	}
	if !f.completed || string(f.record.Key) != "789:42" || recordDataset(f.record) != "789" || string(f.record.Value) != "<Siri/>" {
		t.Fatal("regional source identity or body lost")
	}
	if recordDataset(&kgo.Record{}) != "785" || receiverConfig("unknown") != "" {
		t.Fatal("unexpected dataset fallback")
	}
}

func TestEmptyBodyIsNeverCompleted(t *testing.T) {
	seq := int64(1)
	now := time.Now()
	f := &fake{}
	m := &azservicebus.ReceivedMessage{SequenceNumber: &seq, EnqueuedTime: &now}
	if _, err := forward(context.Background(), f, f, m, "785"); err == nil || f.record != nil || f.completed {
		t.Fatal("empty body acknowledged")
	}
}

func TestAMQPBodyFormats(t *testing.T) {
	for _, body := range []azservicebus.AMQPAnnotatedMessageBody{
		{Value: "<Siri/>"},
		{Value: []byte("<Siri/>")},
		{Data: [][]byte{[]byte("<Si"), []byte("ri/>")}},
	} {
		m := &azservicebus.ReceivedMessage{RawAMQPMessage: &azservicebus.AMQPAnnotatedMessage{Body: body}}
		if string(payload(m)) != "<Siri/>" {
			t.Fatal("lost XML body")
		}
	}
}

func TestSettlementErrorPreservesCodeWithoutLeakingDetails(t *testing.T) {
	seq := int64(42)
	now := time.Now()
	f := &fake{completeErr: &azservicebus.Error{Code: azservicebus.CodeLockLost}}
	_, err := forward(context.Background(), f, f, &azservicebus.ReceivedMessage{SequenceNumber: &seq, EnqueuedTime: &now, Body: []byte("<Siri/>")}, "785")
	var busErr *azservicebus.Error
	if !errors.As(err, &busErr) || busErr.Code != azservicebus.CodeLockLost {
		t.Fatalf("lost SDK error classification: %v", err)
	}
	if got := serviceBusError(errors.New("secret")); got != "*errors.errorString" {
		t.Fatalf("unexpected diagnostic: %s", got)
	}
}
