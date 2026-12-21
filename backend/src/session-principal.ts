import { createHash, randomBytes } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { Pool } from 'pg';
import { withTransaction } from './db.js';
import type { MeetingPrincipal } from './meeting-service.js';
import { identityLinkHash, type IdentityProof, type IdentitySignIn } from './identity.js';
import type { PrincipalProvider } from './principal.js';
import { PostgresSessionStore } from './session-store.js';

export const SESSION_COOKIE = 'rr_meeting_session';
const hash = (token: string) => createHash('sha256').update(token).digest('hex');
export function readSessionToken(request: IncomingMessage): string | null {
  for (const part of (request.headers.cookie ?? '').split(';')) { const [name,...rest]=part.trim().split('='); if(name===SESSION_COOKIE)return decodeURIComponent(rest.join('=')); }
  return null;
}

const SESSION_MS = 30 * 60_000;
export interface RedeemedSession { token: string; principal: MeetingPrincipal; expiresAt: string }
/** A failed identity proof, a missing meeting and a missing or revoked link all end here (ADR 0009). */
export class IdentityInvalidError extends Error { constructor() { super('IDENTITY_INVALID'); this.name = 'IdentityInvalidError'; } }

export class SessionPrincipalProvider implements PrincipalProvider {
  constructor(private readonly pool: Pool, private readonly allowedOrigin: string, private readonly identity?: IdentitySignIn) {}
  get identityEnabled(): boolean { return this.identity !== undefined; }
  async authenticate(request: IncomingMessage, meetingId?: string): Promise<MeetingPrincipal | null> {
    if (!meetingId || (request.headers.origin && request.headers.origin !== this.allowedOrigin)) return null;
    const token=readSessionToken(request); if(!token)return null;
    const session=await withTransaction(this.pool,(client)=>new PostgresSessionStore(client).findSession(hash(token),meetingId,new Date().toISOString()));
    return session?{actorId:session.participantId,role:session.role}:null;
  }
  /**
   * Redeems an enrollment token. With an identity proof, the proof is checked first and the seat is
   * linked in the same transaction; a failed proof throws IdentityInvalidError and consumes nothing.
   */
  async redeem(meetingId:string,enrollmentToken:string,proof?:IdentityProof):Promise<RedeemedSession|null>{
    const didHmac=proof?await this.verifiedIdentity(proof):undefined;
    const token=randomBytes(32).toString('base64url'); const now=new Date(); const expiresAt=new Date(now.getTime()+SESSION_MS).toISOString();
    const session=await withTransaction(this.pool,async(client)=>{
      const store=new PostgresSessionStore(client);
      const redeemed=await store.consumeEnrollment(hash(enrollmentToken),hash(token),now.toISOString(),expiresAt);
      if(redeemed&&didHmac)await store.linkIdentity(redeemed,didHmac,now.toISOString());
      return redeemed;
    });
    return session?{token,principal:{actorId:session.participantId,role:session.role},expiresAt}:null;
  }
  /** Creates a session for the seat linked to the proven identity, or throws IdentityInvalidError. */
  async signIn(meetingId:string,proof:IdentityProof):Promise<RedeemedSession>{
    const didHmac=await this.verifiedIdentity(proof);
    const token=randomBytes(32).toString('base64url'); const expiresAt=new Date(Date.now()+SESSION_MS).toISOString();
    const session=await withTransaction(this.pool,(client)=>new PostgresSessionStore(client).createSessionFromIdentity(meetingId,didHmac,hash(token),expiresAt));
    if(!session)throw new IdentityInvalidError();
    return {token,principal:{actorId:session.participantId,role:session.role},expiresAt};
  }
  private async verifiedIdentity(proof:IdentityProof):Promise<string>{
    if(!this.identity)throw new IdentityInvalidError();
    const did=await this.identity.verifier.verify(proof); if(!did)throw new IdentityInvalidError();
    return identityLinkHash(this.identity.linkKey,did);
  }
  async revoke(request:IncomingMessage):Promise<void>{const token=readSessionToken(request);if(token)await withTransaction(this.pool,(client)=>new PostgresSessionStore(client).revokeSession(hash(token),new Date().toISOString()));}
}
export function sessionCookie(meetingId:string,token:string,secure:boolean):string{return `${SESSION_COOKIE}=${encodeURIComponent(token)}; Path=/api/meetings/${meetingId}; HttpOnly; SameSite=Strict; Max-Age=1800${secure?'; Secure':''}`;}
export function clearSessionCookie(meetingId:string,secure:boolean):string{return `${SESSION_COOKIE}=; Path=/api/meetings/${meetingId}; HttpOnly; SameSite=Strict; Max-Age=0${secure?'; Secure':''}`;}
