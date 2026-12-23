import type { IncomingMessage, ServerResponse } from 'node:http';
import { validateMeetingCommand, type Decision } from '@subculture/roberts-rules-meeting-domain';
import { z } from 'zod';
import { JoiningError, type MeetingJoining } from './joining.js';
import { logFailure } from './log.js';
import { personName } from './meeting-setup.js';
import type { PrincipalProvider } from './principal.js';
import { MeetingServiceError, type MeetingMinutes, type MeetingPrincipal, type MeetingSnapshot, type SubmitCommandInput } from './meeting-service.js';
import { clearSessionCookie, IdentityInvalidError, readSessionToken, sessionCookie, type SessionPrincipalProvider } from './session-principal.js';

export interface MeetingApplication {
  submitCommand(principal: MeetingPrincipal, input: SubmitCommandInput): Promise<Decision>;
  snapshot(id: string, viewerId: string): Promise<MeetingSnapshot>;
  minutes(id: string): Promise<MeetingMinutes>;
}

const uuid = z.string().uuid();
// Proof format is checked by the exchange; any malformed proof is a failed proof (401 IDENTITY_INVALID).
const identityProofSchema = z.object({ code: z.string().min(1).max(200), verifier: z.string().min(1).max(200) }).strict();
const enrollmentToken = z.string().min(20).max(200);
const sessionRequestSchema = z.union([
  z.object({ enrollmentToken, identityProof: identityProofSchema.optional() }).strict(),
  z.object({ identityProof: identityProofSchema }).strict(),
]);
const askSchema = z.object({ name: personName }).strict();
const doorsSchema = z.object({ open: z.boolean() }).strict();
const participantId = z.string().min(1).max(200);
const personSchema = z.object({ name: personName, seat: z.enum(['delegate', 'alternate', 'participant', 'observer']), alternateFor: participantId.optional() }).strict();
const answerSchema = z.union([
  z.object({ refuse: z.literal(true) }).strict(),
  z.object({ admit: z.union([personSchema.extend({ office: z.enum(['chair', 'secretary', 'teller', 'parliamentarian']).optional() }).strict(), z.object({ participantId }).strict()]) }).strict(),
]);
const commandRequestSchema = z.object({ commandId: z.string().min(1), expectedVersion: z.number().int().nonnegative(), command: z.record(z.string(), z.unknown()) }).strict();

async function body(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = []; let size = 0;
  for await (const chunk of request) { const value = Buffer.from(chunk); size += value.length; if (size > 65_536) throw new HttpError(413, 'BODY_TOO_LARGE'); chunks.push(value); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new HttpError(400, 'MALFORMED_JSON'); }
}
class HttpError extends Error { constructor(readonly status: number, readonly code: string) { super(code); } }
function send(response: ServerResponse, status: number, value: unknown) { response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' }); response.end(JSON.stringify(value)); }

const isOfficer = ({ role }: MeetingPrincipal) => role === 'chair' || role === 'secretary';

export type Joining = Pick<MeetingJoining, keyof MeetingJoining>;
export type SessionProvider = Pick<SessionPrincipalProvider, 'redeem' | 'signIn' | 'revoke' | 'identityEnabled'>;

export function createHttpHandler(application: MeetingApplication, principals: PrincipalProvider, sessions?: SessionProvider, allowedOrigin='http://localhost:5173', secureCookies=true, foundationBaseUrl?: string, joining?: Joining) {
  /** The routes for asking to join a meeting and for answering (ADR 0014). False when the path is not one of them. */
  async function handleJoining(request: IncomingMessage, response: ServerResponse, pathname: string): Promise<boolean> {
    const [, id, route, item] = pathname.match(/^\/api\/meetings\/([^/]+)\/(join|join-requests|people)(?:\/([^/]+))?$/) ?? [];
    if (!id || !joining) return false;
    const meetingId = uuid.parse(id);
    const action = `${request.method} ${route}${item ? '/:id' : ''}`;
    if (request.method !== 'GET' && request.headers.origin !== allowedOrigin) throw new HttpError(403, 'ORIGIN_FORBIDDEN');
    const principal = await principals.authenticate(request, meetingId);
    if (action === 'GET join') { send(response, 200, { admitted: principal !== null, ...await joining.look(meetingId, readSessionToken(request)) }); return true; }
    if (action === 'POST join') {
      const token = await joining.ask(meetingId, askSchema.parse(await body(request)).name, readSessionToken(request));
      response.setHeader('set-cookie', sessionCookie(meetingId, token, secureCookies)); send(response, 201, {}); return true;
    }
    if (!principal) throw new HttpError(401, 'AUTHENTICATION_REQUIRED');
    if (!isOfficer(principal)) throw new HttpError(403, 'ROLE_FORBIDDEN');
    if (action === 'GET join-requests') { send(response, 200, await joining.requests(meetingId)); return true; }
    if (action === 'PUT join-requests') { await joining.setOpen(principal, meetingId, doorsSchema.parse(await body(request)).open); send(response, 200, {}); return true; }
    if (action === 'DELETE join-requests') { await joining.refuseAll(principal, meetingId); send(response, 200, {}); return true; }
    if (action === 'POST people') { send(response, 200, await joining.addPerson(principal, meetingId, personSchema.parse(await body(request)))); return true; }
    if (action === 'DELETE people/:id') { send(response, 200, await joining.remove(principal, meetingId, participantId.parse(decodeURIComponent(item!)))); return true; }
    if (action === 'POST join-requests/:id') {
      const answer = answerSchema.parse(await body(request));
      if ('admit' in answer) send(response, 200, await joining.admit(principal, meetingId, uuid.parse(item), answer.admit));
      else { await joining.refuse(principal, meetingId, uuid.parse(item)); send(response, 200, {}); }
      return true;
    }
    return false;
  }
  return async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    try {
      const url = { pathname: (request.url ?? '/').split('?', 1)[0]! };
      if (url.pathname === '/api/identity/config' && request.method === 'GET') {
        send(response, 200, sessions?.identityEnabled && foundationBaseUrl ? { enabled: true, foundationBaseUrl } : { enabled: false }); return;
      }
      const sessionMatch=url.pathname.match(/^\/api\/meetings\/([^/]+)\/session$/);
      if(sessionMatch&&request.method==='GET'){
        const meetingId=uuid.parse(sessionMatch[1]);const principal=await principals.authenticate(request,meetingId);
        if(!principal)throw new HttpError(401,'AUTHENTICATION_REQUIRED');
        send(response,200,{meetingId,actorId:principal.actorId,role:principal.role});return;
      }
      if(sessionMatch&&request.method==='POST'){
        if(request.headers.origin!==allowedOrigin)throw new HttpError(403,'ORIGIN_FORBIDDEN');
        if(!sessions)throw new HttpError(503,'AUTHENTICATION_UNAVAILABLE');
        const meetingId=uuid.parse(sessionMatch[1]); const parsed=sessionRequestSchema.parse(await body(request));
        if(parsed.identityProof&&!sessions.identityEnabled)throw new HttpError(503,'IDENTITY_UNAVAILABLE');
        let redeemed;
        if('enrollmentToken' in parsed){redeemed=await sessions.redeem(meetingId,parsed.enrollmentToken,parsed.identityProof);if(!redeemed)throw new HttpError(401,'ENROLLMENT_INVALID');}
        else redeemed=await sessions.signIn(meetingId,parsed.identityProof);
        await joining?.withdraw(meetingId,readSessionToken(request));
        response.setHeader('set-cookie',sessionCookie(meetingId,redeemed.token,secureCookies));send(response,201,{meetingId,actorId:redeemed.principal.actorId,role:redeemed.principal.role,expiresAt:redeemed.expiresAt});return;
      }
      if(sessionMatch&&request.method==='DELETE'){
        if(request.headers.origin!==allowedOrigin)throw new HttpError(403,'ORIGIN_FORBIDDEN');if(!sessions)throw new HttpError(503,'AUTHENTICATION_UNAVAILABLE');
        const meetingId=uuid.parse(sessionMatch[1]);await sessions.revoke(request);response.setHeader('set-cookie',clearSessionCookie(meetingId,secureCookies));send(response,204,undefined);return;
      }
      if (await handleJoining(request, response, url.pathname)) return;
      const commandMatch = url.pathname.match(/^\/api\/meetings\/([^/]+)\/commands$/);
      const snapshotMatch = url.pathname.match(/^\/api\/meetings\/([^/]+)\/snapshot$/);
      const minutesMatch = url.pathname.match(/^\/api\/meetings\/([^/]+)\/minutes$/);
      const meetingId = uuid.parse(commandMatch?.[1] ?? snapshotMatch?.[1] ?? minutesMatch?.[1]);
      const principal = await principals.authenticate(request, meetingId); if (!principal) throw new HttpError(401, 'AUTHENTICATION_REQUIRED');
      if (request.method === 'POST' && commandMatch) {
        if(request.headers.origin!==allowedOrigin)throw new HttpError(403,'ORIGIN_FORBIDDEN');
        const raw = await body(request) as Record<string, unknown>;
        if ('actorId' in raw || 'role' in raw) throw new HttpError(400, 'ENVELOPE_AUTHORITY_FORBIDDEN');
        const parsed = commandRequestSchema.parse(raw);
        let command; try { command = validateMeetingCommand(parsed.command) } catch { throw new HttpError(400, 'COMMAND_INVALID') }
        const decision = await application.submitCommand(principal, { meetingId, commandId: parsed.commandId, expectedVersion: parsed.expectedVersion, command });
        send(response, 200, decision); return;
      }
      if (request.method === 'GET' && snapshotMatch) { send(response, 200, await application.snapshot(meetingId, principal.actorId)); return; }
      if (request.method === 'GET' && minutesMatch) {
        if (!isOfficer(principal)) throw new HttpError(403, 'ROLE_FORBIDDEN');
        send(response, 200, await application.minutes(meetingId)); return;
      }
      throw new HttpError(404, 'NOT_FOUND');
    } catch (error) {
      if (error instanceof MeetingServiceError && error.code === 'SESSION_ENDED') return send(response, 401, { error: 'AUTHENTICATION_REQUIRED' });
      if (error instanceof MeetingServiceError) return send(response, error.code === 'MEETING_NOT_FOUND' ? 404 : 409, { error: error.code });
      if (error instanceof HttpError) return send(response, error.status, { error: error.code });
      if (error instanceof JoiningError) return send(response, error.code === 'JOINING_FULL' ? 429 : 409, { error: error.code });
      if (error instanceof IdentityInvalidError) return send(response, 401, { error: 'IDENTITY_INVALID' });
      if (error instanceof z.ZodError) return send(response, 400, { error: 'REQUEST_INVALID' });
      logFailure('request_failed', error, { method: request.method ?? '' });
      send(response, 500, { error: 'INTERNAL_ERROR' });
    }
  };
}
