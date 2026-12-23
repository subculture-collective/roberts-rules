# ADR 0015: A Browser Holds Only Its Own Ballot

## Status

Accepted

## Context

A browser follows the meeting by replaying the journal's events (ADR 0005). A `VoteCast` event says who voted and how, so every browser received every ballot. The page did not show them, but anyone could read a counted vote person by person in the browser's network panel. The page warned that votes are not secret. People still do not expect their neighbor to be able to look up how they voted.

A roll call is different: its point is that everyone hears each vote.

## Decision

- The server reduces what it sends to each person. Someone else's ballot arrives as `{ hidden: true, castAt }`, in the snapshot and in the event stream. Their own ballot and every ballot of a roll call arrive whole.
- Nobody is an exception. The chair and the tellers announce a result without seeing the ballots, because the server counts.
- The rule is in `packages/meeting-domain` (`viewState` and `viewEvent`), next to the reducer. A browser keeps running the same reducer on what it gets. A reduced state plus a reduced event equals the next state, reduced, and a test checks that after every event.
- When the server cannot tell how a vote is taken, it hides the ballot.
- A copy with hidden ballots refuses to count them. It can still say who may ask the server to.
- `MeetingService.snapshot` and `loadAfter` need to know who is asking. `MeetingService.read` returns everything and is only for the server's own use.

The journal does not change. We decided against a second kind of event for browsers, which would have needed a second reducer.

## Consequences

- This does not make a vote secret. The server, its operator and anyone who can read the database or a backup can see each ballot. ADR 0007 still says what a secret ballot would need.
- A result can still give people away. In a unanimous vote, or one with very few voters, the totals say how people voted. So can weights that differ.
- Everyone still sees who has voted and when.
- A page that was open before the server was updated keeps the ballots it already received until it is reloaded.
- The page shows each vote of a roll call while it happens. Before, only the minutes did.
