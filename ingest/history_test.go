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
	// No forecast can mature before the snapshot has a feed watermark.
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

func TestHistoryForecastRevisions(t *testing.T) {
	d := make(historyDays)
	const day = "2026-12-09"
	const base = `<Siri><ServiceDelivery><EstimatedTimetableDelivery><EstimatedJourneyVersionFrame>
<EstimatedVehicleJourney><RecordedAtTime>2026-12-09T10:REPORT:00Z</RecordedAtTime>
<OperatorRef>DSB</OperatorRef><TrainNumbers><TrainNumberRef>612</TrainNumberRef></TrainNumbers>
<FramedVehicleJourneyRef><DataFrameRef>2026-12-09</DataFrameRef></FramedVehicleJourneyRef>
<EstimatedCalls><EstimatedCall><StopPointRef>8600512</StopPointRef>
<AimedDepartureTime>2026-12-09T10:30:00Z</AimedDepartureTime>UPDATE
</EstimatedCall></EstimatedCalls></EstimatedVehicleJourney>
</EstimatedJourneyVersionFrame></EstimatedTimetableDelivery></ServiceDelivery></Siri>`
	update := func(report, field string, recorded bool) {
		t.Helper()
		xml := strings.NewReplacer("REPORT", report, "UPDATE", field).Replace(base)
		if recorded {
			xml = strings.ReplaceAll(xml, "EstimatedCall", "RecordedCall")
		}
		if _, err := d.merge([]byte(xml), time.UTC); err != nil {
			t.Fatal(err)
		}
	}
	due := time.Date(2026, 12, 9, 10, 35, 0, 0, time.UTC).Unix()
	check := func(last int64, want ...[4]int) {
		t.Helper()
		got := d.snapshot(day, 0, last).Days[day]["612"]
		if !slices.Equal(got, want) {
			t.Fatalf("got %v, want %v", got, want)
		}
	}
	const late = "<ExpectedDepartureTime>2026-12-09T10:35:00Z</ExpectedDepartureTime>"
	const onTime = "<ExpectedDepartureTime>2026-12-09T10:30:00Z</ExpectedDepartureTime>"
	update("10", late, false)
	update("11", "<DeparturePlatformName>2</DeparturePlatformName>", false)
	update("08", onTime, false)
	check(due - 1)
	check(due, [4]int{8600512, 630, 5, 5})
	update("12", onTime, false)
	check(due, [4]int{8600512, 630, 5, 0})
	update("13", "<Cancellation>true</Cancellation>", false)
	update("10", late, false)
	check(due, [4]int{8600512, 630, 2, 0})
	update("15", late, false)
	check(due, [4]int{8600512, 630, 5, 5})
	update("30", onTime, true)
	update("31", late, false)
	check(due, [4]int{8600512, 630, 1, 0})
	update("32", "<PredictionInaccurate>true</PredictionInaccurate>", false)
	check(due, [4]int{8600512, 630, 2, 0})
}
