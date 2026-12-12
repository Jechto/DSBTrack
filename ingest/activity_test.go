package main

import (
	"bufio"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"
	"time"
)

func TestActivityStream(t *testing.T) {
	m := new(delayActivity)
	server := httptest.NewServer(http.HandlerFunc(m.activity))
	defer server.Close()
	client := server.Client()
	client.Timeout = 3 * time.Second
	resp, err := client.Get(server.URL)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	if resp.Header.Get("Content-Type") != "text/event-stream" {
		t.Fatal("expected an event stream")
	}
	reader := bufio.NewReader(resp.Body)
	for _, want := range []int64{0, time.Now().UnixMilli() - 1500, time.Now().UnixMilli()} {
		m.latest.Store(want)
		var changed, now int64
		if _, err := fmt.Fscanf(reader, "data: [%d,%d]\n\n", &changed, &now); err != nil {
			t.Fatal(err)
		}
		if changed != want || now < changed || now > time.Now().UnixMilli() {
			t.Fatalf("unexpected changed %d and clock %d for %d", changed, now, want)
		}
	}
}
