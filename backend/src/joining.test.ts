import type { AddressInfo } from 'node:net';
import type { Decision, MeetingCommand } from '@subculture/roberts-rules-meeting-domain';
import { Pool } from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { migrate } from './db.js';
import { issueEnrollment } from './enrollment-cli.js';
import { MeetingJoining } from './joining.js';
import { MeetingService } from './meeting-service.js';
import { defaultRules, personName, setUpMeeting } from './meeting-setup.js';
import { createApp } from './server.js';
import { SessionPrincipalProvider } from './session-principal.js';
import { PostgresSessionStore } from './session-store.js';

const databaseUrl = process.env.TEST_DATABASE_URL;
const origin = 'https://meetings.example.org';

describe('personName', () => {
  it('keeps names from everywhere and refuses text that would fool a reader or show nothing', () => {
    for (const name of ['Ana Ruiz', 'Nguyễn Thị Minh', "Siobhán O'Neil", '李雷', 'علی‌رضا']) expect(personName.parse(name)).toBe(name.normalize('NFC'));
    expect(personName.parse('  Ana \n Ruiz ')).toBe('Ana Ruiz');
    for (const name of ['', '   ', 'x'.repeat(101), 'Ana\u202eziuR', 'Ana\u0000', '\u200b', '\u2060\u3164', '\u2800', '...']) expect(personName.safeParse(name).success).toBe(false);
  });
});

describe.skipIf(!databaseUrl)('joining a meeting', () => {
  const pool = new Pool({ connectionString: databaseUrl });
  let clock = Date.now();
  const service = new MeetingService(pool);
  const principals = new SessionPrincipalProvider(pool, origin, undefined, () => clock);
  const server = createApp({ application: service, principals, sessions: principals, allowedOrigin: origin, joining: new MeetingJoining(pool, service, () => clock) });
  let base: string;
  let meetingId: string;
  let chair: Browser;
  let secretary: Browser;

  /** One browser: it keeps its cookie, as a real one does. */
  class Browser {
    cookie = '';
    async call(method: string, path: string, body?: unknown, headers: Record<string, string> = { origin }) {
      const response = await fetch(`${base}/api/meetings/${meetingId}${path}`, { method, headers: { ...headers, ...(this.cookie ? { cookie: this.cookie } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
      const cookie = response.headers.get('set-cookie');
      if (cookie) this.cookie = cookie.split(';')[0]!;
      const text = await response.text();
      return { status: response.status, body: (text ? JSON.parse(text) : undefined) as Record<string, unknown> };
    }
    ask(name: string) { return this.call('POST', '/join', { name }); }
    async look() { return (await this.call('GET', '/join')).body; }
    async session() { return (await this.call('GET', '/session')).body; }
    async waiting() { return (await this.call('GET', '/join-requests')).body as { open: boolean; waiting: { id: string; name: string }[] }; }
    async answer(name: string, answer: object) { const request = (await this.waiting()).waiting.find((entry) => entry.name === name); return this.call('POST', `/join-requests/${request!.id}`, answer); }
    async command(command: MeetingCommand) { const { state } = await service.snapshot(meetingId); return (await this.call('POST', '/commands', { commandId: crypto.randomUUID(), expectedVersion: state.version, command })).body as unknown as Decision; }
  }
  const asked = async (name: string) => { const browser = new Browser(); expect((await browser.ask(name)).status).toBe(201); return browser; };
  const admitted = async (name: string, admission: object = { seat: 'delegate' }) => { const browser = await asked(name); expect((await secretary.answer(name, { admit: { name, ...admission } })).body).toMatchObject({ accepted: true }); return browser; };
  /** Runs changes that all arrive while the meeting is busy, in this order, and then lets them go on. */
  async function whileBusy<T>(...changes: (() => Promise<T>)[]): Promise<T[]> {
    const other = await pool.connect();
    try {
      await other.query('BEGIN'); await other.query('SELECT 1 FROM meetings WHERE id=$1 FOR UPDATE', [meetingId]);
      const results = [];
      for (const change of changes) { results.push(change()); await new Promise((resolve) => setTimeout(resolve, 100)); }
      await other.query('COMMIT');
      return await Promise.all(results);
    } finally { other.release(); }
  }
  const idOf = async (name: string) => Object.entries((await service.snapshot(meetingId)).info.names).find(([, value]) => value === name)![0];

  beforeAll(async () => { await migrate(pool); await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve)); base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`; });
  afterAll(async () => { await new Promise<void>((resolve) => server.close(() => resolve())); await pool.end(); });
  beforeEach(async () => {
    clock = Date.now();
    const meeting = await setUpMeeting(pool, origin, { title: 'December general meeting', chair: 'Rosa', secretary: 'Eugene', rules: defaultRules(2) });
    meetingId = meeting.meetingId;
    [chair, secretary] = await Promise.all(meeting.officers.map(async ({ url }) => {
      const browser = new Browser();
      expect((await browser.call('POST', '/session', { enrollmentToken: new URL(url).hash.replace('#token=', '') })).status).toBe(201);
      return browser;
    })) as [Browser, Browser];
    expect((await secretary.call('PUT', '/join-requests', { open: true })).status).toBe(200);
  });

  it('lets someone in with the name they gave, and gives them a vote', async () => {
    const ana = await asked('Ana Ruiz');
    expect(await ana.look()).toEqual({ admitted: false, doors: 'open', request: 'waiting', name: 'Ana Ruiz', title: 'December general meeting', organizationName: null });
    // Until someone lets them in, their cookie opens nothing.
    expect((await ana.call('GET', '/snapshot')).status).toBe(401);
    const answer = await secretary.answer('Ana Ruiz', { admit: { name: 'Ana Ruiz', seat: 'delegate' } });
    expect(answer.body).toMatchObject({ accepted: true });
    expect(await ana.look()).toMatchObject({ admitted: true });
    const id = await idOf('Ana Ruiz');
    expect(await ana.session()).toEqual({ meetingId, actorId: id, role: 'delegate' });
    expect((await service.snapshot(meetingId)).state.attendance[id]).toMatchObject({ checkedIn: true, active: true });
    expect((await service.loadAfter(meetingId, 1))).toMatchObject([{ name: 'Ana Ruiz', event: { type: 'ParticipantCheckedIn' } }]);
    expect((await secretary.waiting()).waiting).toEqual([]);
    // The journal does not hold the name.
    expect(JSON.stringify((await pool.query('SELECT event FROM meeting_events WHERE meeting_id=$1', [meetingId])).rows)).not.toContain('Ana');
  });

  it('gives an office and a voting seat to the same person', async () => {
    const ben = await admitted('Ben', { seat: 'delegate', office: 'teller' });
    expect(await ben.session()).toMatchObject({ role: 'teller' });
    expect((await service.snapshot(meetingId)).state.attendance[await idOf('Ben')]).toMatchObject({ role: 'delegate', active: true });
  });

  it('keeps the door shut until an officer opens it, and after the meeting ends', async () => {
    await chair.call('PUT', '/join-requests', { open: false });
    const late = new Browser();
    expect(await late.look()).toMatchObject({ doors: 'closed', title: 'December general meeting' });
    expect(await late.ask('Ana')).toMatchObject({ status: 409, body: { error: 'JOINING_CLOSED' } });
    await chair.call('PUT', '/join-requests', { open: true });
    await asked('Ana'); await admitted('Ben'); await admitted('Cam');
    for (const type of ['OpenMeeting', 'AdjournMeeting'] as const) expect(await chair.command({ type })).toMatchObject({ accepted: true });
    expect(await late.look()).toMatchObject({ doors: 'over' });
    expect((await late.ask('Dee')).body).toEqual({ error: 'JOINING_CLOSED' });
    expect((await secretary.answer('Ana', { admit: { name: 'Ana', seat: 'delegate' } })).body).toMatchObject({ accepted: false });
    expect((await secretary.waiting()).waiting).toHaveLength(1);
  });

  it('refuses a person, who can ask again', async () => {
    const ana = await asked('Mickey Mouse');
    expect((await secretary.answer('Mickey Mouse', { refuse: true })).status).toBe(200);
    expect(await ana.look()).toMatchObject({ admitted: false, request: 'refused' });
    await ana.ask('Ana Ruiz');
    expect((await secretary.waiting()).waiting).toMatchObject([{ name: 'Ana Ruiz' }]);
  });

  it('answers each request once, and never gives one name to two people', async () => {
    await asked('Ana'); const { id } = (await secretary.waiting()).waiting[0]!;
    const admit = { admit: { name: 'Ana', seat: 'delegate' } };
    const answers = await Promise.all([chair.call('POST', `/join-requests/${id}`, admit), secretary.call('POST', `/join-requests/${id}`, admit)]);
    expect(answers.map(({ status }) => status).sort()).toEqual([200, 409]);
    await asked('ana');
    const { version } = (await service.snapshot(meetingId)).state;
    expect(await secretary.answer('ana', { admit: { name: 'ana', seat: 'delegate' } })).toMatchObject({ status: 409, body: { error: 'NAME_TAKEN' } });
    expect((await service.snapshot(meetingId)).state.version).toBe(version);
    expect((await secretary.answer('ana', { admit: { name: 'Ana B', seat: 'delegate' } })).body).toMatchObject({ accepted: true });
  });

  it('gives a lost seat back with its role, and signs the old device out', async () => {
    const old = await admitted('Ben', { seat: 'delegate', office: 'teller' });
    const id = await idOf('Ben');
    await old.command({ type: 'CheckOutParticipant', participantId: id });
    const fresh = await asked('Ben');
    expect((await secretary.answer('Ben', { admit: { participantId: id } })).body).toMatchObject({ accepted: true });
    expect(await fresh.session()).toEqual({ meetingId, actorId: id, role: 'teller' });
    expect((await old.call('GET', '/session')).status).toBe(401);
    expect((await service.snapshot(meetingId)).state.attendance[id]).toMatchObject({ checkedIn: true, active: true });

    // The chair has no attendance record, and still gets the chair back.
    const chairAgain = await asked('Rosa');
    await secretary.answer('Rosa', { admit: { participantId: 'chair-1' } });
    expect(await chairAgain.session()).toEqual({ meetingId, actorId: 'chair-1', role: 'chair' });
    expect((await chair.call('GET', '/session')).status).toBe(401);
    await asked('Eugene');
    for (const participantId of ['secretary-1', 'nobody', 'constructor']) expect((await secretary.answer('Eugene', { admit: { participantId } })).body).toEqual({ error: 'SEAT_UNKNOWN' });
  });

  it('removes a person who should not be here, from every device', async () => {
    const ana = await admitted('Ana'); const id = await idOf('Ana');
    expect((await secretary.call('DELETE', `/people/${id}`)).body).toMatchObject({ accepted: true });
    expect((await ana.call('GET', '/session')).status).toBe(401);
    expect((await service.snapshot(meetingId)).state.attendance[id]).toMatchObject({ checkedIn: false });
    // A second click, or a person who had already left, changes nothing.
    expect((await secretary.call('DELETE', `/people/${id}`)).body).toEqual({ accepted: true, events: [] });
    expect((await secretary.call('DELETE', '/people/secretary-1')).body).toEqual({ error: 'SEAT_UNKNOWN' });
    // An unused personal link stops working too.
    const { officers, meetingId: unopened } = await setUpMeeting(pool, origin, { title: 'T', chair: 'Rosa', secretary: 'Eugene', rules: defaultRules(2) });
    await new MeetingJoining(pool, service).remove({ actorId: 'chair-1', role: 'chair' }, unopened, 'secretary-1');
    expect(await principals.redeem(unopened, new URL(officers[1]!.url).hash.replace('#token=', ''))).toBeNull();
  });

  it('stops a removed person at once, also in what they had already sent', async () => {
    const ana = await admitted('Ana'); await asked('Ben');
    const id = await idOf('Ana');
    const [removed, command] = await whileBusy(() => secretary.call('DELETE', `/people/${id}`), () => ana.call('POST', '/commands', { commandId: 'late', expectedVersion: 0, command: { type: 'CheckInParticipant', participantId: id, participantRole: 'delegate' } }));
    expect([removed!.status, command!.status]).toEqual([200, 401]);
    // Two officers who remove each other: one of them was first.
    const request = (await secretary.waiting()).waiting[0]!.id;
    const answers = await whileBusy(
      () => chair.call('DELETE', '/people/secretary-1'), () => secretary.call('DELETE', '/people/chair-1'), () => secretary.call('PUT', '/join-requests', { open: false }), () => secretary.call('DELETE', '/join-requests'),
      () => secretary.call('POST', '/people', { name: 'Cam', seat: 'delegate' }), () => secretary.call('POST', `/join-requests/${request}`, { refuse: true }), () => secretary.call('POST', `/join-requests/${request}`, { admit: { name: 'Ben', seat: 'delegate', office: 'chair' } }));
    expect(answers.map(({ status }) => status)).toEqual([200, 401, 401, 401, 401, 401, 401]);
    expect(await chair.waiting()).toMatchObject({ open: true, waiting: [{ name: 'Ben' }] });
  });

  it('gives one person one seat when they change their name as they are let in', async () => {
    const ana = await asked('Ana'); const { id } = (await secretary.waiting()).waiting[0]!;
    const [admission, rename] = await whileBusy(() => secretary.call('POST', `/join-requests/${id}`, { admit: { name: 'Ana', seat: 'delegate' } }), () => ana.ask('Ana Ruiz'));
    expect(admission!.body).toMatchObject({ accepted: true }); expect(rename!.body).toEqual({ error: 'ALREADY_ADMITTED' });
    expect((await secretary.waiting()).waiting).toEqual([]); expect((await service.snapshot(meetingId)).state.quorum.present).toBe(1);
  });

  it('removes someone who is just entering with a token, without a deadlock', async () => {
    const link = await setUpMeeting(pool, origin, { title: 'T', chair: 'Rosa', secretary: 'Eugene', rules: defaultRules(2) });
    ({ meetingId } = link);
    const enrollmentToken = new URL(link.officers[1]!.url).hash.replace('#token=', '');
    const joining = new MeetingJoining(pool, service);
    const late = new Browser();
    const [removed, entry] = await whileBusy<unknown>(() => joining.remove({ actorId: 'chair-1', role: 'chair' }, meetingId, 'secretary-1'), () => late.call('POST', '/session', { enrollmentToken }));
    expect(removed).toMatchObject({ accepted: true }); expect(entry).toMatchObject({ status: 401, body: { error: 'ENROLLMENT_INVALID' } });
  });

  it('tells the officer which place a name belongs to', async () => {
    const ana = await admitted('Ana Ruiz'); await ana.command({ type: 'CheckOutParticipant', participantId: await idOf('Ana Ruiz') });
    await admitted('Ben', { seat: 'delegate', office: 'teller' });
    await ana.call('DELETE', '/session');
    for (const name of ['ROSA', 'Ana  Ruiz', 'B\u200ben', 'New']) { clock += 1; await asked(name); }
    const seat = async (name: string, role: string, status: string) => ({ participantId: await idOf(name), role, status });
    expect((await secretary.waiting()).waiting).toMatchObject([
      { name: 'ROSA', seat: await seat('Rosa', 'chair', 'here') }, { name: 'Ana Ruiz', seat: await seat('Ana Ruiz', 'delegate', 'left') }, { name: 'B\u200ben', seat: await seat('Ben', 'teller', 'here') }, { name: 'New' }]);
    expect((await secretary.waiting()).waiting[3]).not.toHaveProperty('seat');
    expect((await secretary.answer('B\u200ben', { admit: { name: 'B\u200ben', seat: 'delegate' } })).body).toEqual({ error: 'NAME_TAKEN' });
  });

  it('uses up an unused link when it gives the place to someone at the door', async () => {
    const meeting = await setUpMeeting(pool, origin, { title: 'T', chair: 'Rosa', secretary: 'Eugene', rules: defaultRules(2) });
    ({ meetingId } = meeting);
    const [chairToken, secretaryToken] = meeting.officers.map(({ url }) => new URL(url).hash.replace('#token=', ''));
    await secretary.call('POST', '/session', { enrollmentToken: secretaryToken }); await secretary.call('PUT', '/join-requests', { open: true });
    const rosa = await asked('Rosa');
    expect((await secretary.waiting()).waiting).toMatchObject([{ seat: { participantId: 'chair-1', role: 'chair', status: 'expected' } }]);
    await secretary.answer('Rosa', { admit: { participantId: 'chair-1' } });
    expect(await rosa.session()).toMatchObject({ role: 'chair' });
    expect((await new Browser().call('POST', '/session', { enrollmentToken: chairToken })).body).toEqual({ error: 'ENROLLMENT_INVALID' });
  });

  it('forgets the request of someone who got in with a token instead', async () => {
    const rosa = await asked('Rosa');
    const enrollmentToken = await issueEnrollment(new PostgresSessionStore(pool), { meetingId, participantId: 'chair-1', role: 'chair', ttlMinutes: 10 });
    expect((await rosa.call('POST', '/session', { enrollmentToken })).status).toBe(201);
    expect((await secretary.waiting()).waiting).toEqual([]);
  });

  it('refuses everyone who waits at once, so that a flooded queue has room again', async () => {
    const ana = await asked('Ana'); await asked('Bot');
    expect((await secretary.call('DELETE', '/join-requests')).status).toBe(200);
    expect(await ana.look()).toMatchObject({ request: 'refused' });
    await ana.ask('Ana');
    expect((await secretary.waiting()).waiting).toMatchObject([{ name: 'Ana' }]);
  });

  it('leaves the door to the chair and the secretary', async () => {
    const ana = await admitted('Ana'); await asked('Ben');
    const { id } = (await secretary.waiting()).waiting[0]!;
    const calls: [string, string, unknown?][] = [['GET', '/join-requests'], ['PUT', '/join-requests', { open: false }], ['DELETE', '/join-requests'], ['POST', `/join-requests/${id}`, { admit: { name: 'Ben', seat: 'delegate' } }], ['POST', '/people', { name: 'Cam', seat: 'delegate' }], ['DELETE', '/people/chair-1']];
    for (const [method, path, body] of calls) {
      expect((await ana.call(method, path, body)).body).toEqual({ error: 'ROLE_FORBIDDEN' });
      expect((await new Browser().call(method, path, body)).body).toEqual({ error: 'AUTHENTICATION_REQUIRED' });
      if (method !== 'GET') expect((await secretary.call(method, path, body, { origin: 'https://elsewhere.example' })).body).toEqual({ error: 'ORIGIN_FORBIDDEN' });
    }
    for (const admit of [{ name: 'Ben', seat: 'chair' }, { name: 'Ben', seat: 'delegate', office: 'administrator' }, { name: 'Ben', seat: 'delegate', participantId: 'chair-1' }]) {
      expect((await secretary.call('POST', `/join-requests/${id}`, { admit })).status).toBe(400);
    }
    expect((await ana.ask('Ana again')).body).toEqual({ error: 'ALREADY_ADMITTED' });
  });

  it('counts a person in the room without a device toward quorum', async () => {
    expect((await secretary.call('POST', '/people', { name: 'Dee', seat: 'delegate' })).body).toMatchObject({ accepted: true });
    expect((await service.snapshot(meetingId))).toMatchObject({ state: { quorum: { present: 1 } }, info: { names: { [await idOf('Dee')]: 'Dee' } } });
  });

  it('stops taking requests when too many wait, and forgets requests nobody can use any more', async () => {
    await pool.query("INSERT INTO meeting_join_requests (id, meeting_id, token_hash, name, created_at) SELECT gen_random_uuid(), $1, lpad(n::text || $3, 64, '0'), 'Bot', $2 FROM generate_series(1, 200) AS n", [meetingId, new Date(clock).toISOString(), meetingId.replaceAll('-', '')]);
    expect(await new Browser().ask('Ana')).toMatchObject({ status: 429, body: { error: 'JOINING_FULL' } });
    clock += 13 * 60 * 60_000;
    expect((await secretary.call('GET', '/join-requests')).status).toBe(401);
    expect((await new Browser().ask('Ana')).status).toBe(201);
    expect(Number((await pool.query('SELECT count(*) FROM meeting_join_requests WHERE meeting_id=$1', [meetingId])).rows[0].count)).toBe(1);
  });

  it('gives officers the minutes, with the names of the people in them', async () => {
    const ana = await admitted('Ana Ruiz');
    expect((await ana.call('GET', '/minutes')).body).toEqual({ error: 'ROLE_FORBIDDEN' });
    await chair.command({ type: 'OpenMeeting' });
    const { body } = await secretary.call('GET', '/minutes');
    expect(body).toMatchObject({
      minutes: { openedAt: expect.any(String), quorum: { required: 2, atOpening: 1 }, attendance: [{ participantId: await idOf('Ana Ruiz') }] },
      info: { title: 'December general meeting', names: { 'chair-1': 'Rosa', [await idOf('Ana Ruiz')]: 'Ana Ruiz' } },
    });
    expect((body.officers as unknown[])).toHaveLength(2);
    expect(body.officers).toEqual(expect.arrayContaining([{ participantId: 'chair-1', role: 'chair' }, { participantId: 'secretary-1', role: 'secretary' }]));

    // Long after the meeting, an operator's token still gets the secretary back in for them.
    await chair.command({ type: 'AdjournMeeting' });
    const later = new Browser();
    const enrollmentToken = await issueEnrollment(new PostgresSessionStore(pool), { meetingId, participantId: 'secretary-1', role: 'secretary', ttlMinutes: 10 });
    expect((await later.call('POST', '/session', { enrollmentToken })).status).toBe(201);
    expect((await later.call('GET', '/minutes')).body).toMatchObject({ minutes: { adjournedAt: expect.any(String) } });
  });

  it('says when there is no meeting', async () => {
    meetingId = '00000000-0000-4000-8000-000000000099';
    expect(await new Browser().call('GET', '/join')).toEqual({ status: 404, body: { error: 'MEETING_NOT_FOUND' } });
  });
});
