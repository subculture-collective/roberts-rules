import type { MeetingRole } from '@subculture/roberts-rules-meeting-domain';
import type { Pool, PoolClient } from 'pg';

export interface MeetingSession { meetingId: string; participantId: string; role: MeetingRole; expiresAt: string }
export interface SeatAccess { role: MeetingRole; used: boolean; live: boolean }
export interface ActiveSession extends MeetingSession { createdAt: string }

export class PostgresSessionStore {
  /** Writes that must be atomic need a transaction's client; single reads can use the pool. */
  constructor(private readonly client: Pick<Pool | PoolClient, 'query'>) {}

  async createEnrollment(input: MeetingSession & { tokenHash: string }): Promise<void> {
    await this.client.query('INSERT INTO meeting_enrollments (token_hash, meeting_id, participant_id, role, expires_at) VALUES ($1,$2,$3,$4,$5)', [input.tokenHash, input.meetingId, input.participantId, input.role, input.expiresAt]);
  }

  /** Consumes a token for the meeting it was issued for. A token for another meeting is left unused. */
  async consumeEnrollment(meetingId: string, enrollmentHash: string, sessionHash: string, now: string, sessionExpiresAt: string): Promise<MeetingSession | null> {
    const found = await this.client.query<{ meeting_id: string; participant_id: string; role: MeetingRole; expires_at: Date }>(
      `SELECT meeting_id, participant_id, role, expires_at FROM meeting_enrollments
       WHERE token_hash=$1 AND consumed_at IS NULL AND expires_at > $2 AND meeting_id=$3 FOR UPDATE`, [enrollmentHash, now, meetingId],
    );
    const row = found.rows[0]; if (!row) return null;
    await this.client.query('UPDATE meeting_enrollments SET consumed_at=$2 WHERE token_hash=$1', [enrollmentHash, now]);
    const session = { meetingId: row.meeting_id, participantId: row.participant_id, role: row.role, expiresAt: sessionExpiresAt };
    await this.createSession(sessionHash, session);
    return session;
  }

  async createSession(tokenHash: string, session: MeetingSession): Promise<void> {
    await this.client.query('INSERT INTO meeting_sessions (token_hash,meeting_id,participant_id,role,expires_at) VALUES ($1,$2,$3,$4,$5)', [tokenHash, session.meetingId, session.participantId, session.role, session.expiresAt]);
  }

  /** The role each seat last had access with, or was last given a token for, and whether anyone has used that access. */
  async findAccess(meetingId: string, participantIds: readonly string[], now: string): Promise<Map<string, SeatAccess>> {
    const result = await this.client.query<SeatAccess & { participant_id: string }>(
      `SELECT participant_id, (array_agg(role ORDER BY created_at DESC))[1] AS role, bool_or(used) AS used, bool_or(live) AS live FROM (
         SELECT participant_id, role, created_at, true AS used, revoked_at IS NULL AND expires_at > $3 AS live FROM meeting_sessions WHERE meeting_id=$1 AND participant_id=ANY($2)
         UNION ALL SELECT participant_id, role, created_at, false, false FROM meeting_enrollments WHERE meeting_id=$1 AND participant_id=ANY($2)
       ) AS access GROUP BY participant_id`, [meetingId, participantIds, now]);
    return new Map(result.rows.map(({ participant_id, role, used, live }) => [participant_id, { role, used, live }]));
  }

  async isRevoked(tokenHash: string): Promise<boolean> {
    return (await this.client.query('SELECT 1 FROM meeting_sessions WHERE token_hash=$1 AND revoked_at IS NULL', [tokenHash])).rowCount === 0;
  }

  /** Everyone who has been in the meeting as its chair or its secretary, in the order they came. */
  async findOfficers(meetingId: string): Promise<{ participantId: string; role: 'chair' | 'secretary' }[]> {
    const result = await this.client.query<{ participant_id: string; role: 'chair' | 'secretary' }>(
      "SELECT participant_id, role FROM meeting_sessions WHERE meeting_id=$1 AND role IN ('chair','secretary') GROUP BY participant_id, role ORDER BY min(created_at)", [meetingId]);
    return result.rows.map((row) => ({ participantId: row.participant_id, role: row.role }));
  }

  /** Ends every session of one seat. */
  async revokeSeat(meetingId: string, participantId: string, now: string): Promise<void> {
    await this.client.query('UPDATE meeting_sessions SET revoked_at=$3 WHERE meeting_id=$1 AND participant_id=$2 AND revoked_at IS NULL', [meetingId, participantId, now]);
  }

  async findSession(tokenHash: string, meetingId: string, now: string): Promise<ActiveSession | null> {
    const result = await this.client.query<{ meeting_id: string; participant_id: string; role: MeetingRole; expires_at: Date; created_at: Date }>(
      'SELECT meeting_id,participant_id,role,expires_at,created_at FROM meeting_sessions WHERE token_hash=$1 AND meeting_id=$2 AND revoked_at IS NULL AND expires_at > $3', [tokenHash,meetingId,now],
    );
    const row=result.rows[0]; return row ? { meetingId:row.meeting_id, participantId:row.participant_id, role:row.role, expiresAt:row.expires_at.toISOString(), createdAt:row.created_at.toISOString() } : null;
  }

  async extendSession(tokenHash: string, expiresAt: string): Promise<void> { await this.client.query('UPDATE meeting_sessions SET expires_at=$2 WHERE token_hash=$1 AND revoked_at IS NULL AND expires_at < $2', [tokenHash, expiresAt]); }

  /** Links an identity HMAC to a redeemed seat, replacing that seat's and that identity's earlier links in the meeting. */
  async linkIdentity(seat: Omit<MeetingSession, 'expiresAt'>, didHmac: string, now: string): Promise<void> {
    await this.client.query('UPDATE meeting_identity_links SET revoked_at=$4 WHERE meeting_id=$1 AND revoked_at IS NULL AND (participant_id=$2 OR did_hmac=$3)', [seat.meetingId, seat.participantId, didHmac, now]);
    await this.client.query('INSERT INTO meeting_identity_links (meeting_id,participant_id,role,did_hmac,created_at) VALUES ($1,$2,$3,$4,$5)', [seat.meetingId, seat.participantId, seat.role, didHmac, now]);
  }

  /** Creates a session for the seat an active identity link holds, or returns null when there is none. */
  async createSessionFromIdentity(meetingId: string, didHmac: string, sessionHash: string, sessionExpiresAt: string): Promise<MeetingSession | null> {
    const found = await this.client.query<{ participant_id: string; role: MeetingRole }>(
      'SELECT participant_id, role FROM meeting_identity_links WHERE meeting_id=$1 AND did_hmac=$2 AND revoked_at IS NULL FOR SHARE', [meetingId, didHmac],
    );
    const row = found.rows[0]; if (!row) return null;
    const session = { meetingId, participantId: row.participant_id, role: row.role, expiresAt: sessionExpiresAt };
    await this.createSession(sessionHash, session);
    return session;
  }

  /** Revokes every active identity link for one participant; returns how many were revoked. */
  async revokeIdentityLinks(meetingId: string, participantId: string, now: string): Promise<number> {
    const result = await this.client.query('UPDATE meeting_identity_links SET revoked_at=$3 WHERE meeting_id=$1 AND participant_id=$2 AND revoked_at IS NULL', [meetingId, participantId, now]);
    return result.rowCount ?? 0;
  }

  /** Uses up the tokens issued for a seat that nobody redeemed. */
  async revokeEnrollments(meetingId: string, participantId: string, now: string): Promise<void> {
    await this.client.query('UPDATE meeting_enrollments SET consumed_at=$3 WHERE meeting_id=$1 AND participant_id=$2 AND consumed_at IS NULL', [meetingId, participantId, now]);
  }

  async revokeSession(tokenHash: string, now: string): Promise<void> { await this.client.query('UPDATE meeting_sessions SET revoked_at=$2 WHERE token_hash=$1 AND revoked_at IS NULL', [tokenHash,now]); }
}
