package main

import (
	"context"
	"encoding/json"
	"encoding/xml"
	"log"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/twmb/franz-go/pkg/kgo"
)

// DSB can round a recorded call into the next minute. Compare full instants
// before reducing offsets to timetable minutes.
const recordedCallTolerance = 60 * time.Second

type historyKey struct{ stop, minute, departure int }

type observation struct {
	at, due int64
	offset  int
}

// Keep the latest revision per source so a late cancellation can invalidate
// an old recording without discarding a subsequent forecast correction.
type historyEvent struct {
	actual, recorded, forecast observation
	blockedAt                  int64
}

func (e historyEvent) value(last int64, kind int) (int, int, bool) {
	v := e.actual
	if v.at > e.blockedAt {
		return kind, v.offset, v.due <= v.at+recordedCallTolerance.Milliseconds()
	}
	v = e.recorded
	if v.at > e.blockedAt && v.due <= v.at+recordedCallTolerance.Milliseconds() {
		return kind, v.offset, true
	}
	// A recorded prediction beyond the tolerance is still a forecast.
	if e.forecast.at > v.at {
		v = e.forecast
	}
	if v.at <= e.blockedAt {
		return 3 - kind, 0, true
	}
	// Kinds 4 and 5 distinguish forecasts from recorded arrivals/departures.
	return kind + 4, v.offset, v.due <= last*1000
}

type historyTrip struct {
	cancelled bool
	events    map[historyKey]historyEvent
}
type historyDays map[string]map[string]*historyTrip
type historySnapshot struct {
	First    int64                          `json:"first"`
	Last     int64                          `json:"last"`
	Days     map[string]map[string][][4]int `json:"days"`
	Regional map[string]historySnapshot     `json:"regional,omitempty"`
	Patterns map[string]map[string][][3]int `json:"patterns,omitempty"`
	Preview  bool                           `json:"preview,omitempty"`
	MaxGap   int64                          `json:"maxGap,omitempty"`
}

func (days historyDays) merge(body []byte, zone *time.Location) (time.Time, error) {
	return days.mergeDataset("785", body, zone)
}

// GTFS service minutes can exceed 1440. Use civil fields so changes
// between summer and winter time do not shift the timetable.
func serviceMinute(local, day time.Time) int {
	return int(time.Date(local.Year(), local.Month(), local.Day(), local.Hour(), local.Minute(), 0, 0, time.UTC).Sub(day) / time.Minute)
}

func (days historyDays) mergeDataset(id string, body []byte, zone *time.Location) (time.Time, error) {
	var envelope struct {
		Response time.Time     `xml:"ServiceDelivery>ResponseTimestamp"`
		Trips    []siriJourney `xml:"ServiceDelivery>EstimatedTimetableDelivery>EstimatedJourneyVersionFrame>EstimatedVehicleJourney"`
	}
	if err := xml.Unmarshal(body, &envelope); err != nil {
		return time.Time{}, err
	}
	for _, trip := range envelope.Trips {
		number := railNumber(id, trip)
		if number == "" || trip.Reported.IsZero() || strings.HasPrefix(trip.Line, "Togbus") {
			continue
		}
		day, err := time.Parse(time.DateOnly, trip.ServiceDay)
		if err != nil {
			continue
		}
		trains := days[trip.ServiceDay]
		if trains == nil {
			trains = make(map[string]*historyTrip)
			days[trip.ServiceDay] = trains
		}
		train := trains[number]
		if train == nil {
			train = &historyTrip{events: make(map[historyKey]historyEvent)}
			trains[number] = train
		}
		if trip.Cancelled {
			train.cancelled = true
		}
		for i, c := range append(trip.Estimated, trip.Recorded...) {
			id, err := strconv.Atoi(c.Stop)
			if err != nil || id <= 0 {
				continue
			}
			save := func(kind int, aim, expected, actual time.Time) {
				if aim.IsZero() || (!c.Extra && !c.updatesTime(trip, expected, actual)) {
					return
				}
				minute := serviceMinute(aim.In(zone), day)
				key := historyKey{id, minute, kind}
				at := trip.Reported.UnixMilli()
				event := train.events[key]
				if c.Cancelled || c.Extra || c.Inaccurate || trip.Inaccurate {
					event.blockedAt = max(event.blockedAt, at)
					train.events[key] = event
					return
				}
				target := &event.forecast
				if !actual.IsZero() {
					expected = actual
					target = &event.actual
				} else if i >= len(trip.Estimated) {
					target = &event.recorded
				}
				if expected.IsZero() || at <= event.blockedAt || at < target.at {
					return
				}
				*target = observation{at: at, due: expected.UnixMilli(),
					offset: int(expected.Unix()/60 - aim.Unix()/60)}
				train.events[key] = event
			}
			save(0, c.Arrival, c.ExpectedIn, c.ActualIn)
			save(1, c.Departure, c.ExpectedOut, c.ActualOut)
		}
	}
	return envelope.Response, nil
}

func (days historyDays) snapshot(cutoff string, first, last int64) historySnapshot {
	out := historySnapshot{First: first, Last: last, Days: make(map[string]map[string][][4]int)}
	for date, trains := range days {
		if date < cutoff {
			delete(days, date)
			continue
		}
		rows := make(map[string][][4]int)
		for number, t := range trains {
			if t.cancelled {
				// An explicit empty list distinguishes cancellation from no reports.
				rows[number] = [][4]int{}
				continue
			}
			for k, v := range t.events {
				if kind, offset, ok := v.value(last, k.departure); ok {
					rows[number] = append(rows[number], [4]int{k.stop, k.minute, kind, offset})
				}
			}
		}
		out.Days[date] = rows
	}
	return out
}

// Backfill separately so historical replay cannot delay live map updates.
func runHistory(ctx context.Context) error {
	zone, err := time.LoadLocation("Europe/Copenhagen")
	if err != nil {
		return err
	}
	client, err := kgo.NewClient(kgo.SeedBrokers("kafka:9092"), kgo.ConsumeTopics("dsb.raw"),
		kgo.ConsumeResetOffset(kgo.NewOffset().AfterMilli(time.Now().Add(-33*24*time.Hour).UnixMilli())),
		kgo.FetchMaxBytes(8<<20), kgo.FetchMaxPartitionBytes(8<<20))
	if err != nil {
		return err
	}
	defer client.Close()
	feeds := make(historyFeeds)
	preview, err := readRegionalPreview(*regionalDir, zone)
	if err != nil {
		return err
	}
	var next time.Time
	var target int64
	dirty, ready := false, false
	for ctx.Err() == nil {
		poll, cancel := context.WithTimeout(ctx, 5*time.Second)
		batch := client.PollFetches(poll)
		cancel()
		if len(batch.Errors()) > 0 && poll.Err() != context.DeadlineExceeded {
			return batch.Errors()[0].Err
		}
		batch.EachPartition(func(p kgo.FetchTopicPartition) {
			if target == 0 {
				target = p.HighWatermark
			}
			for _, r := range p.Records {
				if r.Offset+1 >= target {
					ready = true
				}
				if err := feeds.add(recordDataset(r), r.Value, zone, r.Timestamp); err != nil {
					log.Printf("Skipped invalid history at offset %d", r.Offset)
					continue
				}
				dirty = true
			}
		})
		now := time.Now().In(zone)
		if !ready || !dirty || now.Before(next) {
			continue
		}
		// Keep the preceding service date for overnight trips.
		cutoff := now.AddDate(0, 0, -32).Format(time.DateOnly)
		body, err := json.Marshal(feeds.snapshot(cutoff, preview))
		if err != nil {
			return err
		}
		const path = "/output/public/history.json"
		if err = os.WriteFile(path+".tmp", body, 0644); err != nil {
			return err
		}
		if err = os.Rename(path+".tmp", path); err != nil {
			return err
		}
		dirty = false
		next = now.Add(time.Minute)
	}
	return ctx.Err()
}
