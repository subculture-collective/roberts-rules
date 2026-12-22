import { createHash } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { Pool } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { migrate, withTransaction } from './db.js';
import type { IdentityProof } from './identity.js';
import { revokeIdentityLinks } from './enrollment-cli.js';
import { PostgresMeetingStore } from './meeting-store.js';
import { createApp } from './server.js';
import { IdentityInvalidError, SESSION_COOKIE, SessionPrincipalProvider } from './session-principal.js';
import { PostgresSessionStore } from './session-store.js';

const databaseUrl = process.env.TEST_DATABASE_URL; const integration = describe.skipIf(!databaseUrl);
const origin = 'https://meetings.example.org';
const meetingId = '00000000-0000-4000-8000-000000000090';
const otherMeetingId = '00000000-0000-4000-8000-000000000091';
const missingMeetingId = '00000000-0000-4000-8000-000000000099';
const linkKey = Buffer.alloc(32, 5);
const proofFor = (name: string): IdentityProof => ({ code: name.padEnd(43, 'c'), verifier: name.padEnd(43, 'v') });
const dids: Record<string, string> = { alice: 'did:plc:alicesentinel', bob: 'did:plc:bobsentinel', carol: 'did:plc:carolsentinel' };
// Stands in for the Foundation exchange: a proof named after a member proves that member's DID.
const verifier = { verify: vi.fn(async (proof: IdentityProof) => dids[proof.code.replace(/c+$/, '')] ?? null) };
const profile = { id: 'p', version: 1, quorum: { type: 'fixed' as const, minimum: 1 }, debate: { defaultDurationSeconds: 1 }, voteMethods: ['counted' as const], motionThreshold: { numerator: 1, denominator: 2, basis: 'votesCast' as const }, tiePolicy: 'motionFails' as const, overrides: { quorumIndependentActions: [] } };

integration('Foundation identity seat links (ADR 0009)', () => {
  const pool = new Pool({ connectionString: databaseUrl });
  const provider = new SessionPrincipalProvider(pool, origin, { verifier, linkKey });
  let counter = 0;
  async function enroll(participantId: string, role: 'chair' | 'delegate' = 'delegate', meeting = meetingId): Promise<string> {
    const token = `enrollment-token-${++counter}-${participantId}`;
    await withTransaction(pool, (client) => new PostgresSessionStore(client).createEnrollment({ tokenHash: createHash('sha256').update(token).digest('hex'), meetingId: meeting, participantId, role, expiresAt: new Date(Date.now() + 60_000).toISOString() }));
    return token;
  }
  const cookieRequest = (token: string, meeting = meetingId) => ({ headers: { cookie: `${SESSION_COOKIE}=${token}`, origin }, url: `/api/meetings/${meeting}` }) as never;

  beforeAll(async () => { await migrate(pool); });
  beforeEach(async () => {
    await pool.query('TRUNCATE meeting_identity_links,meeting_sessions,meeting_enrollments,command_decisions,meeting_events,meetings CASCADE');
    await withTransaction(pool, async (client) => { const store = new PostgresMeetingStore(client); await store.createMeeting(meetingId, profile); await store.createMeeting(otherMeetingId, profile); });
  });
  afterAll(() => pool.end());

  it('links a seat while redeeming a token, then signs in with the identity to the same seat and session kind', async () => {
    const redeemed = await provider.redeem(meetingId, await enroll('delegate-1'), proofFor('alice'));
    expect(redeemed?.principal).toEqual({ actorId: 'delegate-1', role: 'delegate' });
    const signedIn = await provider.signIn(meetingId, proofFor('alice'));
    expect(signedIn.principal).toEqual({ actorId: 'delegate-1', role: 'delegate' });
    expect(Date.parse(signedIn.expiresAt) - Date.now()).toBeGreaterThan(29 * 60_000);
    expect(Date.parse(signedIn.expiresAt) - Date.now()).toBeLessThanOrEqual(30 * 60_000);
    await expect(provider.authenticate(cookieRequest(signedIn.token), meetingId)).resolves.toEqual({ actorId: 'delegate-1', role: 'delegate' });
    await expect(provider.authenticate(cookieRequest(signedIn.token), otherMeetingId)).resolves.toBeNull();
    await provider.revoke(cookieRequest(signedIn.token));
    await expect(provider.authenticate(cookieRequest(signedIn.token), meetingId)).resolves.toBeNull();
  });

  it('stores only a keyed HMAC of the DID', async () => {
    await provider.redeem(meetingId, await enroll('delegate-1'), proofFor('alice'));
    const rows = await pool.query('SELECT * FROM meeting_identity_links');
    expect(rows.rowCount).toBe(1);
    const serialized = JSON.stringify(rows.rows);
    expect(serialized).not.toContain(dids.alice);
    expect(serialized).not.toContain(createHash('sha256').update(dids.alice!).digest('hex'));
  });

  it('fails the whole redemption on a failed proof and consumes nothing', async () => {
    const token = await enroll('delegate-1');
    await expect(provider.redeem(meetingId, token, proofFor('mallory'))).rejects.toBeInstanceOf(IdentityInvalidError);
    expect((await pool.query('SELECT count(*)::int AS n FROM meeting_identity_links')).rows[0].n).toBe(0);
    expect((await pool.query('SELECT count(*)::int AS n FROM meeting_sessions')).rows[0].n).toBe(0);
    await expect(provider.redeem(meetingId, token)).resolves.toMatchObject({ principal: { actorId: 'delegate-1' } });
  });

  it('does not link when the token is invalid even if the proof is good', async () => {
    await expect(provider.redeem(meetingId, 'not-a-real-enrollment-token', proofFor('alice'))).resolves.toBeNull();
    await expect(provider.signIn(meetingId, proofFor('alice'))).rejects.toBeInstanceOf(IdentityInvalidError);
  });

  it('keeps token redemption without a proof unchanged and unlinked', async () => {
    await expect(provider.redeem(meetingId, await enroll('delegate-1'))).resolves.toMatchObject({ principal: { actorId: 'delegate-1', role: 'delegate' } });
    expect((await pool.query('SELECT count(*)::int AS n FROM meeting_identity_links')).rows[0].n).toBe(0);
  });

  it('refuses a DID with no seat, another meeting, a missing meeting, a failed proof and a disabled server alike', async () => {
    await provider.redeem(meetingId, await enroll('delegate-1'), proofFor('alice'));
    await expect(provider.signIn(meetingId, proofFor('bob'))).rejects.toBeInstanceOf(IdentityInvalidError);
    await expect(provider.signIn(otherMeetingId, proofFor('alice'))).rejects.toBeInstanceOf(IdentityInvalidError);
    await expect(provider.signIn(missingMeetingId, proofFor('alice'))).rejects.toBeInstanceOf(IdentityInvalidError);
    await expect(provider.signIn(meetingId, proofFor('mallory'))).rejects.toBeInstanceOf(IdentityInvalidError);
    await expect(new SessionPrincipalProvider(pool, origin).signIn(meetingId, proofFor('alice'))).rejects.toBeInstanceOf(IdentityInvalidError);
  });

  it('replaces the earlier link when a seat is linked again, and moves an identity to its newest seat', async () => {
    await provider.redeem(meetingId, await enroll('delegate-1'), proofFor('alice'));
    await provider.redeem(meetingId, await enroll('delegate-1'), proofFor('bob'));
    await expect(provider.signIn(meetingId, proofFor('alice'))).rejects.toBeInstanceOf(IdentityInvalidError);
    await expect(provider.signIn(meetingId, proofFor('bob'))).resolves.toMatchObject({ principal: { actorId: 'delegate-1' } });
    await provider.redeem(meetingId, await enroll('chair-1', 'chair'), proofFor('bob'));
    await expect(provider.signIn(meetingId, proofFor('bob'))).resolves.toMatchObject({ principal: { actorId: 'chair-1', role: 'chair' } });
    const active = await pool.query('SELECT participant_id FROM meeting_identity_links WHERE revoked_at IS NULL');
    expect(active.rows).toEqual([{ participant_id: 'chair-1' }]);
  });

  it('lets one identity hold a seat in each of several meetings', async () => {
    await provider.redeem(meetingId, await enroll('delegate-1'), proofFor('carol'));
    await provider.redeem(otherMeetingId, await enroll('observer-9', 'delegate', otherMeetingId), proofFor('carol'));
    await expect(provider.signIn(meetingId, proofFor('carol'))).resolves.toMatchObject({ principal: { actorId: 'delegate-1' } });
    await expect(provider.signIn(otherMeetingId, proofFor('carol'))).resolves.toMatchObject({ principal: { actorId: 'observer-9' } });
  });

  it('stops new identity sessions after the operator revokes the participant links', async () => {
    await provider.redeem(meetingId, await enroll('delegate-1'), proofFor('alice'));
    await expect(withTransaction(pool, (client) => revokeIdentityLinks(new PostgresSessionStore(client), { meetingId, participantId: 'delegate-1' }))).resolves.toBe(1);
    await expect(provider.signIn(meetingId, proofFor('alice'))).rejects.toBeInstanceOf(IdentityInvalidError);
  });

  describe('over HTTP', () => {
    let url = ''; let server: ReturnType<typeof createApp>;
    const logs: unknown[][] = [];
    beforeEach(async () => {
      for (const method of ['log', 'error', 'warn', 'info', 'debug'] as const) vi.spyOn(console, method).mockImplementation((...args: unknown[]) => { logs.push(args); });
      server = createApp({ application: { createMeeting: vi.fn(), submitCommand: vi.fn(), snapshot: vi.fn() } as never, principals: provider, sessions: provider, allowedOrigin: origin, secureCookies: true, foundationBaseUrl: 'https://foundation.example.org' });
      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve)); url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });
    afterEach(async () => { vi.restoreAllMocks(); logs.length = 0; await new Promise<void>((resolve) => server.close(() => resolve())); });
    const post = (meeting: string, body: unknown) => fetch(`${url}/api/meetings/${meeting}/session`, { method: 'POST', headers: { origin, 'content-type': 'application/json' }, body: JSON.stringify(body) });

    it('gives an identity sign-in the same cookie as a token redemption and never returns the DID', async () => {
      const redeemed = await post(meetingId, { enrollmentToken: await enroll('delegate-1'), identityProof: proofFor('alice') });
      expect(redeemed.status).toBe(201);
      const signedIn = await post(meetingId, { identityProof: proofFor('alice') });
      expect(signedIn.status).toBe(201);
      const strip = (cookie: string | null) => cookie?.replace(/^rr_meeting_session=[^;]+/, '');
      expect(strip(signedIn.headers.get('set-cookie'))).toBe(strip(redeemed.headers.get('set-cookie')));
      expect(signedIn.headers.get('set-cookie')).toContain(`Path=/api/meetings/${meetingId}; HttpOnly; SameSite=Strict; Max-Age=43200; Secure`);
      const body = await signedIn.text();
      expect(JSON.parse(body)).toEqual({ meetingId, actorId: 'delegate-1', role: 'delegate', expiresAt: expect.any(String) });
      expect(body).not.toContain(dids.alice);
      const config = await (await fetch(`${url}/api/identity/config`)).json();
      expect(config).toEqual({ enabled: true, foundationBaseUrl: 'https://foundation.example.org' });
    });

    it('answers every refusal with the same 401 IDENTITY_INVALID and logs nothing', async () => {
      await post(meetingId, { enrollmentToken: await enroll('delegate-1'), identityProof: proofFor('alice') });
      await post(meetingId, { enrollmentToken: await enroll('delegate-2'), identityProof: proofFor('carol') });
      await withTransaction(pool, (client) => new PostgresSessionStore(client).revokeIdentityLinks(meetingId, 'delegate-2', new Date().toISOString()));
      const refusals = [
        await post(meetingId, { identityProof: proofFor('bob') }),            // DID with no seat
        await post(missingMeetingId, { identityProof: proofFor('alice') }),   // meeting does not exist
        await post(otherMeetingId, { identityProof: proofFor('alice') }),     // seat is in another meeting
        await post(meetingId, { identityProof: proofFor('mallory') }),        // failed proof
        await post(meetingId, { identityProof: { code: 'x', verifier: 'y' } }), // malformed proof
        await post(meetingId, { identityProof: proofFor('carol') }),          // revoked link
        await post(meetingId, { enrollmentToken: await enroll('delegate-3'), identityProof: proofFor('mallory') }), // failed proof on redemption
      ];
      for (const response of refusals) {
        expect(response.status).toBe(401);
        expect(response.headers.get('set-cookie')).toBeNull();
        expect(response.headers.get('cache-control')).toBe('no-store');
        expect(await response.text()).toBe('{"error":"IDENTITY_INVALID"}');
      }
      const printed = JSON.stringify(logs);
      for (const value of [...Object.values(dids), proofFor('alice').code, proofFor('alice').verifier]) expect(printed).not.toContain(value);
    });

    it('still requires the application origin for identity sign-in', async () => {
      verifier.verify.mockClear();
      const response = await fetch(`${url}/api/meetings/${meetingId}/session`, { method: 'POST', headers: { origin: 'https://evil.example.org' }, body: JSON.stringify({ identityProof: proofFor('alice') }) });
      expect(response.status).toBe(403);
      expect(verifier.verify).not.toHaveBeenCalled();
    });
  });
});
