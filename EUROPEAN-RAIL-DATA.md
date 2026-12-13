# European rail data for DSBTrack

Research note · 13 December 2026

**Start with Sweden.** Compare Skånetrafiken's live reports and historical
archives with Danish feed 800 on the Copenhagen Airport–Hyllie–Malmö corridor.
That would test whether we can fill gaps on the existing map before adding
another country's full timetable.

## What Denmark's portal covers

[Dataudveksleren](https://du.vd.dk/) is Denmark's National Access Point (NAP)
for transport data. Its [catalogue](https://businessservice.dataudveksler.app.vd.dk/api/Metadata?format=dcat)
includes cross-border services such as
[dataset 800, Öresundståg and Skånetrafiken](https://du-portal-ui.dataudveksler.app.vd.dk/data/800/overview).
The catalogue review found no equivalent nationwide German railway feed.
For wider coverage, use the European Commission's
[directory of national access points](https://transport.ec.europa.eu/transport-themes/smart-mobility/road/its-directive-and-action-plan/national-access-points_en).

On 13 December, DSBTrack was receiving messages from datasets 785, 787 and
789. Azure accepted the subscription for 800, but its queue was empty at
the initial check. The separate [regional preview](DELAY-HISTORY.md#regional-preview)
showed Pågatåg services. Coverage of Öresundståg lines 802–806 remains
unverified. Silence gives us no evidence that a train ran on time.

## What EU rules make available

[Delegated Regulation (EU) 2024/490](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:32024R0490)
amends the rules for multimodal travel information. Article 5 of the amended
rules sets deadlines for sharing dynamic data through national access points.
Annex point 2.1 includes estimated departures and arrivals, delays,
cancellations and connection monitoring. SIRI is one of the specified
exchange standards.

| Deadline | Scope |
| --- | --- |
| 1 December 2025 | Level 1 dynamic data on the comprehensive Trans-European Transport Network (TEN-T) |
| 1 December 2026 | Level 2 dynamic data on the comprehensive TEN-T network |
| 1 December 2028 | Both levels on the rest of the EU transport network |

[Implementing Regulation (EU) 2026/253](https://eur-lex.europa.eu/legal-content/EN/TXT/?uri=CELEX:32026R0253)
goes further for rail. Article 5 provides for free public access through a
common EU web interface, subject to the exceptions in that article. Annex
section 2.7 calls for records to be accessible **within 24 hours of arrival
at the destination and for at least 12 months**. These include the working
timetable, train identifiers, reporting locations, actual running times,
delays and their causes, and train composition.

Appendix G sets a **10 December 2028** milestone for passenger train traffic
data under section 2.6. Article 16 ties broader implementation for existing
applications to the 2030 working timetable starting **9 December 2029**.
Neither date establishes when DSBTrack can download bulk historical records.
Before planning a backfill, verify the interface, machine access, reuse
terms and available reporting locations. See the
[Commission's rail data overview](https://transport.ec.europa.eu/news-events/news/commission-adopts-harmonised-eu-specifications-data-sharing-rail-transport-2026-02-10_en).

## Where to get data today

| Source | Use for DSBTrack | What to check |
| --- | --- | --- |
| [Trafiklab GTFS Regional](https://www.trafiklab.se/api/gtfs-datasets/gtfs-regional) | Swedish schedules and GTFS-Realtime trip updates for Skånetrafiken (`skane`) | Which trains report both sides of the Øresund crossing |
| [KoDa](https://www.trafiklab.se/api/our-apis/koda/) | Dated archives of Swedish schedules and realtime messages under [CC0](https://www.trafiklab.se/api/our-apis/koda/license/) | Whether archived updates contain observed times, estimates or both |
| [Trafikverket](https://www.trafikverket.se/e-tjanster/hamta-data-fran-trafikverket/) | Independent Swedish railway reports | Station identifiers and actual arrival or departure fields |
| [DB API Marketplace](https://developers.deutschebahn.com/db-api-marketplace/apis/) | German station arrivals and departures | Access limits, retention rights and cross-border train identifiers |
| [GTFS.de schedules](https://www.gtfs.de/en/feeds/) and [realtime feed](https://www.gtfs.de/en/realtime/) | German timetable baseline and partial realtime coverage | Coverage on the Danish border routes |
| [Transitous](https://transitous.org/sources/) and [Mobility Database](https://mobilitydatabase.org/) | Find feeds across Europe and identify their original publishers | Licence, freshness and duplicate sources before ingestion |

## First experiment in Sweden

1. Pick a completed service day. Download the matching static GTFS and
   archived GTFS-Realtime trip updates for `skane` from KoDa. Keep the
   sample separate from production Kafka.
2. Compare scheduled calls at Copenhagen Airport, Hyllie, Triangeln and
   Malmö C against feed 800 for the same period. Match by service date,
   direction, stop sequence and scheduled times. Check train numbers
   across the border and reject ambiguous matches.
3. Keep actual times and estimates distinct. Prefer observed times and
   retain the latest valid estimate when no correction arrives. Leave
   missing endpoints unknown. An archived prediction is still a prediction.
4. Compare the same scheduled sections with and without the Swedish data.
   Count newly covered trips, directional station pairs and usable
   traversals. Report forecast-only contributions separately and check
   conflicting observations against Trafikverket.

## Proposed expansion

Add a GTFS-Realtime reader alongside the existing SIRI receiver. Preserve
source identifiers, timestamps and raw messages where licences permit.
Map both formats to the same stop events before computing delay changes.
Count a cross-border traversal once even when both countries report it.

After Sweden, test Germany on international trains from Denmark. Norway
would extend Scandinavian coverage outside the EU. The Netherlands would
be a starting point for expansion westward. Choose subsequent countries
by measured coverage gains and the availability of reusable data.
