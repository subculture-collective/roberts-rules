import type { MeetingEvent, MeetingState, VoteState } from './types.js'

type Ballot = VoteState['ballots'][string]

/**
 * What one person's browser may hold (ADR 0015). Everyone may see who has voted. How someone voted is for
 * that person, unless the vote is a roll call.
 *
 * A browser replays events on its own copy, so both functions have to hide the same things:
 * a reduced state plus a reduced event is the same as the next state, reduced.
 */
export function viewState(state: MeetingState, viewerId: string): MeetingState {
  return {
    ...state,
    votes: Object.fromEntries(Object.entries(state.votes).map(([id, vote]) => [id, {
      ...vote,
      ballots: Object.fromEntries(Object.entries(vote.ballots).map(([voterId, ballot]) => [voterId, viewBallot(ballot, voterId, viewerId, vote)])),
    }])),
    // Holds every event so far, ballots included. Only the server needs it, to answer a repeated command.
    processedCommands: {},
  }
}

/** `votes` says how each vote is taken. A ballot in a vote it does not hold stays hidden. */
export function viewEvent(event: MeetingEvent, viewerId: string, votes: MeetingState['votes']): MeetingEvent {
  if (event.type !== 'VoteCast') return event
  const { voteId, voterId, ballot } = event.payload
  return { ...event, payload: { voteId, voterId, ballot: viewBallot(ballot, voterId, viewerId, votes[voteId]) } }
}

function viewBallot(ballot: Ballot, voterId: string, viewerId: string, vote: VoteState | undefined): Ballot {
  return voterId === viewerId || vote?.method === 'rollCall' ? ballot : { hidden: true, castAt: ballot.castAt }
}
