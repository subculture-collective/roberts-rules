import { beforeEach, describe, expect, it } from 'vitest'

import { createInitialState, decide, permits, reduce, viewEvent, viewState, type MeetingCommand, type MeetingEvent, type MeetingRole, type MeetingState, type RulesProfile, type VoteMethod } from '../src/index.js'

const profile: RulesProfile = {
  id: 'chapter', version: 1, quorum: { type: 'fixed', minimum: 1 }, debate: { defaultDurationSeconds: 600 },
  voteMethods: ['counted', 'rollCall', 'weighted', 'plurality', 'rankedChoice'],
  motionThreshold: { numerator: 1, denominator: 2, basis: 'votesCast' }, tiePolicy: 'motionFails', overrides: { quorumIndependentActions: [] },
}
const optionIds = ['Park', 'Beach', 'Lake']
const opening: Record<VoteMethod, object> = { counted: {}, rollCall: {}, weighted: { weights: { ana: 1, ben: 2, cam: 1 } }, plurality: { optionIds }, rankedChoice: { optionIds } }
const ballots: Record<VoteMethod, object[]> = {
  counted: [{ choice: 'yes' }, { choice: 'no' }, { choice: 'yes' }], rollCall: [{ choice: 'yes' }, { choice: 'no' }, { choice: 'yes' }],
  weighted: [{ choice: 'yes' }, { choice: 'no' }, { choice: 'yes' }], plurality: [{ optionId: 'Park' }, { optionId: 'Lake' }, { optionId: 'Park' }],
  rankedChoice: [{ ranking: ['Park'] }, { ranking: ['Lake', 'Park'] }, { ranking: ['Beach', 'Park'] }],
}

let state: MeetingState
/** What each browser holds: a reduced snapshot from the start, then reduced events. */
let copies: Record<string, MeetingState>
let journal: MeetingEvent[]
let sequence: number

function send(actorId: string, role: MeetingRole, command: MeetingCommand): void {
  sequence += 1
  const decision = decide(profile, state, { id: `c${sequence}`, expectedVersion: state.version, actorId, role, occurredAt: new Date(Date.UTC(2026, 11, 23, 19) + sequence * 1_000).toISOString(), command })
  if (!decision.accepted) throw new Error(`${command.type}: ${decision.explanation}`)
  for (const event of decision.events) {
    state = reduce(state, event)
    journal.push(event)
    for (const [viewer, copy] of Object.entries(copies)) {
      copies[viewer] = reduce(copy, viewEvent(event, viewer, state.votes))
      expect({ ...copies[viewer], processedCommands: {} }).toEqual(viewState(state, viewer))
    }
  }
}

function holdVote(method: VoteMethod): void {
  send('chair', 'chair', { type: 'OpenVote', voteId: 'v', motionId: 'm', method, ...opening[method] } as MeetingCommand)
  for (const [index, voter] of ['ana', 'ben', 'cam'].entries()) send(voter, 'delegate', { type: 'CastVote', voteId: 'v', ...ballots[method][index] } as MeetingCommand)
}

beforeEach(() => {
  state = createInitialState(profile)
  copies = Object.fromEntries(['ana', 'ben', 'chair', 'dee'].map((viewer) => [viewer, viewState(state, viewer)]))
  journal = []
  sequence = 0
  send('chair', 'chair', { type: 'InitializeMeeting', meetingId: 'meeting' })
  for (const participantId of ['ana', 'ben', 'cam']) send('chair', 'chair', { type: 'CheckInParticipant', participantId, participantRole: 'delegate' })
  send('chair', 'chair', { type: 'OpenMeeting' })
  send('ana', 'delegate', { type: 'IntroduceMotion', motionId: 'm', text: 'Hold a picnic' })
  send('ben', 'delegate', { type: 'SecondMotion', motionId: 'm' })
})

describe('what one person may see of a vote', () => {
  it.each(['counted', 'weighted', 'plurality', 'rankedChoice'] as const)('shows each voter only their own ballot in a %s vote, and everyone the count', (method) => {
    holdVote(method)
    expect(copies.ana!.votes.v!.ballots.ana).toMatchObject(ballots[method][0]!)
    for (const [viewer, copy] of Object.entries(copies)) for (const [voter, ballot] of Object.entries(copy.votes.v!.ballots)) {
      if (voter !== viewer) expect(ballot).toEqual({ hidden: true, castAt: state.votes.v!.ballots[voter]!.castAt })
    }
    expect(Object.keys(copies.dee!.votes.v!.ballots)).toEqual(['ana', 'ben', 'cam'])
    send('chair', 'chair', { type: 'CloseVote', voteId: 'v' })
    send('chair', 'chair', { type: 'RecordVoteOutcome', voteId: 'v' })
    expect(copies.dee!.outcomes).toEqual(state.outcomes)
  })

  it('shows everyone each ballot of a roll call', () => {
    holdVote('rollCall')
    for (const copy of Object.values(copies)) expect(copy.votes.v).toEqual(state.votes.v)
  })

  it('leaves nothing about a ballot in the parts of a snapshot that the page does not use', () => {
    holdVote('plurality')
    expect(state.processedCommands).not.toEqual({})
    expect(viewState(state, 'dee').processedCommands).toEqual({})
  })

  it('hides a ballot when it does not know how the vote is taken', () => {
    holdVote('rollCall')
    const cast = journal.find((event) => event.type === 'VoteCast')!
    expect(viewEvent(cast, 'dee', {})).toMatchObject({ payload: { voterId: 'ana', ballot: { hidden: true } } })
  })

  it.each(['counted', 'weighted', 'plurality', 'rankedChoice'] as const)('lets a browser ask who may announce a %s vote, but never count it', (method) => {
    holdVote(method)
    send('chair', 'chair', { type: 'CloseVote', voteId: 'v' })
    const announce: MeetingCommand = { type: 'RecordVoteOutcome', voteId: 'v' }
    const copy = copies.chair!
    expect(permits(profile, copy, { actorId: 'chair', role: 'chair' }, announce).accepted).toBe(true)
    expect(permits(profile, copy, { actorId: 'ana', role: 'delegate' }, announce).accepted).toBe(false)
    expect(decide(profile, copy, { id: 'count', expectedVersion: copy.version, actorId: 'chair', role: 'chair', occurredAt: '2026-12-23T23:00:00.000Z', command: announce })).toMatchObject({ accepted: false, code: 'INVALID_COMMAND' })
  })

  it('still stops someone voting twice', () => {
    holdVote('counted')
    expect(permits(profile, copies.ana!, { actorId: 'ana', role: 'delegate' }, { type: 'CastVote', voteId: 'v', choice: 'no' })).toMatchObject({ accepted: false, code: 'ALREADY_VOTED' })
  })
})
