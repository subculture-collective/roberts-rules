# Words this project uses

The code, the journal and the page name some things differently. Use these meanings.

| Word | Meaning | Not |
| --- | --- | --- |
| **Seat** | How a person takes part, as the journal records it: voting member, alternate, guest or observer. Only a seat decides who may move, speak and vote (ADR 0012). | An office |
| **Office** | A job in the meeting: chair, secretary, teller or parliamentarian. It comes from the person's session, so it can change without a new seat. One person can hold an office and a seat. | A seat |
| **Officer** | The chair or the secretary. They let people in and draft the minutes. | Anyone with an office |
| **`delegate`** | A voting member. The page says "Voting member". | A convention delegate only |
| **`participant`** | A guest who does not vote. The page says "Guest". A `participantId` is anyone's ID, whatever their seat. | Everyone present |
| **Journal** | The meeting's ordered events. It holds participant IDs and never names. Everything the page shows about procedure is replayed from it (ADR 0002). | A log |
| **Command** | What someone asks the meeting to do. The rules accept it, which adds events, or refuse it with a reason. | An event |
| **The floor** | The business before the meeting now: the motion, its debate and its vote. A command is out of date only when the floor changed (ADR 0011). | The journal's version |
| **Hidden ballot** | Someone else's ballot in a browser's copy of the meeting: it says that they voted, not how (ADR 0015). The journal holds the real one. | A secret ballot |
| **Rules profile** | One organization's settings: quorum, thresholds, ways to vote, ties and time limits. A meeting keeps the profile it started with. | *Robert's Rules of Order* |
| **Correction** | A fix to how something was written down, by the chair or the parliamentarian, with a reason. The journal keeps the original. | A new decision, which needs a motion |
| **Disposition** | The sentence that says how a motion ended. | The vote's result |
| **Personal link** | A link that lets one person in once (ADR 0013). | The meeting link, which everyone shares |
| **Enrollment token** | The credential inside a personal link, or one an operator issues by hand. | A session |
