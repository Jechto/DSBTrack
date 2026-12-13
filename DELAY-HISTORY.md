# Delay map investigation and handoff

13 December 2026 · Europe/Copenhagen · baseline production revision `99dd9fa`.
Pushing main triggers deployment. The map retains the 60-second tolerance
and exclusion markers. The timetable fallback and its checkbox have been
removed. Older comparisons below describe that experiment. Regional
receivers are optional. The DSB subscription remains the default.

## Regional coverage audit, 13 December 2026

The 9–11 December timetable has 43,832 RE/RA section traversals. Of
15,049 on the configured DSB stream, 14,011 had usable pairs, 603 were
cancelled or flagged, 296 had nonpositive durations and 139 lacked a
usable time at one or both stops. The other 28,783 belong to separate
[SIRI datasets](https://datavejviser-indtastning.digst.govcloud.dk/dataset/rejseplanen-siri).
Removing train numbers from the join did not reveal a single missing
operator traversal with both exact endpoints under one other train number.

| Dataset | GTFS lines | Trips | Scheduled traversals |
|---|---|---:|---:|
| [789 DSB Vores Tog](https://du-portal-ui.dataudveksler.app.vd.dk/data/789/overview) | 030, 031, RX | 1,364 | 14,455 |
| [787 NT](https://du-portal-ui.dataudveksler.app.vd.dk/data/787/overview) | 75, 76 | 369 | 6,061 |
| [800 Öresundståg / Skånetrafiken](https://du-portal-ui.dataudveksler.app.vd.dk/data/800/overview) | 802–806 | 507 | 8,267 |

These are potential matches. [Rejseplan Labs](https://labs.rejseplan.dk/hc/da/articles/24750139021341-Oversigt-over-udstillede-data)
lists no historical SIRI backfill. The [public catalogue](https://businessservice.dataudveksler.app.vd.dk/api/Metadata?format=dcat)
mentions Banedanmark Journeys in descriptions but did not list a separate
dataset by that name on 13 December.

A separate check on 13 December found 16 scheduled RE trips between
Odense and Fredericia without times in the DSB snapshot by 13:32.
[DSB's service notice](https://www.dsb.dk/trafikinformation/akutte-aendringer/faerre-tog-mellem-kobenhavn-h-og-koge-nord-togbusser-for-regionaltog-mellem-odense-og-fredericia-fra-mandag-den-16-november/?trainType=tog)
reports bus replacement in both directions through 31 January 2027.
The [13 December timetable change](https://www.dsb.dk/trafikinformation/sporfornyelse/k27/)
also replaces Padborg–Flensburg IC trains with buses. Never use a bus
time to fill a train section or infer a cancellation from silence.

### Archive comparisons

Selected completed trains missing from the mirror, with both clock changes
visible on Togtid. Each row matches one adjacent GTFS pair. Times are local
CET, scheduled → reported. On the linked pages confirm the date beside the
source timestamp after loading and select the named source under Kilde.

| Dec | Train | Departure | Arrival | Source |
|---|---|---|---|---|
| 9 | [Re 1920](https://www.togtid.dk/afgang/re-1920?date=2026-12-09) | Hulsig 07:11 → 07:12 | Bunken 07:13 → 07:15 | NT |
| 10 | [RA 5310](https://www.togtid.dk/afgang/ra-5310?date=2026-12-10) | Silkeborg 08:43 → 08:45 | Svejbæk 08:48 → 08:50 | DSB Vores Tog, Banedanmark gave 08:51 |
| 10 | [RA 5719](https://www.togtid.dk/afgang/ra-5719?date=2026-12-10) | Süderlügum 08:39 → 08:45 | Uphusum 08:43 → 08:48 | Deutsche Bahn |
| 10 | [RX 5607](https://www.togtid.dk/afgang/rx-5607?date=2026-12-10) | Silkeborg 07:51 → 07:54 | Engesvang 08:02 → 08:04 | DSB Vores Tog |
| 10 | [RX 5615](https://www.togtid.dk/afgang/rx-5615?date=2026-12-10) | Herning 10:27 → 10:28 | Gødstrup 10:32 → 10:34 | Banedanmark |
| 10 | [Re 1028](https://www.togtid.dk/afgang/re-1028?date=2026-12-10) | Copenhagen Airport 08:00 → 08:09 | Hyllie 08:12 → 08:18 | Banedanmark departure, Skånetrafiken arrival |
| 10 | [Re 1024](https://www.togtid.dk/afgang/re-1024?date=2026-12-10) | Hyllie 07:48 → 07:49 | Triangeln 07:51 → 07:53 | Skånetrafiken |
| 10 | [Re 1026](https://www.togtid.dk/afgang/re-1026?date=2026-12-10) | Østerport 07:20 → 07:25 | Nørreport 07:22 → 07:28 | Banedanmark |
| 10 | [Re 1030](https://www.togtid.dk/afgang/re-1030?date=2026-12-10) | Østerport 07:50 → 07:51 | Nørreport 07:52 → 07:54 | Banedanmark |
| 10 | [Re 21318](https://www.togtid.dk/afgang/re-21318?date=2026-12-10) | Østerport 07:14 → 07:21 | Nørreport 07:16 → 07:23 | Banedanmark |
| 11 | [Re 1809](https://www.togtid.dk/afgang/re-1809?date=2026-12-11) | Lilleheden 07:22 → 07:25 | Hirtshals 07:25 → 07:31 | NT |

[Pendleren](https://www.pendleren.dk/mcp) returned no matching Re records
for those numbers and dates. The control Re 262 on 10 December returned
14 departures and had 32 raw journey updates. For Re 1500 on 9 December,
Pendleren and the mirror both put Kalundborg departure and Kalundborg Øst
arrival at 04:32. The map excludes that zero-minute traversal. Archive
reports are useful for cross-checking. They can disagree and are never
imported as verified observations.

### Regional preview

Six [Transitous source](https://github.com/public-transport/transitous/blob/main/feeds/dk.json)
samples from 12:41:36 to 13:33 CET on 13 December yielded 128 usable
DSB Vores Tog traversals across 27 trips and 52 NT traversals across
nine trips. All used forecasts. There was a 42 min 24 s gap after
12:50:36. Corrections during this gap could have been missed. The sample
did not establish coverage for 802–806. The observed Swedish entries were
Pågatog. Do not extrapolate these figures to the entire day.

NT 2135 on line 76 had the Hjørring 12:01 → Hirtshals 12:23 schedule of
GTFS 2127. GTFS 2135 departed at 14:01. Match only a unique same-day,
same-line path consistent with every supplied timed call at three or
more distinct stops, allowing up to two minutes of schedule drift.
Rebase reported instants to GTFS before subtracting endpoint delays.
Reject ambiguous matches, repeated calls at one stop and conflicting
journeys. Keep the train number and exact event join for other sources.

## Coverage with last reported forecasts

The same 9–11 December replay now includes a forecast when a recorded
time is unavailable. The map still requires both endpoints. A traversal
using one or two forecasts counts once in the forecast column.

| Filter | Recorded pairs | Using forecasts | Total usable | Trips with ≥1 usable section |
|---|---:|---:|---:|---:|
| ICL | 919 | 1,091 | 2,010 | 292 |
| IC | 3,040 | 3,282 | 6,322 | 684 |
| RE/RA | 7,107 | 6,904 | 14,011 | 1,180 |
| Total | 11,066 | 11,277 | 22,343 | 2,156 |

1,638 trips had all sections in the window usable. ICL Odense → København H
included 54 of 57 runs (six using forecasts, mean +9.4 min across all 54).
Estimated stop cancellations excluded ICL612 on 9 December. Padborg →
Flensburg included 26 of 27 runs, all using forecasts. The reverse had
no departure times at Flensburg. Swedish coverage remained zero.

## Recorded-only baseline after the 60-second tolerance

9–11 December CET, using the first 102,422 mirrored XML messages, the
local history60.json replay and the map timetable. A trip is a timetable
path on a service date with at least one scheduled section in the window.
A raw match requires the same train number, service date, station, scheduled
minute and event kind, including forecasts and calls without a time.
A usable section requires a departure and the next arrival, with positive
scheduled and reported durations. Each section is evaluated independently.

| Map filter | Trips | Raw match | Any usable time | ≥1 usable section | Usable / scheduled sections |
|---|---:|---:|---:|---:|---:|
| ICL | 297 | 297 | 279 | 220 | 919 / 2,079 |
| IC | 688 | 688 | 627 | 512 | 3,040 / 6,603 |
| RE/RA | 3,442 | 1,202 | 1,136 | 1,031 | 7,107 / 43,832 |
| Total | 4,427 | 2,187 | 2,042 | 1,763 | 11,066 / 52,514 |

Only 126 trips had every section in the window usable. All 2,240 trips
without a raw match were regional, on RX, 030, 031, 75, 76 or 802–806.
All 193,580 journey updates in the export carried operator DSB. For trips
with a raw match, 17,645 missing section endpoints had an estimated time
but no usable recorded time after excluding snapshot rejection and journey
cancellation markers. Forecasts can include subsequent stop cancellations.

Counting sections with either endpoint abroad, the three filters had
0/5,815 usable Swedish sections (505 trips on Skånetrafiken 802–806) and
0/153 German sections. Line 030 had no matching updates on 33 trips
(99 sections). All 54 IC trips between Padborg and Flensburg had raw
matches. Only Padborg had usable times (34). Flensburg had forecasts for
27 arrivals and no timed departure for the 27 departures. Separately,
the international class outside these filters had 2/175 usable German
sections. These results describe this sample only.

## Bottom line

Keep collecting raw messages. A missing time in the map can mean the history
worker rejected a timestamp, a stop was cancelled, or the feed supplied
no matching time. Do not interpret absence alone as evidence of punctuality or
cancellation. All 15 incomplete ICL runs checked below have relevant records
in the local raw Kafka mirror. No evidence that throttling the Azure receiver
would help. Reprocess the retained data locally before changing production.

## Data path

- [Azure receiver](ingest/main.go) reads one PeekLock message at a time,
  writes its XML unchanged to `dsb.raw` with Azure sequence number as key and
  message-id and enqueued-at headers, waits for synchronous Kafka acknowledgement,
  then completes the Azure message. No train or timestamp filtering here.
  Redelivery after a failed settlement can duplicate a published message.
  [Compose](compose.yaml) configures one broker, one default partition and
  365-day time retention. The [production topic limits](ingest/README.md#provisioning-a-fresh-host) can shorten that window. There is no redundant backup.
- [History worker](ingest/history.go) independently replays up to 33 days and
  publishes [history.json](https://dsb.jechto.com/map/history.json) about once
  per minute when dirty. [Live delays](ingest/delays.go) and the [activity
  timer](ingest/activity.go) are separate. Changing historical inference
  should not change live position estimates or the timer.
- History uses DSB RecordedCalls and EstimatedCalls, excluding Togbus.
  Keep the latest revision per source and event by RecordedAtTime. An
  actual time takes priority, followed by a recorded expected time up to
  60 seconds ahead, inclusive. Later predictions in recorded calls and
  estimated calls compete by revision time as forecasts. Wait until the
  feed reaches the predicted instant. Omitted fields leave times unchanged.
  Stop cancellations, extra calls and inaccurate flags invalidate earlier
  and simultaneous updates for that event.
- [Map calculation](web/map/history.js) matches consecutive scheduled stops
  from [Rejseplanen GTFS](ops/departures.py) by service date, train number,
  stop ID, scheduled civil minute (can exceed 1440) and event kind. Snapshot
  rows under days[date][number] are [stop, minute, kind, signed offset].
  Kinds 0 and 1 are recorded arrivals and departures, 2 and 3 rejected
  departures and arrivals, 4 and 5 forecast arrivals and departures.
  An explicit empty array marks a cancelled journey.
- Both scheduled endpoints must fit the selected period and the first/last
  feed timestamps. This does not guarantee uninterrupted coverage. Net minutes
  = arrival delay at B minus departure delay at A. Station dwell is excluded.
  Nonpositive durations are excluded. Mean and median are coloured separately
  with a neutral band of ±0.5 min. SD is sample SD. These are reported times
  or estimates, not verified physical movements.
- Both endpoint reports are required. The retired experiment substituted
  zero for missing times. A missing departure assigned all arrival delay to
  the section, a missing arrival created apparent recovery and two missing
  times contributed zero.

## Production health snapshot

Read-only checks around 01:09–01:11 CET on 13 December. Kafka healthy,
oldest offset 0, end offset 104688 for dsb.raw partition 0, about 46 GiB free
on the Kafka filesystem. Current ingest container had zero restarts in ~49
minutes, 418 received and 418 completed. Forwarding including settlement
averaged 92 ms. Latest sampled enqueue-to-completion time was 230 ms.
No matching failure, lock-loss or invalid-record lines in available current
ingest, history and delays logs. Recreated containers limit log history.

Prometheus showed a maximum sampled enqueue-to-completion delay of 3.47 s
over the last 24 h, but **39 min 5 s on 10 December around 11:17 CET** in
the 72 h series. Other elevated periods occurred that morning and around
midnight into 11 December. Ten completed-counter resets in 72 h can include
deployments. The sampled received-minus-completed gap never exceeded one.
These gauges describe the most recent completed message, not actual queue
depth or per-message percentiles. They cannot rule out upstream gaps.
Earlier work noted 54 missing Azure sequence IDs on 10 December. Recheck
those against subscription semantics, duplicates and delivery order before
inferring data loss. No cause established for the old backlog.

Useful PromQL for Grafana or the internal Prometheus API

```promql
up{job="ingest"}
dsb_ingest_received_total - dsb_ingest_completed_total
dsb_ingest_last_completion_timestamp_seconds - dsb_ingest_last_enqueue_timestamp_seconds
resets(dsb_ingest_completed_total[72h])
rate(dsb_ingest_forward_duration_seconds_total[15m]) / rate(dsb_ingest_completed_total[15m])
kafka_topic_partition_current_offset{topic="dsb.raw"}
kafka_topic_partition_oldest_offset{topic="dsb.raw"}
```

## Evidence from 9–11 December 2026

Local mirror window 8 December 21:05 through 12 December 22:01 CET.
Three complete calendar days selected. Counts are section traversals, not
unique trains. Mean is weighted by included traversals.

| Class | Paired reports (n) | Mean min | With assumptions (n) | Mean min | Both times assumed (n) |
|---|---:|---:|---:|---:|---:|
| ICL | 831 | +1.20 | 1,982 | +1.13 | 527 |
| IC | 2,792 | −0.31 | 6,419 | +0.23 | 2,033 |
| RE/RA | 6,506 | −0.65 | 42,961 | +0.01 | 32,695 |

404 regional sections had only timetable-derived values. DSB coverage is
limited across regional operators. A near-zero mean here is misleading.

### ICL Odense → København H

Stop IDs 8600512 → 8600626. Of 57 scheduled direct legs, 42 had both
reports (mean +9.6, median +8, SD 10.53 min). The local fallback included
55 (mean +9.9, median +8, SD 15.05). Two known exclusions were applied.
Below are **only the 15 incomplete cases**, a deliberately biased sample.
Offsets are from Pendleren in minutes. The right column is a separate
inspection of raw XML from the mirror. D = departure, A = arrival.
“Future” gives how far the timestamp was ahead of RecordedAtTime, crossing
the minute boundary. “Estimated only” means no usable recorded time found
for that endpoint in this check.

| Dec | ICL | D | A | Raw evidence for the missing or excluded event |
|---:|---:|---:|---:|---|
| 9 | 70006 | +10 | +17 | D future 3 s, later estimate 06:07 |
| 9 | 612 | cancelled | — | EstimatedCall cancellation at both stops at 07:13:56, missed by local fallback |
| 9 | 22 | +6 | +15 | D future 3 s |
| 9 | 50 | +7 | +14 | D future 3 s |
| 9 | 650 | +18 | +30 | A future 5 s, recorded D +17 differs from archive |
| 9 | 66 | +5 | +7 | D estimated only |
| 10 | 18 | +9 | +23 | A estimated only, 10:30 vs archive 10:29 |
| 10 | 22 | +6 | +16 | D estimated only |
| 10 | 42 | cancelled | — | Recorded stop cancellation, excluded |
| 10 | 46 | +74 | +87 | D recorded at 17:10:58 for 17:11, future 2 s |
| 10 | 650 | cancelled | — | Journey cancellation, excluded |
| 10 | 70070 | +3 | +17 | Both estimated only, 22:00 and 23:24 |
| 11 | 70006 | +7 | +9 | D estimated only |
| 11 | 612 | +8 | +18 | A estimated only |
| 11 | 46 | +10 | +8 | D future 8 s |

Pendleren marked three departures cancelled at Odense. Two still had
downstream arrivals in its API, so avoid inferring whole-journey cancellation.
All 12 remaining departures were late according to the archive. They added
98 min combined (+8.17 min/run). Six rejected recorded times missed the
minute cutoff by 2–8 s. The other six running trains had seven missing
endpoints with forecast evidence. For ICL46 on the 10th, the planned
fallback reports +87 min instead of +13. These results do not establish
network-wide missingness rates or independent ground truth.

Another regression case is [ICL26 on 12 December](https://www.pendleren.dk/delays?from_date=2026-12-12&from_hour=10&from_minute=45&from_station=Odense&line=ICL+26&to_station=K%C3%B8benhavn+H).
Scheduled 10:57 → 12:06. At 11:05:09 DSB reported departure 11:05, then
at 11:05:56 revised it to 11:06. The latter invalidated the earlier time.
Arrival was reported as 12:22. Pendleren gives +9 → +16, hence +7 net.
Assuming departure on time gives +16. The paired-only map omits the run.

## Replay with the 60-second tolerance

On the same 9–11 December mirror, paired ICL Odense → København H reports
rose from 42 to 48 of 57 (mean +9.4 min, median +8, SD 10.01). All six
near-boundary events above were recovered. ICL70006 on the 9th uses +8
from the recorded departure, while the archive gives +10. On 12 December
ICL26 now uses +9 at Odense. Across the network paired section counts rose
to 919 ICL, 3,040 IC and 7,107 RE/RA. This earlier replay missed the
estimated-only cancellation on ICL612.

## Reproduce and continue

1. Follow [local mirror instructions](README.md#local-kafka-mirror). Record
   the source offsets, snapshot time and GTFS version before refreshing.
   The ignored local data/events.xml is a one-line-per-message export from
   the first 102,422 records. data/assume-history.json is the replayed
   experimental snapshot. data/assume-test.cjs requires the old checkbox
   revision. These files are local conveniences, not tracked
   dependencies. Older reports and pickles predate partial-update handling.
   Do not commit raw XML, credentials or private deployment configuration.
2. Compare the [public archive](https://www.pendleren.dk/) and its
   [coverage](https://www.pendleren.dk/coverage). The [public MCP API](https://www.pendleren.dk/mcp)
   provides departure delays absent from the HTML table. Use search_departures
   with the following example arguments and inspect cancellation status first.

   ```json
   {"line":"ICL 46","from_station":"Odense","to_station":"København H","date":"2026-12-10","from_time":"15:50"}
   ```

   Compare departure_delay_minutes and the arrival fields. The HTML
   departure clock is scheduled. A cancelled row can carry a zero delay.
   Pendleren processes Rejseplanen and Dataudveksleren data, overlapping
   our sources. Its arrival flag does not certify the departure. Another
   [Danish methodology](https://xn--rvplanen-54a.dk/metode) also restricts
   when silence is interpreted as punctuality.
3. First test stop cancellations from EstimatedCalls, including ICL612.
   Respect revision order, distinguish partial and whole-trip cancellations,
   and test later corrections, duplicates and omitted fields. Never infer
   a cancellation solely from silence.
4. Replay competing policies offline. Compare strict matching, a short
   tolerance across minute boundaries, last usable recorded value, and last
   valid forecast for the same event. Keep actual, recorded estimate,
   forecast, assumed, excluded and unknown distinct. Measure discrepancies
   and coverage separately for each source. Do not silently relabel
   predictions as actual times.
5. Let Kafka accumulate more dates, then repeat across directions, operators,
   quiet and disrupted days. Include complete reports as controls. Check the
   timetable and train numbers around the December schedule change. Compare
   raw records, rejected events, and exact GTFS joins before blaming transport.
   If backlog recurs, correlate restart times, Azure delivery/lock errors,
   Kafka publish latency and disk pressure. Preserve publish-before-complete.
6. Run Go tests under ingest and check the map against the paired counts
   above. Verify that missing endpoints stay unknown and reported zeros count.
