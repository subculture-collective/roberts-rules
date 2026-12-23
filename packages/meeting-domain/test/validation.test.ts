import { describe, expect, it } from 'vitest'
import { validateMeetingCommand, validateRulesProfile } from '../src/validation.js'

describe('validateMeetingCommand', () => {
  it('accepts a complete known command', () => expect(validateMeetingCommand({ type: 'IntroduceMotion', motionId: 'm1', text: 'Adopt budget' })).toEqual({ type: 'IntroduceMotion', motionId: 'm1', text: 'Adopt budget' }))
  it('rejects unknown variants', () => expect(() => validateMeetingCommand({ type: 'InventProcedure' })).toThrow('command.type is invalid'))
  it('rejects unknown fields', () => expect(() => validateMeetingCommand({ type: 'OpenMeeting', actorId: 'forged' })).toThrow('command.actorId is not allowed'))
  it('rejects missing required fields', () => expect(() => validateMeetingCommand({ type: 'IntroduceMotion', motionId: 'm1' })).toThrow('command.text'))
  it('validates weighted vote configuration at the command boundary', () => {
    const command = { type: 'OpenVote', voteId: 'v1', motionId: 'm1', method: 'weighted', weights: { d1: 3, d2: 1 } }
    expect(validateMeetingCommand(command)).toEqual(command)
    expect(() => validateMeetingCommand({ ...command, weights: { d1: 0 } })).toThrow('command.weights is invalid')
    expect(() => validateMeetingCommand({ ...command, method: 'counted' })).toThrow('command.weights is not allowed')
  })
  it('validates plurality options and candidate ballots at the command boundary', () => {
    const open = { type: 'OpenVote', voteId: 'v1', motionId: 'm1', method: 'plurality', optionIds: ['north', 'south'] }
    expect(validateMeetingCommand(open)).toEqual(open)
    expect(validateMeetingCommand({ type: 'CastVote', voteId: 'v1', optionId: 'north' })).toEqual({ type: 'CastVote', voteId: 'v1', optionId: 'north' })
    expect(() => validateMeetingCommand({ ...open, optionIds: ['north', ' north '] })).toThrow('command.optionIds is invalid')
    expect(() => validateMeetingCommand({ ...open, optionIds: ['north', ' '] })).toThrow('command.optionIds is invalid')
    expect(() => validateMeetingCommand({ type: 'CastVote', voteId: 'v1', choice: 'yes', optionId: 'north' })).toThrow('command ballot is invalid')
  })
  it('validates ranked-choice ballots at the command boundary', () => {
    const command = { type: 'CastVote', voteId: 'v1', ranking: ['north', 'south'] }
    expect(validateMeetingCommand(command)).toEqual(command)
    expect(() => validateMeetingCommand({ ...command, ranking: [] })).toThrow('command.ranking is invalid')
    expect(() => validateMeetingCommand({ ...command, ranking: ['north', 'north'] })).toThrow('command.ranking is invalid')
  })
});

describe('command limits and options', () => {
  const debate = { type: 'OpenDebate', motionId: 'm1' }
  it('accepts a debate length or a closing time, not both', () => {
    for (const command of [debate, { ...debate, durationSeconds: 90 }, { ...debate, closesAt: '2026-12-22T20:00:00Z' }]) expect(validateMeetingCommand(command)).toEqual(command)
    expect(() => validateMeetingCommand({ ...debate, durationSeconds: 90, closesAt: '2026-12-22T20:00:00Z' })).toThrow('cannot both be set')
    for (const durationSeconds of [0, 1.5, 86_401]) expect(() => validateMeetingCommand({ ...debate, durationSeconds })).toThrow('command.durationSeconds is invalid')
  })
  it('allows a named threshold on yes-or-no votes only', () => {
    const vote = { type: 'OpenVote', voteId: 'v1', motionId: 'm1', method: 'counted', threshold: 'twoThirds' }
    expect(validateMeetingCommand(vote)).toEqual(vote)
    expect(() => validateMeetingCommand({ ...vote, method: 'plurality', optionIds: ['a', 'b'] })).toThrow('command.threshold is not allowed')
  })
  it('refuses unknown results and oversized text', () => {
    expect(() => validateMeetingCommand({ type: 'BreakTie', voteId: 'v1', result: 'tied' })).toThrow('command.result is invalid')
    expect(() => validateMeetingCommand({ type: 'IntroduceMotion', motionId: 'm1', text: 'x'.repeat(10_001) })).toThrow('command.text is too long')
  })
})

describe('validateRulesProfile', () => {
  const profile = { id: 'chapter', version: 1, quorum: { type: 'fixed', minimum: 10 }, debate: { defaultDurationSeconds: 300 }, voteMethods: ['counted'], motionThreshold: { numerator: 1, denominator: 2, basis: 'votesCast' }, thresholds: { twoThirds: { numerator: 2, denominator: 3, basis: 'votesCast' } }, tiePolicy: 'motionFails' }
  it('accepts a complete profile', () => expect(validateRulesProfile(profile)).toEqual(profile))
  it('drops a setting that older rules files have and that never did anything', () => expect(validateRulesProfile({ ...profile, overrides: { quorumIndependentActions: ['x'] } })).toEqual(profile))
  it.each([
    [{ id: ' ' }, 'profile.id'], [{ version: 0 }, 'profile.version'], [{ extra: 1 }, 'profile.extra is not allowed'], [{ voteMethods: ['applause'] }, 'profile.voteMethods'],
    [{ thresholds: { most: { numerator: 3, denominator: 2, basis: 'votesCast' } } }, 'profile.thresholds.most must not exceed one'], [{ tiePolicy: 'coin' }, 'profile.tiePolicy'],
    [{ debate: { defaultDurationSeconds: 300, chairTakesPart: 'yes' } }, 'profile.debate.chairTakesPart must be true or false'],
    [{ reconsider: { movers: 'nobody' } }, 'profile.reconsider.movers'], [{ reconsider: { movers: 'anyone', threshold: 'most' } }, 'profile.reconsider.threshold must be named in profile.thresholds'],
  ])('rejects %j', (change, message) => expect(() => validateRulesProfile({ ...profile, ...change })).toThrow(message))
})
