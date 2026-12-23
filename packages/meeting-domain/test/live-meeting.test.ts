import { beforeEach, describe, expect, it } from 'vitest'

import { createInitialState, decide, permits, reduce, type Decision, type MeetingCommand, type MeetingRole, type MeetingState, type RulesProfile } from '../src/index.js'

const rules: RulesProfile = {
  id: 'chapter',
  version: 1,
  quorum: { type: 'fixed', minimum: 2 },
  debate: { defaultDurationSeconds: 600 },
  voteMethods: ['counted', 'plurality'],
  motionThreshold: { numerator: 1, denominator: 2, basis: 'votesCast' },
  thresholds: { twoThirds: { numerator: 2, denominator: 3, basis: 'votesCast' } },
  tiePolicy: 'motionFails',
}

let profile: RulesProfile
let state: MeetingState
let sequence: number

function send(actorId: string, role: MeetingRole, command: MeetingCommand, expectedVersion = state.version): Decision {
  sequence += 1
  const decision = decide(profile, state, { id: `command-${sequence}`, expectedVersion, actorId, role, occurredAt: new Date(Date.UTC(2026, 11, 22, 19) + sequence * 1_000).toISOString(), command })
  if (decision.accepted) for (const event of decision.events) state = reduce(state, event)
  return decision
}
const chair = (command: MeetingCommand, expectedVersion?: number) => send('chair', 'chair', command, expectedVersion)
const member = (number: number, command: MeetingCommand, expectedVersion?: number) => send(`member-${number}`, 'delegate', command, expectedVersion)

function start(override: Partial<RulesProfile> = {}, members = 5) {
  profile = { ...rules, ...override }
  state = createInitialState(profile)
  sequence = 0
  send('admin', 'administrator', { type: 'InitializeMeeting', meetingId: 'meeting' })
  for (let number = 1; number <= members; number += 1) send('secretary', 'secretary', { type: 'CheckInParticipant', participantId: `member-${number}`, participantRole: 'delegate' })
  chair({ type: 'OpenMeeting' })
  member(1, { type: 'IntroduceMotion', motionId: 'main', text: 'Hold a picnic' })
  member(2, { type: 'SecondMotion', motionId: 'main' })
}
function vote(yes: number, no: number, options: { motionId?: string; threshold?: string } = {}) {
  chair({ type: 'OpenVote', voteId: 'vote', motionId: options.motionId ?? 'main', method: 'counted', ...(options.threshold ? { threshold: options.threshold } : {}) })
  for (let number = 1; number <= yes + no; number += 1) member(number, { type: 'CastVote', voteId: 'vote', choice: number <= yes ? 'yes' : 'no' })
  chair({ type: 'CloseVote', voteId: 'vote' })
  chair({ type: 'RecordVoteOutcome', voteId: 'vote' })
}
beforeEach(() => start())

describe('members acting at the same moment', () => {
  it('counts every ballot cast from the same view, and lets the chair close while they arrive', () => {
    start({}, 60)
    chair({ type: 'OpenVote', voteId: 'vote', motionId: 'main', method: 'counted' })
    const seen = state.version
    for (let number = 1; number <= 60; number += 1) expect(member(number, { type: 'CastVote', voteId: 'vote', choice: 'yes' }, seen).accepted).toBe(true)
    expect(chair({ type: 'CloseVote', voteId: 'vote' }, seen).accepted).toBe(true)
    expect(Object.keys(state.votes.vote!.ballots)).toHaveLength(60)
  })

  it('takes queue entries and check-ins from the same view', () => {
    const seen = state.version
    expect(member(3, { type: 'JoinRecognitionQueue', side: 'pro' }, seen).accepted).toBe(true)
    expect(member(4, { type: 'JoinRecognitionQueue', side: 'pro' }, seen).accepted).toBe(true)
    chair({ type: 'OpenDebate', motionId: 'main' })
    expect(send('secretary', 'secretary', { type: 'CheckInParticipant', participantId: 'late', participantRole: 'delegate' }, seen).accepted).toBe(true)
  })

  it('refuses a command written before the business changed', () => {
    const seen = state.version
    member(2, { type: 'AmendMotion', motionId: 'amendment', parentId: 'main', text: 'Add music' })
    expect(member(3, { type: 'JoinRecognitionQueue', side: 'con' }, seen)).toMatchObject({ accepted: false, code: 'STALE_VERSION' })
    expect(member(3, { type: 'JoinRecognitionQueue', side: 'con' }, state.version + 1)).toMatchObject({ accepted: false, code: 'STALE_VERSION' })
  })

  it('does not advance the agenda twice on a double click', () => {
    chair({ type: 'AdoptAgenda', items: [{ id: 'a', title: 'A' }, { id: 'b', title: 'B' }, { id: 'c', title: 'C' }] })
    const seen = state.version
    expect(chair({ type: 'AdvanceAgenda' }, seen).accepted).toBe(true)
    expect(chair({ type: 'AdvanceAgenda' }, seen)).toMatchObject({ accepted: false, code: 'STALE_VERSION' })
  })
})

describe('changing the agenda', () => {
  const titles = () => state.agenda.map(({ title, status }) => `${title}: ${status}`)
  const change = (...items: string[]) => chair({ type: 'ChangeAgenda', items: items.map((title) => ({ id: title.toLowerCase(), title })) })

  it('adds, moves and drops the items that have not come up yet', () => {
    expect(change('A')).toMatchObject({ explanation: 'There is no agenda to change yet' })
    chair({ type: 'AdoptAgenda', items: ['A', 'B', 'C', 'D'].map((title) => ({ id: title.toLowerCase(), title })) })
    chair({ type: 'AdvanceAgenda' })
    expect(member(1, { type: 'ChangeAgenda', items: [] })).toMatchObject({ code: 'ROLE_FORBIDDEN' })
    expect(change('D', 'New', 'C').accepted).toBe(true)
    expect(titles()).toEqual(['A: completed', 'B: current', 'D: pending', 'New: pending', 'C: pending'])
    for (const items of [['D', 'New', 'C'], ['B'], ['A'], ['E', 'E'], [' ']]) expect(change(...items)).toMatchObject({ accepted: false, code: 'INVALID_COMMAND' })
    expect(change().accepted).toBe(true)
    expect(titles()).toEqual(['A: completed', 'B: current'])
  })

  it('goes on with a new item when the agenda was finished', () => {
    chair({ type: 'AdoptAgenda', items: [{ id: 'a', title: 'A' }] })
    chair({ type: 'AdvanceAgenda' })
    expect(change('B', 'C').accepted).toBe(true)
    expect(titles()).toEqual(['A: completed', 'B: current', 'C: pending'])
  })

  it('does not interrupt a vote', () => {
    chair({ type: 'AdoptAgenda', items: [{ id: 'a', title: 'A' }] })
    chair({ type: 'OpenVote', voteId: 'vote', motionId: 'main', method: 'counted' })
    const seen = state.version
    change('B')
    expect(member(1, { type: 'CastVote', voteId: 'vote', choice: 'yes' }, seen).accepted).toBe(true)
  })

  it('lets a new item\'s title be corrected', () => {
    chair({ type: 'AdoptAgenda', items: [{ id: 'a', title: 'A' }] })
    const changed = change('Pcinic')
    if (!changed.accepted) throw new Error(changed.explanation)
    expect(chair({ type: 'ApplyChairCorrection', correctionId: 'fix', reason: 'Typing mistake', patch: { type: 'agendaTitle', itemId: 'pcinic', correctedTitle: 'Picnic' } }).accepted).toBe(true)
    expect(titles()).toEqual(['A: current', 'Picnic: pending'])
    expect(state.corrections[0]!.affectedEventId).toBe(changed.events[0]!.id)
  })
})

describe('deciding a motion', () => {
  it('replaces the motion text when an amendment is adopted, and only then', () => {
    const amend = (motionId: string, replacementText: string) => {
      member(3, { type: 'AmendMotion', motionId, parentId: 'main', text: 'Add music', replacementText })
      member(4, { type: 'SecondMotion', motionId })
    }
    amend('lost', 'Hold a picnic without music')
    chair({ type: 'DisposeMotion', motionId: 'lost', disposition: 'Not adopted by voice', result: 'rejected' })
    expect(state.motions.main!.text).toBe('Hold a picnic')
    amend('won', 'Hold a picnic with music')
    expect(chair({ type: 'DisposeMotion', motionId: 'won', disposition: 'Adopted without objection', result: 'adopted' })).toMatchObject({ accepted: true, events: [{ type: 'MotionDisposed' }, { type: 'MotionTextAmended' }] })
    expect(state.motions.main).toMatchObject({ text: 'Hold a picnic with music', status: 'active' })
    expect(state.motionStack).toEqual(['main'])
  })

  it('takes the result from the recorded vote and refuses a different one', () => {
    vote(3, 1)
    expect(chair({ type: 'DisposeMotion', motionId: 'main', disposition: 'Failed', result: 'rejected' })).toMatchObject({ accepted: false, explanation: 'The recorded vote was adopted' })
    chair({ type: 'DisposeMotion', motionId: 'main', disposition: 'Adopted 3 to 1' })
    expect(state.motions.main).toMatchObject({ status: 'disposed', result: 'adopted' })
  })

  it('uses a named threshold for one vote', () => {
    vote(3, 2, { threshold: 'twoThirds' })
    expect(state.outcomes[0]).toMatchObject({ yes: 3, no: 2, result: 'rejected', rule: { thresholdName: 'twoThirds' } })
    start()
    for (const threshold of ['unknown', 'constructor']) expect(chair({ type: 'OpenVote', voteId: 'other', motionId: 'main', method: 'counted', threshold })).toMatchObject({ accepted: false, code: 'INVALID_COMMAND' })
  })

  it('needs the chair to decide a tie before the motion can be disposed of', () => {
    start({ tiePolicy: 'chairDecides' })
    vote(2, 2)
    expect(chair({ type: 'DisposeMotion', motionId: 'main', disposition: 'Adopted' }).accepted).toBe(false)
    expect(member(1, { type: 'BreakTie', voteId: 'vote', result: 'adopted' })).toMatchObject({ accepted: false, code: 'ROLE_FORBIDDEN' })
    expect(chair({ type: 'BreakTie', voteId: 'vote', result: 'adopted' }).accepted).toBe(true)
    expect(chair({ type: 'BreakTie', voteId: 'vote', result: 'rejected' }).accepted).toBe(false)
    expect(state.outcomes[0]).toMatchObject({ yes: 2, no: 2, result: 'adopted', tieBreak: { deciderId: 'chair' } })
    expect(chair({ type: 'DisposeMotion', motionId: 'main', disposition: 'Adopted' }).accepted).toBe(true)
  })
})

describe('calling on speakers', () => {
  it('gives the floor to a queued member and takes them out of the queue', () => {
    member(3, { type: 'JoinRecognitionQueue', side: 'pro' })
    member(4, { type: 'JoinRecognitionQueue', side: 'pro' })
    const seen = state.version
    expect(member(4, { type: 'RecognizeSpeaker', side: 'pro', participantId: 'member-4' })).toMatchObject({ accepted: false, code: 'ROLE_FORBIDDEN' })
    expect(chair({ type: 'RecognizeSpeaker', side: 'con', participantId: 'member-4' }).accepted).toBe(false)
    expect(chair({ type: 'RecognizeSpeaker', side: 'pro', participantId: 'member-4' }, seen).accepted).toBe(true)
    expect(state).toMatchObject({ speaker: { participantId: 'member-4', side: 'pro' }, recognitionQueues: { pro: ['member-3'] } })
    expect(chair({ type: 'RecognizeSpeaker', side: 'pro', participantId: 'member-4' }, seen).accepted).toBe(false)
    // Calling on someone does not interrupt a member who was about to join the queue.
    expect(member(5, { type: 'JoinRecognitionQueue', side: 'con' }, seen).accepted).toBe(true)
  })

  it('ends the turn when the question changes, debate closes or voting starts', () => {
    const speak = () => { member(3, { type: 'JoinRecognitionQueue', side: 'pro' }); chair({ type: 'RecognizeSpeaker', side: 'pro', participantId: 'member-3' }); expect(state.speaker).not.toBeNull() }
    chair({ type: 'OpenDebate', motionId: 'main' })
    speak(); chair({ type: 'CloseDebate', motionId: 'main', reason: 'No more speakers' }); expect(state.speaker).toBeNull()
    speak(); chair({ type: 'OpenVote', voteId: 'vote', motionId: 'main', method: 'counted' }); expect(state.speaker).toBeNull()
    start(); speak(); member(2, { type: 'AmendMotion', motionId: 'amendment', parentId: 'main', text: 'Add music' }); expect(state.speaker).toBeNull()
  })
})

describe('while no motion is pending', () => {
  const decideMain = () => chair({ type: 'DisposeMotion', motionId: 'main', disposition: 'Adopted by voice vote', result: 'adopted' })
  beforeEach(() => {
    start()
    decideMain()
    chair({ type: 'AdoptAgenda', items: [{ id: 'report', title: "Treasurer's report" }, { id: 'news', title: 'Announcements' }] })
  })

  it('lets members queue in one line, and the chair call on them and end their turn', () => {
    expect(member(3, { type: 'JoinRecognitionQueue', side: 'pro' })).toMatchObject({ accepted: false, code: 'NO_ACTIVE_QUESTION' })
    for (const number of [3, 4, 5]) expect(member(number, { type: 'JoinRecognitionQueue', side: 'general' }).accepted).toBe(true)
    expect(member(3, { type: 'JoinRecognitionQueue', side: 'general' })).toMatchObject({ code: 'ALREADY_QUEUED' })
    expect(member(5, { type: 'WithdrawRecognitionQueue', side: 'general' }).accepted).toBe(true)
    expect(chair({ type: 'ReorderRecognitionQueue', side: 'general', participantIds: ['member-4', 'member-3'] }).accepted).toBe(true)
    const seen = state.version
    expect(chair({ type: 'RecognizeSpeaker', side: 'general', participantId: 'member-4' }).accepted).toBe(true)
    expect(state).toMatchObject({ speaker: { participantId: 'member-4', side: 'general' }, recognitionQueues: { general: ['member-3'] } })
    expect(member(3, { type: 'FinishSpeaking' })).toMatchObject({ code: 'ROLE_FORBIDDEN' })
    expect(member(4, { type: 'FinishSpeaking' }).accepted).toBe(true)
    expect(state.speaker).toBeNull()
    expect(chair({ type: 'FinishSpeaking' })).toMatchObject({ code: 'INVALID_COMMAND' })
    chair({ type: 'RecognizeSpeaker', side: 'general', participantId: 'member-3' })
    // A turn that ends does not interrupt someone who was about to make a motion.
    expect(chair({ type: 'FinishSpeaking' }).accepted).toBe(true)
    expect(member(1, { type: 'IntroduceMotion', motionId: 'next', text: 'Buy a tent' }, seen).accepted).toBe(true)
  })

  it('keeps the general queue while a motion is decided, and empties it with the agenda item', () => {
    for (const number of [3, 4]) member(number, { type: 'JoinRecognitionQueue', side: 'general' })
    chair({ type: 'RecognizeSpeaker', side: 'general', participantId: 'member-3' })
    member(3, { type: 'IntroduceMotion', motionId: 'accept', text: 'Accept the report' })
    expect(state).toMatchObject({ speaker: null, recognitionQueues: { general: ['member-4'] } })
    expect(chair({ type: 'RecognizeSpeaker', side: 'general', participantId: 'member-4' })).toMatchObject({ code: 'INVALID_COMMAND' })
    expect(member(5, { type: 'JoinRecognitionQueue', side: 'general' })).toMatchObject({ code: 'INVALID_COMMAND' })
    member(2, { type: 'SecondMotion', motionId: 'accept' })
    chair({ type: 'DisposeMotion', motionId: 'accept', disposition: 'Adopted by voice vote', result: 'adopted' })
    expect(chair({ type: 'RecognizeSpeaker', side: 'general', participantId: 'member-4' }).accepted).toBe(true)
    member(5, { type: 'JoinRecognitionQueue', side: 'general' })
    chair({ type: 'AdvanceAgenda' })
    expect(state).toMatchObject({ speaker: null, recognitionQueues: { general: [] } })
  })

  it('takes a point of order, with or without quorum, and settles it before a new motion', () => {
    for (const number of [2, 3, 4, 5]) member(number, { type: 'CheckOutParticipant', participantId: `member-${number}` })
    expect(state.quorum.met).toBe(false)
    expect(member(1, { type: 'RaisePointOfOrder', pointId: 'p', text: 'There is no quorum' }).accepted).toBe(true)
    expect(state.pointsOfOrder.p!.motionId).toBeUndefined()
    send('secretary', 'secretary', { type: 'CheckInParticipant', participantId: 'member-2', participantRole: 'delegate' })
    expect(member(1, { type: 'IntroduceMotion', motionId: 'next', text: 'Buy a tent' })).toMatchObject({ explanation: 'The point of order must be settled first' })
    expect(chair({ type: 'RuleOnPointOfOrder', pointId: 'p', ruling: 'denied', reason: 'Two are enough' }).accepted).toBe(true)
    expect(member(1, { type: 'AppealRuling', pointId: 'p', appealId: 'a' }).accepted).toBe(true)
    expect(member(1, { type: 'IntroduceMotion', motionId: 'next', text: 'Buy a tent' }).accepted).toBe(false)
    expect(chair({ type: 'RecordAppealOutcome', pointId: 'p', appealId: 'a', outcome: 'sustained', reason: 'By voice vote' }).accepted).toBe(true)
    expect(member(1, { type: 'IntroduceMotion', motionId: 'next', text: 'Buy a tent' }).accepted).toBe(true)
  })

  it.each([
    ['a motion', () => { member(1, { type: 'IntroduceMotion', motionId: 'next', text: 'Buy a tent' }); chair({ type: 'WithdrawMotion', motionId: 'next', reason: 'No second' }) }],
    ['the next agenda item', () => { chair({ type: 'AdvanceAgenda' }) }],
  ])('does not take an appeal once the meeting went on to %s', (_what, goOn) => {
    member(1, { type: 'RaisePointOfOrder', pointId: 'p', text: 'The room is too loud' })
    chair({ type: 'RuleOnPointOfOrder', pointId: 'p', ruling: 'upheld', reason: 'It is' })
    goOn()
    expect(state.motionStack).toEqual([])
    expect(member(2, { type: 'AppealRuling', pointId: 'p', appealId: 'a' })).toMatchObject({ explanation: 'Named point has no appealable ruling' })
  })

  it('forgets someone who left, and stops the clock for a recess', () => {
    for (const number of [3, 4, 5]) member(number, { type: 'JoinRecognitionQueue', side: 'general' })
    chair({ type: 'RecognizeSpeaker', side: 'general', participantId: 'member-3' })
    member(4, { type: 'CheckOutParticipant', participantId: 'member-4' })
    expect(state).toMatchObject({ speaker: { participantId: 'member-3' }, recognitionQueues: { general: ['member-5'] } })
    member(3, { type: 'CheckOutParticipant', participantId: 'member-3' })
    expect(state.speaker).toBeNull()
    chair({ type: 'RecognizeSpeaker', side: 'general', participantId: 'member-5' })
    chair({ type: 'RecessMeeting' })
    expect(state.speaker).toBeNull()
  })
})

describe('officers who are voting members', () => {
  const secretary = (command: MeetingCommand) => send('secretary', 'secretary', command)
  const seat = (participantId: string) => secretary({ type: 'CheckInParticipant', participantId, participantRole: 'delegate' })

  it('keep a member\'s rights and count toward quorum once they are checked in', () => {
    expect(secretary({ type: 'JoinRecognitionQueue', side: 'pro' })).toMatchObject({ accepted: false, code: 'ROLE_FORBIDDEN' })
    seat('secretary')
    expect(state.quorum.present).toBe(6)
    expect(secretary({ type: 'JoinRecognitionQueue', side: 'pro' }).accepted).toBe(true)
    chair({ type: 'OpenVote', voteId: 'vote', motionId: 'main', method: 'counted' })
    expect(secretary({ type: 'CastVote', voteId: 'vote', choice: 'yes' }).accepted).toBe(true)
  })

  it('let the chair vote, but not debate, make motions or decide a tie after voting', () => {
    start({ tiePolicy: 'chairDecides' })
    seat('chair')
    for (const command of [{ type: 'JoinRecognitionQueue', side: 'pro' }, { type: 'RaisePointOfOrder', pointId: 'p', text: 'x' }] as const) expect(chair(command)).toMatchObject({ accepted: false, code: 'ROLE_FORBIDDEN' })
    chair({ type: 'OpenVote', voteId: 'vote', motionId: 'main', method: 'counted' })
    member(1, { type: 'CastVote', voteId: 'vote', choice: 'yes' })
    expect(chair({ type: 'CastVote', voteId: 'vote', choice: 'no' }).accepted).toBe(true)
    chair({ type: 'CloseVote', voteId: 'vote' }); chair({ type: 'RecordVoteOutcome', voteId: 'vote' })
    expect(chair({ type: 'BreakTie', voteId: 'vote', result: 'rejected' })).toMatchObject({ accepted: false, explanation: 'A chair who voted cannot also decide the tie' })
  })
})

describe('leaving', () => {
  it('lets members check themselves out, but nobody else', () => {
    expect(member(1, { type: 'CheckOutParticipant', participantId: 'member-2' })).toMatchObject({ accepted: false, code: 'ROLE_FORBIDDEN' })
    expect(member(1, { type: 'CheckOutParticipant', participantId: 'member-1' }).accepted).toBe(true)
    expect(state.quorum.present).toBe(4)
    expect(member(1, { type: 'CheckInParticipant', participantId: 'member-1', participantRole: 'delegate' })).toMatchObject({ accepted: false, code: 'ROLE_FORBIDDEN' })
  })
})

describe('debate time', () => {
  it('comes from the command, or from the rules profile', () => {
    chair({ type: 'OpenDebate', motionId: 'main' })
    const length = () => Date.parse(state.debate!.closesAt) - Date.parse(state.debate!.openedAt)
    expect(length()).toBe(600_000)
    start()
    chair({ type: 'OpenDebate', motionId: 'main', durationSeconds: 90 })
    expect(length()).toBe(90_000)
  })
})

describe('permits', () => {
  it('answers with the same rules the meeting enforces, and changes nothing', () => {
    const before = state
    expect(permits(profile, state, { actorId: 'member-3', role: 'delegate' }, { type: 'JoinRecognitionQueue', side: 'pro' }).accepted).toBe(true)
    expect(permits(profile, state, { actorId: 'chair', role: 'chair' }, { type: 'JoinRecognitionQueue', side: 'pro' })).toMatchObject({ accepted: false, code: 'ROLE_FORBIDDEN' })
    expect(permits(profile, state, { actorId: 'chair', role: 'chair' }, { type: 'OpenDebate', motionId: 'main' }).accepted).toBe(true)
    expect(state).toBe(before)
  })
})

describe('IDs that match inherited object properties', () => {
  it('are treated as ordinary unknown IDs', () => {
    start({}, 3)
    expect(send('secretary', 'secretary', { type: 'CheckInParticipant', participantId: 'constructor', participantRole: 'delegate' }).accepted).toBe(true)
    chair({ type: 'OpenVote', voteId: 'toString', motionId: 'main', method: 'counted' })
    expect(send('constructor', 'delegate', { type: 'CastVote', voteId: 'toString', choice: 'yes' }).accepted).toBe(true)
    expect(decide(profile, state, { id: 'constructor', expectedVersion: state.version, actorId: 'chair', role: 'chair', occurredAt: '2026-12-22T20:00:00.000Z', command: { type: 'CloseVote', voteId: 'toString' } })).toMatchObject({ accepted: true })
  })
})

describe('a chair with a voting seat', () => {
  const seated = (chairTakesPart?: boolean) => {
    start({ debate: { defaultDurationSeconds: 600, ...(chairTakesPart === undefined ? {} : { chairTakesPart }) } })
    send('secretary', 'secretary', { type: 'CheckInParticipant', participantId: 'chair', participantRole: 'delegate' })
  }

  it('does not take part in debate unless the rules say so', () => {
    for (const setting of [undefined, false]) {
      seated(setting)
      expect(chair({ type: 'JoinRecognitionQueue', side: 'pro' })).toMatchObject({ code: 'ROLE_FORBIDDEN', explanation: 'The chair may vote but does not take part in debate' })
      expect(chair({ type: 'AmendMotion', motionId: 'amendment', parentId: 'main', text: 'x' })).toMatchObject({ code: 'ROLE_FORBIDDEN' })
    }
  })

  it('moves, seconds and speaks like everyone else in a small body', () => {
    seated(true)
    expect(chair({ type: 'JoinRecognitionQueue', side: 'pro' }).accepted).toBe(true)
    expect(chair({ type: 'RecognizeSpeaker', side: 'pro', participantId: 'chair' }).accepted).toBe(true)
    expect(state.speaker).toMatchObject({ participantId: 'chair' })
    expect(chair({ type: 'FinishSpeaking' }).accepted).toBe(true)
    expect(member(1, { type: 'AmendMotion', motionId: 'amendment', parentId: 'main', text: 'Add music' }).accepted).toBe(true)
    expect(chair({ type: 'SecondMotion', motionId: 'amendment' }).accepted).toBe(true)
    chair({ type: 'DisposeMotion', motionId: 'amendment', disposition: 'No one objects', result: 'adopted' })
    vote(3, 0); chair({ type: 'DisposeMotion', motionId: 'main', disposition: 'Adopted' })
    expect(chair({ type: 'IntroduceMotion', motionId: 'second', text: 'Buy a tent' }).accepted).toBe(true)
    expect(chair({ type: 'SecondMotion', motionId: 'second' }).accepted).toBe(false)
  })

  it('still needs the seat, and leaves points of order and appeals to others', () => {
    start({ debate: { defaultDurationSeconds: 600, chairTakesPart: true } })
    expect(chair({ type: 'JoinRecognitionQueue', side: 'pro' })).toMatchObject({ explanation: 'Only a checked-in voting member may do this' })
    seated(true)
    expect(chair({ type: 'RaisePointOfOrder', pointId: 'p', text: 'x' })).toMatchObject({ code: 'ROLE_FORBIDDEN' })
    member(1, { type: 'RaisePointOfOrder', pointId: 'p', text: 'x' }); chair({ type: 'RuleOnPointOfOrder', pointId: 'p', ruling: 'notWellTaken', reason: 'x' })
    expect(chair({ type: 'AppealRuling', pointId: 'p', appealId: 'a' })).toMatchObject({ code: 'ROLE_FORBIDDEN' })
  })
})
