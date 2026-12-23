import type { CorrectionPatch, MeetingEvent, MeetingEventType, MeetingState, RulesProfile } from './types.js'

// What people do for themselves, and the chair's handling of speakers and of later agenda items. None of it changes the business before the meeting.
const individualEvents: ReadonlySet<MeetingEventType> = new Set<MeetingEventType>([
  'ParticipantCheckedIn', 'ParticipantCheckedOut', 'AlternateActivated', 'QuorumChanged',
  'RecognitionQueueJoined', 'RecognitionQueueWithdrawn', 'RecognitionQueueReordered', 'SpeakerRecognized', 'SpeakerFinished', 'VoteCast', 'AgendaChanged',
])

export function createInitialState(profile: RulesProfile): MeetingState {
  return {
    rulesProfileId: profile.id,
    rulesProfileVersion: profile.version,
    phase: 'uninitialized',
    version: 0,
    floorVersion: 0,
    agenda: [],
    attendance: {},
    quorum: { present: 0, required: profile.quorum.minimum, met: profile.quorum.minimum === 0 },
    motions: {},
    motionStack: [],
    recognitionQueues: { pro: [], con: [], general: [] },
    speaker: null,
    debate: null,
    pointsOfOrder: {},
    votes: {},
    outcomes: [],
    corrections: [],
    sources: {},
    processedCommands: {},
  }
}

export function reduce(state: MeetingState, event: MeetingEvent): MeetingState {
  const expectedVersion = state.version + 1
  if (event.aggregateVersion !== expectedVersion) {
    throw new Error(`Invalid aggregate version: expected ${expectedVersion}, received ${event.aggregateVersion}`)
  }
  const next = applyEvent(state, event)
  const set = targetsSetBy(event)
  const priorEvents = state.processedCommands[event.causationId]?.events ?? []
  return {
    ...next,
    version: event.aggregateVersion,
    floorVersion: individualEvents.has(event.type) ? state.floorVersion : event.aggregateVersion,
    ...(set.length === 0 ? {} : { sources: { ...state.sources, ...Object.fromEntries(set.map((target) => [target, event.id])) } }),
    processedCommands: {
      ...state.processedCommands,
      [event.causationId]: { accepted: true, events: [...priorEvents, event] },
    },
  }
}

/** Names the value that a correction changes, for `MeetingState.sources`. */
export function correctionTarget(patch: Pick<Extract<CorrectionPatch, { motionId: string }>, 'type' | 'motionId'> | Pick<Extract<CorrectionPatch, { itemId: string }>, 'type' | 'itemId'>): string {
  return `${patch.type}:${'itemId' in patch ? patch.itemId : patch.motionId}`
}

function targetsSetBy(event: MeetingEvent): readonly string[] {
  switch (event.type) {
    case 'AgendaAdopted':
    case 'AgendaChanged': return event.payload.items.map(({ id }) => correctionTarget({ type: 'agendaTitle', itemId: id }))
    case 'MotionIntroduced':
    case 'MotionAmended': return [correctionTarget({ type: 'motionText', motionId: event.payload.motion.id })]
    case 'MotionTextAmended': return [correctionTarget({ type: 'motionText', motionId: event.payload.motionId })]
    case 'MotionDisposed': return [correctionTarget({ type: 'motionDisposition', motionId: event.payload.motionId })]
    case 'ChairCorrectionApplied': return [correctionTarget(event.payload.patch)]
    default: return []
  }
}

function applyEvent(state: MeetingState, event: MeetingEvent): MeetingState {
  switch (event.type) {
    case 'MeetingInitialized':
      validateInitializedPayload(event.payload)
      return {
        ...state,
        meetingId: event.payload.meetingId,
        phase: 'initialized',
      }
    case 'MeetingOpened':
    case 'MeetingResumed':
      return { ...state, phase: 'open' }
    case 'MeetingRecessed':
      return { ...state, phase: 'recessed', speaker: null }
    case 'MeetingAdjourned':
      return { ...state, phase: 'adjourned', speaker: null }
    case 'ParticipantCheckedIn': {
      const record = event.payload.record
      if (!isAttendanceRecord(record)) throw new Error('Invalid attendance event payload')
      validateStringArray(event.payload.deactivatedAlternateIds)
      return withAttendance(state, {
        ...deactivateParticipants(state.attendance, event.payload.deactivatedAlternateIds),
        [record.participantId]: { ...record },
      })
    }
    case 'ParticipantCheckedOut': {
      const participantId = asString(event.payload.participantId)
      const current = state.attendance[participantId]
      if (current === undefined) throw new Error('Cannot check out an unknown participant')
      const { pro, con, general } = state.recognitionQueues
      const stays = (id: string) => id !== participantId
      return withAttendance({
        ...state,
        speaker: state.speaker?.participantId === participantId ? null : state.speaker,
        recognitionQueues: { pro: pro.filter(stays), con: con.filter(stays), general: general.filter(stays) },
      }, {
        ...state.attendance,
        [participantId]: { ...current, checkedIn: false, active: false },
      })
    }
    case 'AlternateActivated': {
      const { alternateId, delegateId, deactivatedAlternateIds } = event.payload
      if (typeof alternateId !== 'string' || typeof delegateId !== 'string') throw new Error('Invalid event payload')
      validateStringArray(deactivatedAlternateIds)
      const alternate = state.attendance[alternateId]
      if (alternate === undefined) throw new Error('Cannot activate an unknown alternate')
      const delegate = state.attendance[delegateId]
      return withAttendance(state, {
        ...deactivateParticipants(state.attendance, deactivatedAlternateIds),
        [alternateId]: { ...alternate, active: true },
        ...(delegate === undefined ? {} : { [delegateId]: { ...delegate, active: false } }),
      })
    }
    case 'QuorumChanged':
      validateQuorumPayload(event.payload)
      return {
        ...state,
        quorum: {
          present: event.payload.present,
          required: event.payload.required,
          met: event.payload.met,
        },
      }
    case 'AgendaAdopted':
    case 'AgendaChanged':
      return { ...state, agenda: event.payload.items.map((item) => ({ ...item })) }
    case 'AgendaAdvanced':
      return {
        ...state,
        // Whoever waited to speak outside a motion wanted to speak on the item that is now done.
        recognitionQueues: { ...state.recognitionQueues, general: [] },
        speaker: state.speaker?.side === 'general' ? null : state.speaker,
        pointsOfOrder: finalizeRuledPoints(state.pointsOfOrder, undefined),
        agenda: state.agenda.map((item) => {
          if (item.id === event.payload.completedItemId) return { ...item, status: 'completed' }
          if (item.id === event.payload.currentItemId) return { ...item, status: 'current' }
          return item
        }),
      }
    case 'RecognitionQueueJoined':
      return {
        ...state,
        recognitionQueues: {
          ...state.recognitionQueues,
          [event.payload.side]: [...state.recognitionQueues[event.payload.side], event.payload.participantId],
        },
      }
    case 'RecognitionQueueWithdrawn':
      return {
        ...state,
        recognitionQueues: {
          ...state.recognitionQueues,
          [event.payload.side]: state.recognitionQueues[event.payload.side]
            .filter((id) => id !== event.payload.participantId),
        },
      }
    case 'RecognitionQueueReordered':
      return {
        ...state,
        recognitionQueues: {
          ...state.recognitionQueues,
          [event.payload.side]: [...event.payload.participantIds],
        },
      }
    case 'SpeakerRecognized': {
      const speaker = event.payload.speaker
      return {
        ...state,
        speaker: { ...speaker },
        recognitionQueues: {
          ...state.recognitionQueues,
          [speaker.side]: state.recognitionQueues[speaker.side].filter((id) => id !== speaker.participantId),
        },
      }
    }
    case 'SpeakerFinished':
      return { ...state, speaker: null }
    case 'MotionIntroduced':
    case 'MotionAmended':
      return {
        ...state,
        motions: { ...state.motions, [event.payload.motion.id]: { ...event.payload.motion } },
        motionStack: [...state.motionStack, event.payload.motion.id],
        recognitionQueues: withoutDebateQueues(state),
        speaker: null,
        debate: null,
        pointsOfOrder: finalizeRuledPoints(state.pointsOfOrder, state.motionStack.at(-1)),
      }
    case 'MotionSeconded':
      return {
        ...state,
        motions: {
          ...state.motions,
          [event.payload.motionId]: {
            ...state.motions[event.payload.motionId]!,
            status: 'active',
            seconderId: event.payload.seconderId,
          },
        },
      }
    case 'MotionWithdrawn':
      return completeMotion(state, event.payload.motionId, 'withdrawn', event.payload.reason)
    case 'MotionTabled':
      return completeMotion(state, event.payload.motionId, 'tabled', event.payload.reason)
    case 'MotionDisposed':
      return completeMotion(state, event.payload.motionId, 'disposed', undefined, event.payload.disposition, event.payload.result)
    case 'MotionTextAmended':
      return {
        ...state,
        motions: {
          ...state.motions,
          [event.payload.motionId]: { ...state.motions[event.payload.motionId]!, text: event.payload.text },
        },
      }
    case 'MotionReopened': {
      const motion = { ...state.motions[event.payload.motionId]!, status: 'active' as const }
      delete motion.completionReason
      delete motion.disposition
      delete motion.result
      return {
        ...state,
        motions: { ...state.motions, [motion.id]: motion },
        motionStack: [...state.motionStack, motion.id],
        votes: Object.fromEntries(Object.entries(state.votes).map(([id, vote]) => [id, vote.motionId === motion.id ? { ...vote, superseded: true as const } : vote])),
      }
    }
    case 'DebateOpened':
      return { ...state, debate: { ...event.payload.debate } }
    case 'DebateClosed':
      return {
        ...state,
        speaker: null,
        debate: state.debate === null ? null : {
          ...state.debate,
          status: 'closed',
          closedAt: event.payload.closedAt,
          ...(event.payload.reason === undefined ? {} : { reason: event.payload.reason }),
        },
      }
    case 'PointOfOrderRaised':
      return {
        ...state,
        pointsOfOrder: {
          ...state.pointsOfOrder,
          [event.payload.point.id]: { ...event.payload.point },
        },
      }
    case 'PointOfOrderRuled': {
      const point = state.pointsOfOrder[event.payload.pointId]!
      return {
        ...state,
        pointsOfOrder: {
          ...state.pointsOfOrder,
          [point.id]: {
            ...point,
            status: 'ruled',
            ruling: event.payload.ruling,
            rulingReason: event.payload.reason,
            ruledAt: event.payload.ruledAt,
            rulerId: event.payload.rulerId,
          },
        },
      }
    }
    case 'RulingAppealed': {
      const point = state.pointsOfOrder[event.payload.pointId]!
      return {
        ...state,
        pointsOfOrder: {
          ...state.pointsOfOrder,
          [point.id]: { ...point, appeal: { ...event.payload.appeal } },
        },
      }
    }
    case 'AppealOutcomeRecorded': {
      const point = state.pointsOfOrder[event.payload.pointId]!
      return {
        ...state,
        pointsOfOrder: {
          ...state.pointsOfOrder,
          [point.id]: {
            ...point,
            status: 'final',
            appeal: {
              ...point.appeal!,
              status: 'decided',
              outcome: event.payload.outcome,
              reason: event.payload.reason,
              decidedAt: event.payload.decidedAt,
              deciderId: event.payload.deciderId,
            },
          },
        },
      }
    }
    case 'VoteOpened':
      return {
        ...state,
        speaker: null,
        votes: {
          ...state.votes,
          [event.payload.vote.id]: { ...event.payload.vote, ballots: {} },
        },
      }
    case 'VoteCast': {
      const vote = state.votes[event.payload.voteId]!
      return {
        ...state,
        votes: {
          ...state.votes,
          [vote.id]: {
            ...vote,
            ballots: { ...vote.ballots, [event.payload.voterId]: { ...event.payload.ballot } },
          },
        },
      }
    }
    case 'VoteClosed': {
      const vote = state.votes[event.payload.voteId]!
      return {
        ...state,
        votes: {
          ...state.votes,
          [vote.id]: { ...vote, status: 'closed', closedAt: event.payload.closedAt },
        },
      }
    }
    case 'VoteOutcomeRecorded': {
      const outcome = event.payload.outcome
      const vote = state.votes[outcome.voteId]!
      return {
        ...state,
        votes: {
          ...state.votes,
          [vote.id]: {
            ...vote,
            status: 'recorded',
            ...(outcome.method === 'plurality' || outcome.method === 'rankedChoice'
              ? {
                  ...(outcome.totals ? { totals: { ...outcome.totals } } : {}),
                  ...(outcome.rounds ? { rounds: outcome.rounds.map((round) => ({ ...round, activeOptionIds: [...round.activeOptionIds], totals: { ...round.totals }, eliminatedOptionIds: [...round.eliminatedOptionIds] })) } : {}),
                  ...(outcome.winnerOptionId ? { winnerOptionId: outcome.winnerOptionId } : {}),
                  ...(outcome.tiedOptionIds ? { tiedOptionIds: [...outcome.tiedOptionIds] } : {}),
                }
              : { yes: outcome.yes, no: outcome.no, abstain: outcome.abstain }),
            ...(outcome.ballotCount === undefined ? {} : { ballotCount: outcome.ballotCount }),
            result: outcome.result,
            recordedAt: outcome.recordedAt,
            recorderId: outcome.recorderId,
          },
        },
        outcomes: [...state.outcomes, { ...outcome }],
      }
    }
    case 'TieBroken': {
      const { voteId, tieBreak } = event.payload
      const decided = { result: tieBreak.result, tieBreak: { ...tieBreak } }
      return {
        ...state,
        votes: { ...state.votes, [voteId]: { ...state.votes[voteId]!, ...decided } },
        outcomes: state.outcomes.map((outcome) => outcome.voteId === voteId ? { ...outcome, ...decided } : outcome),
      }
    }
    case 'ChairCorrectionApplied':
      return applyCorrection(state, event.payload)
    default:
      return assertNever(event)
  }
}

function applyCorrection(state: MeetingState, correction: MeetingState['corrections'][number]): MeetingState {
  const record = { ...correction, patch: { ...correction.patch } }
  switch (record.patch.type) {
    case 'motionText':
      return {
        ...state,
        motions: {
          ...state.motions,
          [record.patch.motionId]: {
            ...state.motions[record.patch.motionId]!,
            text: record.patch.correctedText,
          },
        },
        corrections: [...state.corrections, record],
      }
    case 'agendaTitle': {
      const patch = record.patch
      return {
        ...state,
        agenda: state.agenda.map((item) => item.id === patch.itemId
          ? { ...item, title: patch.correctedTitle }
          : item),
        corrections: [...state.corrections, record],
      }
    }
    case 'motionDisposition':
      return {
        ...state,
        motions: {
          ...state.motions,
          [record.patch.motionId]: {
            ...state.motions[record.patch.motionId]!,
            disposition: record.patch.correctedDisposition,
          },
        },
        corrections: [...state.corrections, record],
      }
  }
}

function completeMotion(state: MeetingState, motionId: string, status: 'withdrawn' | 'tabled' | 'disposed', reason?: string, disposition?: string, result?: 'adopted' | 'rejected'): MeetingState {
  return {
    ...state,
    motions: {
      ...state.motions,
      [motionId]: {
        ...state.motions[motionId]!,
        status,
        ...(reason === undefined ? {} : { completionReason: reason }),
        ...(disposition === undefined ? {} : { disposition }),
        ...(result === undefined ? {} : { result }),
      },
    },
    motionStack: state.motionStack.filter((id) => id !== motionId),
    recognitionQueues: withoutDebateQueues(state),
    speaker: null,
    debate: null,
    pointsOfOrder: finalizeRuledPoints(state.pointsOfOrder, motionId),
  }
}

/** Rulings can be appealed until the meeting moves on from what was before it, which may have been no motion at all. */
function finalizeRuledPoints(
  points: MeetingState['pointsOfOrder'],
  outgoingMotionId: string | undefined,
): MeetingState['pointsOfOrder'] {
  return Object.fromEntries(Object.entries(points).map(([id, point]) => [
    id,
    point.motionId === outgoingMotionId && point.status === 'ruled' && point.appeal === undefined
      ? { ...point, status: 'final' as const }
      : point,
  ]))
}

/** Who wanted to speak for or against depends on the motion. The general queue waits until no motion is pending again. */
function withoutDebateQueues(state: MeetingState): MeetingState['recognitionQueues'] {
  return { pro: [], con: [], general: state.recognitionQueues.general }
}

function deactivateParticipants(
  attendance: MeetingState['attendance'],
  participantIds: readonly string[],
): MeetingState['attendance'] {
  const next = { ...attendance }
  for (const participantId of participantIds) {
    const record = next[participantId]
    if (record === undefined) throw new Error(`Cannot deactivate unknown participant ${participantId}`)
    next[participantId] = { ...record, active: false }
  }
  return next
}

function withAttendance(state: MeetingState, attendance: MeetingState['attendance']): MeetingState {
  const present = Object.values(attendance).filter((record) =>
    record.checkedIn && record.active && (record.role === 'delegate' || record.role === 'alternate')).length
  return {
    ...state,
    attendance,
    quorum: { ...state.quorum, present, met: present >= state.quorum.required },
  }
}

function isAttendanceRecord(value: unknown): value is MeetingState['attendance'][string] {
  if (typeof value !== 'object' || value === null) return false
  const record = value as Record<string, unknown>
  return typeof record.participantId === 'string' && typeof record.role === 'string'
    && typeof record.checkedIn === 'boolean' && typeof record.active === 'boolean'
}

function validateInitializedPayload(value: MeetingEvent['payload']): void {
  const payload = value as Record<string, unknown>
  if (typeof payload.meetingId !== 'string' || typeof payload.rulesProfileId !== 'string'
    || typeof payload.rulesProfileVersion !== 'number') throw new Error('Invalid event payload')
}

function validateStringArray(value: readonly string[]): void {
  if (!Array.isArray(value) || value.some((item: unknown) => typeof item !== 'string')) {
    throw new Error('Invalid event payload')
  }
}

function validateQuorumPayload(value: { present: number; required: number; met: boolean }): void {
  if (typeof value.present !== 'number' || typeof value.required !== 'number' || typeof value.met !== 'boolean') {
    throw new Error('Invalid event payload')
  }
}

function assertNever(value: never): never {
  throw new Error(`Unknown meeting event: ${String((value as { type?: unknown }).type)}`)
}

function asString(value: unknown): string {
  if (typeof value !== 'string') throw new Error('Invalid event payload')
  return value
}
