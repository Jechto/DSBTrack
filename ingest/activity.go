package main

import (
	"fmt"
	"log"
	"net/http"
	"sync/atomic"
	"time"
)

type delayActivity struct {
	latest atomic.Int64
}

func (m *delayActivity) listen() {
	mux := http.NewServeMux()
	mux.HandleFunc("GET /activity", m.activity)
	server := &http.Server{Addr: ":9110", Handler: mux, ReadHeaderTimeout: 3 * time.Second, WriteTimeout: 5 * time.Second}
	go func() {
		if err := server.ListenAndServe(); err != nil {
			log.Printf("Time change stream unavailable: %v", err)
		}
	}()
}

// Coalesce bursts and send a heartbeat during quiet periods.
func (m *delayActivity) activity(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-store")
	controller := http.NewResponseController(w)
	tick := time.NewTicker(100 * time.Millisecond)
	defer tick.Stop()
	var sent int64
	var heartbeat time.Time
	for {
		changed := m.latest.Load()
		now := time.Now()
		if changed != sent || !now.Before(heartbeat) {
			// Renew the server's short write deadline for each SSE frame.
			if err := controller.SetWriteDeadline(now.Add(5 * time.Second)); err != nil {
				return
			}
			if _, err := fmt.Fprintf(w, "data: [%d,%d]\n\n", changed, now.UnixMilli()); err != nil {
				return
			}
			if err := controller.Flush(); err != nil {
				return
			}
			sent, heartbeat = changed, now.Add(3*time.Second)
		}
		select {
		case <-r.Context().Done():
			return
		case <-tick.C:
		}
	}
}
