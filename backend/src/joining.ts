import { randomBytes, randomUUID } from 'node:crypto';
import type { Decision, MeetingCommand, MeetingRole } from '@subculture/roberts-rules-meeting-domain';
import type { Pool, PoolClient } from 'pg';
import { withTransaction } from './db.js';
import type { MeetingPrincipal, MeetingService } from './meeting-service.js';
import { nameKey } from './meeting-setup.js';
import { PostgresMeetingStore, type MeetingInfo } from './meeting-store.js';
import { hashToken, SESSION_MAX_MS, SESSION_MS } from './session-principal.js';
import { PostgresSessionStore } from './session-store.js';

/** Enough for a large meeting to arrive at once. More than this is not people arriving. */
const MAX_WAITING = 200;

export class JoiningError extends Error {
  constructor(readonly code: 'JOINING_CLOSED' | 'JOINING_FULL' | 'ALREADY_ADMITTED' | 'REQUEST_GONE' | 'NAME_TAKEN' | 'SEAT_UNKNOWN') { super(code); }
}

/** How a person takes part, as recorded in the journal. Only this decides whether they vote (ADR 0012). */
export interface NewPerson { name: string; seat: 'delegate' | 'alternate' | 'participant' | 'observer'; alternateFor?: string }
/** A new person, who may also hold an office, or someone who already has a place in this meeting and lost access to it. */
export type Admission = (NewPerson & { office?: 'chair' | 'secretary' | 'teller' | 'parliamentarian' }) | { participantId: string };

type Doors = 'closed' | 'open' | 'over';
/** What someone without a session sees at the meeting link. `name` is the one they asked with. */
export interface JoinView { doors: Doors; request: 'none' | 'waiting' | 'refused'; name: string | null; title: string | null; organizationName: string | null }
/** The place that already has the name someone asks with. `expected`: nobody has used it yet. */
export interface NamedSeat { participantId: string; role: MeetingRole; status: 'here' | 'left' | 'expected' }
export interface JoinRequests { open: boolean; waiting: { id: string; name: string; askedAt: string; seat?: NamedSeat }[] }

/**
 * The door of a meeting: people ask to come in, and an officer decides (ADR 0014). Callers check who the officer is.
 * Every change locks the meeting first. For an officer's, that also checks that nobody removed them meanwhile.
 */
export class MeetingJoining {
  constructor(private readonly pool: Pool, private readonly meetings: MeetingService, private readonly now: () => number = Date.now) {}

  async look(meetingId: string, token: string | null): Promise<JoinView> {
    const { doors, info } = await this.door(this.pool, meetingId);
    const request = token === null ? undefined : (await this.pool.query<{ name: string; refused_at: Date | null }>(
      'SELECT name, refused_at FROM meeting_join_requests WHERE meeting_id=$1 AND token_hash=$2', [meetingId, hashToken(token)])).rows[0];
    return {
      doors, request: !request ? 'none' : request.refused_at ? 'refused' : 'waiting',
      name: request?.name ?? null, title: info.title, organizationName: info.organizationName,
    };
  }

  /** Returns the token for the asking browser's cookie. It opens nothing until an officer lets the person in. */
  async ask(meetingId: string, name: string, earlierToken: string | null): Promise<string> {
    const token = randomBytes(32).toString('base64url');
    const earlier = earlierToken === null ? null : hashToken(earlierToken);
    await withTransaction(this.pool, async (client) => {
      await new PostgresMeetingStore(client).lockMeeting(meetingId);
      // A new cookie would sign this browser out of the seat it has, which it may have got a moment ago.
      if (earlier !== null && await new PostgresSessionStore(client).findSession(earlier, meetingId, this.time())) throw new JoiningError('ALREADY_ADMITTED');
      if ((await this.door(client, meetingId)).doors !== 'open') throw new JoiningError('JOINING_CLOSED');
      // One browser has one request, and nobody can be let in after their cookie is gone.
      await client.query('DELETE FROM meeting_join_requests WHERE meeting_id=$1 AND (token_hash=$2 OR created_at < $3)', [meetingId, earlier, this.oldest()]);
      const added = await client.query(
        `INSERT INTO meeting_join_requests (id, meeting_id, token_hash, name, created_at)
         SELECT $1, $2, $3, $4, $5 WHERE (SELECT count(*) FROM meeting_join_requests WHERE meeting_id=$2 AND refused_at IS NULL) < $6`,
        [randomUUID(), meetingId, hashToken(token), name, this.time(), MAX_WAITING]);
      if (added.rowCount !== 1) throw new JoiningError('JOINING_FULL');
    });
    return token;
  }

  /** Forgets the request of a browser that got in another way. Answering it later would sign that browser out. */
  async withdraw(meetingId: string, token: string | null): Promise<void> {
    if (token !== null) await this.pool.query('DELETE FROM meeting_join_requests WHERE meeting_id=$1 AND token_hash=$2', [meetingId, hashToken(token)]);
  }

  async requests(meetingId: string): Promise<JoinRequests> {
    const { rows } = await this.pool.query<{ id: string; name: string; created_at: Date }>(
      'SELECT id, name, created_at FROM meeting_join_requests WHERE meeting_id=$1 AND refused_at IS NULL AND created_at >= $2 ORDER BY created_at, id', [meetingId, this.oldest()]);
    const seats = rows.length === 0 ? new Map<string, NamedSeat>() : await this.namedSeats(meetingId);
    return { open: await this.isOpen(this.pool, meetingId), waiting: rows.map((row) => {
      const seat = seats.get(nameKey(row.name));
      return { id: row.id, name: row.name, askedAt: row.created_at.toISOString(), ...(seat ? { seat } : {}) };
    }) };
  }

  async setOpen(officer: MeetingPrincipal, meetingId: string, open: boolean): Promise<void> {
    await this.asOfficer(officer, meetingId, (client) => client.query('UPDATE meetings SET accepts_join_requests=$2 WHERE id=$1', [meetingId, open]));
  }

  /** Seats the person and turns their request into a session, together or not at all. A rejected decision changes nothing. */
  async admit(officer: MeetingPrincipal, meetingId: string, requestId: string, admission: Admission): Promise<Decision> {
    return this.asOfficer(officer, meetingId, async (client) => {
      const request = (await client.query<{ token_hash: string }>(
        'SELECT token_hash FROM meeting_join_requests WHERE id=$1 AND meeting_id=$2 AND refused_at IS NULL FOR UPDATE', [requestId, meetingId])).rows[0];
      if (!request) throw new JoiningError('REQUEST_GONE');
      const { participantId, role, decision } = 'participantId' in admission
        ? await this.returnToSeat(client, officer, meetingId, admission.participantId)
        : await this.takeNewSeat(client, officer, meetingId, admission, admission.office);
      if (!decision.accepted) return decision;
      await new PostgresSessionStore(client).createSession(request.token_hash, { meetingId, participantId, role, expiresAt: new Date(this.now() + SESSION_MS).toISOString() });
      await client.query('DELETE FROM meeting_join_requests WHERE id=$1', [requestId]);
      return decision;
    });
  }

  async refuse(officer: MeetingPrincipal, meetingId: string, requestId: string): Promise<void> {
    const refused = await this.asOfficer(officer, meetingId, (client) => client.query(
      'UPDATE meeting_join_requests SET refused_at=$3 WHERE id=$1 AND meeting_id=$2 AND refused_at IS NULL', [requestId, meetingId, this.time()]));
    if (refused.rowCount !== 1) throw new JoiningError('REQUEST_GONE');
  }

  /** Empties the queue, for when someone filled it with made-up names. */
  async refuseAll(officer: MeetingPrincipal, meetingId: string): Promise<void> {
    await this.asOfficer(officer, meetingId, (client) => client.query('UPDATE meeting_join_requests SET refused_at=$2 WHERE meeting_id=$1 AND refused_at IS NULL', [meetingId, this.time()]));
  }

  /** Records someone who is in the room without a device, so that they count toward quorum. */
  async addPerson(officer: MeetingPrincipal, meetingId: string, person: NewPerson): Promise<Decision> {
    return this.asOfficer(officer, meetingId, async (client) => (await this.takeNewSeat(client, officer, meetingId, person)).decision);
  }

  /** Checks a person out and takes away every way back into their seat. They can still ask to join again. */
  async remove(officer: MeetingPrincipal, meetingId: string, participantId: string): Promise<Decision> {
    return this.asOfficer(officer, meetingId, async (client) => {
      if (participantId === officer.actorId) throw new JoiningError('SEAT_UNKNOWN');
      const { state } = await this.meetings.snapshot(meetingId, client);
      const present = Object.hasOwn(state.attendance, participantId) && state.attendance[participantId]!.checkedIn;
      const decision: Decision = present ? await this.submit(client, officer, meetingId, { type: 'CheckOutParticipant', participantId }) : { accepted: true, events: [] };
      if (!decision.accepted) return decision;
      const sessions = new PostgresSessionStore(client);
      const now = this.time();
      await sessions.revokeSeat(meetingId, participantId, now);
      await sessions.revokeIdentityLinks(meetingId, participantId, now);
      await sessions.revokeEnrollments(meetingId, participantId, now);
      return decision;
    });
  }

  private asOfficer<T>(officer: MeetingPrincipal, meetingId: string, change: (client: PoolClient) => Promise<T>): Promise<T> {
    return withTransaction(this.pool, async (client) => { await this.meetings.lock(client, officer, meetingId); return change(client); });
  }

  private async takeNewSeat(client: PoolClient, officer: MeetingPrincipal, meetingId: string, { name, seat, alternateFor }: NewPerson, office?: MeetingRole) {
    const participantId = randomUUID();
    const decision = await this.submit(client, officer, meetingId, { type: 'CheckInParticipant', participantId, participantRole: seat, ...(alternateFor === undefined ? {} : { alternateFor }) });
    if (decision.accepted) {
      const store = new PostgresMeetingStore(client);
      const { names } = await store.findInfo(meetingId);
      if (Object.values(names).some((taken) => nameKey(taken) === nameKey(name))) throw new JoiningError('NAME_TAKEN');
      await store.setName(meetingId, participantId, name);
    }
    return { participantId, role: office ?? seat, decision };
  }

  /** The person keeps the role they had. Every device that used the seat before is signed out, and its unused tokens stop working. */
  private async returnToSeat(client: PoolClient, officer: MeetingPrincipal, meetingId: string, participantId: string) {
    const sessions = new PostgresSessionStore(client);
    const { state } = await this.meetings.snapshot(meetingId, client);
    const record = Object.hasOwn(state.attendance, participantId) ? state.attendance[participantId] : undefined;
    const now = this.time();
    const role = (await sessions.findAccess(meetingId, [participantId], now)).get(participantId)?.role ?? record?.role;
    if (!role || participantId === officer.actorId) throw new JoiningError('SEAT_UNKNOWN');
    const decision: Decision = record && !record.checkedIn
      ? await this.submit(client, officer, meetingId, { type: 'CheckInParticipant', participantId, participantRole: record.role, ...(record.alternateFor === undefined ? {} : { alternateFor: record.alternateFor }) })
      : { accepted: true, events: [] };
    if (decision.accepted) { await sessions.revokeSeat(meetingId, participantId, now); await sessions.revokeEnrollments(meetingId, participantId, now); }
    return { participantId, role, decision };
  }

  /** Everyone in the meeting who has a name, by that name. */
  private async namedSeats(meetingId: string): Promise<Map<string, NamedSeat>> {
    const { state, info: { names } } = await this.meetings.snapshot(meetingId);
    const access = await new PostgresSessionStore(this.pool).findAccess(meetingId, Object.keys(names), this.time());
    return new Map(Object.entries(names).flatMap(([participantId, name]): [string, NamedSeat][] => {
      const record = Object.hasOwn(state.attendance, participantId) ? state.attendance[participantId] : undefined;
      const seat = access.get(participantId);
      const role = seat?.role ?? record?.role;
      return role ? [[nameKey(name), { participantId, role, status: seat?.live || record?.checkedIn ? 'here' : seat?.used || record ? 'left' : 'expected' }]] : [];
    }));
  }

  /** Attendance commands are never stale (ADR 0011), so they need no version. */
  private submit(client: PoolClient, officer: MeetingPrincipal, meetingId: string, command: MeetingCommand): Promise<Decision> {
    return this.meetings.submitWithin(client, officer, { meetingId, commandId: randomUUID(), expectedVersion: 0, command });
  }

  private async door(client: Pool | PoolClient, meetingId: string): Promise<{ doors: Doors; info: MeetingInfo }> {
    const { state, info } = await this.meetings.snapshot(meetingId, client);
    return { doors: state.phase === 'adjourned' ? 'over' : await this.isOpen(client, meetingId) ? 'open' : 'closed', info };
  }

  private async isOpen(client: Pool | PoolClient, meetingId: string): Promise<boolean> {
    return (await client.query<{ open: boolean }>('SELECT accepts_join_requests AS open FROM meetings WHERE id=$1', [meetingId])).rows[0]?.open ?? false;
  }

  private time(): string { return new Date(this.now()).toISOString(); }
  private oldest(): string { return new Date(this.now() - SESSION_MAX_MS).toISOString(); }
}
