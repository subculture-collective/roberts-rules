import type { Decision, MeetingEvent, RulesProfile } from '@subculture/roberts-rules-meeting-domain';
import type { Pool, PoolClient } from 'pg';
import type { OrganizationInfo } from './organization.js';

export interface StoredMeeting { id: string; profile: RulesProfile; aggregateVersion: number }
export interface StoredCommandDecision { requestHash: string; decision: Decision }

export class PostgresMeetingStore {
  /** Locks and writes need a transaction's client; single reads can use the pool. */
  constructor(private readonly client: Pick<Pool | PoolClient, 'query'>) {}

  async createMeeting(id: string, profile: RulesProfile, organization?: OrganizationInfo): Promise<void> {
    await this.client.query('INSERT INTO meetings (id, profile, organization_did, organization_name) VALUES ($1, $2::jsonb, $3, $4)',
      [id, JSON.stringify(profile), organization?.did ?? null, organization?.name ?? null]);
  }

  /** The organization stored at creation, or null when the meeting has none or does not exist. */
  async findOrganization(id: string): Promise<OrganizationInfo | null> {
    const result = await this.client.query<{ organization_did: string | null; organization_name: string | null }>(
      'SELECT organization_did, organization_name FROM meetings WHERE id = $1', [id],
    );
    const row = result.rows[0];
    return row?.organization_did ? { did: row.organization_did, name: row.organization_name } : null;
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
