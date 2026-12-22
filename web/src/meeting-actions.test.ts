import { describe, expect, it, vi } from 'vitest';
import { MeetingActionClient } from './meeting-actions';

const reply = (status: number, body?: unknown) => ({ ok: status < 400, status, json: async () => { if (body === undefined) throw new Error('empty'); return body; } });
const bodies = (fetcher: ReturnType<typeof vi.fn>) => fetcher.mock.calls.map((call) => JSON.parse(call[1].body as string) as Record<string, unknown>);
const client = (fetcher: unknown, id = () => 'command-1', wait = async () => undefined) => new MeetingActionClient('', 'm1', fetcher as never, id, wait);
const proof = { code: 'c'.repeat(43), verifier: 'v'.repeat(43) };

describe('MeetingActionClient', () => {
  it('reads the stored organization and treats any failure as none', async () => {
    await expect(client(vi.fn().mockResolvedValue(reply(200, { did: 'did:plc:org', name: 'Example Chapter' }))).organization()).resolves.toEqual({ did: 'did:plc:org', name: 'Example Chapter' });
    await expect(client(vi.fn().mockResolvedValue(reply(503))).organization()).resolves.toEqual({ did: null, name: null });
    await expect(client(vi.fn().mockRejectedValue(new Error('offline'))).organization()).resolves.toEqual({ did: null, name: null });
  });

  it('reads and revokes the current session, and reports why there is none', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(reply(200, { meetingId: 'm1', actorId: 'chair-1', role: 'chair' })).mockResolvedValueOnce(reply(204));
    await expect(client(fetcher).current()).resolves.toEqual({ meetingId: 'm1', actorId: 'chair-1', role: 'chair' });
    await client(fetcher).revoke();
    expect(fetcher.mock.calls.map((call) => call[1])).toEqual([{ method: 'GET', credentials: 'include' }, { method: 'DELETE', credentials: 'include' }]);
    await expect(client(vi.fn().mockResolvedValue(reply(401, { error: 'AUTHENTICATION_REQUIRED' }))).current()).rejects.toMatchObject({ code: 'AUTHENTICATION_REQUIRED' });
  });

  it('sends tokens and identity proofs in the body only', async () => {
    const fetcher = vi.fn().mockResolvedValue(reply(201, { actorId: 'd1', role: 'delegate' }));
    await client(fetcher).redeem('secret'); await client(fetcher).redeem('secret', proof); await client(fetcher).signIn(proof);
    expect(bodies(fetcher)).toEqual([{ enrollmentToken: 'secret' }, { enrollmentToken: 'secret', identityProof: proof }, { identityProof: proof }]);
    for (const call of fetcher.mock.calls) { expect(call[0]).toBe('/api/meetings/m1/session'); expect(call[1]).toMatchObject({ method: 'POST', credentials: 'include' }); }
    await expect(client(vi.fn().mockResolvedValue(reply(401, { error: 'IDENTITY_INVALID' }))).signIn(proof)).rejects.toMatchObject({ code: 'IDENTITY_INVALID' });
  });

  it('treats an unreadable identity config as off', async () => {
    await expect(client(vi.fn().mockResolvedValue(reply(200, { enabled: true }))).identityConfig()).resolves.toEqual({ enabled: false });
    await expect(client(vi.fn().mockResolvedValue(reply(200, { enabled: true, foundationBaseUrl: 'https://f.example' }))).identityConfig()).resolves.toEqual({ enabled: true, foundationBaseUrl: 'https://f.example' });
  });

  it('returns the decision, accepted or not', async () => {
    const decision = { accepted: false, code: 'STALE_VERSION', explanation: 'stale' };
    const fetcher = vi.fn().mockResolvedValue(reply(200, decision));
    await expect(client(fetcher).submit({ type: 'OpenMeeting' }, 3)).resolves.toEqual(decision);
    expect(bodies(fetcher)).toEqual([{ commandId: 'command-1', expectedVersion: 3, command: { type: 'OpenMeeting' } }]);
  });

  it('repeats a command with the same ID after a lost connection or a server failure', async () => {
    let next = 0;
    const fetcher = vi.fn().mockRejectedValueOnce(new TypeError('offline')).mockResolvedValueOnce(reply(503)).mockResolvedValueOnce(reply(200, { accepted: true, events: [] }));
    await expect(client(fetcher, () => `command-${next += 1}`).submit({ type: 'OpenMeeting' }, 3)).resolves.toMatchObject({ accepted: true });
    expect(new Set(bodies(fetcher).map((body) => body.commandId))).toEqual(new Set(['command-1']));
  });

  it('gives up after three tries, and does not repeat a refusal', async () => {
    const offline = vi.fn().mockRejectedValue(new TypeError('offline'));
    await expect(client(offline).submit({ type: 'OpenMeeting' }, 3)).rejects.toThrow('offline');
    expect(offline).toHaveBeenCalledTimes(3);
    const refused = vi.fn().mockResolvedValue(reply(401, { error: 'AUTHENTICATION_REQUIRED' }));
    await expect(client(refused).submit({ type: 'OpenMeeting' }, 3)).rejects.toMatchObject({ code: 'AUTHENTICATION_REQUIRED' });
    expect(refused).toHaveBeenCalledOnce();
  });
});
