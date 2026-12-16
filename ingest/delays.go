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
	_ "time/tzdata"

	"github.com/twmb/franz-go/pkg/kgo"
)

type siriCall struct {
	Stop        string    `xml:"StopPointRef"`
	Arrival     time.Time `xml:"AimedArrivalTime"`
	Departure   time.Time `xml:"AimedDepartureTime"`
	Platform    *string   `xml:"DeparturePlatformName"`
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
	actual   bool
	nt       *ntCall
	platform string
}

// NT renumbers trains. The browser needs the whole call pattern, including
// on-time stops, to identify a unique GTFS path and rebase the delay.
type ntCall struct {
	day, train              string
	stop, minute, departure int
}

type liveSnapshot struct {
	Updated   int64                          `json:"updated"`
	Delays    map[string]int64               `json:"delays"`
	Actual    map[string]int64               `json:"actual"`
	NT        map[string]map[string][][4]int `json:"nt,omitempty"`
	Platforms map[string]string              `json:"platforms,omitempty"`
}

type delayIndex map[string]delayReport

// Deliveries are partial. Merge each event independently, including on-time
// corrections, and ignore older deliveries when Kafka replays a duplicate.
func (index delayIndex) merge(dataset string, body []byte, zone *time.Location) (int64, error) {
	var latest int64
	var envelope struct {
		Trips []siriJourney `xml:"ServiceDelivery>EstimatedTimetableDelivery>EstimatedJourneyVersionFrame>EstimatedVehicleJourney"`
	}
	if err := xml.Unmarshal(body, &envelope); err != nil {
		return 0, err
	}
	for _, trip := range envelope.Trips {
		number := railNumber(dataset, trip)
		if number == "" || trip.Reported.IsZero() || strings.HasPrefix(trip.Line, "Togbus") {
			continue
		}
		prefix := number
		var day time.Time
		if dataset == "787" {
			var err error
			day, err = time.Parse(time.DateOnly, trip.ServiceDay)
			if err != nil {
				continue
			}
			prefix = dataset + ":" + trip.ServiceDay + ":" + number
		} else if dataset != "785" {
			prefix = dataset + ":" + number
		}
		for i, call := range append(trip.Estimated, trip.Recorded...) {
			stop, err := strconv.Atoi(call.Stop)
			if err != nil || stop <= 0 {
				continue
			}
			save := func(kind string, aimed, expected, actual time.Time) {
				updateTime := call.updatesTime(trip, expected, actual)
				clear := trip.Cancelled || call.Cancelled || call.Extra
				updatePlatform := kind == "d" && (call.Platform != nil || clear)
				if aimed.IsZero() || (!updateTime && !updatePlatform) {
					return
				}
				key := prefix + "/" + strconv.Itoa(stop) + "/" + aimed.In(zone).Format("2006-01-02T15:04") + "/" + kind
				// Platform-only messages and timing corrections arrive independently.
				if updatePlatform && !index[key+"/platform"].reported.After(trip.Reported) {
					p := delayReport{reported: trip.Reported, expiry: trip.Reported.Add(6 * time.Hour)}
					if !clear {
						p.platform = strings.TrimSpace(*call.Platform)
					}
					index[key+"/platform"] = p
				}
				if !updateTime {
					return
				}
				previous := index[key]
				if previous.reported.After(trip.Reported) {
					return
				}
				if previous.actual && actual.IsZero() && !trip.Cancelled && !call.Cancelled {
					return
				}
				expiry := trip.Reported.Add(20 * time.Minute)
				if i >= len(trip.Estimated) || !actual.IsZero() {
					expiry = trip.Reported.Add(6 * time.Hour)
				}
				if !actual.IsZero() {
					expected = actual
				}
				report := delayReport{reported: trip.Reported, expiry: expiry}
				if !trip.Cancelled && !call.Cancelled && !call.Extra && !expected.IsZero() &&
					(!actual.IsZero() || (!trip.Inaccurate && !call.Inaccurate)) {
					report.minutes = expected.Unix()/60 - aimed.Unix()/60
					report.actual = !actual.IsZero()
					if dataset == "787" {
						report.nt = &ntCall{day: trip.ServiceDay, train: number, stop: stop, minute: serviceMinute(aimed.In(zone), day)}
						if kind == "d" {
							report.nt.departure = 1
						}
					}
					// Compare the minute offsets shown on the map. Missing or
					// cancelled calls, expiry and repeated reports are not revisions.
					if report.minutes > max(previous.minutes, 0) {
						latest = max(latest, trip.Reported.UnixMilli())
					}
				}
				index[key] = report
			}
			save("a", call.Arrival, call.ExpectedIn, call.ActualIn)
			save("d", call.Departure, call.ExpectedOut, call.ActualOut)
		}
	}
	return latest, nil
}

func (index delayIndex) snapshot(now time.Time) liveSnapshot {
	out := liveSnapshot{Updated: now.Unix(), Delays: make(map[string]int64), Actual: make(map[string]int64), NT: make(map[string]map[string][][4]int)}
	for key, report := range index {
		if !now.Before(report.expiry) {
			delete(index, key)
			continue
		}
		if report.platform != "" {
			if out.Platforms == nil {
				out.Platforms = make(map[string]string)
			}
			out.Platforms[strings.TrimSuffix(key, "/platform")] = report.platform
			continue
		}
		if report.actual {
			out.Actual[key] = report.minutes
		}
		if call := report.nt; call != nil {
			if out.NT[call.day] == nil {
				out.NT[call.day] = make(map[string][][4]int)
			}
			trains := out.NT[call.day]
			trains[call.train] = append(trains[call.train], [4]int{call.stop, call.minute, call.departure, int(report.minutes)})
		} else if report.minutes > 0 {
			out.Delays[key] = report.minutes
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
			if changed, err := index.merge(recordDataset(r), r.Value, zone); err != nil {
				log.Printf("Skipped invalid SIRI at offset %d", r.Offset)
			} else if changed > changes.latest.Load() {
				changes.latest.Store(changed)
			}
		})
		now := time.Now()
		if now.Before(next) {
			continue
		}
		body, err := json.Marshal(index.snapshot(now))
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
