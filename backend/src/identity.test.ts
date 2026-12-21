import { afterEach, describe, expect, it, vi } from 'vitest';
import { FoundationIdentityVerifier, identityFromEnv, identityLinkHash, parseIdentityLinkKey } from './identity.js';

const audience = 'https://meetings.example.org';
const did = 'did:plc:privatemember';
const proof = { code: 'c'.repeat(43), verifier: 'v'.repeat(43) };
const now = Date.parse('2026-07-10T20:00:00.000Z');
const key = Buffer.alloc(32, 9).toString('base64');

function verifierReturning(result: unknown, at = now) {
  const exchangeIdentityHandoff = vi.fn(async () => result as never);
  return { exchangeIdentityHandoff, verifier: new FoundationIdentityVerifier(audience, { exchangeIdentityHandoff }, () => at) };
}

afterEach(() => vi.restoreAllMocks());

describe('FoundationIdentityVerifier', () => {
  it('returns the DID of a fresh proof for this audience and sends the configured audience', async () => {
    const { verifier, exchangeIdentityHandoff } = verifierReturning({ did, audience, authenticatedAt: new Date(now - 4 * 60_000).toISOString(), expiresIn: 60 });
    await expect(verifier.verify(proof)).resolves.toBe(did);
    expect(exchangeIdentityHandoff).toHaveBeenCalledWith({ ...proof, audience }, expect.objectContaining({ signal: expect.any(AbortSignal) }));
  });

  it.each([
    ['another audience', { did, audience: 'https://other.example.org', authenticatedAt: new Date(now).toISOString(), expiresIn: 60 }],
    ['a sign-in older than five minutes', { did, audience, authenticatedAt: new Date(now - 5 * 60_000 - 1).toISOString(), expiresIn: 60 }],
    ['a sign-in from the future', { did, audience, authenticatedAt: new Date(now + 2 * 60_000).toISOString(), expiresIn: 60 }],
    ['an unparseable time', { did, audience, authenticatedAt: 'yesterday', expiresIn: 60 }],
    ['a value that is not a DID', { did: 'alice.example', audience, authenticatedAt: new Date(now).toISOString(), expiresIn: 60 }],
  ])('refuses %s', async (_name, result) => {
    await expect(verifierReturning(result).verifier.verify(proof)).resolves.toBeNull();
  });

  it('turns an exchange failure into a refusal without logging the proof', async () => {
    const logged = [vi.spyOn(console, 'log'), vi.spyOn(console, 'error'), vi.spyOn(console, 'warn'), vi.spyOn(console, 'info'), vi.spyOn(console, 'debug')];
    const exchangeIdentityHandoff = vi.fn(async () => { throw new Error(`invalid_code ${proof.code} ${proof.verifier}`); });
    await expect(new FoundationIdentityVerifier(audience, { exchangeIdentityHandoff }, () => now).verify(proof)).resolves.toBeNull();
    for (const spy of logged) expect(spy).not.toHaveBeenCalled();
  });
});

describe('identity link key and hash', () => {
  it('keys the HMAC so the stored value is neither the DID nor a plain hash of it', () => {
    const first = identityLinkHash(parseIdentityLinkKey(key), did);
    expect(first).toMatch(/^[0-9a-f]{64}$/);
    expect(first).not.toContain(did);
    expect(identityLinkHash(parseIdentityLinkKey(key), did)).toBe(first);
    expect(identityLinkHash(Buffer.alloc(32, 8), did)).not.toBe(first);
  });

  it('requires at least 32 bytes of base64 key material', () => {
    expect(parseIdentityLinkKey(Buffer.alloc(32, 1).toString('base64url')).length).toBe(32);
    expect(() => parseIdentityLinkKey(Buffer.alloc(31, 1).toString('base64'))).toThrow('32 bytes');
    expect(() => parseIdentityLinkKey('not base64 at all!')).toThrow('base64');
  });

  it('enables identity sign-in only with both settings and HTTPS origins', () => {
    expect(identityFromEnv({}, audience)).toBeUndefined();
    expect(() => identityFromEnv({ FOUNDATION_BASE_URL: 'https://foundation.example.org' }, audience)).toThrow('together');
    expect(() => identityFromEnv({ IDENTITY_LINK_KEY: key }, audience)).toThrow('together');
    expect(() => identityFromEnv({ FOUNDATION_BASE_URL: 'http://foundation.example.org', IDENTITY_LINK_KEY: key }, audience)).toThrow('HTTPS');
    expect(() => identityFromEnv({ FOUNDATION_BASE_URL: 'https://foundation.example.org', IDENTITY_LINK_KEY: key }, 'http://localhost:5173')).toThrow('APP_ORIGIN');
    expect(identityFromEnv({ FOUNDATION_BASE_URL: 'https://foundation.example.org/', IDENTITY_LINK_KEY: key }, audience)?.foundationBaseUrl).toBe('https://foundation.example.org');
  });
});
