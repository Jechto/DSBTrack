package main

import (
	"fmt"
	"log"
	"net/http"
	"sync/atomic"
	"time"

	"github.com/twmb/franz-go/pkg/kgo"
)

// Each worker produces for one source. NeTEx recreates its producer on
// refresh, so keep the counter alive across clients in the same process.
type kafkaBatchBytes struct{ atomic.Uint64 }

var batchBytes kafkaBatchBytes

func (b *kafkaBatchBytes) OnProduceBatchWritten(_ kgo.BrokerMetadata, _ string, _ int32, m kgo.ProduceBatchMetrics) {
	// franz-go excludes the fixed Kafka v2 record batch header.
	const headerBytes = 61
	b.Add(uint64(m.CompressedBytes + headerBytes))
}

func (b *kafkaBatchBytes) serve(w http.ResponseWriter) {
	fmt.Fprintf(w, "# TYPE dsb_kafka_batch_bytes_total counter\ndsb_kafka_batch_bytes_total %d\n", b.Load())
}

// All values are accumulated by the ingest loop and read by the scrape handler.
type ingestMetrics struct {
	started          time.Time
	received         atomic.Uint64
	completed        atomic.Uint64
	bodyBytes        atomic.Uint64
	publishNanos     atomic.Uint64
	latestEnqueue    atomic.Int64
	latestCompletion atomic.Int64
}

func (m *ingestMetrics) listen() {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /metrics", m.serve)
	server := &http.Server{Addr: ":9110", Handler: mux, ReadHeaderTimeout: 3 * time.Second, WriteTimeout: 5 * time.Second}
	go func() {
		if err := server.ListenAndServe(); err != nil {
			log.Printf("Metrics server unavailable: %v", err)
		}
	}()
}

func (m *ingestMetrics) serve(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
	fmt.Fprintf(w, "# TYPE dsb_ingest_start_time_seconds gauge\ndsb_ingest_start_time_seconds %d\n", m.started.Unix())
	fmt.Fprintf(w, "# TYPE dsb_ingest_received_total counter\ndsb_ingest_received_total %d\n", m.received.Load())
	fmt.Fprintf(w, "# TYPE dsb_ingest_completed_total counter\ndsb_ingest_completed_total %d\n", m.completed.Load())
	fmt.Fprintf(w, "# TYPE dsb_ingest_payload_bytes_total counter\ndsb_ingest_payload_bytes_total %d\n", m.bodyBytes.Load())
	fmt.Fprintf(w, "# TYPE dsb_ingest_forward_duration_seconds_total counter\ndsb_ingest_forward_duration_seconds_total %.9f\n", float64(m.publishNanos.Load())/1e9)
	if t := m.latestEnqueue.Load(); t > 0 {
		fmt.Fprintf(w, "# TYPE dsb_ingest_last_enqueue_timestamp_seconds gauge\ndsb_ingest_last_enqueue_timestamp_seconds %.3f\n", float64(t)/1e3)
	}
	if t := m.latestCompletion.Load(); t > 0 {
		fmt.Fprintf(w, "# TYPE dsb_ingest_last_completion_timestamp_seconds gauge\ndsb_ingest_last_completion_timestamp_seconds %.3f\n", float64(t)/1e3)
	}
	batchBytes.serve(w)
	if *dataset == "785" {
		writeVolumeMetrics(w)
	}
}
