import { createHash, randomBytes } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Pool } from 'pg';
import { withTransaction } from './db.js';
import type { MeetingPrincipal } from './meeting-service.js';
import { identityLinkHash, type IdentityProof, type IdentitySignIn } from './identity.js';
import type { PrincipalProvider } from './principal.js';
import { PostgresMeetingStore } from './meeting-store.js';
import { PostgresSessionStore } from './session-store.js';

export const SESSION_COOKIE = 'rr_meeting_session';
export const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');
export function readSessionToken(request: IncomingMessage): string | null {
  for (const part of (request.headers.cookie ?? '').split(';')) { const [name,...rest]=part.trim().split('='); if(name===SESSION_COOKIE){try{return decodeURIComponent(rest.join('='))}catch{return null}} }
  return null;
}

// ADR 0010: a session ends after 30 idle minutes, and always 12 hours after it was created.
export const SESSION_MS = 30 * 60_000;
const SESSION_RENEW_BELOW_MS = 15 * 60_000;
export const SESSION_MAX_MS = 12 * 60 * 60_000;
export interface RedeemedSession { token: string; principal: MeetingPrincipal; expiresAt: string }
/** A failed identity proof, a missing meeting and a missing or revoked link all end here (ADR 0009). */
export class IdentityInvalidError extends Error { constructor() { super('IDENTITY_INVALID'); this.name = 'IdentityInvalidError'; } }

export class SessionPrincipalProvider implements PrincipalProvider {
  constructor(private readonly pool: Pool, private readonly allowedOrigin: string, private readonly identity?: IdentitySignIn, private readonly now: () => number = Date.now) {}
  get identityEnabled(): boolean { return this.identity !== undefined; }
  async authenticate(request: IncomingMessage, meetingId: string): Promise<MeetingPrincipal | null> {
    if (request.headers.origin && request.headers.origin !== this.allowedOrigin) return null;
    const token=readSessionToken(request); if(!token)return null;
    const store=new PostgresSessionStore(this.pool);const now=this.now();
    const session=await store.findSession(hashToken(token),meetingId,new Date(now).toISOString()); if(!session)return null;
    if(Date.parse(session.expiresAt)-now<SESSION_RENEW_BELOW_MS)await store.extendSession(hashToken(token),new Date(Math.min(now+SESSION_MS,Date.parse(session.createdAt)+SESSION_MAX_MS)).toISOString());
    return {actorId:session.participantId,role:session.role,session:hashToken(token)};
  }
  /**
   * Redeems an enrollment token. With an identity proof, the proof is checked first and the seat is
   * linked in the same transaction; a failed proof throws IdentityInvalidError and consumes nothing.
   */
  async redeem(meetingId:string,enrollmentToken:string,proof?:IdentityProof):Promise<RedeemedSession|null>{
    const didHmac=proof?await this.verifiedIdentity(proof):undefined;
    const token=randomBytes(32).toString('base64url'); const now=new Date(); const expiresAt=new Date(now.getTime()+SESSION_MS).toISOString();
    const session=await withTransaction(this.pool,async(client)=>{
      // Before the token's row, as in every other change (MeetingService.lock).
      await new PostgresMeetingStore(client).lockMeeting(meetingId);
      const store=new PostgresSessionStore(client);
      const redeemed=await store.consumeEnrollment(meetingId,hashToken(enrollmentToken),hashToken(token),now.toISOString(),expiresAt);
      if(redeemed&&didHmac)await store.linkIdentity(redeemed,didHmac,now.toISOString());
      return redeemed;
    });
    return session?{token,principal:{actorId:session.participantId,role:session.role},expiresAt}:null;
  }
  /** Creates a session for the seat linked to the proven identity, or throws IdentityInvalidError. */
  async signIn(meetingId:string,proof:IdentityProof):Promise<RedeemedSession>{
    const didHmac=await this.verifiedIdentity(proof);
    const token=randomBytes(32).toString('base64url'); const expiresAt=new Date(Date.now()+SESSION_MS).toISOString();
    const session=await withTransaction(this.pool,async(client)=>{
      await new PostgresMeetingStore(client).lockMeeting(meetingId);
      return new PostgresSessionStore(client).createSessionFromIdentity(meetingId,didHmac,hashToken(token),expiresAt);
    });
    if(!session)throw new IdentityInvalidError();
    return {token,principal:{actorId:session.participantId,role:session.role},expiresAt};
  }
  private async verifiedIdentity(proof:IdentityProof):Promise<string>{
    if(!this.identity)throw new IdentityInvalidError();
    const did=await this.identity.verifier.verify(proof); if(!did)throw new IdentityInvalidError();
    return identityLinkHash(this.identity.linkKey,did);
  }
  async revoke(request:IncomingMessage):Promise<void>{const token=readSessionToken(request);if(token)await withTransaction(this.pool,(client)=>new PostgresSessionStore(client).revokeSession(hashToken(token),new Date().toISOString()));}
}
/** The cookie outlives the idle limit because the server record decides when a session ends. */
export function sessionCookie(meetingId:string,token:string,secure:boolean):string{return `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/api/meetings/${meetingId}; HttpOnly; SameSite=Strict; Max-Age=${SESSION_MAX_MS/1000}${secure?'; Secure':''}`;}
export function clearSessionCookie(meetingId:string,secure:boolean):string{return `${SESSION_COOKIE}=; Path=/api/meetings/${meetingId}; HttpOnly; SameSite=Strict; Max-Age=0${secure?'; Secure':''}`;}
