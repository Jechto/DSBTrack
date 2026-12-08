# DSBTrack

Independent Danish rail delay project. The public page at https://dsb.jechto.com has a web health endpoint at /healthz. A private [Go ingester](ingest/README.md) forwards Azure Service Bus messages to a single Kafka broker with 365-day retention. The web endpoint checks only the website.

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
