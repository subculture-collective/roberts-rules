import { createInitialState, reduce } from './reduce.js'
import type { AttendanceRecord, MeetingEvent, MeetingState, Motion, PointOfOrder, RulesProfile, VoteState } from './types.js'

export interface MinutesMotion {
  /** As it ended: with the text as amended or corrected, and its outcome if it has one. */
  motion: Motion
  /** The text as first proposed, when it differs. */
  originalText?: string
  /** Who voted how is kept for a roll call only. Other votes have no ballots here. */
  votes: readonly VoteState[]
  /** Set if it came back after it had ended (ADR 0016): each time, how it had ended, the votes until then, and when it came back. */
  earlier?: readonly { motion: Motion; votes: readonly VoteState[]; reopenedAt: string; how: 'takeUp' | 'reconsider' }[]
  amendments: readonly MinutesMotion[]
}

/** What a secretary needs to write minutes: what was done and when, not what was said. People are IDs, as in the journal. */
export interface Minutes {
  openedAt?: string
  adjournedAt?: string
  recesses: readonly { startedAt: string; endedAt?: string }[]
  /** `changes` lists each time quorum was lost or regained after the opening. */
  quorum: { required: number; atOpening?: number; changes: readonly { at: string; present: number; met: boolean }[] }
  /** `arrivedAt` is the first arrival. `leftAt` is set for people who were gone at the end. */
  attendance: readonly (Pick<AttendanceRecord, 'participantId' | 'role' | 'alternateFor'> & { arrivedAt: string; leftAt?: string })[]
  /** As it was at the end. */
  agenda: readonly string[]
  /** Set if the agenda changed after it was adopted: the titles as adopted, and when each change was made. */
  agendaChanges?: { adopted: readonly string[]; at: readonly string[] }
  /** Main motions and points of order, in the order they came up. */
  business: readonly ({ type: 'motion'; entry: MinutesMotion } | { type: 'pointOfOrder'; point: PointOfOrder })[]
}

export function draftMinutes(profile: RulesProfile, events: readonly MeetingEvent[]): Minutes {
  let state = createInitialState(profile)
  let openedAt: string | undefined
  let adjournedAt: string | undefined
  let atOpening: number | undefined
  const recesses: { startedAt: string; endedAt?: string }[] = []
  const quorumChanges: { at: string; present: number; met: boolean }[] = []
  const arrivals = new Map<string, string>()
  const departures = new Map<string, string>()
  const proposed = new Map<string, Motion>()
  let adopted: readonly { id: string; title: string }[] = []
  const changedAt: string[] = []
  const order: ({ motionId: string } | { pointId: string })[] = []

  const earlier = new Map<string, NonNullable<MinutesMotion['earlier']>[number][]>()
  const votesOn = (motionId: string) => Object.values(state.votes).filter((vote) => vote.motionId === motionId && !vote.superseded).map((vote) => vote.method === 'rollCall' ? vote : { ...vote, ballots: {} })

  for (const event of events) {
    if (event.type === 'MotionReopened') {
      const { motionId, byMotionId } = event.payload
      earlier.set(motionId, [...earlier.get(motionId) ?? [], { motion: state.motions[motionId]!, votes: votesOn(motionId), reopenedAt: event.occurredAt, how: state.motions[byMotionId]!.reopens!.how }])
    }
    // What is corrected was written down wrong from the start, unless an amendment has replaced it since.
    if (event.type === 'ChairCorrectionApplied') {
      const { patch } = event.payload
      if (patch.type === 'agendaTitle') adopted = adopted.map((item) => item.id === patch.itemId ? { ...item, title: patch.correctedTitle } : item)
      const original = patch.type === 'motionText' ? proposed.get(patch.motionId) : undefined
      if (patch.type === 'motionText' && original?.text === state.motions[patch.motionId]!.text) proposed.set(patch.motionId, { ...original, text: patch.correctedText })
    }
    state = reduce(state, event)
    const at = event.occurredAt
    switch (event.type) {
      case 'MeetingOpened': openedAt = at; atOpening = state.quorum.present; break
      case 'MeetingRecessed': recesses.push({ startedAt: at }); break
      case 'MeetingResumed': recesses.at(-1)!.endedAt = at; break
      case 'MeetingAdjourned': adjournedAt = at; break
      case 'QuorumChanged': if (openedAt) quorumChanges.push({ at, present: event.payload.present, met: event.payload.met }); break
      case 'ParticipantCheckedIn': {
        const { participantId } = event.payload.record
        if (!arrivals.has(participantId)) arrivals.set(participantId, at)
        break
      }
      case 'ParticipantCheckedOut': departures.set(event.payload.participantId, at); break
      case 'MotionIntroduced':
      case 'MotionAmended':
        proposed.set(event.payload.motion.id, event.payload.motion)
        order.push({ motionId: event.payload.motion.id })
        break
      case 'AgendaAdopted': adopted = event.payload.items; break
      case 'AgendaChanged': changedAt.push(at); break
      case 'PointOfOrderRaised': order.push({ pointId: event.payload.point.id }); break
      default: break
    }
  }

  const describe = (motionId: string): MinutesMotion => {
    const motion = state.motions[motionId]!
    const original = proposed.get(motionId)!.text
    return {
      motion,
      ...(original === motion.text ? {} : { originalText: original }),
      votes: votesOn(motionId),
      ...(earlier.has(motionId) ? { earlier: earlier.get(motionId)! } : {}),
      amendments: [...proposed.values()].filter(({ parentId }) => parentId === motionId).map(({ id }) => describe(id)),
    }
  }
  return {
    ...(openedAt === undefined ? {} : { openedAt }),
    ...(adjournedAt === undefined ? {} : { adjournedAt }),
    recesses,
    quorum: { required: state.quorum.required, ...(atOpening === undefined ? {} : { atOpening }), changes: quorumChanges },
    attendance: attendance(state, arrivals, departures),
    agenda: state.agenda.map(({ title }) => title),
    ...(changedAt.length === 0 ? {} : { agendaChanges: { adopted: adopted.map(({ title }) => title), at: changedAt } }),
    business: order.flatMap((entry): Minutes['business'] => {
      if ('pointId' in entry) return [{ type: 'pointOfOrder', point: state.pointsOfOrder[entry.pointId]! }]
      return proposed.get(entry.motionId)!.parentId === undefined ? [{ type: 'motion', entry: describe(entry.motionId) }] : []
    }),
  }
}

function attendance(state: MeetingState, arrivals: ReadonlyMap<string, string>, departures: ReadonlyMap<string, string>): Minutes['attendance'] {
  return Object.values(state.attendance).map(({ participantId, role, alternateFor, checkedIn }) => {
    const leftAt = checkedIn ? undefined : departures.get(participantId)
    return { participantId, role, ...(alternateFor === undefined ? {} : { alternateFor }), arrivedAt: arrivals.get(participantId)!, ...(leftAt === undefined ? {} : { leftAt }) }
  })
}
