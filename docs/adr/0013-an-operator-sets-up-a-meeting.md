# ADR 0013: An Operator Sets Up a Meeting and Hands Out Two Links

## Status

Accepted. Amends ADR 0006.

## Context

ADR 0006 left creating a meeting to the operator, but there was no way to do it. `POST /api/meetings` needed a session, a session needs a meeting, and so the endpoint refused every request in the running application. The only meetings anyone could open were test fixtures.

A new meeting also had nothing to show but IDs. The page had no title, and people appeared as `delegate-1`.

## Decision

- `meeting:create` is the one way to create a meeting. An operator runs it with a title, the names of the chair and the secretary, and either a quorum for the default rules or a rules file. The HTTP endpoint is gone. The Foundation check on the organization moved into the command.
- The command initializes the meeting and prints a personal link for the chair and one for the secretary. Each link holds a single-use enrollment token, works for 24 hours unless the operator chooses otherwise, and never for more than 7 days.
- The token sits after the `#` of the link. Browsers do not send that part to a server, so it reaches no access log. The page removes it from the address bar before it draws anything, and uses it only when the person presses a button, so a link preview cannot spend it. ADR 0006 said tokens never appear in URLs; this is the one exception.
- The title, the organization's name and people's names are stored beside the journal, not in it. The journal knows people by ID. The snapshot carries the names to everyone in the meeting.

## Consequences

- Someone with access to the server is still needed for each meeting. Letting an organization's own officers create meetings needs organization accounts, which do not exist.
- Whoever opens a personal link first gets the seat. An operator should send each link to one person, in a private message. If someone else used it, the right person finds out at once, because the link no longer works. The operator then creates a new meeting.
- Names can be corrected or deleted without touching the journal. A journal exported alone does not say who anyone was.
