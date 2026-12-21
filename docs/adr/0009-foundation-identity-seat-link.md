# ADR 0009: Foundation Identity Seat Link

## Status

Accepted

## Context

Members of an organization that uses the DSA Foundation (dsa-proto) already have an AT Protocol identity there. Today a participant can enter a meeting only by redeeming a one-time enrollment token (ADR 0006). Losing the browser session means asking the secretary for a new token.

Signing in with that identity must not weaken the existing boundaries:

- ADR 0001: the private journal is the meeting's authority, rosters and credentials never reach public records, and AT Protocol availability cannot decide meeting procedure.
- ADR 0006: sessions are meeting-scoped, revocable server records carried in an HttpOnly, SameSite=Strict, meeting-path cookie; there are no browser bearer tokens.

The Foundation's identity-only handoff returns `{did, audience, authenticatedAt, expiresIn}` to a server that exchanges a one-time code with its PKCE verifier. It proves which DID signed in, for which audience and when. It says nothing about meeting seats.

## Decision

An operator still decides who holds a seat by issuing an enrollment token. A Foundation sign-in can only link to a seat that a token has already granted, and afterwards it can stand in for a new token.

**Linking.** When a participant redeems an enrollment token, the request may also carry a Foundation identity proof (the handoff code and verifier). The server exchanges it with `@dsaslate/foundation-client`, requires the audience to equal the configured application origin and `authenticatedAt` to be no older than five minutes, and then stores a link from that DID to the redeemed seat: the meeting, participant ID and role. If the proof fails, the redemption fails as a whole and nothing is stored.

**Signing in.** Later, the session endpoint accepts an identity proof in place of a token. If the DID has an active link for that meeting, the server creates the same session a token redemption creates today: 30 minutes, the same cookie, the same revocation. A missing meeting, a missing or revoked link and a failed proof all return the same `401 IDENTITY_INVALID`, so the response does not reveal whether the meeting exists or whether the DID holds a seat in it.

**Storage.** The link table stores an HMAC-SHA-256 of the DID under a server key (`IDENTITY_LINK_KEY`, at least 32 random bytes, kept in the secret store and not in the database). It never stores the raw DID, because DIDs are public and a plain hash could be matched against a list of known members. The DID is never logged or returned in a response. Each seat has at most one active link and each DID at most one active link per meeting; linking a seat again replaces its earlier link.

**Boundaries.** The link is an access credential like an enrollment, not meeting activity. It lives in its own table outside the meeting journal, and no publication projection reads it. The operator enrollment CLI can revoke the links for a participant; revoking a link stops new sessions and existing sessions are revoked as they are today.

**Token path.** Token redemption without an identity proof works exactly as before.

General meetings that seat every member in good standing need a membership credential rather than an operator token. That is a separate decision for a later ADR, after the suite has a membership credential issuer.

## Consequences

- Operators keep full control of who holds a seat; a Foundation account alone never grants one.
- A member who has linked a seat can return after losing the browser session without a new token.
- If the Foundation is unavailable, only the convenience path stops; tokens still work, so AT Protocol availability still cannot decide meeting procedure.
- A database leak exposes HMACs that are useless without the key. If the key also leaks, an attacker can test which known DIDs held seats in which meetings, so the key is a secret on the same footing as the database password.
- Rotating `IDENTITY_LINK_KEY` invalidates every link; members redeem a new token to link again.
- Tests must show that no DID or link value appears in public publication output, logs or response bodies, and that every refusal returns the same error.
