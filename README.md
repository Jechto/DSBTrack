# DSBTrack

Independent Danish rail delay project. The public page at https://dsb.jechto.com has a web health endpoint at /healthz. A private [Go ingester](ingest/README.md) forwards Azure Service Bus messages to a single Kafka broker with 365-day retention. The web endpoint checks only the website.

## Track map

Open `/map/` to browse the railway and scheduled passenger departures. Run
`python ops/railmap.py` to refresh Banedanmark geometry and `python ops/departures.py`
to refresh the bundled [Rejseplanen GTFS](https://www.rejseplanen.info/labs/GTFS.zip)
timetable. The latter also accepts a local ZIP path. Review unmatched stops and
the reported date range before committing the new snapshot. Refresh before
the last date to keep Now available. The map uses Copenhagen time and scheduled
departures, including trips running past midnight. The train layer estimates positions every five seconds in Now
mode and follows the selected minute when browsing. Markers and route progress
interpolate from each departure to the next arrival, applying DSB delays
independently to each event and holding during station calls. Unmatched events
use the timetable. If an arrival would precede the previous departure, the
position estimate uses the scheduled running time for that leg. These are
estimates without GPS. Dashed markers indicate replacement buses and positions
without matching rails. Select a numbered group to choose a service.
Likely train joins and splits are inferred from the timetable.

The `delays` service independently reads the last six hours of `dsb.raw` on
startup and follows new DSB SIRI messages. It publishes only positive minute
offsets to a shared volume that nginx serves read-only at `/map/delays.json`.
The browser refreshes every 20 seconds. Each match requires a train number,
stop ID, local scheduled date and minute, and arrival or departure event.
DSB estimates expire after 20 minutes and recorded calls after six hours.
An unmarked time is the published schedule and does not guarantee punctuality.
The time slider does not replay historical updates. A static preview works
without the delay service.

The desktop odometer tracks the latest DSB report of a new or increased
arrival or departure delay in whole minutes. The first snapshot uses the
report age. Subsequent updates reset the timer when the browser receives
them. Improvements do not reset it.
It covers all services in the delay feed, independent of map filters. Repeated
values, cancellations and stale forecasts expiring do not reset it. The delays
worker streams the report and server timestamps at `/map/activity` over the
internal activity network. Grafana continues to track every completed message.

### Delay map

Select **Delay** in the map controls to compare ICL, IC or RE/RA sections
in each direction. The default window is the last 24 hours. Presets cover
7 or 30 rolling days, and custom dates include both selected Copenhagen
calendar dates within the past 30 days and today. The displayed window
is clipped to the available feed. Select a line or arrow for coverage,
mean, median, sample standard deviation and the reverse direction.

See the [delay history investigation](DELAY-HISTORY.md) for missing reports,
the Pendleren comparison, production checks and suggested replay tests.

The history worker independently replays up to 33 days of dsb.raw and
publishes recorded stop offsets at /map/history.json once per minute
when data changes. It uses actual times when available, otherwise DSB
expected times in recorded calls. The history worker accepts timestamps
up to 60 seconds after RecordedAtTime, inclusive, before rounding to minutes.
This tolerance does not admit EstimatedCalls or change live tracking.
Both delay workers treat omitted times as unchanged for that event.
An omission never renews a live estimate. Explicit corrections, cancellations
and accuracy flags still apply. The map joins offsets by service date,
number, station, event and scheduled minute. Each scheduled leg must fit
inside the window. Its net time is arrival delay minus departure delay,
excluding station dwell. By default each missing time uses the timetable,
so two missing reports contribute zero. This can dilute delays or create
apparent losses or recoveries. The section popup counts assumptions.
Uncheck the option in the legend to require both reports. Flagged
departures and arrivals (event kinds 2 and 3), cancelled journeys
(explicit empty event list) and nonpositive
durations are excluded. Green means a mean below −0.5 min, red above
+0.5 min, light gray within that interval and dashed gray no observations.

## Local Kafka mirror

On Windows with Docker Desktop and working SSH access to the VPS, run
these PowerShell commands from the repository root.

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

For a local preview, run docker build -t dsbtrack-preview web and docker run --rm -p 127.0.0.1:8080:8080 dsbtrack-preview.

## Monitoring

Open https://dsb.jechto.com/grafana/ and sign in to view the DSBTrack dashboard. Prometheus scrapes the Go worker and Kafka Exporter every 15 seconds. It keeps up to 14 days or 512 MB of metrics on its own Docker volume. The raw Kafka topic keeps its existing 365-day retention on the Hetzner volume.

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

The dsb.netex.changes topic has one partition and 365-day delete retention. Each Kafka transaction contains the reverse file chunks and a final manifest. Read with read_committed. Record keys start with newer revision, then older revision, separated by slashes. The suffix is either manifest or the stable XML path followed by a zero-based six-digit chunk number. To undo a release, make a copy of the newer snapshot, look up its manifest, apply the remove operations and restore each gzip file by concatenating its chunks in order and decompressing. Verify against the previous manifest SHA-256 values before applying an earlier transition. Keep that previous manifest in the reconstructed tree. A retry after Kafka commit can repeat stable record keys, so keep one copy per key.

The current tree changes only after the Kafka transaction commits. Dashboard panels show the last successful check, snapshot age, scheduled DSB train and S-train departures today, XML size, worker availability and change topic offset. The departure panel uses NeTEx operating dates and counts each scheduled journey once at its origin, including departures after midnight on their local departure date.
