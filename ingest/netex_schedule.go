package main

import (
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"sort"
	"strings"
	"time"
)

const daySeconds = 24 * 60 * 60

type netexRef struct {
	ID string `xml:"ref,attr"`
}

type operatingPeriod struct {
	ID   string `xml:"id,attr"`
	From string `xml:"FromDate"`
	To   string `xml:"ToDate"`
	Bits string `xml:"ValidDayBits"`
}

type dayAssignment struct {
	Order     int      `xml:"order,attr"`
	Period    netexRef `xml:"OperatingPeriodRef"`
	Day       netexRef `xml:"DayTypeRef"`
	Available *bool    `xml:"isAvailable"`
}

type plannedJourney struct {
	ID        string     `xml:"id,attr"`
	Departure string     `xml:"DepartureTime"`
	DayOffset int64      `xml:"DepartureDayOffset"`
	Days      []netexRef `xml:"dayTypes>DayTypeRef"`
}

type fileSchedule struct {
	Lines       map[string]struct{}
	Periods     map[string]operatingPeriod
	Assignments []dayAssignment
	Journeys    []plannedJourney
}

// Decode journey and calendar records. Passing times are skipped because this
// metric counts each journey at its origin.
func readSchedule(input io.Reader) (fileSchedule, error) {
	out := fileSchedule{Lines: map[string]struct{}{}, Periods: map[string]operatingPeriod{}}
	decoder := xml.NewDecoder(input)
	for {
		token, err := decoder.Token()
		if errors.Is(err, io.EOF) {
			return out, nil
		}
		if err != nil {
			return out, err
		}
		node, ok := token.(xml.StartElement)
		if !ok {
			continue
		}
		switch node.Name.Local {
		case "Line":
			for _, attr := range node.Attr {
				if attr.Name.Local == "id" && attr.Value != "" {
					out.Lines[attr.Value] = struct{}{}
					break
				}
			}
		case "UicOperatingPeriod":
			var period operatingPeriod
			if err := decoder.DecodeElement(&period, &node); err != nil {
				return out, err
			}
			out.Periods[period.ID] = period
		case "DayTypeAssignment":
			var assignment dayAssignment
			if err := decoder.DecodeElement(&assignment, &node); err != nil {
				return out, err
			}
			out.Assignments = append(out.Assignments, assignment)
		case "ServiceJourney":
			var journey plannedJourney
			if err := decoder.DecodeElement(&journey, &node); err != nil {
				return out, err
			}
			out.Journeys = append(out.Journeys, journey)
		}
	}
}

// Use UTC serial days for civil dates so daylight saving cannot shift a date.
func calendarDay(date string) (int64, error) {
	if len(date) < len(time.DateOnly) {
		return 0, fmt.Errorf("invalid NeTEx calendar date %q", date)
	}
	parsed, err := time.Parse(time.DateOnly, date[:len(time.DateOnly)])
	return parsed.Unix() / daySeconds, err
}

func (s fileSchedule) addDepartures(departures map[int64]map[string]struct{}) error {
	sort.SliceStable(s.Assignments, func(i, j int) bool { return s.Assignments[i].Order < s.Assignments[j].Order })
	activeDays := map[string]map[int64]bool{}
	for _, a := range s.Assignments {
		period, exists := s.Periods[a.Period.ID]
		if !exists || a.Day.ID == "" {
			return fmt.Errorf("unsupported or missing operating period %q", a.Period.ID)
		}
		from, err := calendarDay(period.From)
		if err != nil {
			return err
		}
		to, err := calendarDay(period.To)
		if err != nil {
			return err
		}
		bits := strings.TrimSpace(period.Bits)
		if int64(len(bits)) != to-from+1 {
			return fmt.Errorf("invalid day bitmap length for %s", period.ID)
		}
		dates := activeDays[a.Day.ID]
		if dates == nil {
			dates = map[int64]bool{}
			activeDays[a.Day.ID] = dates
		}
		for i, bit := range bits {
			day := from + int64(i)
			if departures[day] == nil {
				departures[day] = map[string]struct{}{}
			}
			switch bit {
			case '0':
			case '1':
				dates[day] = a.Available == nil || *a.Available
			default:
				return fmt.Errorf("invalid day bitmap for %s", period.ID)
			}
		}
	}

	for _, j := range s.Journeys {
		if j.ID == "" || len(j.Days) == 0 || strings.TrimSpace(j.Departure) == "" {
			return fmt.Errorf("scheduled journey %q missing ID, departure time or day type", j.ID)
		}
		for _, ref := range j.Days {
			dates, exists := activeDays[ref.ID]
			if !exists {
				return fmt.Errorf("missing calendar assignment for day type %q", ref.ID)
			}
			for date, available := range dates {
				if !available {
					continue
				}
				departureDate := date + j.DayOffset
				if departures[departureDate] == nil {
					departures[departureDate] = map[string]struct{}{}
				}
				departures[departureDate][j.ID] = struct{}{}
			}
		}
	}
	return nil
}
