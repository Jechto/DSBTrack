package main

import (
	"strings"
	"testing"
)

func TestReadLineIDsAcrossFiles(t *testing.T) {
	lines := map[string]struct{}{}
	for _, doc := range []string{
		`<PublicationDelivery><Line id="regional-1"><PublicCode>RE</PublicCode></Line><Line id="regional-2"><PublicCode>RE</PublicCode></Line></PublicationDelivery>`,
		`<PublicationDelivery xmlns:n="http://www.netex.org.uk/netex"><n:Line id="regional-1"/><LineRef ref="other"/></PublicationDelivery>`,
	} {
		schedule, err := readSchedule(strings.NewReader(doc))
		if err != nil {
			t.Fatal(err)
		}
		for id := range schedule.Lines {
			lines[id] = struct{}{}
		}
	}
	if len(lines) != 2 {
		t.Fatalf("expected 2 unique Line IDs, got %v", lines)
	}
}

func TestScheduledDeparturesPerDay(t *testing.T) {
	const base = `
 <PublicationDelivery>
   <UicOperatingPeriod id="regular"><FromDate>2026-03-28T00:00:00</FromDate><ToDate>2026-03-30T00:00:00</ToDate><ValidDayBits>111</ValidDayBits></UicOperatingPeriod>
   <UicOperatingPeriod id="holiday"><FromDate>2026-03-29T00:00:00</FromDate><ToDate>2026-03-29T00:00:00</ToDate><ValidDayBits>1</ValidDayBits></UicOperatingPeriod>
   <DayTypeAssignment order="2"><OperatingPeriodRef ref="holiday"/><DayTypeRef ref="daily"/><isAvailable>false</isAvailable></DayTypeAssignment>
   <DayTypeAssignment order="1"><OperatingPeriodRef ref="regular"/><DayTypeRef ref="daily"/><isAvailable>true</isAvailable></DayTypeAssignment>
   <ServiceJourney id="train-1"><DepartureTime>09:00:00</DepartureTime><dayTypes><DayTypeRef ref="daily"/><DayTypeRef ref="daily"/></dayTypes></ServiceJourney>
   <ServiceJourney id="train-2"><DepartureTime>09:30:00</DepartureTime><dayTypes><DayTypeRef ref="daily"/></dayTypes></ServiceJourney>
   <ServiceJourney id="train-3"><DepartureTime>10:00:00</DepartureTime><dayTypes><DayTypeRef ref="daily"/></dayTypes></ServiceJourney>
   <ServiceJourney id="night"><DepartureTime>00:10:00</DepartureTime><DepartureDayOffset>1</DepartureDayOffset><dayTypes><DayTypeRef ref="daily"/></dayTypes></ServiceJourney>
 </PublicationDelivery>`
	schedule, err := readSchedule(strings.NewReader(base))
	if err != nil {
		t.Fatal(err)
	}
	departures := map[int64]map[string]struct{}{}
	for i := 0; i < 2; i++ {
		if err = schedule.addDepartures(departures); err != nil {
			t.Fatal(err)
		}
	}
	for date, want := range map[string]int{"2026-03-28": 3, "2026-03-29": 1, "2026-03-30": 3, "2026-03-31": 1} {
		day, err := calendarDay(date)
		if err != nil {
			t.Fatal(err)
		}
		if got := len(departures[day]); got != want {
			t.Errorf("%s: got %d departures, want %d", date, got, want)
		}
	}
}
