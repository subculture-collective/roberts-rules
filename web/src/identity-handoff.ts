/**
 * Browser side of the Foundation identity handoff (ADR 0009).
 *
 * The browser starts the handoff and keeps the PKCE verifier and state in this tab's
 * sessionStorage only until the Foundation redirects back. When linking a seat, the
 * enrollment token waits there too, because the redemption request must carry both.
 * Every page load takes and removes the pending entry before anything else can use it.
 * The code and verifier go to this app's backend, which does the exchange. No code,
 * verifier, state, token or DID is logged.
 */
import { FoundationClient } from '@dsaslate/foundation-client';

export const PENDING_HANDOFF_KEY = 'roberts-rules:identity-handoff:v1';
const RETURN_KEYS = new Set(['code', 'state', 'error', 'error_description', 'iss']);
const CODE = /^[A-Za-z0-9_-]{43}$/;
const STATE = /^[A-Za-z0-9_-]{22}$/;
const VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;
const MEETING_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MEETING_PATH = /^\/meetings\/([0-9a-f-]{36})\/?$/i;

export interface IdentityProof { code: string; verifier: string }
export type IdentityReturn = { kind: 'success'; meetingId: string; code: string; state: string } | { kind: 'error'; meetingId: string } | { kind: 'none' };
export type HandoffStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
export interface IdentityBrowser { location: { pathname: string; search: string }; history: { replaceState(data: unknown, title: string, url?: string | URL | null): void } }
interface PendingHandoff { meetingId: string; state: string; verifier: string; enrollmentToken?: string }

export class IdentitySignInError extends Error { constructor() { super('Identity sign-in failed'); this.name = 'IdentitySignInError'; } }

/**
 * The Foundation returns to `/meetings/<id>?code=…&state=…`. Called once, before the app renders:
 * it removes the query from the address bar and history, then reports what it carried.
 */
export function captureAndScrubIdentityReturn(browser: IdentityBrowser): IdentityReturn {
  const { pathname, search } = browser.location;
  const meetingId = pathname.match(MEETING_PATH)?.[1];
  if (!meetingId || !MEETING_ID.test(meetingId) || search.length === 0) return { kind: 'none' };
  const params = new URLSearchParams(search); const keys = [...params.keys()];
  if (!keys.some((key) => RETURN_KEYS.has(key))) return { kind: 'none' };
  browser.history.replaceState(null, '', pathname);
  if (keys.some((key) => !RETURN_KEYS.has(key)) || new Set(keys).size !== keys.length) return { kind: 'error', meetingId };
  const code = params.get('code'); const state = params.get('state');
  if (params.has('error') || code === null || state === null || !CODE.test(code) || !STATE.test(state)) return { kind: 'error', meetingId };
  return { kind: 'success', meetingId, code, state };
}

export interface BeginIdentityHandoffOptions { handle: string; meetingId: string; origin: string; foundationBaseUrl: string; storage: HandoffStorage | undefined; enrollmentToken?: string }
/** Starts the handoff and returns the Foundation URL to navigate to. */
export async function beginIdentityHandoff(options: BeginIdentityHandoffOptions): Promise<string> {
  try {
    if (!options.storage || new URL(options.foundationBaseUrl).protocol !== 'https:' || !MEETING_ID.test(options.meetingId)) throw new IdentitySignInError();
    const client = new FoundationClient(options.foundationBaseUrl);
    const handoff = await client.beginIdentityHandoff({ handle: options.handle, audience: options.origin, returnUri: `${options.origin}/meetings/${options.meetingId}` });
    if (!STATE.test(handoff.state) || !VERIFIER.test(handoff.verifier)) throw new IdentitySignInError();
    const pending: PendingHandoff = { meetingId: options.meetingId, state: handoff.state, verifier: handoff.verifier, ...(options.enrollmentToken ? { enrollmentToken: options.enrollmentToken } : {}) };
    options.storage.setItem(PENDING_HANDOFF_KEY, JSON.stringify(pending));
    return handoff.authorizationUrl.toString();
  } catch { throw new IdentitySignInError(); }
}

/** Reads and always removes the pending handoff, so a later read finds nothing. */
export function takePendingHandoff(storage: HandoffStorage | undefined): PendingHandoff | undefined {
  if (!storage) return undefined;
  let raw: string | null = null;
  try { raw = storage.getItem(PENDING_HANDOFF_KEY); } catch { /* unavailable storage holds no handoff */ }
  try { storage.removeItem(PENDING_HANDOFF_KEY); } catch { /* nothing more can be done */ }
  if (raw === null) return undefined;
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record);
    if (!keys.every((key) => ['meetingId', 'state', 'verifier', 'enrollmentToken'].includes(key))) return undefined;
    if (typeof record.meetingId !== 'string' || typeof record.state !== 'string' || typeof record.verifier !== 'string' || !STATE.test(record.state) || !VERIFIER.test(record.verifier)) return undefined;
    if (record.enrollmentToken !== undefined && typeof record.enrollmentToken !== 'string') return undefined;
    return { meetingId: record.meetingId, state: record.state, verifier: record.verifier, ...(typeof record.enrollmentToken === 'string' ? { enrollmentToken: record.enrollmentToken } : {}) };
  } catch { return undefined; }
}

export type CompletedReturn = { kind: 'none' } | { kind: 'failed' } | { kind: 'proof'; proof: IdentityProof; enrollmentToken?: string };
/**
 * Matches the return to the pending handoff for this meeting. The pending entry is removed
 * on every load, so an unused or mismatched handoff can never be replayed.
 */
export function completeIdentityReturn(callback: IdentityReturn, storage: HandoffStorage | undefined, meetingId: string | null): CompletedReturn {
  const pending = takePendingHandoff(storage);
  if (callback.kind === 'none') return { kind: 'none' };
  if (callback.kind !== 'success' || !pending || callback.meetingId !== meetingId || pending.meetingId !== meetingId || callback.state !== pending.state) return { kind: 'failed' };
  return { kind: 'proof', proof: { code: callback.code, verifier: pending.verifier }, ...(pending.enrollmentToken ? { enrollmentToken: pending.enrollmentToken } : {}) };
}
