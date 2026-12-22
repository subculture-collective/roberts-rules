# ADR 0011: Conflicts Follow the Floor, and the Server Keeps Time

## Status

Accepted. Replaces the same-version rule in ADR 0004; the rest of ADR 0004 stands.

## Context

ADR 0004 accepted a command only when its author had seen the latest event. Every ballot is an event, so when a room voted at once, one ballot was accepted and every other one came back as `STALE_VERSION`. In a test with 60 simultaneous ballots, 59 were refused. The chair could not close the vote while ballots were arriving.

The browser also set each command's time. A phone whose clock ran one minute fast could cast a ballot "in the future", and the chair then could not close the vote until that minute had passed.

## Decision

- The meeting state has a `floorVersion`: the version of the last event that changed the business before the meeting. Check-ins, check-outs, alternates, quorum changes, ballots, and everything about the recognition queues (joining, leaving, reordering and calling on a speaker) advance `version` but not `floorVersion`.
- A command is stale when its author had not seen the latest `floorVersion`, or claims a version the journal has not reached.
- Attendance commands are never stale because of the floor. Each names one person and is checked against the current roster.
- The server sets `occurredAt` from its own clock. A request that contains a time is refused. If the clock steps backwards, the time of the previous event is used, so journal times never decrease.
- The API keeps each meeting's state in memory and applies only the events added since. It checks that the journal still holds the last event it applied, and reads the whole journal again if not.

## Consequences

- Members can vote, queue and check in at the same moment. A double click on "Next agenda item" or a motion introduced a moment after another one is still refused.
- The chair can close a vote or start another step while ballots and queue entries arrive. A ballot that reaches the server after the vote closed is refused with an explanation.
- PostgreSQL still decides the order: commands for one meeting run one at a time under the row lock.
- Reading a snapshot no longer takes that lock, so joining participants do not hold up the floor.
