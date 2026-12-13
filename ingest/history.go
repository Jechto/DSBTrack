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

// One current observation per scheduled event, including zero and early
// offsets. Keep invalid revisions as tombstones against out-of-order replay.
type historyKey struct{ stop, minute, departure int }
type observation struct {
	at      int64
	offset  int
	usable  bool
	flagged bool
}
type historyTrip struct {
	cancelled bool
	events    map[historyKey]observation
}
type historyDays map[string]map[string]*historyTrip
type historySnapshot struct {
	First int64                          `json:"first"`
	Last  int64                          `json:"last"`
	Days  map[string]map[string][][4]int `json:"days"`
}

func (days historyDays) merge(body []byte, zone *time.Location) (time.Time, error) {
	var envelope struct {
		Response time.Time     `xml:"ServiceDelivery>ResponseTimestamp"`
		Trips    []siriJourney `xml:"ServiceDelivery>EstimatedTimetableDelivery>EstimatedJourneyVersionFrame>EstimatedVehicleJourney"`
	}
	if err := xml.Unmarshal(body, &envelope); err != nil {
		return time.Time{}, err
	}
	for _, trip := range envelope.Trips {
		number := strings.TrimLeft(trip.Number, "0")
		if trip.Operator != "DSB" || number == "" || trip.Reported.IsZero() || strings.HasPrefix(trip.Line, "Togbus") || (len(trip.Recorded) == 0 && !trip.Cancelled) {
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
			train = &historyTrip{events: make(map[historyKey]observation)}
			trains[number] = train
		}
		if trip.Cancelled {
			train.cancelled = true
		}
		for _, c := range trip.Recorded {
			id, err := strconv.Atoi(c.Stop)
			if err != nil || id <= 0 {
				continue
			}
			save := func(kind int, aim, expected, actual time.Time) {
				if aim.IsZero() || (!c.Extra && !c.updatesTime(trip, expected, actual)) {
					return
				}
				local := aim.In(zone)
				// GTFS minutes can exceed 1440. Convert civil fields before subtracting
				// service midnight so a clock change doesn't move the timetable.
				minute := int(time.Date(local.Year(), local.Month(), local.Day(), local.Hour(), local.Minute(), 0, 0, time.UTC).Sub(day) / time.Minute)
				key := historyKey{id, minute, kind}
				at := trip.Reported.UnixMilli()
				if train.events[key].at > at {
					return
				}
				if !actual.IsZero() {
					expected = actual
				}
				flagged := c.Cancelled || c.Extra || c.Inaccurate || trip.Inaccurate
				valid := !expected.IsZero() && !expected.After(trip.Reported.Add(recordedCallTolerance)) && !flagged
				train.events[key] = observation{at, int(expected.Unix()/60 - aim.Unix()/60), valid, flagged}
			}
			save(0, c.Arrival, c.ExpectedIn, c.ActualIn)
			save(1, c.Departure, c.ExpectedOut, c.ActualOut)
		}
	}
	return envelope.Response, nil
}

func (days historyDays) snapshot(cutoff string, first, last int64) historySnapshot {
	out := historySnapshot{first, last, make(map[string]map[string][][4]int)}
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
				if v.usable {
					rows[number] = append(rows[number], [4]int{k.stop, k.minute, k.departure, v.offset})
				} else if v.flagged {
					// Kinds 2 and 3 block fallback for a rejected departure or arrival.
					rows[number] = append(rows[number], [4]int{k.stop, k.minute, 3 - k.departure, 0})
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
	days := make(historyDays)
	var first, last int64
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
				at, err := days.merge(r.Value, zone)
				if err != nil {
					log.Printf("Skipped invalid history at offset %d", r.Offset)
					continue
				}
				if at.IsZero() {
					at = r.Timestamp
				}
				if first == 0 || first > at.Unix() {
					first = at.Unix()
				}
				last = max(last, at.Unix())
				dirty = true
			}
		})
		now := time.Now().In(zone)
		if !ready || !dirty || now.Before(next) {
			continue
		}
		// Keep the preceding service date for overnight trips.
		cutoff := now.AddDate(0, 0, -32).Format(time.DateOnly)
		body, err := json.Marshal(days.snapshot(cutoff, first, last))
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
