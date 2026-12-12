package main

import (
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
	check := func(s string, n int) {
		t.Helper()
		at, err := d.merge([]byte(s), zone)
		if err != nil || at.Second() != 30 {
			t.Fatal(at, err)
		}
		rows := d.snapshot("2026-12-09", 0, 0).Days["2026-12-09"]["858"]
		if len(rows) != n || n == 1 && rows[0] != [4]int{8600012, 1441, 0, -1} {
			t.Fatalf("unexpected observations %v", rows)
		}
	}
	check(strings.ReplaceAll(body, "RecordedCall", "EstimatedCall"), 0)
	check(body, 1)
	check(body, 1)
	newer := strings.Replace(body, "<RecordedAtTime>2026-12-10T00:02", "<RecordedAtTime>2026-12-10T00:03", 1)
	partial := strings.Replace(newer, "<ExpectedArrivalTime>2026-12-10T00:00:00+01:00</ExpectedArrivalTime>", "<ArrivalPlatformName>2</ArrivalPlatformName>", 1)
	check(partial, 1)
	check(strings.Replace(partial, "<RecordedCall>", "<RecordedCall><Cancellation>true</Cancellation>", 1), 0)
	check(body, 0)
	if len(d.snapshot("2026-12-10", 0, 0).Days) != 0 || len(d) != 0 {
		t.Fatal("expired day retained")
	}
}
