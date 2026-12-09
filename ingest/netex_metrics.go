package main

import (
	"context"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"sync/atomic"
	"time"

	"github.com/Azure/azure-sdk-for-go/sdk/azcore/policy"
	"github.com/Azure/azure-sdk-for-go/sdk/azidentity"
)

func authorizeTimetable(ctx context.Context, credential *azidentity.ClientSecretCredential, req *http.Request, clientID string) error {
	token, err := credential.GetToken(ctx, policy.TokenRequestOptions{Scopes: []string{clientID + "/.default"}})
	if err != nil {
		return fmt.Errorf("NeTEx download token failed (%T)", err)
	}
	req.Header.Set("Authorization", "Bearer "+token.Token)
	return nil
}

func (index *netexLineIndex) serve(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
	if stamp, err := os.Stat(filepath.Join(netexDir, "last-check")); err == nil {
		fmt.Fprintf(w, "# TYPE dsb_netex_last_check_timestamp_seconds gauge\ndsb_netex_last_check_timestamp_seconds %d\n", stamp.ModTime().Unix())
	}
	m, err := readTimetable(filepath.Join(netexDir, "latest"))
	if err != nil {
		return
	}
	var size int64
	for _, f := range m.Files {
		size += f.Bytes
	}
	fmt.Fprintf(w, "# TYPE dsb_netex_rail_files gauge\ndsb_netex_rail_files %d\n", len(m.Files))
	if stored := index.current.Load(); stored != nil && stored.revision == m.Revision {
		fmt.Fprintf(w, "# TYPE dsb_netex_stored_lines gauge\ndsb_netex_stored_lines %d\n", stored.count)
	}
	fmt.Fprintf(w, "# TYPE dsb_netex_xml_bytes gauge\ndsb_netex_xml_bytes %d\n", size)
	fmt.Fprintf(w, "# TYPE dsb_netex_snapshot_timestamp_seconds gauge\ndsb_netex_snapshot_timestamp_seconds %d\n", m.ImportedAt.Unix())
}

type storedLines struct {
	revision string
	count    int
}

type netexLineIndex struct {
	current atomic.Pointer[storedLines]
}

// Read the XML once per revision, outside the Prometheus scrape path.
func (index *netexLineIndex) watch(ctx context.Context) {
	ticker := time.NewTicker(30 * time.Second)
	defer ticker.Stop()
	for ctx.Err() == nil {
		if err := index.refresh(); err != nil && !errors.Is(err, os.ErrNotExist) {
			log.Printf("NeTEx line count unavailable: %v", err)
		}
		select {
		case <-ctx.Done():
		case <-ticker.C:
		}
	}
}

func (index *netexLineIndex) refresh() error {
	snapshot, err := readTimetable(filepath.Join(netexDir, "latest"))
	if err != nil {
		return err
	}
	if current := index.current.Load(); current != nil && current.revision == snapshot.Revision {
		return nil
	}
	directory := filepath.Join(netexDir, "versions", snapshot.Revision)
	lines := map[string]struct{}{}
	for name := range snapshot.Files {
		file, err := os.Open(filepath.Join(directory, name))
		if err != nil {
			return err
		}
		err = readLineIDs(file, lines)
		file.Close()
		if err != nil {
			return fmt.Errorf("%s: %w", name, err)
		}
	}
	index.current.Store(&storedLines{revision: snapshot.Revision, count: len(lines)})
	return nil
}

func readLineIDs(input io.Reader, lines map[string]struct{}) error {
	decoder := xml.NewDecoder(input)
	for {
		token, err := decoder.Token()
		if errors.Is(err, io.EOF) {
			return nil
		}
		if err != nil {
			return err
		}
		node, ok := token.(xml.StartElement)
		if !ok || node.Name.Local != "Line" {
			continue
		}
		for _, attr := range node.Attr {
			if attr.Name.Local == "id" && attr.Value != "" {
				lines[attr.Value] = struct{}{}
				break
			}
		}
	}
}
