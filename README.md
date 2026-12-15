# DSBTrack

Independent Danish rail delay project. The public page at https://dsb.jechto.com has a web health endpoint at /healthz. A private [Go ingester](ingest/README.md) forwards Azure Service Bus messages to a single Kafka broker with up to 365 days of retention. The web endpoint checks only the website.

## Map and planner API

The browser connects to nginx. It has no Kafka connection. The existing Go
consumers read Kafka and atomically publish JSON snapshots on a shared
volume. The private `analytics` service mounts that volume read-only.
Its Go HTTP gateway starts a long-running Node.js worker over private pipes.
The worker loads the GTFS timetable once and checks for changed snapshots
every five seconds. It matches reports to trains and indexes historical
samples by service class and directed section. Weighted fits are reused
within a history revision. The worker runs the same probability model for
the planner and the train foldout. There is one compute slot, a bounded
request queue and a 24 MiB response cache. Overload returns HTTP 503.

- `/api/geometry` and `/api/stations` support conditional requests.
  The map loads compact train patterns for the selected day and overnight
  services from `/api/trains`. The browser still interpolates movement.
- `/api/board` returns references for one station. `/api/train` supplies
  linked trains. `/api/charts` returns grouped bars and percentiles or
  just a key when the inputs are unchanged.
- `/api/live` accepts a previous revision. A null change removes a delay.
  After ten revisions or a restart the client can receive a full refresh.
- `/api/sections` returns counts and histograms for a line, metric and window.
  The map groups routes by track direction for display.
- `/api/plan` returns the journey options and their distributions. The
  station picker caches names locally. A new search needs the API.
  Plan, chart and live responses use no-store downstream. The gateway
  reuses identical results for 10, 10 and 3 seconds respectively.

The legacy snapshot URLs remain available for existing tools. Neither page
needs to download the bulk timetable, raw history or raw live snapshot.
Run `node ops/check-api.cjs data/snapshots data/later.json` with
`history.json` and `delays.json` from the same timetable period in
`data/snapshots` and a subsequent delays snapshot. This checks live
reconstruction and compares payload sizes using uniform gzip level 6.
To measure nginx transfer sizes, use `curl -H "Accept-Encoding: gzip" -o /dev/null -w "%{size_download}" URL` for each response.
The legacy JSON locations use a different compression level. Exclude
unchanged assets, map tiles and the activity stream when comparing API
payloads. Browser and CDN cache hits can avoid entire transfers.

## Track map

Open `/map/` to browse the railway and scheduled passenger departures. Run
`python ops/railmap.py` to refresh Banedanmark geometry and `python ops/departures.py`
to refresh the bundled [Rejseplanen GTFS](https://www.rejseplanen.info/labs/GTFS.zip)
timetable. The latter also accepts a local ZIP path. Review unmatched stops and
the reported date range before committing the new snapshot. Refresh before
the last date to keep Now available. The map uses Copenhagen time and scheduled
departures, including trips running past midnight. The train layer estimates positions every five seconds in Now
mode and follows the selected minute when browsing. Markers and route progress
interpolate from each departure to the next arrival, applying reported delays
independently to each event and holding during station calls. Unmatched events
use the timetable. If an arrival would precede the previous departure, the
position estimate uses the scheduled running time for that leg. These are
estimates without GPS. Dashed markers indicate replacement buses and positions
without matching rails. Select a numbered group to choose a service.
Likely train joins and splits are inferred from the timetable.

The `delays` service independently reads the last six hours of `dsb.raw` on
startup and follows SIRI datasets 785, 787, 789, 800 and 801. The worker
uses the history rail filters and publishes `/map/delays.json`. Positive
offsets keep the legacy DSB key or a dataset prefix for other operators.
NT uses a separate service-day call pattern including on-time and early
reports so the analytics worker can match a unique timetable path and rebase times.
Only positive delays appear on the map.
The browser refreshes every 20 seconds. Each match requires a train identifier,
stop ID, local scheduled date and minute, and arrival or departure event.
Estimates expire after 20 minutes and recorded calls after six hours.
An unmarked time is the published schedule and does not guarantee punctuality.
The time slider does not replay historical updates. A timetable-only preview needs analytics and web but no delay service.

The desktop odometer tracks the latest rail report of a new or increased
arrival or departure delay in whole minutes. The first snapshot uses the
report age. Subsequent updates reset the timer when the browser receives
them. Improvements do not reset it.
It covers all services in the delay feed, independent of map filters. Repeated
values, cancellations and stale forecasts expiring do not reset it. The delays
worker streams the report and server timestamps at `/map/activity` over the
internal activity network. Grafana continues to track every completed message.

### Trip planner

On the normal map, select a train or scheduled departure and expand
**Arrival & departure distributions**. Upcoming arrivals and departures show
the median time, 95th percentile and on-time probability. Past events use
times labelled Scheduled, Estimated or Recorded. Scheduled means no
report is available for that event. The cutoff uses the
current Copenhagen time and accounts for reported delays.
Hover over a bar for its time range and probability. Recorded arrivals and
departures reset the delay and its uncertainty. The charts update with the
live feed and apply historical changes only to the remaining intervals.
Older feeds mix forecasts and observations, so elapsed reports from those
feeds are labelled as estimates.

**Plan trip** opens `/map/plan.html` in a new tab. Search by station and
Copenhagen departure or arrival time. The planner searches 12 hours ahead
or back with up to three changes. It allows three minutes at the same station.
For walks between stations up to 750 metres apart, it allows six minutes
plus two minutes for each started 70 metres. Straight-line
distances do not account for barriers or accessible paths.

The graph assumes boarding the first train. It fits normal distributions to
boarding delays and changes in delay during each run and intermediate wait,
using the map's paired reports grouped by service class and directed stop
pair. Both the map and planner weight the mean and sample SD by recency,
scheduled departure and service day. Weight falls linearly to zero at 32
days, measured from the earlier of today in Copenhagen and the service date.
The same train number within 15 minutes gets 4×, otherwise departures
within one hour get 3×, within two hours 2× and others 1×. The same day
of the week gets 1.5×, weekday/weekend mismatches 0.5× and others 1×.
The three factors multiply. Report counts include only positive weights.
The planner propagates independent delay changes in quarter-minute
intervals. Early arrivals are allowed. At each departure, probability before
the later of scheduled departure and actual arrival moves to that instant.
Each train's breakdown shows cumulative SD and on-time probability. The
journey distribution mixes branches before rounding to minutes, carrying the connecting
train's departure delay into its arrival. Missed connections pass to
later departures within three hours between the same stops. Each run takes
at least the shortest observed duration. Early arrivals are limited to
observations following an on-time departure from the preceding stop.
Unresolved journeys count against the arrival percentiles. Missing estimates
are marked and use zero minutes. The planner uses the latest available train
reports at search time, including stops before boarding. Cancellations are
excluded. Run `node ops/check-planner.cjs` to check routing and probabilities.

### Delay map

Select **Delay** in the map controls to compare ICL, IC, RE/RA or S-tog sections
in each direction. The default window is the last 24 hours. Presets cover
7 or 30 rolling days, and custom dates include both selected Copenhagen
calendar dates within the past 30 days and today. The displayed window
is clipped to the available feed. Select a line or arrow for coverage,
mean, median, sample standard deviation and the reverse direction.

See the [delay history investigation](DELAY-HISTORY.md) for missing reports,
the Pendleren comparison, production checks and suggested replay tests.
The [European rail data guide](EUROPEAN-RAIL-DATA.md) covers cross-border
feeds, historical archives and the EU rollout timetable.

The history worker independently replays up to 33 days of dsb.raw and
publishes stop offsets at /map/history.json once per minute when data
changes. Actual times take priority, followed by recorded calls within
60 seconds of RecordedAtTime or earlier. Otherwise the latest valid
forecast for that event counts once the feed reaches its predicted time.
The map counts runs using forecasts in the legend and section popup.
An estimate of five minutes late stays at +5 unless corrected or invalidated.
This historical fallback does not change live tracking.
Both delay workers treat omitted times as unchanged for that event.
An omission never renews a live estimate. Explicit corrections, cancellations
and accuracy flags still apply. The analytics worker joins offsets by service date,
operator feed, number, station, event and scheduled minute. NT has a
[separate timetable match](DELAY-HISTORY.md#regional-preview) for changed
train numbers. Each scheduled leg must fit
inside the window. Its net time is arrival delay minus departure delay,
excluding station dwell. Both reports are required for each section.
A reported zero counts. Missing times stay unknown, even when the
timetable includes the train. Other complete sections of the same
journey still count. The popup shows included and scheduled runs. Flagged
departures and arrivals (event kinds 2 and 3), cancelled journeys
(explicit empty event list) and nonpositive
durations are excluded. Green means a mean below −0.5 min, red above
+0.5 min, light gray within that interval and dashed gray no observations.

Run `node ops/check-history.cjs` to check regional matching. To audit a
saved map snapshot with the bundled GTFS timetable, pass its filename and
two inclusive Copenhagen dates, for example
`node ops/check-history.cjs data/history.json 2026-12-09 2026-12-11`.
The audit includes all scheduled sections for those days, even later
today. The UI stops at the current minute. Forecast counts are a subset
of paired reports.

### Optional regional subscriptions

The [regional audit](DELAY-HISTORY.md#regional-coverage-audit-13-december-2026)
maps GTFS lines to Dataudveksleren datasets. Follow the
[AMQP guide](https://vejdirektoratet.atlassian.net/wiki/spaces/DP/pages/3235643466/AMQP%2B-%2BModtag%2Bbeskeder)
to link a service account to each desired dataset. Leave the existing
DSB subscription and azure.json in place. Each extra receiver has its own
configuration file alongside azure.json, with the same protected file
permissions. For example, azure-789.json can reuse the DSB credentials.

```json
{"Topic":"<topic from the 789 AMQP address>","Subscription":"<789 subscription>"}
```

Set Namespace to the hostname only if it differs. For a different account
provide TenantID, ClientID and ClientSecret together. Do not copy secrets
into the repository. Never share a topic/subscription pair between
receivers as they would compete for messages.

| Dataset | File | Compose profile | Receiver |
|---|---|---|---|
| DSB Vores Tog | azure-789.json | siri-789 | regional-789 |
| NT | azure-787.json | siri-787 | regional-787 |
| Öresundståg / Skånetrafiken | azure-800.json | siri-800 | regional-800 |
| DSB S-tog | azure-801.json | siri-801 | regional-801 |

Once deployed with the new history and live consumers, test one subscription
at a time on the host. A peek leaves the queued message untouched.

```sh
docker compose --profile siri-789 run --rm --no-deps regional-789 -dataset=789 -peek
docker compose --profile siri-789 up -d regional-789
```

For ongoing deployments set COMPOSE_PROFILES in the deployer's environment
to the comma-separated profiles provisioned on the host. Check disk growth
and Kafka latency before enabling more feeds. The raw archive includes
non-rail traffic on mixed subscriptions such as NT. Regional events only
affect history. Each source uses its own time window and cancellation keys.
The history consumer exposes additional feeds under `regional[dataset]`.
There is no historical retrieval of events from before subscription.

## Local Kafka mirror

On Windows with Docker Desktop and working SSH access to the VPS, set
`DSB_MIRROR_SSH_HOST` in your environment or put `DSB_MIRROR_SSH_HOST=user@host`
in the Git-ignored `.env.mirror` at the repository root. The PowerShell
script also accepts `-SshHost` as an override. The standalone Go command
uses the environment variable or `-host`. Run from the repository root.

```powershell
.\ops\mirror.ps1 -Setup   # Build or refresh the local stack and sync once
.\ops\mirror.ps1          # Copy only new committed records
.\ops\mirror.ps1 -Follow  # Sync repeatedly until Ctrl+C
docker compose -f compose.mirror.yaml stop
```

Open http://127.0.0.1:8768/map/ or read Kafka at 127.0.0.1:19092.
Use -Setup again after stopping the stack or changing code. The local
delay worker uses the current clock, so old reports expire even when
sync is stopped. Follow waits ten seconds between snapshots. Restart
it after SSH failures or a production broker address change.

The tool reads partition 0 of each of the two single-partition topics
over SSH without a consumer group. It copies committed dsb.raw and
dsb.netex.changes records in order, preserving keys, payloads, timestamps
and headers. A final dsbtrack-source-offset header on each record lets
the next run resume from the local tail. Kafka control records are skipped
and transaction boundaries are not reproduced. Each sync compares SHA-256
digests of newly copied records against local readback. Keep the mirror
topics exclusive to this writer. Use separate topics for experiments.

The local broker uses a persistent Docker volume. Treat that volume as
private production data. The local stack does not start the Azure ingester.

### Optional local regional preview

The [Transitous Denmark configuration](https://github.com/public-transport/transitous/blob/main/feeds/dk.json)
lists a public conversion of Rejsekort & Rejseplan A/S event data. Its
HTTP-only snapshots are suitable for local comparisons. They are sampled,
may miss corrections, and must stay outside the production archive. To
replay saved snapshots locally, use the following commands.

```powershell
python ops/regional-preview.py data/first.xml data/second.xml
docker compose -f compose.mirror.yaml -f compose.regional-preview.yaml up -d --build --wait history web
```

The script writes filtered XML under ignored data/regional. The preview
loads those files at history worker startup. After adding more snapshots,
restart the local history worker. A direct Kafka feed takes precedence for
its entire dataset. Start the regular mirror without the preview overlay
to return to Kafka alone. The comparison never publishes to Kafka.

## Deployment

Push reviewed changes to main. The VPS checks GitHub every two minutes. It builds changed revisions with Docker Compose and records the commit only after the containers pass their health checks. A failed startup triggers an attempt to restore the previous Compose release. Revert a bad commit on main for a lasting rollback. Database migrations and removed services need separate handling.

Protect write access to main. Compose changes can control the Docker host. Never commit secrets, local data or production environment files.

Set DSB_MOUNT in /etc/default/dsbtrack to the volume mount point. The deployer refuses to run when that mount is missing. Git objects, release archives, the deployed revision and the reserved data directory live in its dsbtrack subfolder. Docker Snap reads build copies under /home/Github/dsbtrack-build. Docker images and logs use the existing Docker storage. Monitor disk usage and retire old archives and build copies when appropriate.

The external dsbtrack-proxy network connects only the web service to the existing Caddy proxy. Kafka and the ingester use a separate Docker network. Follow the [ingester setup](ingest/README.md) to provision the volume, Azure credentials and raw topic before the first deployment.

## Operations

    systemctl list-timers dsbtrack-deploy.timer
    journalctl -u dsbtrack-deploy.service -n 60
    systemctl start dsbtrack-deploy.service
    cd /home/Github/dsbtrack-build/current && docker compose ps

The host installs ops/deploy.sh as /usr/local/sbin/dsbtrack-deploy and the two systemd units under /etc/systemd/system. Reinstall those files manually after reviewing infrastructure changes, then run systemctl daemon-reload. The timer automatically applies application and Compose changes only.

For a new host, adjust the mount and staging paths, create the external Docker network, attach the proxy persistently, merge the Caddy fragment, install the script and units, and enable the timer with systemctl enable --now dsbtrack-deploy.timer.

For a timetable-only preview, run
`docker compose -p dsb-preview -f compose.mirror.yaml up -d --build --no-deps analytics web`
and open [the map](http://127.0.0.1:8768/map/) or
[the planner](http://127.0.0.1:8768/map/plan.html). Stop the regular mirror
first if it already occupies that port.

## Monitoring

Open [DSBTrack · Ingest and Kafka](https://dsb.jechto.com/grafana/d/dsbtrack-ingest/) and sign in. Prometheus scrapes the five SIRI receivers, NeTEx and Kafka Exporter every 15 seconds. It keeps up to 14 days or 512 MB of metrics on its own Docker volume. Kafka retains up to 365 days on the Hetzner volume. The single-partition topics have separate size limits of 35 GB for `dsb.raw` and 5 GB for `dsb.netex.changes`. See [broker provisioning](ingest/README.md#provisioning-a-fresh-host).

The source panels show uncompressed SIRI XML bytes and acknowledged Kafka batch bytes over the selected time range. Kafka totals include compressed records, batch headers and NeTEx changes. Use the volume panels for actual disk use including indexes and other files. The totals are estimates from counter increases since monitoring began. Choose a full week of samples before estimating annual growth. Optional receivers appear offline when their Compose profiles are disabled.

The dashboard shows throughput, time from Azure enqueue to completion, forwarding time, worker restarts, Kafka offsets, replicas and disk use. The enqueue-to-completion graph measures ingester freshness. It does not measure train delays. Azure and Kafka errors are logged by the worker.

For a new host, first provision a strong Grafana admin password at /home/Github/dsbtrack/monitoring/admin-password. Restrict its directory and file to UID 472. Grafana reads the bootstrap password when it creates its database. Apply ops/Caddyfile.fragment to the host proxy after the Grafana service is healthy. Prometheus and Kafka Exporter have no public listeners.

```sh
cd /home/Github/dsbtrack-build/current
docker compose ps
docker compose logs --tail 50 ingest kafka-exporter prometheus grafana
```

## DSB NeTEx history

The NeTEx worker checks dataset 242 daily by authenticated HTTPS. Failed checks are retried hourly. It temporarily downloads the national ZIP and extracts only DSB route files with rail mode, including S-trains. The published tree contains the original uncompressed XML under stable filenames and a manifest with SHA-256 checksums. The worker discards the temporary download. The live SIRI ingester remains a separate service.

On the VPS, read the current files under /mnt/HC_Volume_107803506/dsbtrack/data/netex/rail/latest. The worker mounts just the rail subdirectory through /home/Github/dsbtrack/netex. Keep the mounted data readable by UID 10001 and use the registered systemd mount unit for persistence. Opening files does not require opening the source ZIP.

Revisions are SHA-256 hashes of the file inventory. Edits to file content, including XML metadata edits, produce a reverse change. Filename export-date changes by themselves do not. For a new file the reverse operation removes it. For a changed or removed file it restores the prior content. Each previous file is gzip-compressed and split into chunks of up to 512 KiB. File-level diffs preserve exact XML. They can repeat content inside a file if the publisher changes a small part of it.

The dsb.netex.changes topic has one partition and retains up to 365 days or 5 GB. Each Kafka transaction contains the reverse file chunks and a final manifest. Read with read_committed. Record keys start with newer revision, then older revision, separated by slashes. The suffix is either manifest or the stable XML path followed by a zero-based six-digit chunk number. To undo a release, make a copy of the newer snapshot, look up its manifest, apply the remove operations and restore each gzip file by concatenating its chunks in order and decompressing. Verify against the previous manifest SHA-256 values before applying an earlier transition. Keep that previous manifest in the reconstructed tree. A retry after Kafka commit can repeat stable record keys, so keep one copy per key.

The current tree changes only after the Kafka transaction commits. Dashboard panels show the last successful check, snapshot age, scheduled DSB train and S-train departures today, XML size, worker availability and change topic offset. The departure panel uses NeTEx operating dates and counts each scheduled journey once at its origin, including departures after midnight on their local departure date.
