import { createHash } from 'node:crypto';
import { canonicalStringify, createInitialState, decide, reduce, type Decision, type MeetingCommand, type MeetingEvent, type MeetingRole, type MeetingState, type RulesProfile } from '@subculture/roberts-rules-meeting-domain';
import type { Pool } from 'pg';
import { withTransaction } from './db.js';
import { PostgresMeetingStore } from './meeting-store.js';
import type { OrganizationInfo } from './organization.js';

export interface MeetingPrincipal { actorId: string; role: MeetingRole }
export interface SubmitCommandInput { meetingId: string; commandId: string; expectedVersion: number; occurredAt: string; command: MeetingCommand }

export class MeetingServiceError extends Error {
  constructor(readonly code: 'MEETING_NOT_FOUND' | 'COMMAND_ID_CONFLICT') { super(code); }
}

export class MeetingService {
  constructor(private readonly pool: Pool) {}

  async createMeeting(id: string, profile: RulesProfile, organization?: OrganizationInfo): Promise<void> {
    await withTransaction(this.pool, (client) => new PostgresMeetingStore(client).createMeeting(id, profile, organization));
  }

  /** Reads the stored organization only; never calls the Foundation. */
  async organization(id: string): Promise<OrganizationInfo | null> {
    return withTransaction(this.pool, async (client) => {
      const store = new PostgresMeetingStore(client);
      const organization = await store.findOrganization(id);
      if (!organization && !(await store.lockMeeting(id))) throw new MeetingServiceError('MEETING_NOT_FOUND');
      return organization;
    });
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
      const events = await store.loadEvents(input.meetingId);
      let state = createInitialState(meeting.profile);
      for (const event of events) state = reduce(state, event);
      const decision = decide(meeting.profile, state, { id: input.commandId, expectedVersion: input.expectedVersion,
        actorId: principal.actorId, role: principal.role, occurredAt: input.occurredAt, command: input.command });
      if (decision.accepted) await store.appendEvents(input.meetingId, meeting.aggregateVersion, decision.events);
      await store.storeDecision(input.meetingId, input.commandId, hash, decision);
      return decision;
    });
  }

  /** The journal after a version the caller already applied, in order. */
  async loadAfter(id: string, version: number): Promise<MeetingEvent[]> {
    return new PostgresMeetingStore(this.pool).loadEventsAfter(id, version);
  }

  async snapshot(id: string): Promise<MeetingState> {
    return withTransaction(this.pool, async (client) => {
      const store = new PostgresMeetingStore(client);
      const meeting = await store.lockMeeting(id);
      if (!meeting) throw new MeetingServiceError('MEETING_NOT_FOUND');
      let state = createInitialState(meeting.profile);
      for (const event of await store.loadEvents(id)) state = reduce(state, event);
      return state;
    });
  }
}
