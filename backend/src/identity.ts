import { createHmac } from 'node:crypto';
import { FoundationClient, type IdentityHandoffResult } from '@dsaslate/foundation-client';

/** The Foundation identity handoff code and PKCE verifier a browser sends back (ADR 0009). */
export interface IdentityProof { code: string; verifier: string }

/** Exchanges a proof and returns the signed-in DID, or null for any failure. Never throws and never logs. */
export interface IdentityVerifier { verify(proof: IdentityProof): Promise<string | null> }

export const MAX_IDENTITY_AGE_MS = 5 * 60_000;
// Tolerates small clock differences between this server and the Foundation.
const MAX_CLOCK_SKEW_MS = 60_000;

interface IdentityExchange { exchangeIdentityHandoff(input: { code: string; verifier: string; audience: string }, options?: { signal?: AbortSignal }): Promise<IdentityHandoffResult> }

export class FoundationIdentityVerifier implements IdentityVerifier {
  constructor(
    private readonly audience: string,
    private readonly client: IdentityExchange,
    private readonly now: () => number = Date.now,
    private readonly timeoutMs = 5_000,
  ) {}

  static forFoundation(foundationBaseUrl: string, audience: string): FoundationIdentityVerifier {
    // Server-to-server exchange: never send ambient browser credentials.
    return new FoundationIdentityVerifier(audience, new FoundationClient(foundationBaseUrl, { credentials: 'omit' }));
  }

  async verify(proof: IdentityProof): Promise<string | null> {
    try {
      const result = await this.client.exchangeIdentityHandoff({ code: proof.code, verifier: proof.verifier, audience: this.audience }, { signal: AbortSignal.timeout(this.timeoutMs) });
      if (result.audience !== this.audience) return null;
      const authenticatedAt = Date.parse(result.authenticatedAt);
      const age = this.now() - authenticatedAt;
      if (!Number.isFinite(authenticatedAt) || age > MAX_IDENTITY_AGE_MS || age < -MAX_CLOCK_SKEW_MS) return null;
      return typeof result.did === 'string' && result.did.startsWith('did:') ? result.did : null;
    } catch {
      // The Foundation error can describe the code or verifier; drop it unseen.
      return null;
    }
  }
}

/** HMAC-SHA-256 of the DID under the server's link key. The raw DID is never stored. */
export function identityLinkHash(key: Buffer, did: string): string {
  return createHmac('sha256', key).update(did, 'utf8').digest('hex');
}

/** Decodes IDENTITY_LINK_KEY (base64 or base64url) and requires at least 32 bytes. */
export function parseIdentityLinkKey(value: string): Buffer {
  const trimmed = value.trim();
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(trimmed)) throw new Error('IDENTITY_LINK_KEY must be base64 encoded');
  const key = Buffer.from(trimmed, 'base64');
  if (key.length < 32) throw new Error('IDENTITY_LINK_KEY must decode to at least 32 bytes');
  return key;
}

export interface IdentitySignIn { verifier: IdentityVerifier; linkKey: Buffer }

/**
 * Identity sign-in is on only when both FOUNDATION_BASE_URL and IDENTITY_LINK_KEY are set.
 * Setting one without the other, or a non-HTTPS origin, is a configuration error.
 */
export function identityFromEnv(env: NodeJS.ProcessEnv, appOrigin: string): (IdentitySignIn & { foundationBaseUrl: string }) | undefined {
  const base = env.FOUNDATION_BASE_URL?.trim(); const rawKey = env.IDENTITY_LINK_KEY;
  if (!base && !rawKey) return undefined;
  if (!base || !rawKey) throw new Error('FOUNDATION_BASE_URL and IDENTITY_LINK_KEY must be set together');
  const foundation = new URL(base); const app = new URL(appOrigin);
  if (foundation.protocol !== 'https:') throw new Error('FOUNDATION_BASE_URL must use HTTPS');
  if (app.protocol !== 'https:' || app.origin !== appOrigin) throw new Error('APP_ORIGIN must be a canonical HTTPS origin for identity sign-in');
  const foundationBaseUrl = foundation.toString().replace(/\/$/, '');
  return { verifier: FoundationIdentityVerifier.forFoundation(foundationBaseUrl, appOrigin), linkKey: parseIdentityLinkKey(rawKey), foundationBaseUrl };
}
