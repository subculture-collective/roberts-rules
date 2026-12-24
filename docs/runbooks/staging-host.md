# Staging Host Runbook

This runbook operates the disposable staging pilot only. It does not authorize real rosters, binding votes, secret ballots, or a production availability claim.

## Topology and source of truth

- Checkout and private environment: `/srv/server/projects/dsaslate-meetings-staging` on the staging host. Set `deploy/staging.env` to mode `0600` yourself: a folder with a default access list ignores the umask.
- Compose project: `dsaslate-meetings-staging`.
- Published origin: `192.0.2.56:3103`, admitted only from the edge server by a firewall rule on the staging host.
- Public route: `https://meetings-staging.dsaslate.com` through Cloudflare Tunnel and the edge-server Caddy configuration.
- Sign-in with a DSA handle: `https://app-staging.dsaslate.com`. The API reaches it through the `edge` network and publishes no port. The Foundation must list the meetings origin in `OAUTH_IDENTITY_RETURN_ORIGINS`.
- PostgreSQL data: named Compose volume; neither routine shutdown nor rollback may use `down --volumes`.

## Deploy an exact revision

The checkout on the staging host is a clone of the GitHub repository. After the change is on `main`:

```bash
ssh staging-host 'cd /srv/server/projects/dsaslate-meetings-staging && git switch main && git pull --ff-only && sed -i "s/^IMAGE_TAG=.*/IMAGE_TAG=$(git rev-parse --short HEAD)/" deploy/staging.env && make pilot-build && make pilot-up'
STAGING_URL=https://meetings-staging.dsaslate.com make pilot-smoke
STAGING_REMOTE_HOST=staging-host make pilot-test-remote
STAGING_REMOTE_HOST=staging-host SUITE_HANDLE=<test-handle> SUITE_PASSWORD=<its-password> make pilot-test-signin
```

Do not replace `deploy/staging.env`, print it, or place its values in command output. The browser gate creates unique meetings over SSH and deletes only those UUIDs.

## Inspect and operate

```bash
ssh staging-host 'cd /srv/server/projects/dsaslate-meetings-staging && make pilot-status'
ssh staging-host 'cd /srv/server/projects/dsaslate-meetings-staging && make pilot-logs'
ssh staging-host 'cd /srv/server/projects/dsaslate-meetings-staging && make pilot-down'
ssh staging-host 'cd /srv/server/projects/dsaslate-meetings-staging && make pilot-up'
```

Expected exposure is one published port for `web`; `api` and `postgres` must show container ports only. A LAN host other than the edge server must not reach `http://192.0.2.56:3103`.

## Backup and restore rehearsal

```bash
ssh staging-host 'cd /srv/server/projects/dsaslate-meetings-staging && make pilot-backup BACKUP_ID=<unique-id> BACKUP_DIR=/srv/server/backups/dsaslate-meetings-staging'
ssh staging-host 'cd /srv/server/projects/dsaslate-meetings-staging && make pilot-restore-test BACKUP_ID=<unique-id> BACKUP_DIR=/srv/server/backups/dsaslate-meetings-staging'
```

Artifacts and their directory must remain mode `0600` and `0700` respectively. The rehearsal restores only into `roberts_rules_restore_rehearsal`, compares authority-table counts, and drops that database on exit.

## How long names are kept

Staging deletes a meeting after 90 days without activity. Its journal, names, seats, sessions and handle links all go with it. Backups are kept for 14 days, so everything is gone after 104 days at most.

```bash
make pilot-retention DAYS=90            # count them
make pilot-retention DAYS=90 DELETE=1   # delete them; run this daily, after the backup
```

This period is for staging only. The command has no default, because each organization decides its own; see [the retention runbook](private-audit-retention.md).

## Roll back

1. Preserve the journal volume and private environment.
2. Set `IMAGE_TAG` in `deploy/staging.env` to the previous locally retained image tag.
3. Run `make pilot-up`; Compose recreates only changed services.
4. Run the public smoke and browser gates.
5. If ingress itself must be withdrawn, restore the timestamped pre-route Caddyfile on the edge server, validate it with `caddy validate`, and reload Caddy. Do not alter the Cloudflare wildcard route.

Never use `docker compose down --volumes`, truncate shared tables, or restore a backup over a non-empty target.

## Monitoring and escalation

The readiness monitor should request `https://meetings-staging.dsaslate.com/ready` and require HTTP 200 with `{"status":"ready"}`. Add it through the authenticated Uptime Kuma UI; do not edit `kuma.db` directly. Until that operator action is complete, use `make pilot-smoke` before and after every deployment and inspect container health on the production server.

If `/health` succeeds but `/ready` fails, stop command traffic and investigate PostgreSQL writability or primary authority. If both fail, inspect staging-host containers, the edge-only firewall, the edge server's Caddy, and Cloudflare Tunnel in that order.
