import type { AddressInfo } from 'node:net';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { OrganizationLookupUnavailableError } from './organization.js';
import { createApp } from './server.js';
import { IdentityInvalidError } from './session-principal.js';

const servers: ReturnType<typeof createApp>[] = [];
afterEach(async () => Promise.all(servers.map((server) => new Promise<void>((resolve) => server.close(() => resolve())))));

async function start(principal: { actorId: string; role: 'administrator' | 'chair' } | null) {
  const application = { createMeeting: vi.fn(), submitCommand: vi.fn().mockResolvedValue({ accepted: false, code: 'STALE_VERSION', explanation: 'stale' }), snapshot: vi.fn().mockResolvedValue({ version: 3 }) };
  const server = createApp({ application: application as never, principals: { authenticate: async () => principal } });
  servers.push(server); await new Promise<void>((resolve) => server.listen(0, resolve));
  return { application, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

const orgProfile = { id: 'standard', version: 1, quorum: { type: 'fixed', minimum: 1 }, debate: { defaultDurationSeconds: 300 }, voteMethods: ['counted'], motionThreshold: { numerator: 1, denominator: 2, basis: 'votesCast' }, tiePolicy: 'motionFails', overrides: { quorumIndependentActions: [] } };
const orgDid = 'did:plc:aaaaaaaaaaaaaaaaaaaaaaaa';
const orgMeetingId = '00000000-0000-4000-8000-000000000030';

async function startWithOrganizations(organizations: { resolve: ReturnType<typeof vi.fn> } | undefined, stored: { did: string | null; name: string | null } | null = null) {
  const application = { createMeeting: vi.fn(), submitCommand: vi.fn(), snapshot: vi.fn(), organization: vi.fn().mockResolvedValue(stored) };
  const server = createApp({ application: application as never, principals: { authenticate: async () => ({ actorId: 'admin-1', role: 'administrator' }) }, organizations: organizations as never });
  servers.push(server); await new Promise<void>((resolve) => server.listen(0, resolve));
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const create = (body: object) => fetch(`${url}/api/meetings`, { method: 'POST', body: JSON.stringify({ id: orgMeetingId, profile: orgProfile, ...body }) });
  return { application, url, create };
}

describe('meeting organization check', () => {
  it('stores the Foundation name for a known organization', async () => {
    const organizations = { resolve: vi.fn().mockResolvedValue({ did: orgDid, name: 'Example Chapter' }) };
    const { application, create } = await startWithOrganizations(organizations);
    expect((await create({ organizationDid: orgDid })).status).toBe(201);
    expect(organizations.resolve).toHaveBeenCalledWith(orgDid);
    expect(application.createMeeting).toHaveBeenCalledWith(orgMeetingId, orgProfile, { did: orgDid, name: 'Example Chapter' });
  });

  it('rejects a DID the Foundation does not know and creates nothing', async () => {
    const { application, create } = await startWithOrganizations({ resolve: vi.fn().mockResolvedValue(null) });
    const response = await create({ organizationDid: orgDid });
    expect(response.status).toBe(422); await expect(response.json()).resolves.toEqual({ error: 'ORGANIZATION_UNKNOWN' });
    expect(application.createMeeting).not.toHaveBeenCalled();
  });

  it('refuses creation with a distinct code when the Foundation is unreachable', async () => {
    const { application, create } = await startWithOrganizations({ resolve: vi.fn().mockRejectedValue(new OrganizationLookupUnavailableError()) });
    const response = await create({ organizationDid: orgDid });
    expect(response.status).toBe(503); await expect(response.json()).resolves.toEqual({ error: 'FOUNDATION_UNAVAILABLE' });
    expect(application.createMeeting).not.toHaveBeenCalled();
  });

  it('keeps today\'s behaviour when no Foundation is configured: no check, no name', async () => {
    const { application, create } = await startWithOrganizations(undefined);
    expect((await create({ organizationDid: orgDid })).status).toBe(201);
    expect(application.createMeeting).toHaveBeenCalledWith(orgMeetingId, orgProfile, { did: orgDid, name: null });
    expect((await create({})).status).toBe(201);
    expect(application.createMeeting).toHaveBeenLastCalledWith(orgMeetingId, orgProfile, undefined);
  });

  it('skips the lookup when no organization is given and rejects a malformed DID', async () => {
    const organizations = { resolve: vi.fn() };
    const { application, create } = await startWithOrganizations(organizations);
    expect((await create({})).status).toBe(201);
    expect(organizations.resolve).not.toHaveBeenCalled();
    const bad = await create({ organizationDid: 'not-a-did' });
    expect(bad.status).toBe(400); await expect(bad.json()).resolves.toEqual({ error: 'REQUEST_INVALID' });
    expect(application.createMeeting).toHaveBeenCalledTimes(1);
  });

  it('serves the stored name to a signed-in participant without calling the Foundation', async () => {
    const organizations = { resolve: vi.fn().mockRejectedValue(new OrganizationLookupUnavailableError()) };
    const { url } = await startWithOrganizations(organizations, { did: orgDid, name: 'Example Chapter' });
    const response = await fetch(`${url}/api/meetings/${orgMeetingId}/organization`);
    expect(response.status).toBe(200); await expect(response.json()).resolves.toEqual({ did: orgDid, name: 'Example Chapter' });
    expect(organizations.resolve).not.toHaveBeenCalled();
  });

  it('answers with no organization for a meeting that has none', async () => {
    const { url } = await startWithOrganizations(undefined, null);
    await expect((await fetch(`${url}/api/meetings/${orgMeetingId}/organization`)).json()).resolves.toEqual({ did: null, name: null });
  });
});

describe('private meeting HTTP boundary', () => {
  it('redeems enrollment into a scoped HttpOnly session cookie',async()=>{
    const application={createMeeting:vi.fn(),submitCommand:vi.fn(),snapshot:vi.fn()};const sessions={redeem:vi.fn().mockResolvedValue({token:'session-secret',principal:{actorId:'delegate-1',role:'delegate'},expiresAt:'2026-07-10T20:30:00.000Z'}),revoke:vi.fn()};
    const server=createApp({application:application as never,sessions:sessions as never,allowedOrigin:'http://localhost:5173',secureCookies:true});servers.push(server);await new Promise<void>((resolve)=>server.listen(0,resolve));const url=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    const response=await fetch(`${url}/api/meetings/00000000-0000-4000-8000-000000000030/session`,{method:'POST',headers:{origin:'http://localhost:5173'},body:JSON.stringify({enrollmentToken:'enrollment-token-long-enough'})});
    expect(response.status).toBe(201);expect(response.headers.get('set-cookie')).toContain('HttpOnly');expect(await response.json()).not.toHaveProperty('token');
  });

  it('returns the current meeting session and fails closed without one', async () => {
    const meetingId = '00000000-0000-4000-8000-000000000030';
    const principals = {
      authenticate: vi.fn(async (_request, requestedMeetingId?: string) =>
        requestedMeetingId === meetingId ? { actorId: 'chair-1', role: 'chair' as const } : null,
      ),
    };
    const application={createMeeting:vi.fn(),submitCommand:vi.fn(),snapshot:vi.fn()};
    const server=createApp({application:application as never,principals});servers.push(server);await new Promise<void>((resolve)=>server.listen(0,resolve));
    const url=`http://127.0.0.1:${(server.address() as AddressInfo).port}`;

    const current = await fetch(`${url}/api/meetings/${meetingId}/session`);
    expect(current.status).toBe(200);
    expect(current.headers.get('cache-control')).toBe('no-store');
    await expect(current.json()).resolves.toEqual({ meetingId, actorId: 'chair-1', role: 'chair' });

    const missing = await fetch(`${url}/api/meetings/00000000-0000-4000-8000-000000000031/session`);
    expect(missing.status).toBe(401);
    expect(missing.headers.get('cache-control')).toBe('no-store');
    await expect(missing.json()).resolves.toEqual({ error: 'AUTHENTICATION_REQUIRED' });
  });
  it('creates a meeting for an authenticated administrator', async () => {
    const { application, url } = await start({ actorId: 'admin-1', role: 'administrator' });
    const profile = { id: 'standard', version: 1, quorum: { type: 'fixed', minimum: 1 }, debate: { defaultDurationSeconds: 300 }, voteMethods: ['counted'], motionThreshold: { numerator: 1, denominator: 2, basis: 'votesCast' }, tiePolicy: 'motionFails', overrides: { quorumIndependentActions: [] } };
    const response = await fetch(`${url}/api/meetings`, { method: 'POST', body: JSON.stringify({ id: '00000000-0000-4000-8000-000000000030', profile }) });
    expect(response.status).toBe(201); expect(application.createMeeting).toHaveBeenCalledOnce();
  });

  it('derives command authority from the principal and returns domain rejections', async () => {
    const { application, url } = await start({ actorId: 'chair-1', role: 'chair' });
    const response = await fetch(`${url}/api/meetings/00000000-0000-4000-8000-000000000030/commands`, { method: 'POST', headers:{origin:'http://localhost:5173'}, body: JSON.stringify({ commandId: 'open-1', expectedVersion: 1, command: { type: 'OpenMeeting' } }) });
    expect(response.status).toBe(200); expect(await response.json()).toMatchObject({ code: 'STALE_VERSION' });
    expect(application.submitCommand.mock.calls[0]?.[0]).toEqual({ actorId: 'chair-1', role: 'chair' });
  });

  it('refuses a time from the client, because the server sets it', async () => {
    const { application, url } = await start({ actorId: 'chair-1', role: 'chair' });
    const response = await fetch(`${url}/api/meetings/00000000-0000-4000-8000-000000000030/commands`, { method: 'POST', headers:{origin:'http://localhost:5173'}, body: JSON.stringify({ commandId: 'open-1', expectedVersion: 1, occurredAt: '2026-07-10T20:00:00.000Z', command: { type: 'OpenMeeting' } }) });
    expect(response.status).toBe(400); expect(application.submitCommand).not.toHaveBeenCalled();
  });

  it('rejects client-supplied authority and missing authentication', async () => {
    const authenticated = await start({ actorId: 'chair-1', role: 'chair' });
    const forbidden = await fetch(`${authenticated.url}/api/meetings/00000000-0000-4000-8000-000000000030/commands`, { method: 'POST', headers:{origin:'http://localhost:5173'}, body: JSON.stringify({ actorId: 'fake', commandId: 'x', expectedVersion: 0, command: { type: 'OpenMeeting' } }) });
    expect(forbidden.status).toBe(400); expect(await forbidden.json()).toEqual({ error: 'ENVELOPE_AUTHORITY_FORBIDDEN' });
    const anonymous = await start(null);
    expect((await fetch(`${anonymous.url}/api/meetings/00000000-0000-4000-8000-000000000030/snapshot`)).status).toBe(401);
  });

  describe('Foundation identity sign-in (ADR 0009)', () => {
    const meetingId = '00000000-0000-4000-8000-000000000030';
    const proof = { code: 'c'.repeat(43), verifier: 'v'.repeat(43) };
    const origin = 'https://meetings.example.org';
    async function withSessions(sessions: Record<string, unknown>, foundationBaseUrl?: string) {
      const server = createApp({ application: { createMeeting: vi.fn(), submitCommand: vi.fn(), snapshot: vi.fn() } as never, sessions: sessions as never, allowedOrigin: origin, secureCookies: true, foundationBaseUrl });
      servers.push(server); await new Promise<void>((resolve) => server.listen(0, resolve));
      const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      return { url, post: (body: unknown) => fetch(`${url}/api/meetings/${meetingId}/session`, { method: 'POST', headers: { origin }, body: JSON.stringify(body) }) };
    }
    const issued = { token: 'session-secret', principal: { actorId: 'delegate-1', role: 'delegate' }, expiresAt: '2026-07-10T20:30:00.000Z' };

    it('signs in with a proof alone and sets the meeting session cookie', async () => {
      const sessions = { identityEnabled: true, redeem: vi.fn(), signIn: vi.fn().mockResolvedValue(issued), revoke: vi.fn() };
      const response = await (await withSessions(sessions)).post({ identityProof: proof });
      expect(response.status).toBe(201);
      expect(response.headers.get('set-cookie')).toBe(`rr_meeting_session=session-secret; Path=/api/meetings/${meetingId}; HttpOnly; SameSite=Strict; Max-Age=43200; Secure`);
      expect(sessions.signIn).toHaveBeenCalledWith(meetingId, proof); expect(sessions.redeem).not.toHaveBeenCalled();
    });

    it('passes a proof with a token to redemption and keeps a token alone unchanged', async () => {
      const sessions = { identityEnabled: true, redeem: vi.fn().mockResolvedValue(issued), signIn: vi.fn(), revoke: vi.fn() };
      const { post } = await withSessions(sessions);
      expect((await post({ enrollmentToken: 'enrollment-token-long-enough', identityProof: proof })).status).toBe(201);
      expect(sessions.redeem).toHaveBeenLastCalledWith(meetingId, 'enrollment-token-long-enough', proof);
      expect((await post({ enrollmentToken: 'enrollment-token-long-enough' })).status).toBe(201);
      expect(sessions.redeem).toHaveBeenLastCalledWith(meetingId, 'enrollment-token-long-enough', undefined);
    });

    it('returns 401 IDENTITY_INVALID without a cookie for refused sign-ins and failed redemption proofs', async () => {
      const sessions = { identityEnabled: true, redeem: vi.fn().mockRejectedValue(new IdentityInvalidError()), signIn: vi.fn().mockRejectedValue(new IdentityInvalidError()), revoke: vi.fn() };
      const { post } = await withSessions(sessions);
      for (const body of [{ identityProof: proof }, { identityProof: { code: 'x', verifier: 'y' } }, { enrollmentToken: 'enrollment-token-long-enough', identityProof: proof }]) {
        const response = await post(body);
        expect(response.status).toBe(401); expect(response.headers.get('set-cookie')).toBeNull();
        expect(await response.text()).toBe('{"error":"IDENTITY_INVALID"}');
      }
    });

    it('rejects extra fields and proofs when identity sign-in is off', async () => {
      const sessions = { identityEnabled: false, redeem: vi.fn(), signIn: vi.fn(), revoke: vi.fn() };
      const { post, url } = await withSessions(sessions, 'https://foundation.example.org');
      expect((await post({ identityProof: proof })).status).toBe(503);
      expect((await post({ identityProof: { ...proof, did: 'did:plc:forged' } })).status).toBe(400);
      expect((await post({ did: 'did:plc:forged' })).status).toBe(400);
      expect(sessions.signIn).not.toHaveBeenCalled(); expect(sessions.redeem).not.toHaveBeenCalled();
      expect(await (await fetch(`${url}/api/identity/config`)).json()).toEqual({ enabled: false });
    });
  });
});
