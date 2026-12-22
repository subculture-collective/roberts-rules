# ADR 0010: Sessions Last While In Use

## Status

Accepted. Changes the fixed session length and the revocation check in ADR 0006; the rest of ADR 0006 stands.

## Context

ADR 0006 gave each meeting session a fixed 30 minutes. Meetings run for hours, so every participant lost access partway through and needed a new enrollment token from an operator. At the same time, an open event stream checked its session only when it connected, so a revoked or expired session kept receiving private events until the browser disconnected.

## Decision

- A session ends after 30 minutes without use and always ends 12 hours after it was created. Any authenticated request or stream check in the last 15 minutes of its life extends it by 30 minutes, up to the 12-hour limit.
- The cookie's `Max-Age` is the 12-hour limit. The server record decides when a session ends; the cookie only has to outlive it.
- The server checks each stream's session again at every heartbeat (30 seconds). When the session has ended, it closes the stream with code `4401`, which tells the browser to ask for sign-in instead of reconnecting.

## Consequences

- An open meeting page keeps its session alive, so a participant signs in once per meeting.
- A stolen cookie can stay usable for up to 12 hours if it is used, instead of 30 minutes. Revocation still ends it at once for requests, and within one heartbeat for streams.
- Each connected browser costs one indexed session read every 30 seconds.
