import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migrate } from './db.js';
import { main } from './meeting-retention-cli.js';
import { defaultRules, setUpMeeting } from './meeting-setup.js';

const databaseUrl = process.env.TEST_DATABASE_URL;

it('has no default period and refuses a bad one before it connects', async () => {
  for (const args of [[], ['--delete'], ['--days', '0'], ['--days=-1'], ['--days', '9.5'], ['--days', '3651']]) {
    await expect(main(args, { DATABASE_URL: 'postgres://unused' })).rejects.toThrow('Usage');
  }
});

describe.skipIf(!databaseUrl)('meeting retention', () => {
  const pool = new Pool({ connectionString: databaseUrl });
  // Far in the past, so other test files' meetings in the same database are never old enough.
  const years = '3600 days'; const env = { DATABASE_URL: databaseUrl };
  beforeAll(async () => { await migrate(pool); });
  afterAll(async () => { await pool.end(); });

  async function agedMeeting(): Promise<string> {
    const { meetingId } = await setUpMeeting(pool, 'https://meetings.example.org', { title: 'Old', chair: 'Rosa', secretary: 'Eugene', rules: defaultRules(2) });
    for (const table of ['meeting_enrollments', 'command_decisions']) await pool.query(`UPDATE ${table} SET created_at = created_at - $2::interval WHERE meeting_id = $1`, [meetingId, years]);
    await pool.query('UPDATE meetings SET created_at = created_at - $2::interval WHERE id = $1', [meetingId, years]);
    return meetingId;
  }
  const left = async (table: string, ids: string[]) => Number((await pool.query(`SELECT count(*) FROM ${table} WHERE ${table === 'meetings' ? 'id' : 'meeting_id'} = ANY($1)`, [ids])).rows[0].count);

  it('counts first, then deletes a quiet meeting with its names and seats, and keeps an active one', async () => {
    const [quiet, active] = [await agedMeeting(), await agedMeeting()];
    await pool.query("INSERT INTO command_decisions (meeting_id, command_id, request_hash, decision) VALUES ($1, 'recent', 'x', '{}')", [active]);

    expect(await main(['--days', '3500'], env)).toBe('1 meetings have had no activity for 3500 days. Nothing was deleted.');
    expect(await left('meetings', [quiet, active])).toBe(2);

    expect(await main(['--days', '3500', '--delete'], env)).toBe('Deleted 1 meetings with no activity for 3500 days.');
    for (const table of ['meetings', 'meeting_names', 'meeting_enrollments', 'command_decisions', 'meeting_events']) expect(await left(table, [quiet]), table).toBe(0);
    expect(await left('meetings', [active])).toBe(1);
    expect(await left('meeting_names', [active])).toBeGreaterThan(0);
    await pool.query('DELETE FROM meetings WHERE id = $1', [active]);
  });
});
