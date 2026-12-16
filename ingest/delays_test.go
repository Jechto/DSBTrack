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
		if _, err := index.merge("785", []byte(body), zone); err != nil {
			t.Fatal(err)
		}
	}
	now := time.Date(2026, 12, 12, 15, 12, 0, 0, time.UTC)
	merge(xmlBody)
	const depKey = "2348/8600223/2026-12-12T16:21/d"
	platformOnly := strings.NewReplacer("15:10:23", "15:10:24", "<ExpectedDepartureTime>2026-12-12T16:23:00+01:00</ExpectedDepartureTime>", "<DeparturePlatformName>5</DeparturePlatformName>").Replace(xmlBody)
	merge(platformOnly)
	merge(strings.NewReplacer("15:10:24", "15:10:25", ">5<", ">7a<").Replace(platformOnly))
	merge(platformOnly)
	merge(strings.ReplaceAll(xmlBody, "15:10:23", "15:10:26"))
	if live := index.snapshot(now); live.Platforms[depKey] != "7a" || live.Delays[depKey] != 2 {
		t.Fatal("platform and delay updates should merge independently")
	}
	merge(strings.NewReplacer("15:10:24", "15:10:27", "</EstimatedCall>", "<Cancellation>true</Cancellation></EstimatedCall>").Replace(platformOnly))
	merge(platformOnly)
	if len(index.snapshot(now).Platforms) != 0 {
		t.Fatal("cancelled platform restored by older report")
	}
	index = make(delayIndex)
	merge(xmlBody)
	actuals := make(delayIndex)
	recorded := strings.ReplaceAll(xmlBody, "ExpectedDepartureTime>2026-12-12T16:23", "ActualDepartureTime>2026-12-12T16:21")
	recorded = strings.ReplaceAll(recorded, "</ExpectedDepartureTime>", "</ActualDepartureTime>")
	for _, body := range []string{recorded, strings.ReplaceAll(xmlBody, "15:10:23", "15:11:23")} {
		if _, err := actuals.merge("785", []byte(body), zone); err != nil {
			t.Fatal(err)
		}
	}
	observed := actuals.snapshot(now).Actual
	if v, ok := observed["2348/8600223/2026-12-12T16:21/d"]; !ok || v != 0 || len(observed) != 1 {
		t.Fatalf("expected only the recorded on-time departure, got %v", observed)
	}
	if len(actuals.snapshot(now.Add(7*time.Hour)).Actual) != 0 {
		t.Fatal("expired observation")
	}
	regional := make(delayIndex)
	for _, src := range []struct{ id, op, product, line string }{
		{"785", "DSB", "004", "RE"},
		{"787", "NT", "065", "75"},
		{"789", "DSB Vores Tog", "030", "030"},
		{"800", "Skånetrafiken", "080", "802"},
		{"801", "DSB S-tog", "006", "A"},
		{"787", "NT", "013", "75"},
	} {
		body := strings.Replace(xmlBody, "<OperatorRef>DSB</OperatorRef>",
			"<OperatorRef>"+src.op+"</OperatorRef><ProductCategoryRef>"+src.product+"</ProductCategoryRef>"+
				"<LineRef>"+src.line+"</LineRef><FramedVehicleJourneyRef><DataFrameRef>2026-12-12</DataFrameRef></FramedVehicleJourneyRef>", 1)
		changed, err := regional.merge(src.id, []byte(body), zone)
		if err != nil || (changed > 0) != (src.product != "013") {
			t.Fatalf("unexpected activity for %v: %d %v", src, changed, err)
		}
	}
	if _, err := regional.merge("785", []byte(strings.ReplaceAll(xmlBody, "16:23", "16:20")), zone); err != nil {
		t.Fatal(err)
	}
	live := regional.snapshot(now)
	for _, id := range []string{"789", "800", "801"} {
		if live.Delays[id+":2348/8600223/2026-12-12T16:20/a"] != 3 {
			t.Fatalf("DSB correction affected %s", id)
		}
	}
	if len(live.Delays) != 6 || len(live.NT["2026-12-12"]["75:2348"]) != 2 {
		t.Fatalf("unexpected source breakdown %+v", live)
	}
	if expired := regional.snapshot(now.Add(time.Hour)); len(expired.Delays)+len(expired.NT) != 0 {
		t.Fatal("regional forecasts did not expire")
	}
	got := index.snapshot(now).Delays
	if len(got) != 2 || got["2348/8600223/2026-12-12T16:20/a"] != 3 || got["2348/8600223/2026-12-12T16:21/d"] != 2 {
		t.Fatalf("unexpected stop delays %v", got)
	}
	merge(strings.NewReplacer("15:10:23", "15:11:23", "ExpectedDepartureTime>2026-12-12T16:23", "ExpectedDepartureTime>2026-12-12T16:21").Replace(xmlBody))
	merge(xmlBody)
	if len(index.snapshot(now).Delays) != 1 {
		t.Fatal("older report replaced an on-time correction")
	}
	if len(index.snapshot(now.Add(time.Hour)).Delays) != 0 {
		t.Fatal("stale forecast")
	}
	merge(strings.NewReplacer("EstimatedCall", "RecordedCall", "ExpectedArrivalTime", "ActualArrivalTime", "16:20:00+01:00", "23:20:00Z", "16:23:00+01:00", "23:23:00Z").Replace(xmlBody))
	if index.snapshot(now.Add(time.Hour)).Delays["2348/8600223/2026-12-13T00:20/a"] != 3 {
		t.Fatal("recorded arrival missed midnight in Copenhagen")
	}
}

func TestLastDelayFilter(t *testing.T) {
	index := make(delayIndex)
	check := func(second int, expected string, changed bool) {
		t.Helper()
		stamp := time.Date(2026, 12, 12, 15, 10, second, 0, time.UTC)
		body := "<Siri><ServiceDelivery><EstimatedTimetableDelivery><EstimatedJourneyVersionFrame>" +
			"<EstimatedVehicleJourney><RecordedAtTime>" + stamp.Format(time.RFC3339) + "</RecordedAtTime>" +
			"<TrainNumbers><TrainNumberRef>63</TrainNumberRef></TrainNumbers><OperatorRef>DSB</OperatorRef>" +
			"<EstimatedCalls><EstimatedCall><StopPointRef>42</StopPointRef>" +
			"<AimedArrivalTime>2026-12-12T16:00:00Z</AimedArrivalTime>" + expected +
			"</EstimatedCall></EstimatedCalls></EstimatedVehicleJourney>" +
			"</EstimatedJourneyVersionFrame></EstimatedTimetableDelivery></ServiceDelivery></Siri>"
		got, err := index.merge("785", []byte(body), time.UTC)
		var want int64
		if changed {
			want = stamp.UnixMilli()
		}
		if err != nil || got != want {
			t.Fatalf("got %d, want %d, error %v", got, want, err)
		}
	}
	const onTime = "<ExpectedArrivalTime>2026-12-12T16:00:00Z</ExpectedArrivalTime>"
	const late = "<ExpectedArrivalTime>2026-12-12T16:04:00Z</ExpectedArrivalTime>"
	check(1, onTime, false)
	check(2, late, true)
	check(3, late, false)
	check(4, "<ExpectedArrivalTime>2026-12-12T16:04:30Z</ExpectedArrivalTime>", false)
	check(5, "<ExpectedArrivalTime>2026-12-12T16:02:00Z</ExpectedArrivalTime>", false)
	check(4, late, false)
	check(6, onTime, false)
	check(7, late, true)
	check(8, "<Cancellation>true</Cancellation>", false)
	check(9, late, true)
	check(10, "<ExpectedArrivalTime>2026-12-12T16:05:00Z</ExpectedArrivalTime>", true)
	check(11, "", false)
	key := "63/42/2026-12-12T16:00/a"
	if got := index[key]; got.minutes != 5 || got.reported.Second() != 10 || got.expiry.Second() != 10 {
		t.Fatalf("omission changed previous time or expiry: %+v", got)
	}
	check(12, "<ExpectedArrivalTime>2026-12-12T16:05:00Z</ExpectedArrivalTime>", false)
	check(13, onTime, false)
	if index[key].minutes != 0 {
		t.Fatal("explicit on-time correction ignored")
	}
}
