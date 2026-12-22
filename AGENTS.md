# Agent Instructions

This repository is a TypeScript full-stack project with a Vite React frontend, Node backend, PostgreSQL, and Docker Compose. `docs/PLAN.md` is the canonical implementation roadmap.

Use Node.js 24 or newer. AT Protocol Lexicons live in `lexicons/`; regenerate committed types with `pnpm lexicons:build`. Never run the local PDS smoke command against a public host or with a non-disposable identity.

## Priorities

1. Execute one milestone at a time and keep every slice runnable and minimal.
2. Preserve Open Pilot issue and PR templates.
3. Keep generated caches, secrets, and local data out of git.
4. Update this file and `README.md` when stack conventions change. [`CONTEXT.md`](CONTEXT.md) says what the project's words mean.
5. Preserve the public/private authority boundary documented in the ADRs.
6. Decide procedure only in `packages/meeting-domain`. The page asks it with `permits`, and never repeats a rule.
7. A change to a meeting or its seats locks the meeting before any other row. When a signed-in person makes it, use `MeetingService.lock`, which also checks that nobody removed them.

The simulator models original procedural behavior; do not copy or bundle prose from *Robert's Rules of Order*. Do not describe simulation-only voting as binding, secure, or production-ready.

## Verification

Run:

```bash
make verify
```

Backend tests that need PostgreSQL are skipped unless `TEST_DATABASE_URL` is set. Run `make test-db` to include them; CI always does.

Use narrower commands only when an issue explicitly asks for a smaller check.
