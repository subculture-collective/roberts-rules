import type { Decision, MeetingEvent, RulesProfile } from '@subculture/roberts-rules-meeting-domain';
import type { Pool, PoolClient } from 'pg';
import type { OrganizationInfo } from './organization.js';

export interface StoredMeeting { id: string; profile: RulesProfile; aggregateVersion: number }
/** What people see on the page about a meeting. The journal holds none of it (ADR 0013). */
export interface MeetingInfo { title: string | null; organizationName: string | null; names: Readonly<Record<string, string>> }
export interface NamedEvent { event: MeetingEvent; name: string | null }
export interface StoredCommandDecision { requestHash: string; decision: Decision }

export class PostgresMeetingStore {
  /** Locks and writes need a transaction's client; single reads can use the pool. */
  constructor(private readonly client: Pick<Pool | PoolClient, 'query'>) {}

  async createMeeting(id: string, profile: RulesProfile, about: { title?: string; organization?: OrganizationInfo } = {}): Promise<void> {
    await this.client.query('INSERT INTO meetings (id, profile, title, organization_did, organization_name) VALUES ($1, $2::jsonb, $3, $4, $5)',
      [id, JSON.stringify(profile), about.title ?? null, about.organization?.did ?? null, about.organization?.name ?? null]);
  }

  /** Reads what was stored at creation; never calls the Foundation. */
  async findInfo(id: string): Promise<MeetingInfo> {
    const result = await this.client.query<{ title: string | null; organization_name: string | null; names: Record<string, string> | null }>(
      `SELECT title, organization_name, (SELECT jsonb_object_agg(participant_id, name) FROM meeting_names WHERE meeting_id = id) AS names
       FROM meetings WHERE id = $1`, [id],
    );
    const row = result.rows[0];
    return { title: row?.title ?? null, organizationName: row?.organization_name ?? null, names: row?.names ?? {} };
  }

  async setName(id: string, participantId: string, name: string): Promise<void> {
    await this.client.query('INSERT INTO meeting_names (meeting_id, participant_id, name) VALUES ($1, $2, $3) ON CONFLICT (meeting_id, participant_id) DO UPDATE SET name = excluded.name', [id, participantId, name]);
  }

  async findMeeting(id: string): Promise<StoredMeeting | null> { return this.selectMeeting(id, ''); }

  /** Holds the meeting until the transaction ends, so commands are decided one at a time. */
  async lockMeeting(id: string): Promise<StoredMeeting | null> { return this.selectMeeting(id, ' FOR UPDATE'); }

  private async selectMeeting(id: string, lock: '' | ' FOR UPDATE'): Promise<StoredMeeting | null> {
    const result = await this.client.query<{ id: string; profile: RulesProfile; aggregate_version: string }>(
      `SELECT id, profile, aggregate_version FROM meetings WHERE id = $1${lock}`, [id],
    );
    const row = result.rows[0];
    return row ? { id: row.id, profile: row.profile, aggregateVersion: Number(row.aggregate_version) } : null;
  }

  async loadEvents(id: string): Promise<MeetingEvent[]> { return this.loadEventsAfter(id, 0); }

  async loadEventsAfter(id: string, version: number): Promise<MeetingEvent[]> {
    const result = await this.client.query<{ event: MeetingEvent }>(
      'SELECT event FROM meeting_events WHERE meeting_id = $1 AND aggregate_version > $2 ORDER BY aggregate_version', [id, version],
    );
    return result.rows.map((row) => row.event);
  }

  /** The same events with the name of each person who checks in, for browsers that do not know it yet. */
  async loadNamedEventsAfter(id: string, version: number): Promise<NamedEvent[]> {
    const result = await this.client.query<NamedEvent>(
      `SELECT event, name FROM meeting_events AS entry
       LEFT JOIN meeting_names AS person ON person.meeting_id = entry.meeting_id AND event->>'type' = 'ParticipantCheckedIn' AND person.participant_id = event#>>'{payload,record,participantId}'
       WHERE entry.meeting_id = $1 AND aggregate_version > $2 ORDER BY aggregate_version`, [id, version],
    );
    return result.rows;
  }

  async findDecision(id: string, commandId: string): Promise<StoredCommandDecision | null> {
    const result = await this.client.query<{ request_hash: string; decision: Decision }>(
      'SELECT request_hash, decision FROM command_decisions WHERE meeting_id = $1 AND command_id = $2', [id, commandId],
    );
    const row = result.rows[0];
    return row ? { requestHash: row.request_hash, decision: row.decision } : null;
  }

  async appendEvents(id: string, expectedVersion: number, events: readonly MeetingEvent[]): Promise<void> {
    let version = expectedVersion;
    for (const event of events) {
      version += 1;
      if (event.aggregateVersion !== version) throw new Error('NON_CONSECUTIVE_EVENTS');
      await this.client.query(
        'INSERT INTO meeting_events (meeting_id, aggregate_version, event) VALUES ($1, $2, $3::jsonb)',
        [id, event.aggregateVersion, JSON.stringify(event)],
      );
    }
    const result = await this.client.query(
      'UPDATE meetings SET aggregate_version = $3 WHERE id = $1 AND aggregate_version = $2', [id, expectedVersion, version],
    );
    if (result.rowCount !== 1) throw new Error('MEETING_VERSION_CONFLICT');
    if (events.length > 0) await this.client.query("SELECT pg_notify('meeting_events', $1)", [id]);
  }

  async storeDecision(id: string, commandId: string, requestHash: string, decision: Decision): Promise<void> {
    await this.client.query(
      'INSERT INTO command_decisions (meeting_id, command_id, request_hash, decision) VALUES ($1, $2, $3, $4::jsonb)',
      [id, commandId, requestHash, JSON.stringify(decision)],
    );
  }
}
