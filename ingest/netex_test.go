package main

import (
	"archive/zip"
	"bytes"
	"compress/gzip"
	"context"
	"github.com/twmb/franz-go/pkg/kgo"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func testArchive(t *testing.T, dir, date, old string, add bool) string {
	t.Helper()
	path := filepath.Join(dir, "fixture.zip")
	f, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	z := zip.NewWriter(f)
	files := map[string]string{
		"DSB_000002/NX-PI-01_DK_NAP_LINE_DSB-000002-IC_" + date + ".xml":  "<PublicationDelivery><Line><TransportMode>rail</TransportMode></Line><Note>" + old + "</Note></PublicationDelivery>",
		"DSB_000022/NX-PI-01_DK_NAP_LINE_DSB-000022-A_" + date + ".xml":   "<PublicationDelivery><Line><TransportMode>rail</TransportMode></Line></PublicationDelivery>",
		"DSB_001002/NX-PI-01_DK_NAP_LINE_DSB-001002-BLA_" + date + ".xml": "<PublicationDelivery><Line><TransportMode>bus</TransportMode></Line></PublicationDelivery>",
		"MET_Metro/NX-PI-01_DK_NAP_LINE_MET-Metro-M1_" + date + ".xml":    "<PublicationDelivery><Line><TransportMode>metro</TransportMode></Line></PublicationDelivery>",
	}
	if add {
		files["DSB_000022/NX-PI-01_DK_NAP_LINE_DSB-000022-B_"+date+".xml"] = files["DSB_000022/NX-PI-01_DK_NAP_LINE_DSB-000022-A_"+date+".xml"]
	}
	for key, value := range files {
		w, err := z.Create(key)
		if err != nil {
			t.Fatal(err)
		}
		if _, err = io.WriteString(w, value); err != nil {
			t.Fatal(err)
		}
	}
	if err = z.Close(); err != nil {
		t.Fatal(err)
	}
	if err = f.Close(); err != nil {
		t.Fatal(err)
	}
	return path
}

func TestRailFilterAndReverseChange(t *testing.T) {
	oldDir, nextDir, sameDir := t.TempDir(), t.TempDir(), t.TempDir()
	old, err := extractRailTimetable(testArchive(t, t.TempDir(), "20261208", "before", false), oldDir)
	if err != nil {
		t.Fatal(err)
	}
	next, err := extractRailTimetable(testArchive(t, t.TempDir(), "20261209", "after", true), nextDir)
	if err != nil {
		t.Fatal(err)
	}
	same, err := extractRailTimetable(testArchive(t, t.TempDir(), "20261210", "before", false), sameDir)
	if err != nil {
		t.Fatal(err)
	}
	if len(old.Files) != 2 || len(next.Files) != 3 || old.Revision == next.Revision || old.Revision != same.Revision {
		t.Fatalf("rail filter or canonical paths incorrect: old=%v next=%v", old.Files, next.Files)
	}
	if _, err = os.Stat(filepath.Join(oldDir, "DSB_001002")); !os.IsNotExist(err) {
		t.Fatal("DSB bus extracted")
	}
	var entries = map[string][]byte{}
	release, err := writeReverse(oldDir, old, next, func(key string, value []byte) error { entries[key] = value; return nil })
	if err != nil {
		t.Fatal(err)
	}
	if len(release.Changes) != 2 || release.Changes[0].Undo != "restore" || release.Changes[1].Undo != "remove" {
		t.Fatal(release.Changes)
	}
	changed := release.Changes[0]
	key := next.Revision + "/" + old.Revision + "/" + changed.Path + "/000000"
	r, err := gzip.NewReader(bytes.NewReader(entries[key]))
	if err != nil {
		t.Fatal(err)
	}
	data, err := io.ReadAll(r)
	if err != nil {
		t.Fatal(err)
	}
	_ = r.Close()
	before, err := os.ReadFile(filepath.Join(oldDir, changed.Path))
	if err != nil || !bytes.Equal(before, data) {
		t.Fatal("reverse data did not restore old XML")
	}
	undone := reverseDiff(next, old)
	if len(undone) != 2 || undone[1].Undo != "restore" {
		t.Fatal("removed line must be restorable")
	}
}

func TestKafkaReverseTransaction(t *testing.T) {
	topic := os.Getenv("DSB_NETEX_SMOKE_TOPIC")
	if topic == "" {
		t.Skip("start a private smoke topic and set DSB_NETEX_SMOKE_TOPIC")
	}
	if !strings.HasPrefix(topic, "dsb.netex.smoke.") {
		t.Fatal("use a disposable smoke topic")
	}
	oldDir, nextDir := t.TempDir(), t.TempDir()
	old, err := extractRailTimetable(testArchive(t, t.TempDir(), "20261208", "before", false), oldDir)
	if err != nil {
		t.Fatal(err)
	}
	next, err := extractRailTimetable(testArchive(t, t.TempDir(), "20261209", "after", true), nextDir)
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 25*time.Second)
	defer cancel()
	n, err := publishReverse(ctx, topic, oldDir, old, next)
	if err != nil || n != 2 {
		t.Fatalf("publish n=%d err=%v", n, err)
	}
	consumer, err := kgo.NewClient(kgo.SeedBrokers("kafka:9092"), kgo.FetchIsolationLevel(kgo.ReadCommitted()),
		kgo.ConsumePartitions(map[string]map[int32]kgo.Offset{topic: {0: kgo.NewOffset().AtStart()}}))
	if err != nil {
		t.Fatal(err)
	}
	defer consumer.Close()
	records := map[string][]byte{}
	manifest := next.Revision + "/" + old.Revision + "/manifest"
	for records[manifest] == nil {
		fetches := consumer.PollFetches(ctx)
		if err := fetches.Err(); err != nil {
			t.Fatal(err)
		}
		fetches.EachRecord(func(r *kgo.Record) { records[string(r.Key)] = r.Value })
	}
	expected := map[string][]byte{}
	_, err = writeReverse(oldDir, old, next, func(key string, value []byte) error { expected[key] = value; return nil })
	if err != nil {
		t.Fatal(err)
	}
	for key, value := range expected {
		if !bytes.Equal(value, records[key]) {
			t.Fatalf("bad transaction record %s", key)
		}
	}
}
