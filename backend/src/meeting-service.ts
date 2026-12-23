import { createHash } from 'node:crypto';
import { canonicalStringify, createInitialState, decide, draftMinutes, reduce, viewEvent, viewState, type Decision, type MeetingCommand, type MeetingEvent, type MeetingRole, type MeetingState, type Minutes, type RulesProfile } from '@subculture/roberts-rules-meeting-domain';
import type { Pool, PoolClient } from 'pg';
import { withTransaction } from './db.js';
import { PostgresMeetingStore, type MeetingInfo, type NamedEvent, type StoredMeeting } from './meeting-store.js';
import { PostgresSessionStore } from './session-store.js';

/** `session` is the hash of the token the person signed in with. With it, `lock` can tell that they were removed since. */
export interface MeetingPrincipal { actorId: string; role: MeetingRole; session?: string }
export interface SubmitCommandInput { meetingId: string; commandId: string; expectedVersion: number; command: MeetingCommand }
/** A meeting as it is now. A browser starts from one and follows the event stream from `state.version`. */
export interface MeetingSnapshot { state: MeetingState; profile: RulesProfile; info: MeetingInfo }

/** What a secretary writes the minutes from. `officers` held the role at some point; the journal does not name them. */
export interface MeetingMinutes { minutes: Minutes; info: MeetingInfo; officers: { participantId: string; role: 'chair' | 'secretary' }[] }

export class MeetingServiceError extends Error {
  constructor(readonly code: 'MEETING_NOT_FOUND' | 'COMMAND_ID_CONFLICT' | 'SESSION_ENDED') { super(code); }
}

/** A meeting's state after its last known event. */
interface Projection { state: MeetingState; last: MeetingEvent | undefined }
const MAX_PROJECTIONS = 100;

export class MeetingService {
  private readonly projections = new Map<string, Projection>();
  constructor(private readonly pool: Pool, private readonly now: () => Date = () => new Date()) {}

  async submitCommand(principal: MeetingPrincipal, input: SubmitCommandInput): Promise<Decision> {
    return withTransaction(this.pool, (client) => this.submitWithin(client, principal, input));
  }

  /**
   * Holds the meeting until the transaction ends, then checks that this person may still act: someone may have
   * removed them while they waited. Take this lock before any other, so that two transactions never wait for each other.
   */
  async lock(client: PoolClient, { session }: MeetingPrincipal, meetingId: string): Promise<StoredMeeting> {
    const meeting = await new PostgresMeetingStore(client).lockMeeting(meetingId);
    if (!meeting) throw new MeetingServiceError('MEETING_NOT_FOUND');
    if (session !== undefined && await new PostgresSessionStore(client).isRevoked(session)) throw new MeetingServiceError('SESSION_ENDED');
    return meeting;
  }

  /** Decides a command inside the caller's transaction, for changes that must happen together with it. */
  async submitWithin(client: PoolClient, principal: MeetingPrincipal, input: SubmitCommandInput): Promise<Decision> {
    const store = new PostgresMeetingStore(client);
    const meeting = await this.lock(client, principal, input.meetingId);
    const { actorId, role } = principal;
    const hash = createHash('sha256').update(canonicalStringify({ principal: { actorId, role }, input })).digest('hex');
    const stored = await store.findDecision(input.meetingId, input.commandId);
    if (stored) {
      if (stored.requestHash !== hash) throw new MeetingServiceError('COMMAND_ID_CONFLICT');
      return stored.decision;
    }
    const { state, last } = await this.project(store, meeting);
    const decision = decide(meeting.profile, state, { id: input.commandId, expectedVersion: input.expectedVersion,
      actorId, role, occurredAt: this.stamp(last), command: input.command });
    if (decision.accepted) await store.appendEvents(input.meetingId, meeting.aggregateVersion, decision.events);
    await store.storeDecision(input.meetingId, input.commandId, hash, decision);
    return decision;
  }

  /** The journal after a version this person's browser already applied, in order, with what they may see (ADR 0015). */
  async loadAfter(id: string, version: number, viewerId: string): Promise<NamedEvent[]> {
    const store = new PostgresMeetingStore(this.pool);
    const entries = await store.loadNamedEventsAfter(id, version);
    const voteIds = entries.flatMap(({ event }) => event.type === 'VoteCast' ? [event.payload.voteId] : []);
    if (voteIds.length === 0) return entries;
    // How a vote is taken never changes, so what this process already read answers for all but the newest vote.
    const known = this.projections.get(id)?.state.votes ?? {};
    const votes = voteIds.every((voteId) => Object.hasOwn(known, voteId)) ? known : (await this.read(id)).state.votes;
    return entries.map(({ event, name }) => ({ event: viewEvent(event, viewerId, votes), name }));
  }

  /** What one person's browser may hold. */
  async snapshot(id: string, viewerId: string): Promise<MeetingSnapshot> {
    const { state, ...rest } = await this.read(id);
    return { state: viewState(state, viewerId), ...rest };
  }

  /** The whole meeting, every ballot included, for the server's own use. Pass a client to read inside a transaction. */
  async read(id: string, client: Pool | PoolClient = this.pool): Promise<MeetingSnapshot> {
    const store = new PostgresMeetingStore(client);
    const meeting = await store.findMeeting(id);
    if (!meeting) throw new MeetingServiceError('MEETING_NOT_FOUND');
    const { state } = await this.project(store, meeting);
    // Names are read after the state, so everyone in it has theirs.
    return { state, profile: meeting.profile, info: await store.findInfo(id) };
  }

  async minutes(id: string): Promise<MeetingMinutes> {
    const store = new PostgresMeetingStore(this.pool);
    const meeting = await store.findMeeting(id);
    if (!meeting) throw new MeetingServiceError('MEETING_NOT_FOUND');
    return { minutes: draftMinutes(meeting.profile, await store.loadEvents(id)), info: await store.findInfo(id), officers: await new PostgresSessionStore(this.pool).findOfficers(id) };
  }

  /**
   * Applies what the journal gained since the last call. The query starts at the last event already applied:
   * if the journal no longer holds that event, as after a restore from backup, everything is read again.
   * Only committed events are kept, because a transaction appends its own events after calling this.
   */
  private async project(store: PostgresMeetingStore, meeting: StoredMeeting): Promise<Projection> {
    const known = this.projections.get(meeting.id);
    let { state, last }: Projection = known ?? { state: createInitialState(meeting.profile), last: undefined };
    let events = await store.loadEventsAfter(meeting.id, Math.max(0, state.version - 1));
    if (last && events.shift()?.id !== last.id) {
      state = createInitialState(meeting.profile);
      last = undefined;
      events = await store.loadEvents(meeting.id);
    }
    for (const event of events) { state = reduce(state, event); last = event; }
    this.projections.delete(meeting.id);
    if (last) this.projections.set(meeting.id, { state, last });
    if (this.projections.size > MAX_PROJECTIONS) this.projections.delete(this.projections.keys().next().value!);
    return { state, last };
  }

  /** The server's clock, held still if it steps backwards, so the journal's times never decrease. */
  private stamp(last: MeetingEvent | undefined): string {
    return new Date(Math.max(this.now().getTime(), last ? Date.parse(last.occurredAt) : 0)).toISOString();
  }
}
