# DSBTrack

Independent Danish rail delay project. The first release serves a public project page at https://dsb.jechto.com and a plain-text health endpoint at /healthz. No train credentials or live data are used.

## Deployment

Push reviewed changes to main. The VPS checks GitHub every two minutes. It builds changed revisions with Docker Compose and records the commit only after the containers pass their health checks. A failed startup triggers an attempt to restore the previous Compose release. Revert a bad commit on main for a lasting rollback. Database migrations and removed services need separate handling.

Protect write access to main. Compose changes can control the Docker host. Never commit secrets, local data or production environment files.

Set DSB_MOUNT in /etc/default/dsbtrack to the volume mount point. The deployer refuses to run when that mount is missing. Git objects, release archives, the deployed revision and the reserved data directory live in its dsbtrack subfolder. Docker Snap reads build copies under /home/Github/dsbtrack-build. Docker images and logs use the existing Docker storage. Monitor disk usage and retire old archives and build copies when appropriate.

The external dsbtrack-proxy network connects only the web service to the existing Caddy proxy. Keep future brokers and databases on a separate internal network. Before adding Kafka, provision and verify persistent storage on the project volume. A normal named Docker volume will use the host's default Docker disk.

## Operations

    systemctl list-timers dsbtrack-deploy.timer
    journalctl -u dsbtrack-deploy.service -n 60
    systemctl start dsbtrack-deploy.service
    cd /home/Github/dsbtrack-build/current && docker compose ps

The host installs ops/deploy.sh as /usr/local/sbin/dsbtrack-deploy and the two systemd units under /etc/systemd/system. Reinstall those files manually after reviewing infrastructure changes, then run systemctl daemon-reload. The timer automatically applies application and Compose changes only.

For a new host, adjust the mount and staging paths, create the external Docker network, attach the proxy persistently, merge the Caddy fragment, install the script and units, and enable the timer with systemctl enable --now dsbtrack-deploy.timer.

For a local preview, run docker build -t dsbtrack-preview web and docker run --rm -p 127.0.0.1:8080:8080 dsbtrack-preview.
