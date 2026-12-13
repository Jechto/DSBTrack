package main

import (
	"slices"
	"strings"
	"testing"
	"time"
)

func TestHistoryRecordedCalls(t *testing.T) {
	zone, err := time.LoadLocation("Europe/Copenhagen")
	if err != nil {
		t.Fatal(err)
	}
	const body = `<Siri><ServiceDelivery><ResponseTimestamp>2026-12-10T00:02:30+01:00</ResponseTimestamp>
 <EstimatedTimetableDelivery><EstimatedJourneyVersionFrame><EstimatedVehicleJourney>
 <RecordedAtTime>2026-12-10T00:02:00+01:00</RecordedAtTime>
 <OperatorRef>DSB</OperatorRef><TrainNumbers><TrainNumberRef>00858</TrainNumberRef></TrainNumbers>
 <FramedVehicleJourneyRef><DataFrameRef>2026-12-09</DataFrameRef></FramedVehicleJourneyRef>
 <RecordedCalls><RecordedCall><StopPointRef>8600012</StopPointRef>
 <AimedArrivalTime>2026-12-10T00:01:00+01:00</AimedArrivalTime>
 <ExpectedArrivalTime>2026-12-10T00:00:00+01:00</ExpectedArrivalTime>
 <AimedDepartureTime>2026-12-10T00:02:00+01:00</AimedDepartureTime>
 <ExpectedDepartureTime>2026-12-10T00:05:00+01:00</ExpectedDepartureTime>
 </RecordedCall></RecordedCalls></EstimatedVehicleJourney></EstimatedJourneyVersionFrame>
 </EstimatedTimetableDelivery></ServiceDelivery></Siri>`
	d := make(historyDays)
	check := func(s string, want ...[4]int) {
		t.Helper()
		at, err := d.merge([]byte(s), zone)
		if err != nil || at.Second() != 30 {
			t.Fatal(at, err)
		}
		rows := d.snapshot("2026-12-09", 0, 0).Days["2026-12-09"]["858"]
		if len(rows) != len(want) {
			t.Fatalf("unexpected observations %v", rows)
		}
		for _, row := range want {
			if !slices.Contains(rows, row) {
				t.Fatalf("missing %v in %v", row, rows)
			}
		}
	}
	arrival := [4]int{8600012, 1441, 0, -1}
	blockedDeparture := [4]int{8600012, 1442, 2, 0}
	blockedArrival := [4]int{8600012, 1441, 3, 0}
	check(strings.ReplaceAll(body, "RecordedCall", "EstimatedCall"))
	check(body, arrival)
	check(body, arrival)
	departure := [4]int{8600012, 1442, 1, 1}
	// A recorded departure exactly 60 seconds ahead qualifies, even across
	// midnight on the service day. One extra millisecond must fail.
	boundary := strings.Replace(body, "00:05:00+", "00:03:00+", 1)
	check(boundary, arrival, departure)
	check(strings.Replace(boundary, "00:03:00+", "00:03:00.001+", 1), arrival)
	check(strings.Replace(boundary, "00:02:00+", "00:02:58+", 1), arrival, departure)
	newer := strings.Replace(body, "<RecordedAtTime>2026-12-10T00:02", "<RecordedAtTime>2026-12-10T00:03", 1)
	partial := strings.Replace(newer, "<ExpectedArrivalTime>2026-12-10T00:00:00+01:00</ExpectedArrivalTime>", "<ArrivalPlatformName>2</ArrivalPlatformName>", 1)
	check(partial, arrival)
	check(strings.Replace(partial, "<RecordedCall>", "<RecordedCall><Cancellation>true</Cancellation>", 1), blockedDeparture, blockedArrival)
	check(body, blockedDeparture, blockedArrival)
	check(strings.Replace(newer, "<RecordedCalls>", "<Cancellation>true</Cancellation><RecordedCalls>", 1))
	if d.snapshot("2026-12-09", 0, 0).Days["2026-12-09"]["858"] == nil {
		t.Fatal("cancelled train must have an explicit empty event list")
	}
	if len(d.snapshot("2026-12-10", 0, 0).Days) != 0 || len(d) != 0 {
		t.Fatal("expired day retained")
	}
}
