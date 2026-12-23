# ADR 0016: A Motion Brings Another One Back

## Status

Accepted

## Context

A meeting could table a motion but never return to it, and a decision was final. Someone who wanted to come back to a question had to propose it again as a new motion. That lost its amendments, and the minutes showed two questions that had nothing to do with each other.

Bringing a motion back is itself something the meeting decides, so it needs a mover, a second and a vote.

## Decision

- There is one command, `MoveToReopen`, for both cases. The domain picks which one from how the motion ended: a tabled motion is taken up again, and an adopted or rejected one is reconsidered.
- It introduces an ordinary motion that names the other one in `reopens`. Seconding, debate, voting and withdrawal work as they do for any motion. It cannot be amended or tabled, and its vote must be yes or no.
- When it is adopted, a `MotionReopened` event returns the first motion to the floor with its text, mover and adopted amendments. Its earlier vote stays in the journal, marked as superseded, and everyone may vote again.
- A motion comes back to where it was. A main motion needs an empty floor, and a tabled amendment needs its own motion to be pending and not voted on yet. A decided amendment does not come back: people propose it again, or reconsider the motion.
- By default only someone who voted for the outcome may move to reconsider. If there was no ballot, anyone who may make a motion can, and the chair judges, because the software does not know who was on which side.
- An organization can change this with `reconsider` in its rules profile: `movers` is `prevailingSide` or `anyone`, and `threshold` names one of the profile's thresholds. The chair cannot choose another threshold for these motions.
- Withdrawn motions and votes between options do not come back. Neither does a motion to bring one back.

## Consequences

- The minutes list the motion once, with each earlier ending and vote, and when it came back.
- There is no time limit. An organization that allows reconsidering only at the same meeting gets that anyway, because a meeting never reaches into another one's journal.
- The software cannot undo what people already did because of a decision. The chair has to refuse a motion that comes too late for that.
- The chair decides whether to bring a motion back in the middle of an agenda item. The software does not check which item it belonged to.
- A profile written before this decision needs no change.
