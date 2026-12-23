# Roberts Rules

Roberts Rules is software for chair-led parliamentary meetings: motions,
debate, points of order, the speaking queue and votes, run from a shared live
view. It is meant for organizations that hold formal meetings under their own
rules of procedure.

It is early-stage. Meetings run as a deterministic simulation, and votes are
not secret, binding or production-ready. Do not use it for a real decision.

The project models procedure in original code and organization-specific rule
profiles. It does not bundle or reproduce prose from *Robert's Rules of Order*.

## Features

- **Meeting simulator.** Versioned commands produce an append-only meeting
  journal that can be replayed to the same result. Sample transcripts are in
  `packages/meeting-domain/fixtures/`.
- **Meeting lifecycle:** open, recess, resume and adjourn; check-in and
  check-out, alternates and quorum; adopting, following and
  changing the agenda.
- **Floor procedure:** motions (second, amend, withdraw, table, dispose), debate
  with deadlines, points of order, rulings, appeals and chair corrections. A
  meeting can take up a tabled motion again or reconsider a decision. A
  correction fixes how something was written down; the journal keeps the
  original and the draft minutes use the corrected text.
  People queue to speak for or against a motion, or in one line while there is
  no motion.
- **Voting:** counted, roll-call, weighted, plurality and ranked-choice votes.
  There is no secret ballot. In a roll call everyone sees each vote. In the
  others, participants see who voted but not how, and whoever runs the server
  can still read each ballot (ADR 0015).
- **Roles:** administrator, chair, parliamentarian, secretary, teller,
  delegate, alternate, participant, observer and technical operator, each with
  its own controls.
- **Private API** with a PostgreSQL journal, idempotent commands, strict
  command validation and access denied by default.
- **Live floor.** The web app follows the meeting over a resumable WebSocket
  event stream and reloads the full snapshot after a gap.
- **Meeting setup.** An operator creates a meeting with one command and sends
  the chair and the secretary a personal link each (ADR 0013).
- **Joining.** Everyone else opens the meeting link or its QR code, gives a name
  and asks to join. The chair or the secretary lets each person in, gives back a
  place someone lost, or removes someone (ADR 0014).
- **Draft minutes.** The chair and the secretary get minutes drafted from the
  journal, with names, times, motions, votes and attendance, to copy or print.
- **Sessions.** Being let in, a personal link or an enrollment token starts a
  revocable, meeting-scoped session. It lasts while the meeting page is in use:
  it ends after 30 idle minutes and always within 12 hours.
- **Sign in with a DSA handle.** While redeeming a token, a participant can link
  their DSA Foundation identity to that seat. Later they can sign in with the
  handle instead of asking for a new token, and get the same session cookie.
  The operator still decides who holds a seat (ADR 0009).
- **Organization name.** A meeting can name the DSA organization it belongs to.
  When the meeting is created, the Foundation must know the organization's DID,
  and the organization must not be archived or superseded. Its name is stored
  then, so reading a meeting never calls the Foundation. The name is for display
  and gives nobody a role.
- **Everything stays private.** The app publishes nothing. ADR 0003 describes
  how an approved result could become a public record later.
- **Backup and restore** scripts for the private journal.

## Quick start

You need Node.js 24 or later, pnpm and Docker with Compose.

```sh
make verify       # install, build, format, lint, tests and Compose checks
make dev          # PostgreSQL, API and web app; open http://localhost:5173
```

In a second terminal, create a disposable meeting:

```sh
make dev-fixture
```

It prints a meeting URL and single-use enrollment tokens for chair, secretary,
delegate and observer. Open `<meeting URL>#token=<token>`, or open the URL and
paste a token under **Other ways to get in**. Tokens expire after 15 minutes.
Treat them as credentials: keep them out of screenshots and committed files.

`make dev-db`, `make dev-api` and `make dev-web` start the parts separately.
The development database uses host port `55433`; change it with
`make dev DEV_POSTGRES_PORT=65432`. `make dev-down` stops the stack and keeps
the database volume. `make help` lists every target.

Browser tests run on Chromium, Firefox, WebKit and mobile Safari emulation:

```sh
pnpm test:e2e:install
pnpm test:e2e
```

## Set up a meeting

```sh
make dev-meeting ARGS='--title "December general meeting" --chair "Rosa" --secretary "Eugene" --quorum 15'
```

It prints one personal link each for the chair and the secretary, and the meeting
link for everyone else. Send each personal link to that person only, in a private
message: it is a credential, it works once, and it expires after 24 hours
(`--link-hours` accepts 1 to 168). On the packaged stack, use
`make pilot-meeting` with the same `ARGS`.

At the meeting:

1. The secretary opens their personal link and presses **Let people ask to
   join**, then shares the meeting link or shows its QR code.
2. Members open it, give their name and wait. The secretary lets each one in. A
   voting member counts toward quorum from then on.
3. Someone whose phone died asks again under the same name, and the secretary
   presses **Let back in**.
4. The chair or the secretary opens **Draft minutes** during or after the
   meeting, then copies them into a document or prints them.

If the chair and the secretary both lose access, during the meeting or when they
need the minutes later, issue a token for `chair-1` or
`secretary-1` as described under [Operator commands](#operator-commands).

`--quorum` uses the default rules: a majority decides, the chair can ask for two
thirds, a tie fails, and debate runs 10 minutes with 2 minutes for each speaker.
For other rules, copy [`deploy/rules.example.json`](deploy/rules.example.json),
edit it, and pass `--rules <file>` instead. `--rules -` reads it from standard
input:

```sh
make pilot-meeting ARGS='--title "Convention" --chair "Rosa" --secretary "Eugene" --rules -' < rules.json
```

A rules file can also have these settings, which the example leaves out:

- `"chairTakesPart": true` inside `debate` is for a small body, such as a
  steering committee. A chair who is also checked in as a voting member can then
  move, second and ask to speak like everyone else. Without it, the chair can
  only vote. The chair never raises a point of order or appeals a ruling,
  because the chair rules on them.
- `"reconsider": { "movers": "anyone", "threshold": "two-thirds" }` says who may
  move to reconsider a decision, and what that motion needs to pass. Without it,
  only someone who voted for the outcome may move it, and the usual majority
  decides. `movers` is `prevailingSide` or `anyone`; `threshold` is optional and
  names an entry in `thresholds`.

`--organization <did>` names the DSA organization the meeting belongs to.

## Operator commands

Replay a transcript through the simulator:

```sh
pnpm --silent --filter @subculture/roberts-rules-meeting-domain replay packages/meeting-domain/fixtures/completed-meeting.jsonl
```

Issue an enrollment token against a database:

```sh
DATABASE_URL='postgres://…' pnpm --filter @subculture/roberts-rules-api enrollment:issue -- --meeting <uuid> --participant <private-id> --role delegate --ttl 10
```

Revoke a participant's DSA handle links, so the handle can no longer start new
sessions:

```sh
DATABASE_URL='postgres://…' pnpm --filter @subculture/roberts-rules-api enrollment:issue -- revoke-identity-links --meeting <uuid> --participant <private-id>
```

### Sign-in test against the local Foundation

`make suite-test` signs in through a real DSA Foundation: it links a seat while
redeeming a token, drops the session cookie, signs back in with the handle, and
checks that a handle without a seat gets `401 IDENTITY_INVALID`. It needs the
dsa-proto suite stack, so CI does not run it.

1. In dsa-proto, run `make suite-up`. It serves the Foundation at
   `https://app.slate.localtest.me:9443`, writes its CA certificate to
   `${XDG_STATE_HOME:-~/.local/state}/dsa-slate/local-ca.crt`, and creates the
   test handle `registry.test`.
2. Here, run `make suite-up`. It builds the packaged images and starts them as
   Compose project `roberts-rules-suite` (`deploy/compose.suite.yml` over
   `deploy/compose.staging.yml`). The web container joins the `slate-suite`
   network as `meetings-web`, so the app is served at
   `https://meetings.slate.localtest.me:9443`. The first run writes a random
   database password and `IDENTITY_LINK_KEY` to `.env.suite`, which git ignores.
3. Run `make suite-test`.

`make suite-down` removes this repository's suite containers and data. It does
not touch the dsa-proto stack or the `slate-suite` network.

## Configuration

- `DATABASE_URL`: PostgreSQL connection for the API
- `APP_ORIGIN`: public origin of the web app
- `FOUNDATION_BASE_URL` and `IDENTITY_LINK_KEY`: turn on DSA handle sign-in.
  Set both or neither. `FOUNDATION_BASE_URL` is the HTTPS address of the DSA
  Foundation app, and `APP_ORIGIN` must then be HTTPS too.
  `IDENTITY_LINK_KEY` is at least 32 random bytes in base64
  (`openssl rand -base64 32`); keep it with the database password, never in the
  database. The link table stores only an HMAC of each DID under this key, so
  changing the key ends every link and members must redeem a new token.
  The same `FOUNDATION_BASE_URL` checks `--organization` when a meeting is
  created, with a 3-second timeout. If it is set and the Foundation cannot
  answer, the command fails and creates nothing; meetings that already exist are
  unaffected and just show no name while it is down. If it is unset (local
  development and tests), the DID is stored as given with no check and no name.
- `.env.example`: `POSTGRES_DB`, `POSTGRES_USER`, `POSTGRES_PORT` for the local
  database in `docker-compose.yml`
- `deploy/staging.env.example`: `POSTGRES_*`, `APP_ORIGIN`, `COOKIE_SECURE`,
  `PUBLISH_ADDRESS`, `WEB_PORT` and `IMAGE_TAG` for the packaged stack, and
  optionally `FOUNDATION_BASE_URL` and `IDENTITY_LINK_KEY`, plus two free
  private ranges (`PRIVATE_SUBNET`, `EDGE_SUBNET`)

The web app shows the header the DSA Slate apps share
([`@dsaslate/ui`](https://github.com/subculture-collective/dsa-proto/tree/main/packages/ui)).
Its settings are read when the web app is built, not when it runs. Pass them to
`vite` as environment variables, or to `deploy/web.Dockerfile` as build
arguments. Leave one empty or unset for the default.

- `VITE_SUITE_ORG_NAME`: the organization name in the header; default `Slate`
- `VITE_SUITE_THEME`: `dsa` for the DSA colors; default is the neutral theme
- `VITE_SUITE_APPS`: the app switcher, as a JSON array of `{"id","label","href"}`
  objects; default is Directory, Forum, Chat and Meetings with relative links.
  Use the id `meetings` for this app. A value of the wrong shape stops the page
  from loading.

## Deploy

`deploy/compose.staging.yml` runs the packaged stack: PostgreSQL, the API
image (`deploy/api.Dockerfile`) and the web image (`deploy/web.Dockerfile`,
served by nginx). Only the web port is published. Copy
`deploy/staging.env.example`, fill it in, then:

```sh
make pilot-config   # validate the Compose file
make pilot-build    # build the images
make pilot-up       # start or update the stack
make pilot-smoke    # check health, readiness and security headers
```

`make pilot-backup` and `make pilot-restore-test` back up the journal and test
a restore. `make pilot-retention DAYS=<n>` counts the meetings with no activity for
that many days, and `DELETE=1` deletes them. This stack is for testing with generated meetings, not real meeting
data.

## Project layout

- `packages/meeting-domain`: the meeting simulator (commands, events, replay)
- `backend/`: private API, event stream, sessions, operator commands and
  database migrations
- `web/`: React live-floor app (Vite)
- `tests/`: Playwright browser tests and backup script tests
- `deploy/`, `scripts/`: packaging, Compose and backup scripts
- `docs/`: design records, plans, reviews and security notes
- `CONTEXT.md`: what the project's words mean

## Contributing

Report bugs and request features in
[GitHub issues](https://github.com/subculture-collective/roberts-rules/issues).
Ask questions and share ideas in
[GitHub Discussions](https://github.com/subculture-collective/roberts-rules/discussions).
For security problems, see [SECURITY.md](SECURITY.md).

Send code as a pull request on GitHub against `main`. CI runs `make verify`
(build, format, lint, unit tests, backup tests and Compose checks) on every
pull request. [CONTRIBUTING.md](CONTRIBUTING.md) has the commit style and
project boundaries.

## License

AGPL-3.0-only. See [LICENSE](LICENSE).

Built by [SUBCULT](https://subcult.tv).
