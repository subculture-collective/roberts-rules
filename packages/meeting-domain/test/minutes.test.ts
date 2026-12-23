import { beforeEach, describe, expect, it } from 'vitest'

import { createInitialState, decide, draftMinutes, reduce, type CorrectionPatch, type MeetingCommand, type MeetingEvent, type MeetingRole, type MeetingState, type RulesProfile } from '../src/index.js'

const profile: RulesProfile = {
  id: 'chapter', version: 1, quorum: { type: 'fixed', minimum: 2 }, debate: { defaultDurationSeconds: 600 }, voteMethods: ['counted', 'rollCall'],
  motionThreshold: { numerator: 1, denominator: 2, basis: 'votesCast' }, tiePolicy: 'motionFails',
}
const roles: Record<string, MeetingRole> = { admin: 'administrator', rosa: 'chair', eugene: 'secretary' }
let state: MeetingState
let events: MeetingEvent[]
let minute: number

/** One command a minute, starting at 19:00. */
function run(...commands: [actorId: string, command: MeetingCommand][]) {
  for (const [actorId, command] of commands) {
    const decision = decide(profile, state, { id: `c${minute}`, expectedVersion: state.version, actorId, role: roles[actorId] ?? 'delegate', occurredAt: at(minute), command })
    if (!decision.accepted) throw new Error(`${command.type}: ${decision.explanation}`)
    for (const event of decision.events) { state = reduce(state, event); events.push(event) }
    minute += 1
  }
}
const at = (minutes: number) => new Date(Date.UTC(2026, 11, 22, 19, minutes)).toISOString()
const arrive = (participantId: string): [string, MeetingCommand] => ['eugene', { type: 'CheckInParticipant', participantId, participantRole: 'delegate' }]
const leave = (participantId: string): [string, MeetingCommand] => [participantId, { type: 'CheckOutParticipant', participantId }]
const vote = (motionId: string, method: 'counted' | 'rollCall', ballots: Record<string, 'yes' | 'no'>) => run(
  ['rosa', { type: 'OpenVote', voteId: `vote-${motionId}`, motionId, method }],
  ...Object.entries(ballots).map(([voter, choice]): [string, MeetingCommand] => [voter, { type: 'CastVote', voteId: `vote-${motionId}`, choice }]),
  ['rosa', { type: 'CloseVote', voteId: `vote-${motionId}` }], ['rosa', { type: 'RecordVoteOutcome', voteId: `vote-${motionId}` }],
)

beforeEach(() => { state = createInitialState(profile); events = []; minute = 0; run(['admin', { type: 'InitializeMeeting', meetingId: 'm' }]) })

describe('draftMinutes', () => {
  it('has nothing to say about a meeting that has not opened', () => {
    expect(draftMinutes(profile, events)).toEqual({ recesses: [], quorum: { required: 2, changes: [] }, attendance: [], agenda: [], business: [] })
  })

  it('records when the meeting sat, who came, and when quorum was lost', () => {
    run(arrive('ana'), arrive('ben'), ['rosa', { type: 'OpenMeeting' }], ['rosa', { type: 'AdoptAgenda', items: [{ id: 'a', title: 'Reports' }] }],
      ['rosa', { type: 'RecessMeeting' }], ['rosa', { type: 'ResumeMeeting' }], leave('ben'), arrive('cam'), leave('ana'), arrive('ana'), ['rosa', { type: 'AdjournMeeting' }])
    expect(draftMinutes(profile, events)).toMatchObject({
      openedAt: at(3), adjournedAt: at(11), recesses: [{ startedAt: at(5), endedAt: at(6) }], agenda: ['Reports'],
      quorum: { required: 2, atOpening: 2, changes: [{ at: at(7), present: 1, met: false }, { at: at(8), present: 2, met: true }, { at: at(9), present: 1, met: false }, { at: at(10), present: 2, met: true }] },
      // Ana went out and came back, so only Ben was gone at the end.
      attendance: [{ participantId: 'ana', role: 'delegate', arrivedAt: at(1) }, { participantId: 'ben', arrivedAt: at(2), leftAt: at(7) }, { participantId: 'cam', arrivedAt: at(8) }],
    })
    expect(draftMinutes(profile, events).attendance[0]).not.toHaveProperty('leftAt')
  })

  it('says when the agenda changed, and what it was before', () => {
    run(arrive('ana'), arrive('ben'), ['rosa', { type: 'OpenMeeting' }], ['rosa', { type: 'AdoptAgenda', items: [{ id: 'a', title: 'Reports' }, { id: 'b', title: 'Elections' }] }])
    expect(draftMinutes(profile, events)).not.toHaveProperty('agendaChanges')
    run(['rosa', { type: 'ChangeAgenda', items: [{ id: 'c', title: 'Picnic' }, { id: 'b', title: 'Elections' }] }], ['rosa', { type: 'AdvanceAgenda' }], ['rosa', { type: 'ChangeAgenda', items: [] }])
    expect(draftMinutes(profile, events)).toMatchObject({ agenda: ['Reports', 'Picnic'], agendaChanges: { adopted: ['Reports', 'Elections'], at: [at(5), at(7)] } })
  })

  it('uses corrected text, and does not call a typing mistake the first proposal', () => {
    let fixes = 0
    const fix = (patch: CorrectionPatch) => run(['rosa', { type: 'ApplyChairCorrection', correctionId: `fix-${fixes++}`, reason: 'Spelling', patch }])
    run(arrive('ana'), arrive('ben'), ['rosa', { type: 'OpenMeeting' }], ['rosa', { type: 'AdoptAgenda', items: [{ id: 'a', title: 'Reprots' }, { id: 'b', title: 'Elections' }] }],
      ['rosa', { type: 'ChangeAgenda', items: [] }], ['ana', { type: 'IntroduceMotion', motionId: 'main', text: 'Hold a pcinic' }], ['ben', { type: 'SecondMotion', motionId: 'main' }])
    fix({ type: 'agendaTitle', itemId: 'a', correctedTitle: 'Reports' }); fix({ type: 'motionText', motionId: 'main', correctedText: 'Hold a picnic' })
    expect(draftMinutes(profile, events)).toMatchObject({ agenda: ['Reports'], agendaChanges: { adopted: ['Reports', 'Elections'] } })
    expect(draftMinutes(profile, events).business[0]).toMatchObject({ entry: { motion: { text: 'Hold a picnic' } } })
    expect(draftMinutes(profile, events).business[0]).not.toHaveProperty('entry.originalText')

    run(['ben', { type: 'AmendMotion', motionId: 'amendment', parentId: 'main', text: 'Add "in June"', replacementText: 'Hold a picnic in Jnue' }], ['ana', { type: 'SecondMotion', motionId: 'amendment' }],
      ['rosa', { type: 'DisposeMotion', motionId: 'amendment', disposition: 'Adopted', result: 'adopted' }], ['rosa', { type: 'DisposeMotion', motionId: 'main', disposition: 'Adopted' }])
    fix({ type: 'motionText', motionId: 'main', correctedText: 'Hold a picnic in June' }); fix({ type: 'motionDisposition', motionId: 'main', correctedDisposition: 'Adopted by voice vote' })
    expect(draftMinutes(profile, events).business[0]).toMatchObject({ entry: { motion: { text: 'Hold a picnic in June', disposition: 'Adopted by voice vote' }, originalText: 'Hold a picnic' } })
  })

  it('gives each motion as it ended, with its amendments and votes', () => {
    run(arrive('ana'), arrive('ben'), ['rosa', { type: 'OpenMeeting' }],
      ['ana', { type: 'IntroduceMotion', motionId: 'main', text: 'Hold a picnic' }], ['ben', { type: 'SecondMotion', motionId: 'main' }],
      ['ben', { type: 'AmendMotion', motionId: 'amendment', parentId: 'main', text: 'Add "in June"', replacementText: 'Hold a picnic in June' }], ['ana', { type: 'SecondMotion', motionId: 'amendment' }])
    vote('amendment', 'counted', { ana: 'yes', ben: 'yes' })
    run(['rosa', { type: 'DisposeMotion', motionId: 'amendment', disposition: 'Adopted' }],
      ['ben', { type: 'RaisePointOfOrder', pointId: 'p', text: 'The door is locked' }], ['rosa', { type: 'RuleOnPointOfOrder', pointId: 'p', ruling: 'upheld', reason: 'It was' }])
    vote('main', 'rollCall', { ana: 'yes', ben: 'no' })
    run(['rosa', { type: 'DisposeMotion', motionId: 'main', disposition: 'Rejected' }], ['ana', { type: 'IntroduceMotion', motionId: 'second', text: 'Buy a tent' }])

    const { business } = draftMinutes(profile, events)
    expect(business.map((item) => item.type === 'motion' ? item.entry.motion.id : item.point.id)).toEqual(['main', 'p', 'second'])
    expect(business[0]).toMatchObject({ entry: {
      motion: { text: 'Hold a picnic in June', moverId: 'ana', seconderId: 'ben', disposition: 'Rejected' }, originalText: 'Hold a picnic',
      votes: [{ method: 'rollCall', result: 'rejected', yes: 1, no: 1, ballots: { ana: { choice: 'yes' }, ben: { choice: 'no' } } }],
      amendments: [{ motion: { id: 'amendment', disposition: 'Adopted' }, votes: [{ method: 'counted', yes: 2, ballots: {} }], amendments: [] }],
    } })
    expect(business[1]).toMatchObject({ point: { text: 'The door is locked', ruling: 'upheld' } })
    expect(business[2]).toEqual({ type: 'motion', entry: { motion: expect.objectContaining({ status: 'pendingSecond' }), votes: [], amendments: [] } })
  })

  it('keeps how a motion ended each time before it came back', () => {
    run(arrive('ana'), arrive('ben'), ['rosa', { type: 'OpenMeeting' }], ['ana', { type: 'IntroduceMotion', motionId: 'main', text: 'Hold a picnic' }], ['ben', { type: 'SecondMotion', motionId: 'main' }],
      ['rosa', { type: 'TableMotion', motionId: 'main', reason: 'Waiting for the budget' }],
      ['ben', { type: 'MoveToReopen', motionId: 'again', targetId: 'main' }], ['ana', { type: 'SecondMotion', motionId: 'again' }], ['rosa', { type: 'DisposeMotion', motionId: 'again', disposition: 'Adopted', result: 'adopted' }])
    const back = at(minute - 1)
    vote('main', 'rollCall', { ana: 'yes', ben: 'yes' })
    run(['rosa', { type: 'DisposeMotion', motionId: 'main', disposition: 'Adopted: 2 yes' }],
      ['ben', { type: 'MoveToReopen', motionId: 'rethink', targetId: 'main' }], ['ana', { type: 'SecondMotion', motionId: 'rethink' }], ['rosa', { type: 'DisposeMotion', motionId: 'rethink', disposition: 'Adopted', result: 'adopted' }])
    const [main, again, rethink] = draftMinutes(profile, events).business.map((item) => item.type === 'motion' ? item.entry : undefined)
    expect(main).toMatchObject({ motion: { status: 'active' }, votes: [], earlier: [
      { motion: { status: 'tabled', completionReason: 'Waiting for the budget' }, votes: [], how: 'takeUp' },
      { motion: { status: 'disposed', disposition: 'Adopted: 2 yes' }, votes: [{ method: 'rollCall', yes: 2, ballots: { ana: { choice: 'yes' }, ben: { choice: 'yes' } } }], how: 'reconsider' },
    ] })
    expect(main!.earlier![0]!.reopenedAt).toBe(back)
    expect(main!.motion).not.toHaveProperty('disposition')
    expect([again, rethink]).toMatchObject([{ motion: { text: 'Take up again: Hold a picnic' } }, { motion: { text: 'Reconsider: Hold a picnic' } }])
  })
})
