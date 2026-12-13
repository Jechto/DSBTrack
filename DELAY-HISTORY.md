# Delay map investigation and handoff

13 December 2026 · Europe/Copenhagen · baseline production revision `99dd9fa`.
Pushing main triggers deployment. The figures below predate the 60-second
tolerance. The new revision includes that tolerance, the assumption checkbox
and exclusion markers. No ingestion settings were changed.

## Bottom line

Keep collecting raw messages. A missing time in the map can mean the history
worker rejected a timestamp, ignored an estimated call, or missed a stop
cancellation. Do not interpret absence alone as evidence of punctuality or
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
  365-day time retention. This is not a redundant backup.
- [History worker](ingest/history.go) independently replays up to 33 days and
  publishes [history.json](https://dsb.jechto.com/map/history.json) about once
  per minute when dirty. [Live delays](ingest/delays.go) and the [activity
  timer](ingest/activity.go) are separate. Changing historical inference
  should not change live position estimates or the timer.
- History uses DSB RecordedCalls, excluding Togbus. An explicit actual time
  takes precedence. The baseline required the event's Unix minute to be
  no later than RecordedAtTime's minute. The current worker accepts events
  up to 60 seconds ahead, inclusive, comparing full timestamps. It uses the
  source clock, not Kafka receipt time. A newer future prediction can replace
  a usable event with an unusable one. Omitted times normally retain the
  previous event independently. EstimatedCalls are ignored, including
  cancellation flags on individual estimated stops.
- [Map calculation](web/map/history.js) matches consecutive scheduled stops
  from [Rejseplanen GTFS](ops/departures.py) by service date, train number,
  stop ID, scheduled civil minute (can exceed 1440) and event kind. Snapshot
  rows under days[date][number] are [stop, minute, kind, signed offset].
  Kind 0 is arrival and 1 is departure. The new revision adds 2 for
  rejected departures, 3 for rejected arrivals and an explicit empty array
  for a cancelled journey. Older snapshots omit these exclusions. Regenerate
  snapshots with the matching worker before testing assumptions.
- Both scheduled endpoints must fit the selected period and the first/last
  feed timestamps. This does not guarantee uninterrupted coverage. Net minutes
  = arrival delay at B minus departure delay at A. Station dwell is excluded.
  Nonpositive durations are excluded. Mean and median are coloured separately
  with a neutral band of ±0.5 min. SD is sample SD. These are reported times
  or estimates, not verified physical movements.
- The baseline requires both times. The new checkbox
  defaults on and independently substitutes zero delay for each missing time.
  Missing departure assigns all arrival delay to the section. Missing arrival
  creates apparent recovery. Two missing times contribute zero. The popup
  counts each case and fully assumed sections read “0.0 plan”. Uncheck to
  compare paired reports. An excluded call must never become an assumed run.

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
to 919 ICL, 3,040 IC and 7,107 RE/RA. The estimated-only cancellation on
ICL612 remains unresolved.

## Reproduce and continue

1. Follow [local mirror instructions](README.md#local-kafka-mirror). Record
   the source offsets, snapshot time and GTFS version before refreshing.
   The ignored local data/events.xml is a one-line-per-message export from
   the first 102,422 records. data/assume-history.json is the replayed
   experimental snapshot. data/assume-test.cjs compares the two modes
   against localhost:8768. These files are local conveniences, not tracked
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
6. Run Go tests under ingest and browser checks with the checkbox both ways.
