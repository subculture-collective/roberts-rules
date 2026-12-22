# Architecture Review: Could a Chapter Use This?

## Scope

Reviewed on 2026-12-21, starting from the commit before pull request #9: the rules package, the API, the meeting page, packaging and CI. The question was what stops a chapter from holding a practice meeting with this software.

This is not a security audit, and nobody has used the result in a real meeting. Votes are still simulated: not secret, not binding and not production-ready.

## The design holds

The split from ADR 0002 works and stays as it is:

- `packages/meeting-domain` decides everything about procedure. It does no I/O and reads no clock. The API, the page and the minutes all use it.
- The API stores the journal, checks who is asking and passes events on.
- The page shows what the rules allow each person and does not repeat them.

The problems were at the edges: ways to act that nothing could reach, and rules that never met a room full of people.

## What was wrong, and what changed

| Found | Changed | In |
| --- | --- | --- |
| One malformed request could stop the API. Sessions ended after 30 minutes, partway through a meeting. The PostgreSQL tests never ran in CI. | Failures stay with the request that caused them. A session lasts while it is in use (ADR 0010). CI runs the tests and fails if they would be skipped. | #9 |
| When 60 people voted at once, 59 were refused. A fast phone clock could keep a vote open. Ranked choice could elect the wrong option. A tie could not be decided. | Only a change to the floor makes a command out of date, and the server keeps time (ADR 0011). Ranked choice and ties were fixed. | #10 |
| The page offered actions the rules always refused, and hid others. The chair could not call on a speaker. | The page asks the rules, through `permits`, what each person may do now. | #11 |
| An officer lost their vote and did not count toward quorum. | The seat decides who votes, not the office (ADR 0012). | #12 |
| Nothing outside the test fixtures could create a meeting. People appeared as IDs. | One operator command creates a meeting and prints two personal links. Meetings have titles and people have names, kept outside the journal (ADR 0013). | #13 |
| Each member needed a token issued by hand, valid for 15 minutes. | People open one link or QR code and ask to join, and an officer lets them in (ADR 0014). | #14 |
| The record of a meeting was readable only by software. | The chair and the secretary get draft minutes to copy or print. | #15 |

A second reviewer checked #14 and found eleven problems, all fixed there. The one that matters beyond it: an officer who had just been removed could finish a request already on its way. Every change now locks the meeting first, then checks that nobody removed the person making it. New code that changes a meeting for a signed-in person must start with `MeetingService.lock`.

## Decided against

- **Accounts.** The secretary knows who is a member. A name at the door and a person who vouches for it suit a chapter better than passwords, and DSA sign-in stays available (ADR 0009).
- **A form for creating meetings.** That would need someone to be signed in before any meeting exists. An operator's command is enough for a pilot.
- **Work on the publication packages.** Nothing calls them. See #25.

## Before a pilot

1. Hold a practice meeting on real phones (#16).
2. Decide where it runs and who operates it. The packaged stack is documented for generated meetings, and a real one holds real names. Settle how long they are kept and who can read the database.
3. Compare the default rules with the chapter's own: quorum, two-thirds votes, ties and speaking time. `deploy/rules.example.json` is the starting point.
4. Tell members that votes are not secret. Until #17 is done, any member's browser receives every ballot.

## Left to do

| Priority | Issue |
| --- | --- |
| Before relying on it | #17 stop sending everyone each ballot |
| Procedure a chapter will miss | #18 tabled and reconsidered motions, #19 changing the agenda, #20 speaking when no motion is pending |
| Useful | #21 a chair who debates, #22 correcting mistakes, #23 an unused setting |
| Later | #24 archived organizations, #25 the publication packages |
