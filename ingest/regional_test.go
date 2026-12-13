package main

import (
	"fmt"
	"slices"
	"testing"
	"time"
)

func TestRegionalConfig(t *testing.T) {
	base := config{Namespace: "bus", Topic: "dsb", Subscription: "sub", ClientID: "id", TenantID: "tenant", ClientSecret: "secret"}
	cfg, err := regionalConfig(base, config{Topic: "nt", Subscription: "sub"})
	if err != nil || cfg.Namespace != base.Namespace || cfg.ClientID != base.ClientID ||
		cfg.TenantID != base.TenantID || cfg.ClientSecret != base.ClientSecret || cfg.Topic != "nt" {
		t.Fatal("shared service account configuration failed")
	}
	for _, invalid := range []config{
		{Subscription: "sub"},
		{Topic: "DSB", Subscription: "SUB"},
		{Topic: "nt", Subscription: "sub", ClientID: "other"},
	} {
		if _, err := regionalConfig(base, invalid); err == nil {
			t.Fatal("unsafe subscription accepted")
		}
	}
}

func TestRegionalHistory(t *testing.T) {
	feeds := make(historyFeeds)
	add := func(id, operator, product, line, stamp, change string) {
		t.Helper()
		xml := fmt.Sprintf(`<Siri><ServiceDelivery><ResponseTimestamp>2026-12-10T%s:00Z</ResponseTimestamp>
<EstimatedTimetableDelivery><EstimatedJourneyVersionFrame><EstimatedVehicleJourney>
<RecordedAtTime>2026-12-10T10:00:00Z</RecordedAtTime>
<FramedVehicleJourneyRef><DataFrameRef>2026-12-10</DataFrameRef></FramedVehicleJourneyRef>
<LineRef>%s</LineRef><OperatorRef>%s</OperatorRef><ProductCategoryRef>%s</ProductCategoryRef>
<TrainNumbers><TrainNumberRef>005310</TrainNumberRef></TrainNumbers>
<EstimatedCalls><EstimatedCall><StopPointRef>000008600266</StopPointRef>
<AimedDepartureTime>2026-12-10T10:01:00Z</AimedDepartureTime>%s
</EstimatedCall></EstimatedCalls></EstimatedVehicleJourney></EstimatedJourneyVersionFrame>
</EstimatedTimetableDelivery></ServiceDelivery></Siri>`, stamp, line, operator, product, change)
		if err := feeds.add(id, []byte(xml), time.UTC, time.Time{}); err != nil {
			t.Fatal(err)
		}
	}
	const update = "<ExpectedDepartureTime>2026-12-10T10:06:00Z</ExpectedDepartureTime>"
	const cancel = "<Cancellation>true</Cancellation>"
	const day = "2026-12-10"
	add("789", "DSB Vores Tog", "030", "5310", "10:02", update)
	add("785", "DSB", "004", "5310", "10:10", cancel)
	add("787", "NT", "065", "75", "10:10", update)
	add("787", "NT", "065", "76", "10:10", cancel)
	add("787", "NT", "013", "75", "10:10", cancel)
	add("800", "Skånetrafiken", "080", "5310", "10:10", update)
	add("801", "DSB S-tog", "006", "B", "10:10", update)
	add("801", "DSB", "004", "B", "10:10", cancel)
	add("789", "NT", "065", "75", "10:02", cancel)
	s := feeds.snapshot(day, nil)
	if _, ok := s.Regional["789"].Days[day]["5310"]; ok {
		t.Fatal("another feed matured an outstanding forecast")
	}
	add("789", "DSB Vores Tog", "030", "5310", "10:06", update)
	s = feeds.snapshot(day, nil)
	want := [][4]int{{8600266, 601, 5, 5}}
	blocked := [][4]int{{8600266, 601, 2, 0}}
	nt := s.Regional["787"]
	if !slices.Equal(s.Regional["789"].Days[day]["5310"], want) ||
		!slices.Equal(s.Regional["800"].Days[day]["5310"], want) ||
		!slices.Equal(s.Regional["801"].Days[day]["5310"], want) ||
		!slices.Equal(nt.Days[day]["75:5310"], want) ||
		!slices.Equal(nt.Days[day]["76:5310"], blocked) ||
		!slices.Equal(s.Days[day]["5310"], blocked) ||
		!slices.Equal(nt.Patterns[day]["75:5310"], [][3]int{{8600266, 601, 1}}) {
		t.Fatal("operator, bus, stop ID, or line isolation failed")
	}
	preview := historyFeeds{"789": feeds["789"]}
	if feeds.snapshot(day, preview).Regional["789"].Preview ||
		!(historyFeeds{}).snapshot(day, preview).Regional["789"].Preview {
		t.Fatal("direct subscription must take precedence over preview")
	}
}
