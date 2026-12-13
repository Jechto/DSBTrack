package main

import (
	"errors"
	"flag"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
)

var regionalDir = flag.String("regional-dir", "", "optional local preview directory of regional SIRI snapshots")

// Several bus operators populate TrainNumberRef too. Keep each receiver
// restricted to its own rail products before matching the passenger timetable.
func historyNumber(id string, trip siriJourney) string {
	number := strings.TrimLeft(trip.Number, "0")
	if number == "" {
		return ""
	}
	switch id {
	case "785":
		if trip.Operator == "DSB" {
			return number
		}
	case "789":
		if trip.Operator == "DSB Vores Tog" && (trip.Product == "030" || trip.Product == "031" || trip.Product == "RX") {
			return number
		}
	case "787":
		if trip.Operator == "NT" && trip.Product == "065" && (trip.LineRef == "75" || trip.LineRef == "76") {
			return trip.LineRef + ":" + number
		}
	case "800":
		if trip.Operator == "Skånetrafiken" && trip.Product == "080" {
			return number
		}
	case "801":
		if trip.Operator == "DSB S-tog" && trip.Product == "006" {
			return number
		}
	}
	return ""
}

// A busy subscription must not advance another operator's forecast clock.
type historyFeed struct {
	days        historyDays
	first, last int64
	maxGap      int64
}

type historyFeeds map[string]*historyFeed

func (feeds historyFeeds) add(id string, body []byte, zone *time.Location, fallback time.Time) error {
	if receiverConfig(id) == "" {
		return errors.New("unknown dataset")
	}
	f := feeds[id]
	if f == nil {
		f = &historyFeed{days: make(historyDays)}
	}
	at, err := f.days.mergeDataset(id, body, zone)
	if err != nil {
		return err
	}
	if at.IsZero() {
		at = fallback
	}
	if at.IsZero() {
		return errors.New("missing snapshot time")
	}
	if f.first == 0 || f.first > at.Unix() {
		f.first = at.Unix()
	}
	if f.last != 0 {
		f.maxGap = max(f.maxGap, at.Unix()-f.last)
	}
	f.last = max(f.last, at.Unix())
	feeds[id] = f
	return nil
}

func (feeds historyFeeds) snapshot(cutoff string, preview historyFeeds) historySnapshot {
	var out historySnapshot
	if f := feeds["785"]; f != nil {
		out = f.days.snapshot(cutoff, f.first, f.last)
	}
	out.Regional = make(map[string]historySnapshot)
	for _, id := range []string{"787", "789", "800", "801"} {
		f := feeds[id]
		if f == nil {
			f = preview[id]
		}
		if f != nil {
			s := f.days.snapshot(cutoff, f.first, f.last)
			s.Preview = feeds[id] == nil
			if s.Preview {
				s.MaxGap = f.maxGap
			}
			if id == "787" {
				// NT train numbers may differ from GTFS. Include scheduled
				// anchors even for forecasts that have not yet matured.
				s.Patterns = make(map[string]map[string][][3]int)
				for date, trains := range f.days {
					patterns := make(map[string][][3]int)
					for number, train := range trains {
						for k := range train.events {
							patterns[number] = append(patterns[number], [3]int{k.stop, k.minute, k.departure})
						}
					}
					s.Patterns[date] = patterns
				}
			}
			out.Regional[id] = s
		}
	}
	return out
}

// Opt-in local replay only. Never write third-party snapshots into dsb.raw
// or combine them with a direct subscription for the same dataset.
func readRegionalPreview(dir string, zone *time.Location) (historyFeeds, error) {
	if dir == "" {
		return nil, nil
	}
	feeds := make(historyFeeds)
	for _, id := range []string{"787", "789", "800"} {
		files, err := filepath.Glob(filepath.Join(dir, id+"-*.xml"))
		if err != nil {
			return nil, err
		}
		for _, path := range files {
			body, err := os.ReadFile(path)
			if err != nil {
				return nil, err
			}
			if err := feeds.add(id, body, zone, time.Time{}); err != nil {
				return nil, fmt.Errorf("%s: %w", path, err)
			}
		}
	}
	return feeds, nil
}
