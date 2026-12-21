import { useEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react';
import type { ActionState, IdentityConfig, OrganizationInfo, IdentityProof, MeetingActionClient, SessionInfo } from './meeting-actions';
import type { CompletedReturn } from './identity-handoff';
import { MeetingActionClient as ActionClient, MeetingActionError } from './meeting-actions';
import type { MeetingCommand } from '@subculture/roberts-rules-meeting-domain';
import type { MeetingProjectionClient, Projection } from './meeting-client';
import { MeetingProjectionClient as ProjectionClient } from './meeting-client';
import { LiveFloor } from './LiveFloor';

const meetingPath = /^\/meetings\/([0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/?$/i;

export function meetingIdFromPath(pathname: string): string | null { return pathname.match(meetingPath)?.[1] ?? null; }

interface ActionPort {
  current(): Promise<SessionInfo>;
  redeem(token: string, identityProof?: IdentityProof): Promise<SessionInfo>;
  signIn(identityProof: IdentityProof): Promise<SessionInfo>;
  identityConfig(): Promise<IdentityConfig>;
  organization(): Promise<OrganizationInfo>;
  revoke(): Promise<void>;
  submit(command: MeetingCommand, expectedVersion: number): Promise<unknown>;
  subscribe(listener: (state: ActionState) => void): () => void;
}
interface ProjectionPort {
  start(): Promise<void>; stop(): void; refreshSnapshot(): Promise<void>;
  subscribe(listener: (projection: Projection) => void): () => void;
}
export interface MeetingPageClients { action: ActionPort; projection: ProjectionPort }
/** The Foundation return settled by main before render, and a way to start a new handoff. */
export interface MeetingIdentity {
  returned: CompletedReturn;
  start(options: { handle: string; meetingId: string; foundationBaseUrl: string; enrollmentToken?: string }): Promise<void>;
}
// A returned code is single use: settle each return once, even when React runs effects twice.
const settledReturns = new WeakMap<object, Promise<SessionInfo>>();
function settleReturn(returned: Extract<CompletedReturn, { kind: 'proof' }>, action: ActionPort): Promise<SessionInfo> {
  let settled = settledReturns.get(returned);
  if (!settled) { settled = returned.enrollmentToken ? action.redeem(returned.enrollmentToken, returned.proof) : action.signIn(returned.proof); settledReturns.set(returned, settled); }
  return settled;
}
function identityFailure(error: unknown, linking: boolean): string {
  const code = error instanceof MeetingActionError ? error.code : 'REQUEST_FAILED';
  if (code === 'ENROLLMENT_INVALID') return 'Enrollment token is invalid or expired.';
  if (code === 'IDENTITY_INVALID') return linking ? 'Your DSA sign-in could not be confirmed, so the token was not used. Try again.' : 'That DSA handle cannot enter this meeting. Enter your enrollment token to link it to your seat.';
  return `DSA sign-in failed (${code}).`;
}

function createClients(meetingId: string): MeetingPageClients {
  const projection: MeetingProjectionClient = new ProjectionClient('', meetingId);
  const action: MeetingActionClient = new ActionClient('', meetingId, () => projection.refreshSnapshot());
  return { action, projection };
}

export function MeetingPage({ meetingId, clients: provided, identity }: { meetingId: string; clients?: MeetingPageClients; identity?: MeetingIdentity }) {
  const clients = useMemo(() => provided ?? createClients(meetingId), [meetingId, provided]);
  const [session, setSession] = useState<SessionInfo>();
  const [checking, setChecking] = useState(true);
  const [projection, setProjection] = useState<Projection>({ status: 'connecting' });
  const [action, setAction] = useState<ActionState>({ status: 'idle' });
  const [message, setMessage] = useState<string>();
  const [organizationName, setOrganizationName] = useState<string | null>(null);
  const [identityConfig, setIdentityConfig] = useState<IdentityConfig>({ enabled: false });
  const mounted = useRef(true);

  useEffect(() => {
    mounted.current = true;
    const unsubscribe = clients.action.subscribe(setAction);
    void clients.action.identityConfig().then((value) => { if (mounted.current) setIdentityConfig(value); });
    const returned = identity?.returned ?? { kind: 'none' };
    const restore = async (): Promise<SessionInfo> => {
      if (returned.kind === 'proof') {
        try { return await settleReturn(returned, clients.action); }
        catch (error) { if (mounted.current) setMessage(identityFailure(error, Boolean(returned.enrollmentToken))); }
      } else if (returned.kind === 'failed' && mounted.current) setMessage('DSA sign-in did not complete. Try again, or use your enrollment token.');
      return clients.action.current();
    };
    void restore().then((value) => { if (mounted.current) setSession(value); }).catch((error: unknown) => {
      if (mounted.current && (!(error instanceof MeetingActionError) || error.code !== 'AUTHENTICATION_REQUIRED')) setMessage('Meeting session is unavailable.');
    }).finally(() => { if (mounted.current) setChecking(false); });
    return () => { mounted.current = false; unsubscribe(); clients.projection.stop(); };
  }, [clients, identity]);

  useEffect(() => {
    if (!session) return;
    const unsubscribe = clients.projection.subscribe(setProjection);
    void clients.projection.start();
    let current = true;
    // The name is a courtesy; its absence never blocks the meeting.
    void clients.action.organization().then((value) => { if (current) setOrganizationName(value.name); }).catch(() => undefined);
    return () => { current = false; unsubscribe(); clients.projection.stop(); };
  }, [clients, session]);

  async function startIdentity(handle: string, enrollmentToken?: string) {
    setMessage(undefined);
    if (!identity || !identityConfig.enabled) return;
    try { await identity.start({ handle, meetingId, foundationBaseUrl: identityConfig.foundationBaseUrl, ...(enrollmentToken ? { enrollmentToken } : {}) }); }
    catch { setMessage('Could not start DSA sign-in. Check the handle and try again.'); }
  }
  async function redeem(token: string, linkHandle?: string) {
    if (linkHandle) return startIdentity(linkHandle, token);
    setMessage(undefined);
    try { setSession(await clients.action.redeem(token)); }
    catch (error) { const code=error instanceof MeetingActionError?error.code:'REQUEST_FAILED';setMessage(code==='ENROLLMENT_INVALID'?'Enrollment token is invalid or expired.':`Meeting access request failed (${code}).`); }
  }
  async function logout() {
    clients.projection.stop();
    try { await clients.action.revoke(); } finally { setSession(undefined); setProjection({status:'closed'}); setMessage('Logged out.'); }
  }
  async function submit(command: MeetingCommand) {
    if (!projection.state) return;
    setMessage(undefined);
    try {
      const decision = await clients.action.submit(command, projection.state.version) as {accepted?:boolean;code?:string};
      if (decision.accepted === false) setMessage(decision.code ?? 'Command rejected.');
    } catch { setMessage('Command could not be submitted.'); }
  }

  if (checking) return <Status title="Checking meeting session…" detail="Confirming this browser's meeting-scoped access."/>;
  if (!session) return <EnrollmentForm pending={action.status==='pending'} message={message} onRedeem={redeem} onIdentitySignIn={identity&&identityConfig.enabled?(handle)=>startIdentity(handle):undefined}/>;
  if (!projection.state) return <Status title={projection.status==='error'?'Meeting unavailable':'Connecting to meeting…'} detail={projection.error ?? 'Loading the authoritative journal.'} action={<button type="button" onClick={()=>void logout()} className="underline">Log out</button>}/>;
  return <div className="bg-[#ece8dc]"><div className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-5 pt-4 sm:px-8"><p className="font-mono text-xs font-bold uppercase tracking-[0.18em] text-[#a2402d]">{organizationName}</p><button type="button" onClick={()=>void logout()} className="border border-[#1d201c] px-3 py-2 font-mono text-xs font-bold uppercase">Log out</button></div><LiveFloor state={projection.state} role={session.role} connection={projection.status} actions={{pending:action.status==='pending',message:message??action.error,submit:(command)=>void submit(command)}}/></div>;
}

function EnrollmentForm({pending,message,onRedeem,onIdentitySignIn}:{pending:boolean;message?:string;onRedeem:(token:string,linkHandle?:string)=>Promise<void>;onIdentitySignIn?:(handle:string)=>Promise<void>}) {
  const [token,setToken]=useState('');const [linkHandle,setLinkHandle]=useState('');const [handle,setHandle]=useState('');
  async function submit(event:FormEvent){event.preventDefault();const value=token.trim();const link=linkHandle.trim();setToken('');if(value)await onRedeem(value,onIdentitySignIn&&link?link:undefined);}
  async function signIn(event:FormEvent){event.preventDefault();const value=handle.trim();if(value&&onIdentitySignIn)await onIdentitySignIn(value);}
  const label='block font-mono text-xs font-bold uppercase';const input='w-full border-2 border-[#1d201c] bg-white p-3 font-mono';const button='bg-[#1d201c] px-5 py-3 font-mono text-xs font-bold uppercase text-[#ece8dc] disabled:opacity-40';
  return <main className="min-h-screen bg-[#ece8dc] p-5 text-[#1d201c] sm:p-8"><section className="mx-auto max-w-xl border-2 border-[#1d201c] p-6"><p className="font-mono text-xs font-bold uppercase tracking-[0.18em] text-[#a2402d]">Private meeting</p><h1 className="mt-2 font-serif text-4xl font-bold">Enter the live floor.</h1><p className="mt-3 text-[#55574f]">Paste the single-use enrollment token provided by the meeting operator.</p><form className="mt-6 space-y-4" onSubmit={(event)=>void submit(event)}><label className={label} htmlFor="enrollment-token">Enrollment token</label><input id="enrollment-token" type="password" autoComplete="off" value={token} onChange={(event)=>setToken(event.target.value)} className={input}/>{onIdentitySignIn&&<><label className={label} htmlFor="link-handle">DSA handle to link (optional)</label><p className="text-sm text-[#55574f]">Link your DSA handle to this seat so you can sign in again without a new token.</p><input id="link-handle" type="text" autoComplete="username" autoCapitalize="none" spellCheck={false} value={linkHandle} onChange={(event)=>setLinkHandle(event.target.value)} className={input}/></>}<button type="submit" disabled={pending||!token.trim()} className={button}>{pending?'Entering…':onIdentitySignIn&&linkHandle.trim()?'Enter and link handle':'Enter meeting'}</button></form>{onIdentitySignIn&&<form className="mt-8 space-y-4 border-t-2 border-[#1d201c] pt-6" onSubmit={(event)=>void signIn(event)}><h2 className="font-serif text-2xl font-bold">Already linked?</h2><label className={label} htmlFor="dsa-handle">DSA handle</label><input id="dsa-handle" type="text" autoComplete="username" autoCapitalize="none" spellCheck={false} value={handle} onChange={(event)=>setHandle(event.target.value)} className={input}/><button type="submit" disabled={pending||!handle.trim()} className={button}>Sign in with DSA handle</button></form>}{message&&<p aria-live="polite" className="mt-4 font-mono text-sm text-[#a2402d]">{message}</p>}</section></main>;
}

function Status({title,detail,action}:{title:string;detail:string;action?:ReactNode}) { return <main className="min-h-screen bg-[#ece8dc] p-8 text-[#1d201c]"><section className="mx-auto max-w-xl border-2 border-[#1d201c] p-6"><h1 className="font-serif text-3xl font-bold">{title}</h1><p className="mt-3 text-[#55574f]">{detail}</p>{action&&<div className="mt-5">{action}</div>}</section></main>; }
