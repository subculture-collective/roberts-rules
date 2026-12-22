# ADR 0014: People Ask to Join and an Officer Lets Them In

## Status

Accepted

## Context

Each member needed an enrollment token from the server's operator: one command per person, valid for 15 minutes, with a participant ID that the secretary then typed in again to check them in. That cannot work for 40 people arriving at a chapter meeting, many of whom nobody expected.

The people who can say who is a member are in the room. The secretary knows them or holds the list.

## Decision

- The meeting link is the invitation. It holds the meeting's random ID and nothing secret about a person. Someone who opens it gives a name and asks to join.
- The chair or the secretary answers each request: let the person in as a voting member with one press, choose another part or an office, give them back a place they already had, or refuse. Letting someone in checks them in, stores their name and starts their session in one transaction.
- The asking browser holds a random cookie, and the server stores its hash with the request. The cookie opens nothing until an officer lets the person in. No token is ever shown to anyone or typed.
- Asking is off for a new meeting. An officer turns it on, and can turn it off again.
- When someone gives a name that already has a place, the officer sees which place it is, and whether that person is here, has left or has not arrived. Giving it back keeps its role, signs out every device that used it before and uses up its unused tokens. Removing someone does the same without letting anyone in, and also ends their linked DSA handle.
- One name belongs to one person in a meeting. Case, spacing and invisible characters do not make a different name.
- Every change to a meeting or its seats locks the meeting first, and then checks that nobody removed the person making it. Someone who was removed cannot finish what they had already sent.
- Enrollment tokens and linked DSA handles (ADR 0009) still work, and move behind "Other ways to get in".

## Consequences

- The app does not know who anyone is. A name is a claim, and the officer who lets a person in vouches for it. A vote is worth as much as that check.
- An officer can give anyone's place to another device, including the other officer's. The page names an office before they do. The person who had it is signed out at once and will notice. Reading the meeting stops within 30 seconds, when the server next checks the open connection.
- Two names that only look alike, for example with a letter from another alphabet, count as different. The officer has to notice.
- If the chair and the secretary both lose access, the operator issues a token for `chair-1` or `secretary-1`.
- Anyone with the link can see the meeting's title and whether it is taking requests, and a link to no meeting says so. ADR 0009 hid whether a meeting exists from people signing in with a handle. The random ID now carries that protection alone.
- Someone with the link can fill the queue with made-up names. It stops at 200, and an officer can close it and refuse everyone at once.
- Requests hold names. They are deleted when the person is let in, or with the first new request more than 12 hours later, or with the meeting.
