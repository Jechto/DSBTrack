package main

import (
	"context"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"sync/atomic"
	"time"
	_ "time/tzdata"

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

func (index *netexScheduleIndex) serve(w http.ResponseWriter, _ *http.Request) {
	w.Header().Set("Content-Type", "text/plain; version=0.0.4; charset=utf-8")
	batchBytes.serve(w)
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
		fmt.Fprintf(w, "# TYPE dsb_netex_stored_lines gauge\ndsb_netex_stored_lines %d\n", stored.lines)
		date, _ := calendarDay(time.Now().In(index.location).Format(time.DateOnly))
		if departures, ok := stored.departures[date]; ok {
			fmt.Fprintf(w, "# TYPE dsb_netex_scheduled_departures_today gauge\ndsb_netex_scheduled_departures_today %d\n", departures)
		}
	}
	fmt.Fprintf(w, "# TYPE dsb_netex_xml_bytes gauge\ndsb_netex_xml_bytes %d\n", size)
	fmt.Fprintf(w, "# TYPE dsb_netex_snapshot_timestamp_seconds gauge\ndsb_netex_snapshot_timestamp_seconds %d\n", m.ImportedAt.Unix())
}

type storedSchedule struct {
	revision   string
	lines      int
	departures map[int64]int
}

type netexScheduleIndex struct {
	current  atomic.Pointer[storedSchedule]
	location *time.Location
}

// Read the XML once per revision, outside the Prometheus scrape path.
func (index *netexScheduleIndex) watch(ctx context.Context) {
	ticker := time.NewTicker(30 * time.Second)
	defer ticker.Stop()
	for ctx.Err() == nil {
		if err := index.refresh(); err != nil && !errors.Is(err, os.ErrNotExist) {
			log.Printf("NeTEx timetable counts unavailable: %v", err)
		}
		select {
		case <-ctx.Done():
		case <-ticker.C:
		}
	}
}

func (index *netexScheduleIndex) refresh() error {
	snapshot, err := readTimetable(filepath.Join(netexDir, "latest"))
	if err != nil {
		return err
	}
	if current := index.current.Load(); current != nil && current.revision == snapshot.Revision {
		return nil
	}
	directory := filepath.Join(netexDir, "versions", snapshot.Revision)
	lines := map[string]struct{}{}
	departures := map[int64]map[string]struct{}{}
	for name := range snapshot.Files {
		file, err := os.Open(filepath.Join(directory, name))
		if err != nil {
			return err
		}
		schedule, err := readSchedule(file)
		file.Close()
		if err != nil {
			return fmt.Errorf("%s: %w", name, err)
		}
		for id := range schedule.Lines {
			lines[id] = struct{}{}
		}
		if err := schedule.addDepartures(departures); err != nil {
			return fmt.Errorf("%s: %w", name, err)
		}
	}
	counts := map[int64]int{}
	for date, trips := range departures {
		counts[date] = len(trips)
	}
	index.current.Store(&storedSchedule{revision: snapshot.Revision, lines: len(lines), departures: counts})
	return nil
}
