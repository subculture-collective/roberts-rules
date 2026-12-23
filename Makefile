SHELL := /usr/bin/env bash
.DEFAULT_GOAL := help
DEV_POSTGRES_PORT ?= 55433
DEV_DATABASE_URL ?= postgres://roberts_rules:change-me@localhost:$(DEV_POSTGRES_PORT)/roberts_rules?sslmode=disable
STAGING_COMPOSE ?= deploy/compose.staging.yml
STAGING_ENV ?= deploy/staging.env
STAGING_PROJECT ?= dsaslate-meetings-staging
FIXTURE_CONFIRMATION ?= staging-only
BACKUP_DIR ?= $(CURDIR)/backups
STAGING := docker compose -p $(STAGING_PROJECT) --env-file $(STAGING_ENV) -f $(STAGING_COMPOSE)
SUITE_PROJECT ?= roberts-rules-suite
SUITE_SECRETS ?= .env.suite
SUITE_CA ?= $(or $(XDG_STATE_HOME),$(HOME)/.local/state)/dsa-slate/local-ca.crt
SUITE_ORIGIN := https://meetings.slate.localtest.me:9443
SUITE := SLATE_LOCAL_CA='$(SUITE_CA)' docker compose -p $(SUITE_PROJECT) --env-file deploy/suite.env --env-file $(SUITE_SECRETS) -f deploy/compose.staging.yml -f deploy/compose.suite.yml

.PHONY: help deps dev dev-db dev-api dev-web dev-fixture dev-meeting dev-status dev-logs dev-down \
	verify fmt lint test test-db test-e2e test-e2e-ui test-e2e-install build backup-test \
	compose-config open-pilot-check pilot-config pilot-build pilot-up pilot-status \
	pilot-logs pilot-meeting pilot-retention pilot-fixture pilot-fixture-cleanup pilot-smoke pilot-test pilot-test-remote pilot-test-signin \
	pilot-down pilot-backup pilot-restore-test suite-up suite-status suite-logs suite-fixture \
	suite-fixture-cleanup suite-test suite-down

help:
	@awk 'BEGIN {FS = ":.*##"; printf "Commands:\n"} /^[a-zA-Z0-9_-]+:.*##/ {printf "  %-18s %s\n", $$1, $$2}' $(MAKEFILE_LIST)

deps:
	pnpm install --frozen-lockfile

dev: dev-db ## Start PostgreSQL, API, and web development servers
	@trap 'kill $$api_pid 2>/dev/null || true' EXIT INT TERM; \
		DATABASE_URL='$(DEV_DATABASE_URL)' pnpm --filter @subculture/roberts-rules-api dev & api_pid=$$!; \
		pnpm --filter @subculture/roberts-rules-web dev; \
		wait $$api_pid

dev-db: ## Start PostgreSQL and wait until it is healthy
	POSTGRES_PORT='$(DEV_POSTGRES_PORT)' docker compose up -d --wait postgres

dev-api: ## Start the API development server (requires dev-db)
	DATABASE_URL='$(DEV_DATABASE_URL)' pnpm --filter @subculture/roberts-rules-api dev

dev-web: ## Start the Vite development server
	pnpm --filter @subculture/roberts-rules-web dev

dev-fixture: ## Create a disposable open meeting and print enrollment tokens once
	DATABASE_URL='$(DEV_DATABASE_URL)' CONFIRM_DEV_FIXTURE=local-only pnpm --filter @subculture/roberts-rules-api dev:fixture

dev-meeting: ## Create a meeting: ARGS='--title "…" --chair "…" --secretary "…" --quorum N'
	@DATABASE_URL='$(DEV_DATABASE_URL)' pnpm --silent --filter @subculture/roberts-rules-api meeting:create $(ARGS)

dev-status: ## Show development service status
	docker compose ps

dev-logs: ## Follow PostgreSQL development logs
	docker compose logs -f postgres

dev-down: ## Stop development containers without deleting data
	docker compose down

verify: deps build fmt lint test backup-test compose-config open-pilot-check ## Run all checks

fmt:
	pnpm run format

lint:
	pnpm run lint

test:
	pnpm run test

test-db: dev-db ## Run backend tests including the ones that need PostgreSQL
	docker compose exec -T postgres psql -q -U roberts_rules -d postgres -c 'DROP DATABASE IF EXISTS roberts_rules_test' -c 'CREATE DATABASE roberts_rules_test'
	REQUIRE_DATABASE_TESTS=true TEST_DATABASE_URL='$(subst /roberts_rules?,/roberts_rules_test?,$(DEV_DATABASE_URL))' pnpm --filter @subculture/roberts-rules-api test

test-e2e: dev-db ## Run Playwright across desktop and mobile browser projects
	pnpm test:e2e

test-e2e-ui: ## Open the interactive Playwright test runner
	pnpm test:e2e:ui

test-e2e-install: ## Install Playwright browser runtimes
	pnpm test:e2e:install

pilot-config: ## Validate the staging Compose profile
	$(STAGING) config --quiet

pilot-build: pilot-config ## Build the staging application images
	$(STAGING) build

pilot-up: pilot-config ## Start or update the staging stack
	$(STAGING) up -d --wait

pilot-status: ## Show staging service status
	$(STAGING) ps

pilot-logs: ## Follow staging service logs
	$(STAGING) logs -f --tail=200

pilot-meeting: ## Create a meeting on the staging stack, with ARGS as in dev-meeting
	@$(STAGING) exec -T api node dist/meeting-create-cli.js $(ARGS)

pilot-retention: ## Count meetings with no activity for DAYS days; DELETE=1 deletes them
	@test -n "$(DAYS)"
	@$(STAGING) exec -T api node dist/meeting-retention-cli.js --days $(DAYS) $(if $(filter 1,$(DELETE)),--delete)

pilot-fixture: ## Print a disposable staging meeting URL and enrollment tokens once
	$(STAGING) exec -T -e CONFIRM_DEV_FIXTURE=$(FIXTURE_CONFIRMATION) -e DEV_WEB_ORIGIN="$$(sed -n 's/^APP_ORIGIN=//p' $(STAGING_ENV))" api node dist/dev-fixture-cli.js

pilot-fixture-cleanup: ## Delete one disposable staging meeting by exact UUID
	@test -n "$(MEETING_ID)"
	$(STAGING) exec -T -e CONFIRM_DEV_FIXTURE=$(FIXTURE_CONFIRMATION) -e DEV_WEB_ORIGIN="$$(sed -n 's/^APP_ORIGIN=//p' $(STAGING_ENV))" api node dist/dev-fixture-cleanup-cli.js "$(MEETING_ID)"

pilot-smoke: ## Check staging health, readiness, and security headers
	scripts/smoke-staging.sh "$${STAGING_URL:-$$(sed -n 's/^APP_ORIGIN=//p' $(STAGING_ENV))}"

pilot-test: ## Run the browser matrix against an already running packaged stack
	PACKAGED_URL="$${STAGING_URL:-$$(sed -n 's/^APP_ORIGIN=//p' $(STAGING_ENV))}" pnpm test:packaged

pilot-test-remote: ## Run the browser matrix against staging with fixtures managed over SSH
	@test -n "$(STAGING_REMOTE_HOST)"
	PACKAGED_URL="$${STAGING_URL:-https://meetings-staging.dsaslate.com}" \
		STAGING_REMOTE_HOST="$(STAGING_REMOTE_HOST)" \
		STAGING_REMOTE_PATH="$${STAGING_REMOTE_PATH:-/srv/server/projects/dsaslate-meetings-staging}" \
		pnpm test:packaged

pilot-test-signin: ## Test staging sign-in; needs STAGING_REMOTE_HOST, SUITE_HANDLE and SUITE_PASSWORD
	@test -n "$(STAGING_REMOTE_HOST)" && test -n "$$SUITE_HANDLE" && test -n "$$SUITE_PASSWORD"
	@SUITE_ORIGIN="$${STAGING_URL:-https://meetings-staging.dsaslate.com}" \
		STAGING_REMOTE_HOST="$(STAGING_REMOTE_HOST)" \
		STAGING_REMOTE_PATH="$${STAGING_REMOTE_PATH:-/srv/server/projects/dsaslate-meetings-staging}" \
		pnpm test:suite

pilot-backup: ## Create a private mode-0600 staging journal backup
	@test -n "$(BACKUP_ID)"
	install -d -m 0700 "$(BACKUP_DIR)"
	$(STAGING) run --rm --no-deps -T -e BACKUP_ID="$(BACKUP_ID)" -v "$(CURDIR):/workspace:ro" -v "$(BACKUP_DIR):/backups" postgres bash -c 'export DATABASE_URL="postgres://$$POSTGRES_USER:$$POSTGRES_PASSWORD@postgres:5432/$$POSTGRES_DB?sslmode=disable"; exec /workspace/scripts/backup-private-journal.sh /backups'

pilot-restore-test: ## Restore BACKUP_ID into a fixed disposable database and compare authority counts
	@test -n "$(BACKUP_ID)"
	@set -euo pipefail; \
		restore_db=roberts_rules_restore_rehearsal; \
		cleanup() { $(STAGING) exec -T postgres bash -c 'PGPASSWORD="$$POSTGRES_PASSWORD" dropdb --if-exists --username="$$POSTGRES_USER" "'"$$restore_db"'"' >/dev/null; }; \
		trap cleanup EXIT INT TERM; \
		cleanup; \
		$(STAGING) exec -T postgres bash -c 'PGPASSWORD="$$POSTGRES_PASSWORD" createdb --username="$$POSTGRES_USER" "'"$$restore_db"'"'; \
		$(STAGING) run --rm --no-deps -T -v "$(CURDIR):/workspace:ro" -v "$(BACKUP_DIR):/backups:ro" postgres bash -c 'export TARGET_DATABASE_URL="postgres://$$POSTGRES_USER:$$POSTGRES_PASSWORD@postgres:5432/'"$$restore_db"'?sslmode=disable" RESTORE_DATABASE_NAME="'"$$restore_db"'" CONFIRM_RESTORE_DATABASE="'"$$restore_db"'"; exec /workspace/scripts/restore-private-journal.sh "/backups/$(BACKUP_ID).dump" "/backups/$(BACKUP_ID).sha256"'; \
		query="SELECT (SELECT count(*) FROM meetings)||':'||(SELECT count(*) FROM meeting_events)||':'||(SELECT count(*) FROM command_decisions)||':'||(SELECT count(*) FROM meeting_sessions)||':'||(SELECT count(*) FROM meeting_enrollments)"; \
		source_counts="$$( $(STAGING) exec -T postgres bash -c 'PGPASSWORD="$$POSTGRES_PASSWORD" psql --username="$$POSTGRES_USER" --dbname="$$POSTGRES_DB" --tuples-only --no-align --command="'"$$query"'"' )"; \
		restored_counts="$$( $(STAGING) exec -T postgres bash -c 'PGPASSWORD="$$POSTGRES_PASSWORD" psql --username="$$POSTGRES_USER" --dbname="'"$$restore_db"'" --tuples-only --no-align --command="'"$$query"'"' )"; \
		test "$$source_counts" = "$$restored_counts"; \
		printf 'restore rehearsal matched authority counts: %s\n' "$$source_counts"

pilot-down: ## Stop staging containers without deleting the journal volume
	$(STAGING) down

$(SUITE_SECRETS):
	@umask 077; printf 'POSTGRES_PASSWORD=%s\nIDENTITY_LINK_KEY=%s\n' "$$(openssl rand -hex 24)" "$$(openssl rand -base64 32)" > $@

suite-up: $(SUITE_SECRETS) ## Serve this app behind the dsa-proto suite gateway with Foundation sign-in
	@test -f '$(SUITE_CA)' || { echo "Missing $(SUITE_CA): run make suite-up in dsa-proto first" >&2; exit 1; }
	@docker network inspect slate-suite >/dev/null 2>&1 || { echo "Missing Docker network slate-suite: run make suite-up in dsa-proto first" >&2; exit 1; }
	$(SUITE) up -d --build --wait
	@echo "Meetings: $(SUITE_ORIGIN)"

suite-status: ## Show suite stack status
	$(SUITE) ps

suite-logs: ## Follow suite stack logs
	$(SUITE) logs -f --tail=200

suite-fixture: ## Print a disposable suite meeting URL and enrollment tokens once
	$(SUITE) exec -T -e CONFIRM_DEV_FIXTURE=suite-test-only -e DEV_WEB_ORIGIN=$(SUITE_ORIGIN) api node dist/dev-fixture-cli.js

suite-fixture-cleanup: ## Delete one disposable suite meeting by exact UUID
	@test -n "$(MEETING_ID)"
	$(SUITE) exec -T -e CONFIRM_DEV_FIXTURE=suite-test-only -e DEV_WEB_ORIGIN=$(SUITE_ORIGIN) api node dist/dev-fixture-cleanup-cli.js "$(MEETING_ID)"

suite-test: ## Run the Foundation sign-in browser test against the running suite stack
	pnpm test:suite

suite-down: ## Remove this repository's suite containers and data; the dsa-proto stack is untouched
	$(SUITE) down --volumes

backup-test: ## Run private journal backup and restore script tests
	pnpm exec bats tests/backup-private-journal.bats tests/restore-private-journal.bats

build:
	pnpm run build

compose-config:
	docker compose config --quiet
	docker compose --env-file deploy/staging.env.example -f deploy/compose.staging.yml config --quiet
	IDENTITY_LINK_KEY=placeholder SLATE_LOCAL_CA=/dev/null POSTGRES_PASSWORD=placeholder docker compose --env-file deploy/suite.env -f deploy/compose.staging.yml -f deploy/compose.suite.yml config --quiet

open-pilot-check:
	@test -f .gitea/ISSUE_TEMPLATE/open-pilot-task.yaml
	@grep -q 'Test Command' .gitea/ISSUE_TEMPLATE/open-pilot-task.yaml
