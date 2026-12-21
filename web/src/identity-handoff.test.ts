import { describe, expect, it, vi } from 'vitest';
import { beginIdentityHandoff, captureAndScrubIdentityReturn, completeIdentityReturn, PENDING_HANDOFF_KEY, takePendingHandoff, type HandoffStorage } from './identity-handoff';

const meetingId = '00000000-0000-4000-8000-000000000600';
const code = 'c'.repeat(43); const state = 's'.repeat(22); const verifier = 'v'.repeat(43);
function memoryStorage(initial: Record<string, string> = {}): HandoffStorage & { values: Map<string, string> } {
  const values = new Map(Object.entries(initial));
  return { values, getItem: (key) => values.get(key) ?? null, setItem: (key, value) => { values.set(key, value); }, removeItem: (key) => { values.delete(key); } };
}
const browserAt = (pathname: string, search: string) => ({ location: { pathname, search }, history: { replaceState: vi.fn() } });

describe('captureAndScrubIdentityReturn', () => {
  it('captures a meeting return and scrubs the query before anything else reads it', () => {
    const browser = browserAt(`/meetings/${meetingId}`, `?code=${code}&state=${state}`);
    expect(captureAndScrubIdentityReturn(browser)).toEqual({ kind: 'success', meetingId, code, state });
    expect(browser.history.replaceState).toHaveBeenCalledWith(null, '', `/meetings/${meetingId}`);
  });

  it.each([
    ['an error return', `?error=access_denied&state=${state}`],
    ['a malformed code', `?code=short&state=${state}`],
    ['an unexpected parameter', `?code=${code}&state=${state}&next=/elsewhere`],
    ['a repeated parameter', `?code=${code}&code=${code}&state=${state}`],
  ])('scrubs and fails %s', (_name, search) => {
    const browser = browserAt(`/meetings/${meetingId}`, search);
    expect(captureAndScrubIdentityReturn(browser)).toEqual({ kind: 'error', meetingId });
    expect(browser.history.replaceState).toHaveBeenCalledOnce();
  });

  it('leaves other pages and plain meeting links alone', () => {
    for (const [path, search] of [['/', `?code=${code}&state=${state}`], [`/meetings/${meetingId}`, ''], [`/meetings/${meetingId}`, '?view=floor']]) {
      const browser = browserAt(path!, search!);
      expect(captureAndScrubIdentityReturn(browser)).toEqual({ kind: 'none' });
      expect(browser.history.replaceState).not.toHaveBeenCalled();
    }
  });
});

describe('beginIdentityHandoff', () => {
  it('keeps the verifier, state and optional token in tab storage and returns to the meeting page', async () => {
    const storage = memoryStorage();
    const url = new URL(await beginIdentityHandoff({ handle: 'member.example.org', meetingId, origin: 'https://meetings.example.org', foundationBaseUrl: 'https://foundation.example.org', storage, enrollmentToken: 'single-use-secret-token' }));
    expect(url.origin + url.pathname).toBe('https://foundation.example.org/oauth/identity/v1/authorize');
    expect(url.searchParams.get('audience')).toBe('https://meetings.example.org');
    expect(url.searchParams.get('return_uri')).toBe(`https://meetings.example.org/meetings/${meetingId}`);
    expect(url.searchParams.toString()).not.toContain('single-use-secret-token');
    const pending = JSON.parse(storage.values.get(PENDING_HANDOFF_KEY)!);
    expect(pending).toEqual({ meetingId, state: url.searchParams.get('state'), verifier: expect.stringMatching(/^[A-Za-z0-9_-]{43,}$/), enrollmentToken: 'single-use-secret-token' });
    expect(url.searchParams.toString()).not.toContain(pending.verifier);
  });

  it('refuses an insecure Foundation or missing storage', async () => {
    await expect(beginIdentityHandoff({ handle: 'm', meetingId, origin: 'https://meetings.example.org', foundationBaseUrl: 'http://foundation.example.org', storage: memoryStorage() })).rejects.toThrow('Identity sign-in failed');
    await expect(beginIdentityHandoff({ handle: 'm', meetingId, origin: 'https://meetings.example.org', foundationBaseUrl: 'https://foundation.example.org', storage: undefined })).rejects.toThrow('Identity sign-in failed');
  });
});

describe('completeIdentityReturn', () => {
  const pending = (extra: object = {}) => memoryStorage({ [PENDING_HANDOFF_KEY]: JSON.stringify({ meetingId, state, verifier, ...extra }) });

  it('pairs the returned code with the stored verifier and token, then forgets them', () => {
    const storage = pending({ enrollmentToken: 'single-use-secret-token' });
    expect(completeIdentityReturn({ kind: 'success', meetingId, code, state }, storage, meetingId)).toEqual({ kind: 'proof', proof: { code, verifier }, enrollmentToken: 'single-use-secret-token' });
    expect(storage.values.size).toBe(0);
  });

  it.each([
    ['a state mismatch', { kind: 'success' as const, meetingId, code, state: 't'.repeat(22) }, meetingId],
    ['another meeting', { kind: 'success' as const, meetingId, code, state }, '00000000-0000-4000-8000-000000000601'],
    ['an error return', { kind: 'error' as const, meetingId }, meetingId],
  ])('fails %s and still forgets the pending handoff', (_name, callback, page) => {
    const storage = pending();
    expect(completeIdentityReturn(callback, storage, page)).toEqual({ kind: 'failed' });
    expect(storage.values.size).toBe(0);
  });

  it('fails a return with nothing pending and discards an abandoned handoff on a plain load', () => {
    expect(completeIdentityReturn({ kind: 'success', meetingId, code, state }, memoryStorage(), meetingId)).toEqual({ kind: 'failed' });
    const storage = pending();
    expect(completeIdentityReturn({ kind: 'none' }, storage, null)).toEqual({ kind: 'none' });
    expect(storage.values.size).toBe(0);
  });

  it('ignores tampered pending entries', () => {
    expect(takePendingHandoff(memoryStorage({ [PENDING_HANDOFF_KEY]: JSON.stringify({ meetingId, state, verifier, extra: 1 }) }))).toBeUndefined();
    expect(takePendingHandoff(memoryStorage({ [PENDING_HANDOFF_KEY]: 'not json' }))).toBeUndefined();
  });
});
