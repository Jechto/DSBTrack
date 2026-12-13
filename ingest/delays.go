package main

import (
	"context"
	"encoding/json"
	"encoding/xml"
	"log"
	"os"
	"strings"
	"time"
	_ "time/tzdata"

	"github.com/twmb/franz-go/pkg/kgo"
)

type siriCall struct {
	Stop        string    `xml:"StopPointRef"`
	Arrival     time.Time `xml:"AimedArrivalTime"`
	Departure   time.Time `xml:"AimedDepartureTime"`
	ExpectedIn  time.Time `xml:"ExpectedArrivalTime"`
	ExpectedOut time.Time `xml:"ExpectedDepartureTime"`
	ActualIn    time.Time `xml:"ActualArrivalTime"`
	ActualOut   time.Time `xml:"ActualDepartureTime"`
	Cancelled   bool      `xml:"Cancellation"`
	Extra       bool      `xml:"ExtraCall"`
	Inaccurate  bool      `xml:"PredictionInaccurate"`
}

type siriJourney struct {
	ServiceDay string     `xml:"FramedVehicleJourneyRef>DataFrameRef"`
	Line       string     `xml:"PublishedLineName"`
	LineRef    string     `xml:"LineRef"`
	Reported   time.Time  `xml:"RecordedAtTime"`
	Number     string     `xml:"TrainNumbers>TrainNumberRef"`
	Operator   string     `xml:"OperatorRef"`
	Product    string     `xml:"ProductCategoryRef"`
	Cancelled  bool       `xml:"Cancellation"`
	Inaccurate bool       `xml:"PredictionInaccurate"`
	Estimated  []siriCall `xml:"EstimatedCalls>EstimatedCall"`
	Recorded   []siriCall `xml:"RecordedCalls>RecordedCall"`
}

// A partial update may only change a platform or the other event. Leave
// the original timestamp and expiry alone unless the feed invalidates it.
func (c siriCall) updatesTime(trip siriJourney, expected, actual time.Time) bool {
	return !expected.IsZero() || !actual.IsZero() || c.Cancelled || trip.Cancelled || c.Inaccurate || trip.Inaccurate
}

type delayReport struct {
	reported time.Time
	expiry   time.Time
	minutes  int64
}

type delayIndex map[string]delayReport

// Deliveries are partial. Merge each event independently, including on-time
// corrections, and ignore older deliveries when Kafka replays a duplicate.
func (index delayIndex) merge(body []byte, zone *time.Location) (int64, error) {
	var latest int64
	var envelope struct {
		Trips []siriJourney `xml:"ServiceDelivery>EstimatedTimetableDelivery>EstimatedJourneyVersionFrame>EstimatedVehicleJourney"`
	}
	if err := xml.Unmarshal(body, &envelope); err != nil {
		return 0, err
	}
	for _, trip := range envelope.Trips {
		number := strings.TrimLeft(trip.Number, "0")
		if trip.Operator != "DSB" || number == "" || trip.Reported.IsZero() {
			continue
		}
		for i, call := range append(trip.Estimated, trip.Recorded...) {
			if call.Stop == "" {
				continue
			}
			save := func(kind string, aimed, expected, actual time.Time) {
				if aimed.IsZero() || !call.updatesTime(trip, expected, actual) {
					return
				}
				key := number + "/" + strings.TrimLeft(call.Stop, "0") + "/" + aimed.In(zone).Format("2006-01-02T15:04") + "/" + kind
				previous := index[key]
				if previous.reported.After(trip.Reported) {
					return
				}
				expiry := trip.Reported.Add(20 * time.Minute)
				if i >= len(trip.Estimated) || !actual.IsZero() {
					expiry = trip.Reported.Add(6 * time.Hour)
				}
				if !actual.IsZero() {
					expected = actual
				}
				var minutes int64
				if !trip.Cancelled && !call.Cancelled && !expected.IsZero() &&
					(!actual.IsZero() || (!trip.Inaccurate && !call.Inaccurate)) {
					minutes = expected.Unix()/60 - aimed.Unix()/60
					// Compare the minute offsets shown on the map. Missing or
					// cancelled calls, expiry and repeated reports are not revisions.
					if minutes > max(previous.minutes, 0) {
						latest = max(latest, trip.Reported.UnixMilli())
					}
				}
				index[key] = delayReport{trip.Reported, expiry, minutes}
			}
			save("a", call.Arrival, call.ExpectedIn, call.ActualIn)
			save("d", call.Departure, call.ExpectedOut, call.ActualOut)
		}
	}
	return latest, nil
}

func (index delayIndex) snapshot(now time.Time) map[string]int64 {
	out := make(map[string]int64)
	for key, report := range index {
		if !now.Before(report.expiry) {
			delete(index, key)
		} else if report.minutes > 0 {
			out[key] = report.minutes
		}
	}
	return out
}

// A standalone reader with no consumer group or Azure credentials. Only the
// derived snapshot is mounted into nginx, never Kafka or the source records.
func runDelays(ctx context.Context) error {
	zone, err := time.LoadLocation("Europe/Copenhagen")
	if err != nil {
		return err
	}
	client, err := kgo.NewClient(kgo.SeedBrokers("kafka:9092"),
		kgo.ConsumeTopics("dsb.raw"),
		kgo.ConsumeResetOffset(kgo.NewOffset().AfterMilli(time.Now().Add(-6*time.Hour).UnixMilli())),
		kgo.FetchMaxBytes(8<<20), kgo.FetchMaxPartitionBytes(8<<20))
	if err != nil {
		return err
	}
	defer client.Close()
	index := make(delayIndex)
	var changes delayActivity
	changes.listen()
	var next time.Time
	for ctx.Err() == nil {
		poll, cancel := context.WithTimeout(ctx, 5*time.Second)
		batch := client.PollFetches(poll)
		cancel()
		if len(batch.Errors()) > 0 && poll.Err() != context.DeadlineExceeded {
			return batch.Errors()[0].Err
		}
		batch.EachRecord(func(r *kgo.Record) {
			if recordDataset(r) != "785" {
				return
			}
			if changed, err := index.merge(r.Value, zone); err != nil {
				log.Printf("Skipped invalid SIRI at offset %d", r.Offset)
			} else if changed > changes.latest.Load() {
				changes.latest.Store(changed)
			}
		})
		now := time.Now()
		if now.Before(next) {
			continue
		}
		body, err := json.Marshal(struct {
			Updated int64            `json:"updated"`
			Delays  map[string]int64 `json:"delays"`
		}{now.Unix(), index.snapshot(now)})
		if err != nil {
			return err
		}
		const path = "/output/public/delays.json"
		if err := os.WriteFile(path+".tmp", body, 0644); err != nil {
			return err
		}
		if err := os.Rename(path+".tmp", path); err != nil {
			return err
		}
		next = now.Add(10 * time.Second)
	}
	return ctx.Err()
}
