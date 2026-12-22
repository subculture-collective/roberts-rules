import { createHash } from 'node:crypto';
import { canonicalStringify, createInitialState, decide, reduce, type Decision, type MeetingCommand, type MeetingEvent, type MeetingRole, type MeetingState, type RulesProfile } from '@subculture/roberts-rules-meeting-domain';
import type { Pool } from 'pg';
import { withTransaction } from './db.js';
import { PostgresMeetingStore, type StoredMeeting } from './meeting-store.js';
import type { OrganizationInfo } from './organization.js';

export interface MeetingPrincipal { actorId: string; role: MeetingRole }
export interface SubmitCommandInput { meetingId: string; commandId: string; expectedVersion: number; command: MeetingCommand }
/** What a participant's browser starts from. It follows the event stream from `state.version`. */
export interface MeetingSnapshot { state: MeetingState; profile: RulesProfile }

export class MeetingServiceError extends Error {
  constructor(readonly code: 'MEETING_NOT_FOUND' | 'COMMAND_ID_CONFLICT') { super(code); }
}

/** A meeting's state after its last known event. */
interface Projection { state: MeetingState; last: MeetingEvent | undefined }
const MAX_PROJECTIONS = 100;

export class MeetingService {
  private readonly projections = new Map<string, Projection>();
  constructor(private readonly pool: Pool, private readonly now: () => Date = () => new Date()) {}

  async createMeeting(id: string, profile: RulesProfile, organization?: OrganizationInfo): Promise<void> {
    await withTransaction(this.pool, (client) => new PostgresMeetingStore(client).createMeeting(id, profile, organization));
  }

  /** Reads the stored organization only; never calls the Foundation. */
  async organization(id: string): Promise<OrganizationInfo | null> {
    const store = new PostgresMeetingStore(this.pool);
    const organization = await store.findOrganization(id);
    if (!organization && !(await store.findMeeting(id))) throw new MeetingServiceError('MEETING_NOT_FOUND');
    return organization;
  }

  async submitCommand(principal: MeetingPrincipal, input: SubmitCommandInput): Promise<Decision> {
    return withTransaction(this.pool, async (client) => {
      const store = new PostgresMeetingStore(client);
      const meeting = await store.lockMeeting(input.meetingId);
      if (!meeting) throw new MeetingServiceError('MEETING_NOT_FOUND');
      const hash = createHash('sha256').update(canonicalStringify({ principal, input })).digest('hex');
      const stored = await store.findDecision(input.meetingId, input.commandId);
      if (stored) {
        if (stored.requestHash !== hash) throw new MeetingServiceError('COMMAND_ID_CONFLICT');
        return stored.decision;
      }
      const { state, last } = await this.project(store, meeting);
      const decision = decide(meeting.profile, state, { id: input.commandId, expectedVersion: input.expectedVersion,
        actorId: principal.actorId, role: principal.role, occurredAt: this.stamp(last), command: input.command });
      if (decision.accepted) await store.appendEvents(input.meetingId, meeting.aggregateVersion, decision.events);
      await store.storeDecision(input.meetingId, input.commandId, hash, decision);
      return decision;
    });
  }

  /** The journal after a version the caller already applied, in order. */
  async loadAfter(id: string, version: number): Promise<MeetingEvent[]> {
    return new PostgresMeetingStore(this.pool).loadEventsAfter(id, version);
  }

  async snapshot(id: string): Promise<MeetingSnapshot> {
    const store = new PostgresMeetingStore(this.pool);
    const meeting = await store.findMeeting(id);
    if (!meeting) throw new MeetingServiceError('MEETING_NOT_FOUND');
    const { state } = await this.project(store, meeting);
    // Command history grows with every event and only the server uses it.
    return { state: { ...state, processedCommands: {} }, profile: meeting.profile };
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
