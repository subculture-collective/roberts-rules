# Roberts Rules Implementation Plan

> **For agentic workers:** Execute one milestone at a time. Keep each pull request independently runnable, preserve the Open Pilot templates, and run `make verify` before handoff. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a chair-led parliamentary-meeting platform whose first usable artifact is a deterministic, auditable procedural simulator.

**Architecture:** A pure TypeScript meeting aggregate accepts versioned commands and emits an append-only event journal. The API and the PWA consume that aggregate; they do not encode procedure themselves. Public organization identity and approved outcomes may be published, while rosters, attendance, deliberation, credentials, and ballots stay private by default.

**Tech Stack:** pnpm workspaces, TypeScript, Node.js, Vitest, fast-check, Vite React, PostgreSQL, Docker Compose, and GitHub Actions.

---

## Current State

- [x] The source is `subculture-collective/roberts-rules` on GitHub, and work is integrated on `main` through pull requests.
- [x] The generated baseline has Node/TypeScript, Vite React, PostgreSQL, Docker Compose, Open Pilot templates, and `make verify`.
- [x] The generated template identity has been replaced in code, package metadata, Compose configuration, and project documentation.
- [x] The meeting-domain simulator implements all planned commands, strict replay, canonical output, JSONL fixtures, non-secret voting strategies, and property-based invariants.
- [x] The live command API, resumable event stream, meeting-scoped sessions and role-aware PWA controls are implemented. The unused publication packages were removed (#25); ADR 0003 keeps their design.
- [x] The browser entry point redeems or restores meeting-scoped sessions and connects the role-aware live floor to the authoritative journal.
- [x] A disposable staging deployment runs on the staging host behind the edge server and Cloudflare, with edge-only origin access, scoped backups, tested restart recovery, and public multi-browser validation.
- [x] A chapter can set up a meeting, let people join from one link, run it and draft its minutes (Milestone 8).
- [ ] No cryptographically secure secret-ballot system or reviewed 1,500-client LAN appliance exists yet.

`docs/PLAN.md` is the canonical roadmap. `README.md` must link here once the project identity is adapted. Do not create a duplicate root-level plan.

## Product and Safety Boundaries

The system supports organizations conducting chair-led deliberation. It models original procedural behavior and versioned organization rules; it does not bundle or reproduce Robert's Rules of Order prose.

- The chair controls recognition, rulings, and exceptional overrides. Overrides require a reason and are visible in the event journal.
- The system preserves history. Corrections append compensating events; they never rewrite earlier events.
- A deterministic meeting journal is the procedural source of truth. Browser state, clocks, and WebSocket delivery are never authoritative.
- All implemented voting methods are explicitly non-secret and simulation-only. Do not describe them as binding, secure, or production-ready.
- ElectionGuard-compatible ballots and reviewed 1,500-client LAN operations are later implementation milestones and must not be silently inferred from completed design documents.

## Target File Structure

The bootstrap milestone changes the generated baseline. The simulator milestone adds a single isolated workspace package.

| Path | Responsibility |
| --- | --- |
| `package.json` | Workspace scripts and `@subculture/roberts-rules-*` identity. |
| `pnpm-workspace.yaml` | Adds `packages/*` alongside `backend` and `web`. |
| `packages/meeting-domain/src/index.ts` | Sole public exports for the procedural aggregate. |
| `packages/meeting-domain/src/types.ts` | Branded identifiers, commands, events, state, decisions, and stable rejection codes. |
| `packages/meeting-domain/src/decide.ts` | Command validation and event production; no I/O or wall-clock reads. |
| `packages/meeting-domain/src/reduce.ts` | Deterministic state projection from an event journal. |
| `packages/meeting-domain/src/canonical.ts` | Canonical JSON serialization used by replay tests and the CLI. |
| `packages/meeting-domain/src/cli.ts` | JSON-lines transcript replay command. |
| `packages/meeting-domain/test/*.test.ts` | Table-driven behavior and property-based invariant coverage. |
| `packages/meeting-domain/fixtures/*.jsonl` | Readable meeting command transcripts. |
| `docs/adr/0001-public-atproto-private-meeting-authority.md` | Publication and privacy boundary. |
| `docs/adr/0002-event-sourced-chair-controlled-procedure.md` | Aggregate ownership, replay, and override decision. |

## Milestone 0: Adapt the Generated Baseline

**Outcome:** The repository is visibly and mechanically a Roberts Rules project while retaining the generated stack and Open Pilot templates.

- [x] Replace generated package names with `@subculture/roberts-rules`, `@subculture/roberts-rules-api`, and `@subculture/roberts-rules-web` in the root, backend, and web manifests.
- [x] Change PostgreSQL database defaults, Compose service labels, container names, and `.env.example` values from generic `app` names to `roberts_rules` names.
- [x] Rename `.gitea/workflows/template-check.yml` to `.gitea/workflows/verify.yml`; preserve its `make verify` job and update its displayed name to `verify`.
- [x] Replace the generated landing-page copy with an honest project overview, the simulator-first status, the public/private boundary, and `make verify`.
- [x] Update `README.md`, `AGENTS.md`, `SECURITY.md`, `CONTRIBUTING.md`, `docs/README.md`, and `docs/reference/stack.md`; remove template-maintenance and template-creation guidance that no longer applies.
- [x] Replace the repository license and all license references with AGPL-3.0-only after confirming the desired license text is present.
- [x] Preserve `.gitea/ISSUE_TEMPLATE/open-pilot-task.yaml` and `.gitea/PULL_REQUEST_TEMPLATE.md` unchanged except for project-specific examples where useful.
- [x] Run `make verify` and commit only this adaptation plus the roadmap and ADRs.

## Milestone 1: Deterministic Meeting Domain

**Outcome:** A pure package can replay a command transcript into the same canonical state and journal on every run.

### 1.1 Public Contract

- [x] Create `packages/meeting-domain/package.json`, `tsconfig.json`, and a Vitest configuration consistent with `backend` and `web`.
- [x] Define `RulesProfile` with `id`, `version`, `quorum`, `debate`, `voteMethods`, `tiePolicy`, and organization `overrides` fields. Rules data is an input, never a hidden global.
- [x] Define `MeetingState` with `phase`, `version`, `agenda`, `attendance`, `quorum`, `motions`, `recognitionQueues`, `debate`, `pointsOfOrder`, `votes`, `outcomes`, and processed-command decisions.
- [x] Define the closed `MeetingRole` union: `administrator`, `chair`, `parliamentarian`, `secretary`, `teller`, `delegate`, `alternate`, `participant`, `observer`, and `technicalOperator`.
- [x] Define `CommandEnvelope` as `{ id, expectedVersion, actorId, role, occurredAt, command }`. Define commands as a discriminated union with a literal `type` field.
- [x] Define `MeetingEvent` as `{ id, type, aggregateVersion, occurredAt, causationId, payload }`. Define `Decision` as either `{ accepted: true, events }` or `{ accepted: false, code, explanation }`.
- [x] Export a stable rejection-code union including `STALE_VERSION`, `DUPLICATE_COMMAND`, `ROLE_FORBIDDEN`, `INVALID_PHASE`, `QUORUM_REQUIRED`, `NO_ACTIVE_QUESTION`, `ACTIVE_QUESTION_EXISTS`, `INVALID_PARENT`, `ALREADY_QUEUED`, `ALREADY_VOTED`, and `INVALID_COMMAND`.

### 1.2 Commands and Events

- [x] Support meeting lifecycle commands: `InitializeMeeting`, `OpenMeeting`, `RecessMeeting`, `ResumeMeeting`, and `AdjournMeeting`.
- [x] Support agenda commands: `AdoptAgenda` and `AdvanceAgenda`.
- [x] Support attendance commands: `CheckInParticipant`, `CheckOutParticipant`, and `ActivateAlternate`.
- [x] Support floor commands: `JoinRecognitionQueue`, `WithdrawRecognitionQueue`, `ReorderRecognitionQueue`, `IntroduceMotion`, `SecondMotion`, `AmendMotion`, `WithdrawMotion`, `TableMotion`, and `DisposeMotion`.
- [x] Support debate and parliamentary commands: `OpenDebate`, `CloseDebate`, `RaisePointOfOrder`, `RuleOnPointOfOrder`, `AppealRuling`, and `RecordAppealOutcome`.
- [x] Support non-secret simulator vote commands: `OpenVote`, `CastVote`, `CloseVote`, and `RecordVoteOutcome`.
- [x] Support `ApplyChairCorrection` only for a chair or parliamentarian and require a non-empty reason plus a semantically matching affected-event reference in the command payload.
- [x] For every currently supported accepted command, emit one or more immutable events with strictly consecutive aggregate versions. Include a `QuorumChanged` event when attendance changes whether quorum is met.

### 1.3 Reducer and Decision Rules

- [x] Implement `createInitialState(profile)` and `reduce(state, event)` without database access, HTTP calls, random IDs, or `Date.now()`.
- [x] Implement `decide(profile, state, envelope)` to first return the previously stored accepted decision for an already processed command ID, then reject a mismatched expected version before applying command-specific checks. Durable rejected-attempt deduplication belongs to the future command store because rejections do not enter the meeting journal.
- [x] Require the appropriate role and phase for every command. Require an in-quorum state for agenda adoption, floor recognition, motion handling, debate, and voting; allow reasoned compensating corrections after initialization without quorum.
- [x] Allow only one active floor question, debate session, and vote at a time. An amendment must refer to an active motion and must not create a parent cycle.
- [x] Allow one active recognition-queue entry per participant per queue and one accepted ballot per participant per vote question.
- [x] Store debate timing as timezone-qualified ISO-8601 deadlines from the command payload. Clients calculate display countdowns only; decisions compare recorded timestamps without ambient time or timezone state.
- [x] Implement chair corrections as new compensating events. A correction must name a semantically matching affected event or prior same-target correction and preserve the original event journal unchanged.

### 1.4 CLI and Fixtures

- [x] Add `pnpm --silent --filter @subculture/roberts-rules-meeting-domain replay <fixture>` to read an explicit profile header followed by one JSON command envelope per line and write canonical `state`, `events`, and `decisions` JSON to standard output.
- [x] Reject malformed transcripts with a non-zero exit code and a line-numbered error on standard error; never write partial JSON output after a malformed input line.
- [x] Add fixtures for an ordinary main motion with counted vote, amendment plus debate, point of order plus appeal, quorum loss and restoration, alternate activation, a reasoned correction, invalid/stale rejection, and completed-meeting replay.

### 1.5 Tests and Acceptance

- [x] Add behavior-driven Vitest coverage across every command family, with shared rejection coverage for phase, role, quorum, stale versions, malformed input, and procedural invariants.
- [x] Add `fast-check` properties proving: replay of a fixed journal yields byte-equivalent canonical state; accepted aggregate versions are strictly monotonic; motion parents are acyclic; queue entries are unique; duplicate command IDs are idempotent; and a participant receives at most one accepted vote per question.
- [x] Assert substantive final behavior for every fixture and run each fixture twice to prove byte-identical canonical output.
- [x] Run `make verify`. A passing result is required before merging the milestone.

## Milestone 2: Private Authority and Public Approved Artifacts

**Outcome:** Organization identity and approved meeting artifacts have clear AT Protocol records without exposing private meeting data.

The executable task sequence, file map, contracts, tests, and production-release gate are in [the Milestone 2 implementation plan](plans/2026-07-10-milestone-2-public-artifacts.md).

- [x] Define and locally validate experimental Lexicons for a public rule profile, meeting manifest, approved outcome, and shared strong references.
- [x] Add a pure allowlist-based projection package and prove private meeting sentinels cannot enter serialized public artifacts.
- [x] Require chair or secretary approval of the exact immutable projection before creating an idempotent publication job.
- [x] Add an AT Protocol repository adapter with collection-specific permissions, required validation, fake-transport integration tests, and an opt-in local-PDS smoke harness.
- [x] Record the production namespace/release gate and the private credential handoff; do not contact a production PDS in this milestone.
- [x] Run `make verify` after every slice and mark the milestone complete only when the linked acceptance gate passes.

## Milestone 3: Live Floor

**Outcome:** A private real-time PWA and API submit domain commands and project the authoritative event stream.

Milestone 3 is intentionally split into independently verified vertical slices. Begin with [Milestone 3A: Durable Private Command API](plans/2026-07-10-milestone-3a-durable-command-api.md); plan resumable delivery and the role-specific PWA only after that journal boundary is merged.

The next slice is [Milestone 3B: Resumable Meeting Event Stream](plans/2026-07-10-milestone-3b-resumable-event-stream.md).

The read-only client and dashboard slice is [Milestone 3C: Live Floor Projection](plans/2026-07-10-milestone-3c-live-floor-projection.md).

Authentication before command controls is [Milestone 3D: Meeting-Scoped Sessions](plans/2026-07-10-milestone-3d-meeting-sessions.md).

Milestone 3D is complete: single-use enrollment, revocable meeting-scoped sessions, cookie principal resolution, origin checks, and logout are implemented. Hardware-backed device binding remains a later hardening gate.

The first authenticated command controls are [Milestone 3E: Credential-Backed Command Controls](plans/2026-07-10-milestone-3e-command-controls.md).

The remaining live-floor command families are [Milestone 3F: Complete Live Floor Controls](plans/2026-07-10-milestone-3f-complete-live-floor.md).

- [x] Add a meeting command API that loads the latest journal, calls `decide`, appends accepted events atomically, and returns the decision through a deny-by-default principal boundary.
- [x] Add a WebSocket event stream that is resumable from aggregate version and treats reconnect delivery as at-least-once.
- [x] Add role-aware chair, secretary, parliamentarian, delegate, alternate, observer, and operator presentation that renders projected state only; command controls remain gated.
- [x] Implement journal-backed attendance presence, quorum display, recognition queues, agenda, motions, debate deadlines, parliamentary procedure, and non-secret simulator votes as clients of the event journal.
- [x] Add optimistic-concurrency and reconnect tests. The client refreshes from the authoritative journal after a stale-version response and does not mutate projection state optimistically.

## Milestone 4: Voting and Cryptographic Ballots

**Outcome:** Voting methods are introduced in increasing assurance order; secret ballots are not represented as secure until independently reviewed.

The non-secret simulator strategy work is [Milestone 4A: Auditable Voting](plans/2026-07-10-milestone-4a-auditable-voting.md). Threshold remains a snapshotted binary decision rule; counted, weighted, and roll-call are binary accounting modes, while plurality and ranked-choice are candidate-selection modes.

Milestone 4A is complete. These methods are non-secret procedural simulations: voter-keyed ballots, weight snapshots, rankings, and tally inputs remain in the private meeting journal. They are auditable and deterministic, but are not cryptographically secret, secure elections, or binding production ballots.

The secret-ballot design gate is [Milestone 4B: Secret-Ballot Security Architecture](plans/2026-07-10-milestone-4b-secret-ballot-security.md). This milestone produces security documentation only; it does not authorize or implement a `secret` vote method.

Milestone 4B's design artifacts are [ADR 0007](adr/0007-electionguard-compatible-secret-ballot-boundary.md), the [secret-ballot threat model](security/secret-ballot-threat-model.md), and the [ceremony, recovery, and independent-review gate](security/secret-ballot-ceremonies.md). The design is complete, but implementation remains prohibited until every mandatory review item has durable independent evidence and an implementation ADR supersedes the design-only gate.

- [x] Add counted, weighted, roll-call, threshold, plurality, and ranked-choice vote strategies behind the domain's `voteMethods` profile field.
- [x] Keep tally inputs and outcome computation auditable through private event records and deterministic test vectors.
- [x] Design an ElectionGuard-compatible secret-ballot boundary, threat model, ceremony, recovery process, and independent security-review gate before implementing secret ballots.

## Milestone 5: LAN Appliance and Optional WAN Gateway

**Outcome:** Deployment is designed and load-tested for a primary/standby local appliance serving at least 1,500 connected clients.

Operational authority and recovery are [Milestone 5A: LAN Appliance Operations](plans/2026-07-11-milestone-5a-lan-operations.md). Reproducible capacity testing will follow as a separate Milestone 5B plan after the readiness and recovery contracts exist.

Authenticated event-stream capacity and failure testing are [Milestone 5B: Event-Stream Load](plans/2026-07-11-milestone-5b-event-stream-load.md).

The accepted authority topology is [ADR 0008: Primary/Standby LAN Authority](adr/0008-primary-standby-lan-authority.md). The current single-node Compose stack remains development-only until the production replication and fencing profile is implemented and rehearsed.

- [x] Define primary/standby replication, failover, backup, restore, and audit-retention runbooks.
- [x] Build a reproducible load test for 1,500 simultaneous event-stream clients and publish measured limits, host specification, and failure behavior.
- [x] Treat the WAN gateway as optional and isolate it from private LAN meeting authority.

## Milestone 6: Usable Authenticated Meeting Session

**Outcome:** A developer can create a disposable meeting, redeem a scoped enrollment in the browser, and exercise the live floor across multiple role-specific clients.

The completed implementation sequence and acceptance boundary are in [the Milestone 6 implementation plan](plans/2026-07-11-milestone-6-usable-meeting-session.md).

- [x] Add current-session discovery and same-origin development proxying without broadening the cookie scope.
- [x] Route `/meetings/:meetingId` through paste-only enrollment into the authoritative snapshot and resumable event stream.
- [x] Compose role-aware command controls, reconnect behavior, and logout around the server-resolved meeting principal.
- [x] Add disposable local fixtures and multi-browser Playwright coverage for chair, delegate, observer, and mobile flows.
- [x] Keep all voting explicitly non-secret, simulation-only, non-binding, and outside the secret-ballot implementation gate.

## Milestone 7: Staging Host Pilot

**Outcome:** Operators can deploy and validate an exact application revision on the staging host through the edge server and Cloudflare without exposing PostgreSQL or the API directly.

The implementation and evidence are in [the Milestone 7 staging plan](plans/2026-07-11-milestone-7-staging-host.md). Day-two commands and rollback are in [the staging runbook](runbooks/staging-host.md).

- [x] Package pinned, unprivileged production API and web images and validate the deployment profile.
- [x] Publish only the web proxy on the staging host's edge-only address and allow that port only from the edge server.
- [x] Terminate public TLS through the existing Cloudflare Tunnel and the edge server's Caddy route.
- [x] Rehearse mode-`0600` backup/restore, volume-preserving restart recovery, and scoped fixture cleanup.
- [x] Validate the public authenticated flow in Chromium, Firefox, WebKit, and mobile Safari without credential-bearing browser artifacts.
- [ ] Add an authenticated Uptime Kuma monitor for the public readiness endpoint; this requires an operator session and must not be implemented through direct live-database edits.
- [ ] Repeat the 1,500-client, replication, fencing, and failure drills on reviewed final hardware before making any production capacity or availability claim.

## Milestone 8: Chapter Pilot

**Outcome:** A chapter can hold a practice meeting from start to minutes with one command from an operator and no help from a developer.

The findings and decisions are in [the 2026-12-21 architecture review](reviews/2026-12-21-architecture-review.md). GitHub issues track what is left.

- [x] Keep the API, event streams and sessions up through a whole meeting (ADR 0010).
- [x] Accept ballots that arrive together, and keep time on the server (ADR 0011).
- [x] Offer each person only what the rules allow them now.
- [x] Let a seat decide who votes, whatever office the person holds (ADR 0012).
- [x] Create a meeting with one operator command (ADR 0013).
- [x] Let people ask to join from the meeting link, with an officer at the door (ADR 0014).
- [x] Draft the minutes from the journal.
- [ ] Rehearse a whole meeting on real phones ([#16](https://github.com/subculture-collective/roberts-rules/issues/16)).
- [x] Stop sending each person's ballot to everyone else ([#17](https://github.com/subculture-collective/roberts-rules/issues/17)).
- [x] Let people speak while no motion is pending, and settle a point of order at any time ([#20](https://github.com/subculture-collective/roberts-rules/issues/20)).
- [x] Change the agenda after it is adopted ([#19](https://github.com/subculture-collective/roberts-rules/issues/19)).
- [x] Take up a tabled motion again and reconsider a decision (ADR 0016).
- [x] Let the chair of a small body take part in debate, if its rules say so ([#21](https://github.com/subculture-collective/roberts-rules/issues/21)).
- [x] Correct a motion's text or outcome, or an agenda title, from the page ([#22](https://github.com/subculture-collective/roberts-rules/issues/22)).
- [ ] Hold a practice meeting with a chapter.

## Architecture Decision Records

- [x] Add `docs/adr/0001-public-atproto-private-meeting-authority.md` with status `Accepted`. Record that public organization identity, rule profiles, manifests, and approved aggregate outcomes may use AT Protocol; rosters, participation, credentials, deliberation, and ballots remain private.
- [x] Add `docs/adr/0002-event-sourced-chair-controlled-procedure.md` with status `Accepted`. Record one deterministic meeting aggregate, append-only events, chair authority, reasoned compensating corrections, and replayable state.
- [x] Update `docs/adr/README.md` with links to both accepted records.

## Delivery Checklist

- [x] Make each implementation slice a separate branch and focused pull request. Do not mix a later milestone into an earlier one.
- [x] Preserve Open Pilot issue and PR templates on every branch.
- [x] Run `make verify` locally before each pull-request handoff and report the exact result.
- [x] Wait for GitHub Actions before merging. If the runner is unavailable, leave the verified PR open and report the operational blocker; do not bypass CI.
- [x] After merge, confirm the remote default branch, repository metadata, public visibility, labels, active verification workflow, and non-force-push protection on `main`.
