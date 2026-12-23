import { beforeEach, describe, expect, it } from 'vitest'

import { createInitialState, decide, permits, reduce, viewState, voteOn, type BallotChoice, type Decision, type MeetingCommand, type MeetingRole, type MeetingState, type RulesProfile } from '../src/index.js'

const rules: RulesProfile = {
  id: 'chapter', version: 1, quorum: { type: 'fixed', minimum: 2 }, debate: { defaultDurationSeconds: 600 }, voteMethods: ['counted', 'plurality'],
  motionThreshold: { numerator: 1, denominator: 2, basis: 'votesCast' }, thresholds: { 'two-thirds': { numerator: 2, denominator: 3, basis: 'votesCast' } },
  tiePolicy: 'motionFails', overrides: { quorumIndependentActions: [] },
}
let profile: RulesProfile
let state: MeetingState
let sequence: number

function send(actorId: string, command: MeetingCommand): Decision {
  sequence += 1
  const role: MeetingRole = actorId === 'chair' ? 'chair' : 'delegate'
  const decision = decide(profile, state, { id: `c${sequence}`, expectedVersion: state.version, actorId, role, occurredAt: new Date(Date.UTC(2026, 11, 23, 19) + sequence * 1_000).toISOString(), command })
  if (decision.accepted) for (const event of decision.events) state = reduce(state, event)
  return decision
}
/** Sends commands that all have to be accepted. */
function run(...commands: [actorId: string, command: MeetingCommand][]) {
  for (const [actorId, command] of commands) expect(send(actorId, command)).toMatchObject({ accepted: true })
}
const reopen = (actorId: string, targetId = 'main') => send(actorId, { type: 'MoveToReopen', motionId: `back-${sequence}`, targetId })
const current = () => state.motionStack.at(-1)!
function vote(motionId: string, ballots: Record<string, BallotChoice>, threshold?: string) {
  const voteId = `vote-${sequence}`
  run(['chair', { type: 'OpenVote', voteId, motionId, method: 'counted', ...(threshold ? { threshold } : {}) }],
    ...Object.entries(ballots).map(([voter, choice]): [string, MeetingCommand] => [voter, { type: 'CastVote', voteId, choice }]),
    ['chair', { type: 'CloseVote', voteId }], ['chair', { type: 'RecordVoteOutcome', voteId }], ['chair', { type: 'DisposeMotion', motionId, disposition: 'Decided' }])
}
/** Brings the main motion back, without a ballot on whether to. */
const bringBack = (actorId: string) => {
  expect(reopen(actorId)).toMatchObject({ accepted: true })
  run([actorId === 'ana' ? 'ben' : 'ana', { type: 'SecondMotion', motionId: current() }], ['chair', { type: 'DisposeMotion', motionId: current(), disposition: 'Adopted by voice vote', result: 'adopted' }])
}

function start(override: Partial<RulesProfile> = {}) {
  profile = { ...rules, ...override }
  state = createInitialState(profile)
  sequence = 0
  run(['chair', { type: 'InitializeMeeting', meetingId: 'meeting' }])
  for (const participantId of ['ana', 'ben', 'cam', 'dee']) run(['chair', { type: 'CheckInParticipant', participantId, participantRole: 'delegate' }])
  run(['chair', { type: 'OpenMeeting' }], ['ana', { type: 'IntroduceMotion', motionId: 'main', text: 'Hold a picnic' }], ['ben', { type: 'SecondMotion', motionId: 'main' }])
}
beforeEach(() => start())

describe('taking up a tabled motion', () => {
  const amend = () => run(['ben', { type: 'AmendMotion', motionId: 'amendment', parentId: 'main', text: 'Add music', replacementText: 'Hold a picnic with music' }], ['cam', { type: 'SecondMotion', motionId: 'amendment' }])
  const table = (motionId = 'main') => run(['chair', { type: 'TableMotion', motionId, reason: 'Waiting for the budget' }])

  it('brings it back with its text and amendments, once the meeting agrees', () => {
    amend(); vote('amendment', { ana: 'yes', ben: 'yes' }); table()
    expect(reopen('chair')).toMatchObject({ code: 'ROLE_FORBIDDEN' })
    expect(reopen('dee')).toMatchObject({ accepted: true })
    expect(state.motions[current()]).toMatchObject({ text: 'Take up again: Hold a picnic with music', status: 'pendingSecond', reopens: { motionId: 'main', how: 'takeUp' } })
    run(['ana', { type: 'SecondMotion', motionId: current() }])
    vote(current(), { ana: 'yes', ben: 'yes', cam: 'no' })
    expect(state.motionStack).toEqual(['main'])
    expect(state.motions.main).toEqual({ id: 'main', text: 'Hold a picnic with music', moverId: 'ana', seconderId: 'ben', status: 'active' })
  })

  it('leaves it tabled when the meeting does not agree', () => {
    table(); reopen('dee'); run(['ana', { type: 'SecondMotion', motionId: current() }])
    vote(current(), { ana: 'yes', ben: 'no', cam: 'no' })
    expect(state).toMatchObject({ motionStack: [], motions: { main: { status: 'tabled', completionReason: 'Waiting for the budget' } } })
    expect(reopen('dee')).toMatchObject({ accepted: true })
  })

  it('waits until nothing else is pending', () => {
    table(); run(['cam', { type: 'IntroduceMotion', motionId: 'other', text: 'Buy a tent' }])
    expect(reopen('dee')).toMatchObject({ code: 'ACTIVE_QUESTION_EXISTS' })
    run(['chair', { type: 'WithdrawMotion', motionId: 'other', reason: 'No second' }], ['cam', { type: 'RaisePointOfOrder', pointId: 'p', text: 'It is late' }])
    expect(reopen('dee')).toMatchObject({ explanation: 'The point of order must be settled first' })
  })

  it('brings a tabled amendment back to its own motion only', () => {
    amend(); table('amendment')
    expect(reopen('dee', 'amendment')).toMatchObject({ accepted: true })
    run(['ana', { type: 'SecondMotion', motionId: current() }], ['chair', { type: 'DisposeMotion', motionId: current(), disposition: 'Adopted', result: 'adopted' }])
    expect(state.motionStack).toEqual(['main', 'amendment'])
    vote('amendment', { ana: 'yes' })
    expect(state.motions.main!.text).toBe('Hold a picnic with music')
    vote('main', { ana: 'yes' })
    expect(reopen('ana', 'amendment')).toMatchObject({ accepted: false })
  })
})

describe('reconsidering a decided motion', () => {
  it('sets the decision aside, and lets everyone vote again', () => {
    vote('main', { ana: 'yes', ben: 'yes', cam: 'no' })
    bringBack('ana')
    expect(state.motions.main).toEqual({ id: 'main', text: 'Hold a picnic', moverId: 'ana', seconderId: 'ben', status: 'active' })
    expect(voteOn(state, 'main')).toBeUndefined()
    run(['chair', { type: 'OpenDebate', motionId: 'main' }], ['chair', { type: 'CloseDebate', motionId: 'main', reason: 'Done' }])
    vote('main', { ana: 'no', ben: 'no', cam: 'no' })
    expect(state.motions.main).toMatchObject({ status: 'disposed', result: 'rejected' })
    // Now "no" is the winning side, from the second vote and not the first.
    expect(state.outcomes).toHaveLength(2)
    expect(reopen('cam')).toMatchObject({ accepted: true })
  })

  it('is for someone who voted for the outcome, and their own browser can tell', () => {
    vote('main', { ana: 'yes', ben: 'yes', cam: 'no' })
    for (const [person, allowed] of [['ana', true], ['cam', false], ['dee', false]] as const) {
      expect(permits(profile, viewState(state, person), { actorId: person, role: 'delegate' }, { type: 'MoveToReopen', motionId: 'new', targetId: 'main' }).accepted).toBe(allowed)
    }
    expect(reopen('cam')).toMatchObject({ code: 'ROLE_FORBIDDEN', explanation: 'Only someone who voted for the outcome may move to reconsider it' })
    start(); vote('main', { ana: 'yes', ben: 'no', cam: 'no' })
    expect(reopen('ana')).toMatchObject({ code: 'ROLE_FORBIDDEN' }); expect(reopen('ben')).toMatchObject({ accepted: true })
  })

  it('is for anyone when the rules say so, or when there was no ballot', () => {
    start({ reconsider: { movers: 'anyone' } }); vote('main', { ana: 'yes', ben: 'yes', cam: 'no' })
    expect(reopen('cam')).toMatchObject({ accepted: true })
    start(); run(['chair', { type: 'DisposeMotion', motionId: 'main', disposition: 'Adopted by voice vote', result: 'adopted' }])
    expect(reopen('dee')).toMatchObject({ accepted: true })
  })

  it('needs the majority that the rules set', () => {
    start({ reconsider: { movers: 'prevailingSide', threshold: 'two-thirds' } }); vote('main', { ana: 'yes', ben: 'yes', cam: 'no' })
    reopen('ana'); run(['ben', { type: 'SecondMotion', motionId: current() }])
    const open = { type: 'OpenVote', voteId: 'v', motionId: current() } as const
    expect(send('chair', { ...open, method: 'plurality', optionIds: ['a', 'b'] })).toMatchObject({ explanation: 'Bringing a motion back needs a yes-or-no vote' })
    vote(current(), { ana: 'yes', ben: 'yes', cam: 'no', dee: 'no' })
    expect(state.motions.main).toMatchObject({ status: 'disposed', result: 'adopted' })

    start(); vote('main', { ana: 'yes' }); reopen('ana'); run(['ben', { type: 'SecondMotion', motionId: current() }])
    expect(send('chair', { ...open, motionId: current(), method: 'counted', threshold: 'two-thirds' })).toMatchObject({ explanation: 'The rules profile sets the threshold for bringing a motion back' })
  })

  it('does not apply to a choice between options, a withdrawn motion or a motion to bring one back', () => {
    run(['chair', { type: 'OpenVote', voteId: 'v', motionId: 'main', method: 'plurality', optionIds: ['Park', 'Beach'] }], ['ana', { type: 'CastVote', voteId: 'v', optionId: 'Park' }],
      ['chair', { type: 'CloseVote', voteId: 'v' }], ['chair', { type: 'RecordVoteOutcome', voteId: 'v' }], ['chair', { type: 'DisposeMotion', motionId: 'main', disposition: 'Selected: Park' }])
    expect(reopen('ana')).toMatchObject({ code: 'INVALID_COMMAND' }); expect(reopen('ana', 'missing')).toMatchObject({ code: 'INVALID_COMMAND' })
    start(); vote('main', { ana: 'yes' }); reopen('ana')
    const back = current()
    run(['ben', { type: 'SecondMotion', motionId: back }])
    expect(send('cam', { type: 'AmendMotion', motionId: 'a', parentId: back, text: 'x' })).toMatchObject({ code: 'INVALID_PARENT' })
    expect(send('chair', { type: 'TableMotion', motionId: back, reason: 'x' })).toMatchObject({ code: 'INVALID_COMMAND' })
    run(['chair', { type: 'DisposeMotion', motionId: back, disposition: 'Rejected by voice vote', result: 'rejected' }])
    expect(reopen('ana', back)).toMatchObject({ code: 'INVALID_COMMAND' })
  })
})
