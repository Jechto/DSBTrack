package main

import (
	"strings"
	"testing"
	"time"
)

func TestDelayIndex(t *testing.T) {
	zone, err := time.LoadLocation("Europe/Copenhagen")
	if err != nil {
		t.Fatal(err)
	}
	const xmlBody = `<Siri xmlns="http://www.siri.org.uk/siri"><ServiceDelivery>
	<EstimatedTimetableDelivery><EstimatedJourneyVersionFrame><EstimatedVehicleJourney>
	<RecordedAtTime>2026-12-12T15:10:23Z</RecordedAtTime><OperatorRef>DSB</OperatorRef>
	<TrainNumbers><TrainNumberRef>2348</TrainNumberRef></TrainNumbers>
	<EstimatedCalls><EstimatedCall><StopPointRef>8600223</StopPointRef>
	<AimedArrivalTime>2026-12-12T16:20:00+01:00</AimedArrivalTime>
	<ExpectedArrivalTime>2026-12-12T16:23:00+01:00</ExpectedArrivalTime>
	<AimedDepartureTime>2026-12-12T16:21:00+01:00</AimedDepartureTime>
	<ExpectedDepartureTime>2026-12-12T16:23:00+01:00</ExpectedDepartureTime>
	</EstimatedCall></EstimatedCalls></EstimatedVehicleJourney></EstimatedJourneyVersionFrame>
	</EstimatedTimetableDelivery></ServiceDelivery></Siri>`
	index := make(delayIndex)
	merge := func(body string) {
		t.Helper()
		if err := index.merge([]byte(body), zone); err != nil {
			t.Fatal(err)
		}
	}
	now := time.Date(2026, 12, 12, 15, 12, 0, 0, time.UTC)
	merge(xmlBody)
	got := index.snapshot(now)
	if len(got) != 2 || got["2348/8600223/2026-12-12T16:20/a"] != 3 || got["2348/8600223/2026-12-12T16:21/d"] != 2 {
		t.Fatalf("unexpected stop delays %v", got)
	}
	merge(strings.NewReplacer("15:10:23", "15:11:23", "ExpectedDepartureTime>2026-12-12T16:23", "ExpectedDepartureTime>2026-12-12T16:21").Replace(xmlBody))
	merge(xmlBody)
	if len(index.snapshot(now)) != 1 {
		t.Fatal("older report replaced an on-time correction")
	}
	if len(index.snapshot(now.Add(time.Hour))) != 0 {
		t.Fatal("stale forecast")
	}
	merge(strings.NewReplacer("EstimatedCall", "RecordedCall", "ExpectedArrivalTime", "ActualArrivalTime", "16:20:00+01:00", "23:20:00Z", "16:23:00+01:00", "23:23:00Z").Replace(xmlBody))
	if index.snapshot(now.Add(time.Hour))["2348/8600223/2026-12-13T00:20/a"] != 3 {
		t.Fatal("recorded arrival missed midnight in Copenhagen")
	}
}
