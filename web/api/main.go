// A bounded, read-only HTTP gateway. One in-flight computation per worker
// keeps memory predictable. Cached results bypass the worker queue entirely.
package main

import (
	"bufio"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"os"
	"os/exec"
	"strconv"
	"strings"
	"sync"
	"time"
)

type result struct {
	body  []byte
	until time.Time
}
type gateway struct {
	mu      sync.Mutex
	cache   map[string]result
	bytes   int
	slots   chan struct{}
	worker  chan struct{}
	send    *json.Encoder
	receive *bufio.Reader
}

const capacity = 24 << 20

var lifetime = map[string]int{
	"stations": 3600, "geometry": 86400, "trains": 3600, "board": 3600, "train": 3600,
	"live": 3, "platforms": 10, "sections": 45, "plan": 10, "charts": 10,
}

func (g *gateway) lookup(key string) []byte {
	g.mu.Lock()
	defer g.mu.Unlock()
	if value := g.cache[key]; time.Now().Before(value.until) {
		return value.body
	}
	return nil
}
func (g *gateway) store(key string, data []byte, seconds int) {
	g.mu.Lock()
	defer g.mu.Unlock()
	if len(data) > capacity {
		return
	}
	now := time.Now()
	for k, r := range g.cache {
		if k == key || now.After(r.until) || g.bytes+len(data) > capacity || len(g.cache) >= 256 {
			g.bytes -= len(r.body)
			delete(g.cache, k)
		}
	}
	g.cache[key] = result{data, now.Add(time.Duration(seconds) * time.Second)}
	g.bytes += len(data)
}
func (g *gateway) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	if r.Method != "GET" && r.Method != "HEAD" {
		w.WriteHeader(405)
		return
	}
	if r.URL.Path == "/healthz" {
		w.WriteHeader(200)
		return
	}
	name := strings.TrimPrefix(r.URL.Path, "/api/")
	ttl, ok := lifetime[name]
	if !ok {
		w.WriteHeader(404)
		return
	}
	if len(r.RequestURI) > 1024 {
		w.WriteHeader(414)
		return
	}
	args := r.URL.Query()
	key := name + "?" + args.Encode()
	data := g.lookup(key)
	if data == nil {
		select {
		case g.slots <- struct{}{}:
			defer func() { <-g.slots }()
		default:
			w.WriteHeader(503)
			return
		}
		select {
		case g.worker <- struct{}{}:
		case <-r.Context().Done():
			return
		case <-time.After(15 * time.Second):
			w.WriteHeader(503)
			return
		}
		data = g.lookup(key)
		if data == nil {
			params := map[string]string{}
			for k := range args {
				params[k] = args.Get(k)
			}
			if err := g.send.Encode(map[string]any{"endpoint": name, "params": params}); err != nil {
				log.Fatal(err)
			}
			response, err := g.receive.ReadBytes('\n')
			if err != nil {
				log.Fatal(err)
			}
			if string(response) == "400\n" || string(response) == "500\n" {
				<-g.worker
				if response[0] == '4' {
					w.WriteHeader(400)
				} else {
					w.WriteHeader(500)
				}
				return
			}
			data = response
			g.store(key, data, ttl)
		}
		<-g.worker
	}
	w.Header().Set("Content-Type", "application/json")
	if ttl >= 3600 {
		w.Header().Set("Cache-Control", "public, max-age="+strconv.Itoa(ttl))
	}
	if name == "geometry" || name == "stations" {
		tag := fmt.Sprintf("W/\"%x\"", sha256.Sum256(data))
		w.Header().Set("ETag", tag)
		w.Header().Set("Cache-Control", "public, no-cache")
		if r.Header.Get("If-None-Match") == tag {
			w.WriteHeader(http.StatusNotModified)
			return
		}
	}
	if name == "sections" {
		w.Header().Set("Cache-Control", "public, max-age=10, s-maxage=30")
	}
	w.Write(data)
}
func main() {
	cmd := exec.Command("node", "--max-old-space-size=640", "worker.cjs")
	cmd.Stderr = os.Stderr
	input, err := cmd.StdinPipe()
	if err != nil {
		log.Fatal(err)
	}
	output, err := cmd.StdoutPipe()
	if err != nil {
		log.Fatal(err)
	}
	if err = cmd.Start(); err != nil {
		log.Fatal(err)
	}
	reader := bufio.NewReader(output)
	if line, err := reader.ReadString('\n'); err != nil || line != "ready\n" {
		log.Fatal("worker startup failed: ", err)
	}
	go func() { log.Fatal("worker exited: ", cmd.Wait()) }()
	g := &gateway{cache: make(map[string]result), slots: make(chan struct{}, 12), worker: make(chan struct{}, 1), send: json.NewEncoder(input), receive: reader}
	server := http.Server{Addr: ":8081", Handler: g, ReadHeaderTimeout: 5 * time.Second, WriteTimeout: 40 * time.Second, IdleTimeout: 60 * time.Second, MaxHeaderBytes: 8192}
	log.Fatal(server.ListenAndServe())
}
