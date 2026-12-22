import { readFile } from 'node:fs/promises';
import { Readable } from 'node:stream';
import { validateRulesProfile } from '@subculture/roberts-rules-meeting-domain';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { migrate } from './db.js';
import { main } from './meeting-create-cli.js';
import { MeetingService } from './meeting-service.js';
import { defaultRules, setUpMeeting } from './meeting-setup.js';
import { SessionPrincipalProvider } from './session-principal.js';

const databaseUrl = process.env.TEST_DATABASE_URL;
const example = () => readFile(new URL('../../deploy/rules.example.json', import.meta.url), 'utf8');

describe('rules for a new meeting', () => {
  it('ships an example file that is the default rules', async () => {
    expect(validateRulesProfile(JSON.parse(await example()))).toEqual(defaultRules(15));
  });

  it('needs a quorum or a rules file, and not both', async () => {
    const people = ['--title', 'T', '--chair', 'Rosa', '--secretary', 'Eugene'];
    await expect(main(people, { DATABASE_URL: 'postgres://unused' })).rejects.toThrow('Usage');
    await expect(main([...people, '--quorum', '5', '--rules', 'x.json'], { DATABASE_URL: 'postgres://unused' })).rejects.toThrow('Usage');
  });
});

describe.skipIf(!databaseUrl)('setUpMeeting', () => {
  const pool = new Pool({ connectionString: databaseUrl });
  const origin = 'https://meetings.example.org';
  const people = { title: 'December general meeting', chair: 'Rosa', secretary: 'Eugene' };
  const created = async () => Number((await pool.query('SELECT count(*) FROM meetings')).rows[0].count);
  beforeAll(async () => { await migrate(pool); });
  afterAll(async () => { await pool.end(); });

  it('makes a meeting its chair and secretary can enter once each', async () => {
    const meeting = await setUpMeeting(pool, origin, { ...people, rules: defaultRules(2) }, undefined, new Date('2026-12-22T19:00:00.000Z'));
    expect(meeting).toMatchObject({ meetingUrl: `${origin}/meetings/${meeting.meetingId}`, linksExpireAt: '2026-12-23T19:00:00.000Z' });
    expect((await new MeetingService(pool).snapshot(meeting.meetingId))).toMatchObject({
      state: { phase: 'initialized' }, profile: { quorum: { minimum: 2 } },
      info: { title: 'December general meeting', organizationName: null, names: { 'chair-1': 'Rosa', 'secretary-1': 'Eugene' } },
    });
    const fresh = await setUpMeeting(pool, origin, { ...people, rules: defaultRules(2) });
    const sessions = new SessionPrincipalProvider(pool, origin);
    for (const { role, url } of fresh.officers) {
      const token = new URL(url).hash.replace('#token=', '');
      expect((await sessions.redeem(fresh.meetingId, token))?.principal).toEqual({ actorId: `${role}-1`, role });
      expect(await sessions.redeem(fresh.meetingId, token)).toBeNull();
    }
    // Neither the links nor their tokens are stored.
    const stored = JSON.stringify((await pool.query('SELECT * FROM meeting_enrollments WHERE meeting_id=$1', [fresh.meetingId])).rows);
    for (const { url } of fresh.officers) expect(stored).not.toContain(new URL(url).hash.replace('#token=', ''));
  });

  it('creates nothing when the organization, the rules or a name is refused', async () => {
    const before = await created();
    const resolve = vi.fn().mockResolvedValue(null);
    await expect(setUpMeeting(pool, origin, { ...people, rules: defaultRules(2), organization: 'did:plc:unknown' }, { resolve })).rejects.toThrow('does not know the organization');
    await expect(setUpMeeting(pool, origin, { ...people, rules: defaultRules(2), organization: 'not-a-did' })).rejects.toThrow('must be a DID');
    await expect(setUpMeeting(pool, origin, { ...people, rules: defaultRules(Number('five')) })).rejects.toThrow('profile.quorum.minimum');
    await expect(setUpMeeting(pool, origin, { ...people, rules: defaultRules(2), chair: ' ' })).rejects.toThrow();
    expect(await created()).toBe(before);
  });

  it('runs from the command line, with the rules on standard input', async () => {
    const env = { DATABASE_URL: databaseUrl, APP_ORIGIN: `${origin}/` };
    const { meetingId, meetingUrl } = await main(['--', '--title', 'T', '--chair', 'Rosa', '--secretary', 'Eugene', '--rules', '-', '--link-hours', '168'], env, Readable.from([await example()]));
    expect(meetingUrl).toBe(`${origin}/meetings/${meetingId}`);
    expect((await new MeetingService(pool).snapshot(meetingId)).profile).toEqual(defaultRules(15));
    await expect(main(['--title', 'T', '--chair', 'Rosa', '--secretary', 'Eugene', '--quorum', '5', '--link-hours', '169'], env)).rejects.toThrow();
  });
});
