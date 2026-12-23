export type MeetingRole =
  | 'administrator'
  | 'chair'
  | 'parliamentarian'
  | 'secretary'
  | 'teller'
  | 'delegate'
  | 'alternate'
  | 'participant'
  | 'observer'
  | 'technicalOperator'

export type MeetingPhase = 'uninitialized' | 'initialized' | 'open' | 'recessed' | 'adjourned'

export interface VoteThreshold { numerator: number; denominator: number; basis: 'votesCast' }

export interface RulesProfile {
  id: string
  version: number
  quorum: { type: 'fixed'; minimum: number }
  /**
   * `speakerSeconds` is the time each speaker has. The chair enforces it; nothing cuts a speaker off. `chairTakesPart`
   * is for a small body, where a chair with a voting seat moves, seconds and speaks like everyone else.
   */
  debate: { defaultDurationSeconds: number; speakerSeconds?: number; chairTakesPart?: boolean }
  voteMethods: readonly VoteMethod[]
  motionThreshold: VoteThreshold
  /** Other thresholds the chair may choose when opening a vote, by name, such as two-thirds. */
  thresholds?: Readonly<Record<string, VoteThreshold>>
  tiePolicy: 'motionFails' | 'chairDecides'
  /**
   * Who may move to reconsider a decided motion, and the name of the threshold it needs. Without this setting it is
   * someone who voted for the outcome, and the usual threshold.
   */
  reconsider?: { movers: 'prevailingSide' | 'anyone'; threshold?: string }
}

export interface AttendanceRecord {
  participantId: string
  role: MeetingRole
  checkedIn: boolean
  active: boolean
  alternateFor?: string
}

export type AgendaItemStatus = 'pending' | 'current' | 'completed'
export interface AgendaItem { id: string; title: string; status: AgendaItemStatus }
/** Which queue someone waits in: for or against the motion, or `general` while no motion is before the meeting. */
export type RecognitionSide = 'pro' | 'con' | 'general'
export type MotionResult = 'adopted' | 'rejected'
export type MotionStatus = 'pendingSecond' | 'active' | 'withdrawn' | 'tabled' | 'disposed'
export interface Motion {
  id: string
  text: string
  moverId: string
  seconderId?: string
  parentId?: string
  /** On an amendment: the full text its parent takes if the amendment is adopted. */
  replacementText?: string
  /** On a motion to bring another one back: the tabled motion to take up, or the decided one to reconsider (ADR 0016). */
  reopens?: { motionId: string; how: 'takeUp' | 'reconsider' }
  status: MotionStatus
  completionReason?: string
  disposition?: string
  result?: MotionResult
}
export interface DebateState { motionId: string; openedAt: string; closesAt: string; status: 'open' | 'closed'; closedAt?: string; reason?: string }
/** The person the chair called on last. They speak until they finish, the chair calls on someone else, or the meeting moves on. */
export interface Speaker { participantId: string; side: RecognitionSide; recognizedAt: string }
export type PointRuling = 'upheld' | 'denied'
export type AppealOutcome = 'sustained' | 'overturned'
export interface AppealState { id: string; appellantId: string; appealedAt: string; status: 'pending' | 'decided'; grounds?: string; outcome?: AppealOutcome; reason?: string; decidedAt?: string; deciderId?: string }
/** Without `motionId`, nobody had a motion before the meeting when it was raised. */
export interface PointOfOrder { id: string; text: string; raiserId: string; motionId?: string; raisedAt: string; status: 'pending' | 'ruled' | 'final'; ruling?: PointRuling; rulingReason?: string; ruledAt?: string; rulerId?: string; appeal?: AppealState }
export type BallotChoice = 'yes' | 'no' | 'abstain'
export type BinaryVoteMethod = 'counted' | 'rollCall' | 'weighted'
export type VoteMethod = BinaryVoteMethod | 'plurality' | 'rankedChoice'
export type VoteResult = 'adopted' | 'rejected' | 'tied' | 'selected'
export interface BallotRecord { choice: BallotChoice; castAt: string }
export interface CandidateBallotRecord { optionId: string; castAt: string }
export interface RankedBallotRecord { ranking: readonly string[]; castAt: string }
/** Someone else's ballot in a browser's copy of the meeting. The journal never holds one (ADR 0015). */
export interface HiddenBallotRecord { hidden: true; castAt: string }
export interface RankedChoiceRound { round: number; activeOptionIds: readonly string[]; totals: Readonly<Record<string, number>>; exhausted: number; eliminatedOptionIds: readonly string[] }
export interface VoteRuleSnapshot { rulesProfileId: string; rulesProfileVersion: number; threshold: VoteThreshold; thresholdName?: string; tiePolicy: RulesProfile['tiePolicy'] }
/** The chair's decision on a tied vote, under a profile whose tie policy is `chairDecides`. */
export interface TieBreak { result: MotionResult; decidedAt: string; deciderId: string }
export interface VoteState { id: string; motionId: string; method: VoteMethod; visibility: 'nonSecretSimulator'; rule: VoteRuleSnapshot; weights?: Readonly<Record<string, number>>; optionIds?: readonly string[]; status: 'open' | 'closed' | 'recorded'; openedAt: string; closedAt?: string; ballots: Readonly<Record<string, BallotRecord | CandidateBallotRecord | RankedBallotRecord | HiddenBallotRecord>>; yes?: number; no?: number; abstain?: number; totals?: Readonly<Record<string, number>>; rounds?: readonly RankedChoiceRound[]; ballotCount?: number; result?: VoteResult; winnerOptionId?: string; tiedOptionIds?: readonly string[]; recordedAt?: string; recorderId?: string; tieBreak?: TieBreak; /** The motion came back after this vote, so it no longer decides anything. */ superseded?: true }
export interface VoteOutcome { voteId: string; motionId: string; method: VoteMethod; visibility: 'nonSecretSimulator'; rule: VoteRuleSnapshot; weights?: Readonly<Record<string, number>>; optionIds?: readonly string[]; yes?: number; no?: number; abstain?: number; totals?: Readonly<Record<string, number>>; rounds?: readonly RankedChoiceRound[]; ballotCount?: number; result: VoteResult; winnerOptionId?: string; tiedOptionIds?: readonly string[]; recordedAt: string; recorderId: string; tieBreak?: TieBreak }
export type CorrectionPatch =
  | { type: 'motionText'; motionId: string; correctedText: string }
  | { type: 'agendaTitle'; itemId: string; correctedTitle: string }
  | { type: 'motionDisposition'; motionId: string; correctedDisposition: string }
/** `affectedEventId` is the event that had set the value, which the journal keeps as it was. */
export interface CorrectionRecord { correctionId: string; affectedEventId: string; reason: string; actorId: string; actorRole: 'chair' | 'parliamentarian'; correctedAt: string; patch: CorrectionPatch }

export interface MeetingState {
  meetingId?: string
  rulesProfileId: string
  rulesProfileVersion: number
  phase: MeetingPhase
  version: number
  /** The version of the last event that changed the business before the meeting. See ADR 0011. */
  floorVersion: number
  agenda: readonly AgendaItem[]
  attendance: Readonly<Record<string, AttendanceRecord>>
  quorum: { present: number; required: number; met: boolean }
  motions: Readonly<Record<string, Motion>>
  motionStack: readonly string[]
  recognitionQueues: Readonly<Record<RecognitionSide, readonly string[]>>
  speaker: Speaker | null
  debate: DebateState | null
  pointsOfOrder: Readonly<Record<string, PointOfOrder>>
  votes: Readonly<Record<string, VoteState>>
  outcomes: readonly VoteOutcome[]
  corrections: readonly CorrectionRecord[]
  /** The event that last set each value a correction can change, by `correctionTarget`. */
  sources: Readonly<Record<string, string>>
  // Accepted decisions are journal-derived. Rejected attempts require durable
  // deduplication at the future command-store boundary because they emit no events.
  processedCommands: Readonly<Record<string, AcceptedDecision>>
}

export type MeetingCommand =
  | { type: 'InitializeMeeting'; meetingId: string }
  | { type: 'OpenMeeting' }
  | { type: 'RecessMeeting' }
  | { type: 'ResumeMeeting' }
  | { type: 'AdjournMeeting' }
  | { type: 'CheckInParticipant'; participantId: string; participantRole: MeetingRole; alternateFor?: string }
  | { type: 'CheckOutParticipant'; participantId: string }
  | { type: 'ActivateAlternate'; alternateId: string; delegateId: string }
  | { type: 'AdoptAgenda'; items: readonly { id: string; title: string }[] }
  | { type: 'AdvanceAgenda' }
  /** Replaces the items that have not come up yet. Without any, the current item is the last. */
  | { type: 'ChangeAgenda'; items: readonly { id: string; title: string }[] }
  | { type: 'JoinRecognitionQueue'; side: RecognitionSide }
  | { type: 'WithdrawRecognitionQueue'; side: RecognitionSide }
  | { type: 'ReorderRecognitionQueue'; side: RecognitionSide; participantIds: readonly string[] }
  | { type: 'RecognizeSpeaker'; side: RecognitionSide; participantId: string }
  /** The speaker is done. They say so themselves, or the chair does. */
  | { type: 'FinishSpeaking' }
  | { type: 'IntroduceMotion'; motionId: string; text: string }
  | { type: 'SecondMotion'; motionId: string }
  | { type: 'AmendMotion'; motionId: string; text: string; parentId: string; replacementText?: string }
  /** Moves to bring back a motion: to take it up if it was tabled, or to reconsider it if it was decided. */
  | { type: 'MoveToReopen'; motionId: string; targetId: string }
  | { type: 'WithdrawMotion'; motionId: string; reason?: string }
  | { type: 'TableMotion'; motionId: string; reason: string }
  | { type: 'DisposeMotion'; motionId: string; disposition: string; result?: MotionResult }
  /** Without `closesAt`, debate lasts `durationSeconds`, or the profile's default duration. */
  | { type: 'OpenDebate'; motionId: string; closesAt?: string; durationSeconds?: number }
  | { type: 'CloseDebate'; motionId: string; reason?: string }
  | { type: 'RaisePointOfOrder'; pointId: string; text: string }
  | { type: 'RuleOnPointOfOrder'; pointId: string; ruling: PointRuling; reason: string }
  | { type: 'AppealRuling'; pointId: string; appealId: string; grounds?: string }
  | { type: 'RecordAppealOutcome'; pointId: string; appealId: string; outcome: AppealOutcome; reason: string }
  | { type: 'OpenVote'; voteId: string; motionId: string; method: 'counted' | 'rollCall'; threshold?: string }
  | { type: 'OpenVote'; voteId: string; motionId: string; method: 'weighted'; weights: Readonly<Record<string, number>>; threshold?: string }
  | { type: 'OpenVote'; voteId: string; motionId: string; method: 'plurality'; optionIds: readonly string[] }
  | { type: 'OpenVote'; voteId: string; motionId: string; method: 'rankedChoice'; optionIds: readonly string[] }
  | { type: 'CastVote'; voteId: string; choice: BallotChoice }
  | { type: 'CastVote'; voteId: string; optionId: string }
  | { type: 'CastVote'; voteId: string; ranking: readonly string[] }
  | { type: 'CloseVote'; voteId: string }
  | { type: 'RecordVoteOutcome'; voteId: string }
  | { type: 'BreakTie'; voteId: string; result: MotionResult }
  /** Fixes how something was written down. It does not change what the meeting decided. */
  | { type: 'ApplyChairCorrection'; correctionId: string; reason: string; patch: CorrectionPatch }

export interface CommandEnvelope {
  id: string
  expectedVersion: number
  actorId: string
  role: MeetingRole
  occurredAt: string
  command: MeetingCommand
}

export type MeetingEventType =
  | 'MeetingInitialized'
  | 'MeetingOpened'
  | 'MeetingRecessed'
  | 'MeetingResumed'
  | 'MeetingAdjourned'
  | 'ParticipantCheckedIn'
  | 'ParticipantCheckedOut'
  | 'AlternateActivated'
  | 'QuorumChanged'
  | 'AgendaAdopted' | 'AgendaAdvanced' | 'AgendaChanged'
  | 'RecognitionQueueJoined' | 'RecognitionQueueWithdrawn' | 'RecognitionQueueReordered' | 'SpeakerRecognized' | 'SpeakerFinished'
  | 'MotionIntroduced' | 'MotionSeconded' | 'MotionAmended' | 'MotionWithdrawn' | 'MotionTabled' | 'MotionDisposed' | 'MotionTextAmended' | 'MotionReopened'
  | 'DebateOpened' | 'DebateClosed'
  | 'PointOfOrderRaised' | 'PointOfOrderRuled' | 'RulingAppealed' | 'AppealOutcomeRecorded'
  | 'VoteOpened' | 'VoteCast' | 'VoteClosed' | 'VoteOutcomeRecorded' | 'TieBroken'
  | 'ChairCorrectionApplied'

export interface MeetingEventPayloadMap {
  MeetingInitialized: { meetingId: string; rulesProfileId: string; rulesProfileVersion: number }
  MeetingOpened: Record<string, never>
  MeetingRecessed: Record<string, never>
  MeetingResumed: Record<string, never>
  MeetingAdjourned: Record<string, never>
  ParticipantCheckedIn: { record: AttendanceRecord; deactivatedAlternateIds: readonly string[] }
  ParticipantCheckedOut: { participantId: string }
  AlternateActivated: { alternateId: string; delegateId: string; deactivatedAlternateIds: readonly string[] }
  QuorumChanged: { present: number; required: number; met: boolean }
  AgendaAdopted: { items: readonly AgendaItem[] }
  AgendaAdvanced: { completedItemId: string; currentItemId?: string }
  /** The whole agenda after the change, with the items that are done or current as they were. */
  AgendaChanged: { items: readonly AgendaItem[] }
  RecognitionQueueJoined: { side: RecognitionSide; participantId: string }
  RecognitionQueueWithdrawn: { side: RecognitionSide; participantId: string }
  RecognitionQueueReordered: { side: RecognitionSide; participantIds: readonly string[] }
  SpeakerRecognized: { speaker: Speaker }
  SpeakerFinished: { participantId: string }
  MotionIntroduced: { motion: Motion }
  MotionSeconded: { motionId: string; seconderId: string }
  MotionAmended: { motion: Motion }
  MotionWithdrawn: { motionId: string; reason?: string }
  MotionTabled: { motionId: string; reason: string }
  MotionDisposed: { motionId: string; disposition: string; result?: MotionResult }
  MotionTextAmended: { motionId: string; amendmentId: string; text: string }
  /** `byMotionId` is the adopted motion that brought it back. */
  MotionReopened: { motionId: string; byMotionId: string }
  DebateOpened: { debate: DebateState }
  DebateClosed: { motionId: string; closedAt: string; reason?: string }
  PointOfOrderRaised: { point: PointOfOrder }
  PointOfOrderRuled: { pointId: string; ruling: PointRuling; reason: string; ruledAt: string; rulerId: string }
  RulingAppealed: { pointId: string; appeal: AppealState }
  AppealOutcomeRecorded: { pointId: string; appealId: string; outcome: AppealOutcome; reason: string; decidedAt: string; deciderId: string }
  VoteOpened: { vote: VoteState }
  VoteCast: { voteId: string; voterId: string; ballot: BallotRecord | CandidateBallotRecord | RankedBallotRecord | HiddenBallotRecord }
  VoteClosed: { voteId: string; closedAt: string }
  VoteOutcomeRecorded: { outcome: VoteOutcome }
  TieBroken: { voteId: string; tieBreak: TieBreak }
  ChairCorrectionApplied: CorrectionRecord
}

export type MeetingEventOf<T extends MeetingEventType> = T extends MeetingEventType ? {
  readonly id: string
  readonly type: T
  readonly aggregateVersion: number
  readonly occurredAt: string
  readonly causationId: string
  readonly payload: Readonly<MeetingEventPayloadMap[T]>
} : never

export type MeetingEvent = {
  [T in MeetingEventType]: MeetingEventOf<T>
}[MeetingEventType]

export interface AcceptedDecision {
  accepted: true
  events: readonly MeetingEvent[]
}

export type RejectionCode =
  | 'STALE_VERSION'
  | 'DUPLICATE_COMMAND'
  | 'ROLE_FORBIDDEN'
  | 'INVALID_PHASE'
  | 'QUORUM_REQUIRED'
  | 'NO_ACTIVE_QUESTION'
  | 'ACTIVE_QUESTION_EXISTS'
  | 'INVALID_PARENT'
  | 'ALREADY_QUEUED'
  | 'ALREADY_VOTED'
  | 'INVALID_COMMAND'

export interface RejectedDecision {
  accepted: false
  code: RejectionCode
  explanation: string
}

export type Decision = AcceptedDecision | RejectedDecision
