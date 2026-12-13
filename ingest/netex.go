package main

import (
	"archive/zip"
	"bytes"
	"compress/gzip"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/Azure/azure-sdk-for-go/sdk/azidentity"
	"github.com/twmb/franz-go/pkg/kgo"
)

const (
	netexDir    = "/netex"
	netexTopic  = "dsb.netex.changes"
	netexURL    = "https://distribution.dataudveksler.app.vd.dk/api/dataset/242/latest/zip"
	maxZipBytes = 2 << 30
	maxXMLBytes = 512 << 20
	chunkBytes  = 512 << 10
)

var netexPath = regexp.MustCompile(`^(DSB_[A-Za-z0-9_]+)/(NX-PI-01_DK_NAP_LINE_DSB-[A-Za-z0-9_-]+)_[0-9]{8}\.xml$`)
var revisionPattern = regexp.MustCompile(`^[a-f0-9]{64}$`)

type lineFile struct {
	SHA256 string `json:"sha256"`
	Bytes  int64  `json:"bytes"`
}

type timetable struct {
	Revision   string              `json:"revision"`
	ImportedAt time.Time           `json:"imported_at"`
	Files      map[string]lineFile `json:"files"`
}

type reverseChange struct {
	Path   string `json:"path"`
	Undo   string `json:"undo"`
	Chunks int    `json:"chunks,omitempty"`
}

type reverseRelease struct {
	Schema   int             `json:"schema"`
	Previous timetable       `json:"previous"`
	Current  string          `json:"current"`
	Changes  []reverseChange `json:"changes"`
}

func runTimetable(ctx context.Context, once bool, importPath string) error {
	if once || importPath != "" {
		attempt, cancel := context.WithTimeout(ctx, 10*time.Minute)
		defer cancel()
		changed, err := refreshTimetable(attempt, importPath)
		log.Printf("NeTEx refresh changed=%d", changed)
		return err
	}
	mux := http.NewServeMux()
	location, err := time.LoadLocation("Europe/Copenhagen")
	if err != nil {
		return err
	}
	index := &netexScheduleIndex{location: location}
	go index.watch(ctx)
	mux.HandleFunc("GET /metrics", index.serve)
	server := &http.Server{Addr: ":9111", Handler: mux, ReadHeaderTimeout: 3 * time.Second, WriteTimeout: 5 * time.Second}
	go func() {
		if err := server.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			log.Printf("NeTEx metrics: %v", err)
		}
	}()
	defer server.Close()
	for ctx.Err() == nil {
		if last, err := os.Stat(filepath.Join(netexDir, "last-check")); err != nil || time.Since(last.ModTime()) >= 24*time.Hour {
			attempt, cancel := context.WithTimeout(ctx, 10*time.Minute)
			changed, err := refreshTimetable(attempt, "")
			cancel()
			if err != nil {
				log.Printf("NeTEx refresh failed: %v", err)
			} else {
				log.Printf("NeTEx refresh succeeded: %d changed rail files", changed)
			}
		}
		select {
		case <-ctx.Done():
		case <-time.After(time.Hour):
		}
	}
	return nil
}

func downloadTimetable(ctx context.Context, dir string) (string, error) {
	var cfg config
	b, err := os.ReadFile("/run/dsb/azure.json")
	if err != nil {
		return "", err
	}
	if err = json.Unmarshal(b, &cfg); err != nil {
		return "", errors.New("invalid Azure config")
	}
	credential, err := azidentity.NewClientSecretCredential(cfg.TenantID, cfg.ClientID, cfg.ClientSecret, nil)
	if err != nil {
		return "", errors.New("invalid Azure credentials")
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, netexURL, nil)
	if err != nil {
		return "", err
	}
	if err = authorizeTimetable(ctx, credential, req, cfg.ClientID); err != nil {
		return "", err
	}
	req.Header.Set("Accept-Encoding", "identity")
	client := http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	res, err := client.Do(req)
	if err != nil {
		return "", err
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusOK || res.ContentLength <= 0 || res.ContentLength > maxZipBytes {
		return "", fmt.Errorf("unexpected NeTEx download (HTTP %d, length %d)", res.StatusCode, res.ContentLength)
	}
	path := filepath.Join(dir, "download.zip")
	f, err := os.Create(path)
	if err != nil {
		return "", err
	}
	n, err := io.Copy(f, io.LimitReader(res.Body, res.ContentLength+1))
	closeErr := f.Close()
	if err != nil || closeErr != nil || n != res.ContentLength {
		return "", errors.New("incomplete NeTEx download")
	}
	return path, nil
}

func refreshTimetable(ctx context.Context, importPath string) (int, error) {
	lock, err := lockTimetable(netexDir)
	if err != nil {
		return 0, err
	}
	defer lock.Close()
	old, err := readTimetable(filepath.Join(netexDir, "latest"))
	if err != nil {
		if _, statErr := os.Lstat(filepath.Join(netexDir, "latest")); !errors.Is(statErr, os.ErrNotExist) {
			return 0, err
		}
	}
	work, err := os.MkdirTemp(netexDir, ".stage-")
	if err != nil {
		return 0, err
	}
	defer os.RemoveAll(work)
	staged := filepath.Join(work, "snapshot")
	if err = os.Mkdir(staged, 0755); err != nil {
		return 0, err
	}
	if importPath == "" {
		importPath, err = downloadTimetable(ctx, work)
		if err != nil {
			return 0, err
		}
	}
	next, err := extractRailTimetable(importPath, staged)
	if err != nil {
		return 0, err
	}
	if old.Revision == next.Revision {
		return 0, recordTimetableCheck()
	}
	changed := 0
	if old.Revision != "" {
		changed, err = publishReverse(ctx, netexTopic, filepath.Join(netexDir, "latest"), old, next)
		if err != nil {
			return 0, err
		}
	}
	target := filepath.Join(netexDir, "versions", next.Revision)
	if err = os.MkdirAll(filepath.Dir(target), 0755); err != nil {
		return 0, err
	}
	if err = os.Rename(staged, target); err != nil {
		existing, readErr := readTimetable(target)
		if readErr != nil || existing.Revision != next.Revision {
			return 0, err
		}
	}
	link := filepath.Join(work, "latest")
	if err = os.Symlink(filepath.Join("versions", next.Revision), link); err != nil {
		return 0, err
	}
	if err = os.Rename(link, filepath.Join(netexDir, "latest")); err != nil {
		return 0, err
	}
	if old.Revision != "" {
		if err = os.RemoveAll(filepath.Join(netexDir, "versions", old.Revision)); err != nil {
			log.Printf("Previous NeTEx snapshot needs cleanup: %v", err)
		}
	}
	return changed, recordTimetableCheck()
}

func extractRailTimetable(archive, dest string) (timetable, error) {
	out := timetable{ImportedAt: time.Now().UTC(), Files: map[string]lineFile{}}
	zipFile, err := zip.OpenReader(archive)
	if err != nil {
		return out, err
	}
	defer zipFile.Close()
	for _, entry := range zipFile.File {
		matches := netexPath.FindStringSubmatch(entry.Name)
		if matches == nil {
			continue
		}
		path := matches[1] + "/" + matches[2] + ".xml"
		if entry.UncompressedSize64 > maxXMLBytes {
			return out, fmt.Errorf("oversize train line %s", path)
		}
		input, err := entry.Open()
		if err != nil {
			return out, err
		}
		mode, err := lineMode(input)
		input.Close()
		if err != nil {
			return out, fmt.Errorf("%s: %w", path, err)
		}
		if mode != "rail" {
			continue
		}
		if _, ok := out.Files[path]; ok {
			return out, fmt.Errorf("duplicate train line %s", path)
		}
		if err = os.MkdirAll(filepath.Dir(filepath.Join(dest, path)), 0755); err != nil {
			return out, err
		}
		file, err := saveLine(entry, filepath.Join(dest, path))
		if err != nil {
			return out, err
		}
		out.Files[path] = file
	}
	if len(out.Files) == 0 {
		return out, errors.New("no DSB rail files in archive")
	}
	raw, err := json.Marshal(out.Files)
	if err != nil {
		return out, err
	}
	out.Revision = fmt.Sprintf("%x", sha256.Sum256(raw))
	return out, writeJSON(filepath.Join(dest, "manifest.json"), out)
}

func lineMode(input io.Reader) (string, error) {
	decoder := xml.NewDecoder(input)
	depth := 0
	lineDepth := 0
	for {
		tok, err := decoder.Token()
		if err != nil {
			return "", err
		}
		switch tag := tok.(type) {
		case xml.StartElement:
			depth++
			if tag.Name.Local == "Line" && lineDepth == 0 {
				lineDepth = depth
			}
			if lineDepth != 0 && depth == lineDepth+1 && tag.Name.Local == "TransportMode" {
				var mode string
				if err := decoder.DecodeElement(&mode, &tag); err != nil {
					return "", err
				}
				return strings.TrimSpace(mode), nil
			}
		case xml.EndElement:
			if depth == lineDepth {
				return "", errors.New("NeTEx line has no transport mode")
			}
			depth--
		}
	}
}

func saveLine(entry *zip.File, path string) (lineFile, error) {
	in, err := entry.Open()
	if err != nil {
		return lineFile{}, err
	}
	defer in.Close()
	out, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0644)
	if err != nil {
		return lineFile{}, err
	}
	hash := sha256.New()
	size, copyErr := io.Copy(io.MultiWriter(out, hash), in)
	err = errors.Join(copyErr, out.Sync(), out.Close())
	if err != nil {
		return lineFile{}, err
	}
	return lineFile{SHA256: hex.EncodeToString(hash.Sum(nil)), Bytes: size}, nil
}

func readTimetable(dir string) (timetable, error) {
	var m timetable
	b, err := os.ReadFile(filepath.Join(dir, "manifest.json"))
	if err != nil {
		return m, err
	}
	if err = json.Unmarshal(b, &m); err != nil {
		return m, err
	}
	if !revisionPattern.MatchString(m.Revision) || len(m.Files) == 0 {
		return m, errors.New("invalid NeTEx manifest")
	}
	return m, nil
}

func writeJSON(path string, value any) error {
	data, err := json.MarshalIndent(value, "", "  ")
	if err != nil {
		return err
	}
	f, err := os.OpenFile(path, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0644)
	if err != nil {
		return err
	}
	_, writeErr := f.Write(append(data, '\n'))
	return errors.Join(writeErr, f.Sync(), f.Close())
}

func recordTimetableCheck() error {
	return os.WriteFile(filepath.Join(netexDir, "last-check"), nil, 0644)
}

func reverseDiff(old, next timetable) []reverseChange {
	keys := map[string]bool{}
	for p := range old.Files {
		keys[p] = true
	}
	for p := range next.Files {
		keys[p] = true
	}
	names := make([]string, 0, len(keys))
	for p := range keys {
		names = append(names, p)
	}
	sort.Strings(names)
	changes := []reverseChange{}
	for _, p := range names {
		before, was := old.Files[p]
		after, is := next.Files[p]
		switch {
		case !was:
			changes = append(changes, reverseChange{Path: p, Undo: "remove"})
		case !is || before != after:
			changes = append(changes, reverseChange{Path: p, Undo: "restore"})
		}
	}
	return changes
}

func publishReverse(ctx context.Context, topic, currentDir string, old, next timetable) (int, error) {
	client, err := kgo.NewClient(kgo.SeedBrokers("kafka:9092"), kgo.TransactionalID(topic+"-refresh"),
		kgo.TransactionTimeout(2*time.Minute), kgo.RequiredAcks(kgo.AllISRAcks()), kgo.WithHooks(&batchBytes))
	if err != nil {
		return 0, err
	}
	defer client.Close()
	if err = client.BeginTransaction(); err != nil {
		return 0, err
	}
	write := func(key string, value []byte) error {
		return client.ProduceSync(ctx, &kgo.Record{Topic: topic, Key: []byte(key), Value: value}).FirstErr()
	}
	release, err := writeReverse(currentDir, old, next, write)
	if err != nil {
		abort, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		_ = client.EndTransaction(abort, kgo.TryAbort)
		return 0, err
	}
	if err = client.EndTransaction(ctx, kgo.TryCommit); err != nil {
		return 0, err
	}
	return len(release.Changes), nil
}

func writeReverse(currentDir string, old, next timetable, write func(string, []byte) error) (reverseRelease, error) {
	release := reverseRelease{Schema: 1, Previous: old, Current: next.Revision, Changes: reverseDiff(old, next)}
	prefix := next.Revision + "/" + old.Revision + "/"
	for i := range release.Changes {
		change := &release.Changes[i]
		if change.Undo != "restore" {
			continue
		}
		path := filepath.Join(currentDir, change.Path)
		data, err := gzipLine(path)
		if err != nil {
			return release, err
		}
		for offset := 0; offset < len(data); offset += chunkBytes {
			end := min(len(data), offset+chunkBytes)
			key := fmt.Sprintf("%s%s/%06d", prefix, change.Path, change.Chunks)
			if err = write(key, data[offset:end]); err != nil {
				return release, err
			}
			change.Chunks++
		}
	}
	b, err := json.Marshal(release)
	if err != nil {
		return release, err
	}
	return release, write(prefix+"manifest", b)
}

func gzipLine(path string) ([]byte, error) {
	file, err := os.Open(path)
	if err != nil {
		return nil, err
	}
	defer file.Close()
	var out bytes.Buffer
	writer, _ := gzip.NewWriterLevel(&out, gzip.BestSpeed)
	_, err = io.Copy(writer, file)
	closeErr := writer.Close()
	return out.Bytes(), errors.Join(err, closeErr)
}
