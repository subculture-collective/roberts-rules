# Staging Host Runbook

This runbook operates the disposable staging pilot only. It does not authorize real rosters, binding votes, secret ballots, or a production availability claim.

## Topology and source of truth

- Checkout and private environment: `/srv/server/projects/roberts-rules-staging` on the staging host.
- Compose project: `roberts-rules-staging`.
- Published origin: `192.0.2.56:3042`, admitted only from the edge server by `nuc-docker-user-policy.service`.
- Public route: `https://meetings-staging.dsaslate.com` through Cloudflare Tunnel and the edge-server Caddy configuration.
- PostgreSQL data: named Compose volume; neither routine shutdown nor rollback may use `down --volumes`.

## Deploy an exact revision

From a clean, verified local checkout:

```bash
CI=true make verify
git archive <commit> | ssh staging-host 'cd /srv/server/projects/roberts-rules-staging && tar -xf -'
ssh staging-host 'cd /srv/server/projects/roberts-rules-staging && sed -i "s/^IMAGE_TAG=.*/IMAGE_TAG=<short-commit>/" deploy/staging.env && printf "%s\n" <short-commit> > REVISION && make pilot-build && make pilot-up'
STAGING_URL=https://meetings-staging.dsaslate.com make pilot-smoke
STAGING_REMOTE_HOST=staging-host make pilot-test-remote
```

Do not replace `deploy/staging.env`, print it, or place its values in command output. The browser gate creates unique meetings over SSH and deletes only those UUIDs.

## Inspect and operate

```bash
ssh staging-host 'cd /srv/server/projects/roberts-rules-staging && make pilot-status'
ssh staging-host 'cd /srv/server/projects/roberts-rules-staging && make pilot-logs'
ssh staging-host 'cd /srv/server/projects/roberts-rules-staging && make pilot-down'
ssh staging-host 'cd /srv/server/projects/roberts-rules-staging && make pilot-up'
```

Expected exposure is one published port for `web`; `api` and `postgres` must show container ports only. A LAN host other than the edge server must not reach `http://192.0.2.56:3042`.

## Backup and restore rehearsal

```bash
ssh staging-host 'cd /srv/server/projects/roberts-rules-staging && make pilot-backup BACKUP_ID=<unique-id> BACKUP_DIR=/srv/server/backups/roberts-rules-staging'
ssh staging-host 'cd /srv/server/projects/roberts-rules-staging && make pilot-restore-test BACKUP_ID=<unique-id> BACKUP_DIR=/srv/server/backups/roberts-rules-staging'
```

Artifacts and their directory must remain mode `0600` and `0700` respectively. The rehearsal restores only into `roberts_rules_restore_rehearsal`, compares authority-table counts, and drops that database on exit.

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
