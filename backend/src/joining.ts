import { randomBytes, randomUUID } from 'node:crypto';
import type { Decision, MeetingCommand, MeetingRole } from '@subculture/roberts-rules-meeting-domain';
import type { Pool, PoolClient } from 'pg';
import { withTransaction } from './db.js';
import type { MeetingPrincipal, MeetingService } from './meeting-service.js';
import { PostgresMeetingStore } from './meeting-store.js';
import { hashToken, SESSION_MAX_MS, SESSION_MS } from './session-principal.js';
import { PostgresSessionStore } from './session-store.js';

/** Enough for a large meeting to arrive at once. More than this is not people arriving. */
const MAX_WAITING = 200;

export class JoiningError extends Error {
  constructor(readonly code: 'JOINING_CLOSED' | 'JOINING_FULL' | 'REQUEST_GONE' | 'NAME_TAKEN' | 'SEAT_UNKNOWN') { super(code); }
}

/** How a person takes part, as recorded in the journal. Only this decides whether they vote (ADR 0012). */
export interface NewPerson { name: string; seat: 'delegate' | 'alternate' | 'participant' | 'observer'; alternateFor?: string }
/** A new person, who may also hold an office, or someone who already has a place in this meeting and lost access to it. */
export type Admission = (NewPerson & { office?: 'chair' | 'secretary' | 'teller' | 'parliamentarian' }) | { participantId: string };

/** What someone without a session sees at the meeting link. `name` is the one they asked with. */
export interface JoinView { doors: 'closed' | 'open' | 'over'; request: 'none' | 'waiting' | 'refused'; name: string | null; title: string | null; organizationName: string | null }
export interface JoinRequests { open: boolean; waiting: { id: string; name: string; askedAt: string }[] }

/** The door of a meeting: people ask to come in, and an officer decides (ADR 0014). Callers check who the officer is. */
export class MeetingJoining {
  constructor(private readonly pool: Pool, private readonly meetings: MeetingService, private readonly now: () => number = Date.now) {}

  async look(meetingId: string, token: string | null): Promise<JoinView> {
    const { state, info } = await this.meetings.snapshot(meetingId);
    const request = token === null ? undefined : (await this.pool.query<{ name: string; refused_at: Date | null }>(
      'SELECT name, refused_at FROM meeting_join_requests WHERE meeting_id=$1 AND token_hash=$2', [meetingId, hashToken(token)])).rows[0];
    return {
      doors: state.phase === 'adjourned' ? 'over' : await this.isOpen(meetingId) ? 'open' : 'closed',
      request: !request ? 'none' : request.refused_at ? 'refused' : 'waiting',
      name: request?.name ?? null, title: info.title, organizationName: info.organizationName,
    };
  }

  /** Returns the token for the asking browser's cookie. It opens nothing until an officer lets the person in. */
  async ask(meetingId: string, name: string, earlierToken: string | null): Promise<string> {
    if ((await this.look(meetingId, null)).doors !== 'open') throw new JoiningError('JOINING_CLOSED');
    const token = randomBytes(32).toString('base64url');
    await withTransaction(this.pool, async (client) => {
      // One browser has one request, and nobody can be let in after their cookie is gone.
      await client.query('DELETE FROM meeting_join_requests WHERE meeting_id=$1 AND (token_hash=$2 OR created_at < $3)',
        [meetingId, earlierToken === null ? null : hashToken(earlierToken), this.oldest()]);
      const added = await client.query(
        `INSERT INTO meeting_join_requests (id, meeting_id, token_hash, name, created_at)
         SELECT $1, $2, $3, $4, $5 WHERE (SELECT count(*) FROM meeting_join_requests WHERE meeting_id=$2 AND refused_at IS NULL) < $6`,
        [randomUUID(), meetingId, hashToken(token), name, new Date(this.now()).toISOString(), MAX_WAITING]);
      if (added.rowCount !== 1) throw new JoiningError('JOINING_FULL');
    });
    return token;
  }

  async requests(meetingId: string): Promise<JoinRequests> {
    const { rows } = await this.pool.query<{ id: string; name: string; created_at: Date }>(
      'SELECT id, name, created_at FROM meeting_join_requests WHERE meeting_id=$1 AND refused_at IS NULL AND created_at >= $2 ORDER BY created_at, id', [meetingId, this.oldest()]);
    return { open: await this.isOpen(meetingId), waiting: rows.map((row) => ({ id: row.id, name: row.name, askedAt: row.created_at.toISOString() })) };
  }

  async setOpen(meetingId: string, open: boolean): Promise<void> {
    await this.pool.query('UPDATE meetings SET accepts_join_requests=$2 WHERE id=$1', [meetingId, open]);
  }

  /** Seats the person and turns their request into a session, together or not at all. A rejected decision changes nothing. */
  async admit(officer: MeetingPrincipal, meetingId: string, requestId: string, admission: Admission): Promise<Decision> {
    return withTransaction(this.pool, async (client) => {
      const request = (await client.query<{ token_hash: string }>(
        'SELECT token_hash FROM meeting_join_requests WHERE id=$1 AND meeting_id=$2 AND refused_at IS NULL FOR UPDATE', [requestId, meetingId])).rows[0];
      if (!request) throw new JoiningError('REQUEST_GONE');
      const { participantId, role, decision } = 'participantId' in admission
        ? await this.returnToSeat(client, officer, meetingId, admission.participantId)
        : await this.takeNewSeat(client, officer, meetingId, admission, admission.office);
      if (!decision.accepted) return decision;
      const now = this.now();
      await new PostgresSessionStore(client).createSession(request.token_hash, { meetingId, participantId, role, expiresAt: new Date(now + SESSION_MS).toISOString() });
      await client.query('DELETE FROM meeting_join_requests WHERE id=$1', [requestId]);
      return decision;
    });
  }

  async refuse(meetingId: string, requestId: string): Promise<void> {
    const refused = await this.pool.query('UPDATE meeting_join_requests SET refused_at=$3 WHERE id=$1 AND meeting_id=$2 AND refused_at IS NULL', [requestId, meetingId, new Date(this.now()).toISOString()]);
    if (refused.rowCount !== 1) throw new JoiningError('REQUEST_GONE');
  }

  /** Records someone who is in the room without a device, so that they count toward quorum. */
  async addPerson(officer: MeetingPrincipal, meetingId: string, person: NewPerson): Promise<Decision> {
    return withTransaction(this.pool, async (client) => (await this.takeNewSeat(client, officer, meetingId, person)).decision);
  }

  /** Checks a person out and takes away every way back into their seat. They can still ask to join again. */
  async remove(officer: MeetingPrincipal, meetingId: string, participantId: string): Promise<Decision> {
    return withTransaction(this.pool, async (client) => {
      if (participantId === officer.actorId) throw new JoiningError('SEAT_UNKNOWN');
      await new PostgresMeetingStore(client).lockMeeting(meetingId);
      const { state } = await this.meetings.snapshot(meetingId, client);
      const present = Object.hasOwn(state.attendance, participantId) && state.attendance[participantId]!.checkedIn;
      const decision: Decision = present ? await this.submit(client, officer, meetingId, { type: 'CheckOutParticipant', participantId }) : { accepted: true, events: [] };
      if (!decision.accepted) return decision;
      const sessions = new PostgresSessionStore(client);
      const now = new Date(this.now()).toISOString();
      await sessions.revokeSeat(meetingId, participantId, now);
      await sessions.revokeIdentityLinks(meetingId, participantId, now);
      await sessions.revokeEnrollments(meetingId, participantId, now);
      return decision;
    });
  }

  private async takeNewSeat(client: PoolClient, officer: MeetingPrincipal, meetingId: string, { name, seat, alternateFor }: NewPerson, office?: MeetingRole) {
    const participantId = randomUUID();
    const decision = await this.submit(client, officer, meetingId, { type: 'CheckInParticipant', participantId, participantRole: seat, ...(alternateFor === undefined ? {} : { alternateFor }) });
    if (decision.accepted) {
      // The command holds the meeting's lock, so two people cannot take one name at the same moment.
      const store = new PostgresMeetingStore(client);
      const { names } = await store.findInfo(meetingId);
      if (Object.values(names).some((taken) => taken.toLowerCase() === name.toLowerCase())) throw new JoiningError('NAME_TAKEN');
      await store.setName(meetingId, participantId, name);
    }
    return { participantId, role: office ?? seat, decision };
  }

  /** The person keeps the role they had, and every device that used the seat before is signed out. */
  private async returnToSeat(client: PoolClient, officer: MeetingPrincipal, meetingId: string, participantId: string) {
    // Without the lock, two devices let in at the same moment would both keep the seat.
    await new PostgresMeetingStore(client).lockMeeting(meetingId);
    const sessions = new PostgresSessionStore(client);
    const { state } = await this.meetings.snapshot(meetingId, client);
    const record = Object.hasOwn(state.attendance, participantId) ? state.attendance[participantId] : undefined;
    const role = await sessions.findLastRole(meetingId, participantId) ?? record?.role;
    if (!role || participantId === officer.actorId) throw new JoiningError('SEAT_UNKNOWN');
    const decision: Decision = record && !record.checkedIn
      ? await this.submit(client, officer, meetingId, { type: 'CheckInParticipant', participantId, participantRole: record.role, ...(record.alternateFor === undefined ? {} : { alternateFor: record.alternateFor }) })
      : { accepted: true, events: [] };
    if (decision.accepted) await sessions.revokeSeat(meetingId, participantId, new Date(this.now()).toISOString());
    return { participantId, role, decision };
  }

  /** Attendance commands are never stale (ADR 0011), so they need no version. */
  private submit(client: PoolClient, officer: MeetingPrincipal, meetingId: string, command: MeetingCommand): Promise<Decision> {
    return this.meetings.submitWithin(client, officer, { meetingId, commandId: randomUUID(), expectedVersion: 0, command });
  }

  private async isOpen(meetingId: string): Promise<boolean> {
    return (await this.pool.query<{ open: boolean }>('SELECT accepts_join_requests AS open FROM meetings WHERE id=$1', [meetingId])).rows[0]?.open ?? false;
  }

  private oldest(): string { return new Date(this.now() - SESSION_MAX_MS).toISOString(); }
}
