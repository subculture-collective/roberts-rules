import { useCallback, useEffect, useMemo, useState, type FormEvent } from 'react';
import type { Decision, MeetingCommand } from '@subculture/roberts-rules-meeting-domain';
import type { CompletedReturn } from './identity-handoff';
import { FloorPage } from './floor/FloorPage';
import { MeetingActionClient, MeetingActionError, type IdentityConfig, type SessionInfo } from './meeting-actions';
import { MeetingProjectionClient, type Projection } from './meeting-client';
import { Button, controlLook, Field, Notice } from './ui';

const meetingPath = /^\/meetings\/([0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/?$/i;

export function meetingIdFromPath(pathname: string): string | null { return pathname.match(meetingPath)?.[1] ?? null; }

type ActionPort = Pick<MeetingActionClient, 'current' | 'redeem' | 'signIn' | 'identityConfig' | 'revoke' | 'submit'>;
type ProjectionPort = Pick<MeetingProjectionClient, 'start' | 'stop' | 'subscribe'>;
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
  return { action: new MeetingActionClient('', meetingId), projection: new MeetingProjectionClient('', meetingId) };
}

const sessionOver = 'Your access to this meeting ended. Sign in again to come back.';
function commandFailure(error: unknown): string {
  return error instanceof MeetingActionError ? `The server refused this (${error.code}).` : 'This did not reach the server. Check your connection and try again.';
}
function rejection(decision: Extract<Decision, { accepted: false }>): string {
  return decision.code === 'STALE_VERSION' ? 'The meeting moved on before this arrived. Check what is being decided now, then try again.' : `Not accepted: ${decision.explanation}.`;
}

/** `linkToken` came with a personal link. It is used when the person presses the button, not on opening, so a link preview cannot spend it. */
export function MeetingPage({ meetingId, clients: provided, identity, linkToken }: { meetingId: string; clients?: MeetingPageClients; identity?: MeetingIdentity; linkToken?: string }) {
  const clients = useMemo(() => provided ?? createClients(meetingId), [meetingId, provided]);
  const [session, setSession] = useState<SessionInfo>();
  const [unusedLink, setUnusedLink] = useState(linkToken);
  const [checking, setChecking] = useState(!linkToken);
  const [message, setMessage] = useState<string>();
  const signedOut = useCallback((reason: string) => { setSession(undefined); setMessage(reason); }, []);

  useEffect(() => {
    if (linkToken) return;
    let current = true;
    const returned = identity?.returned ?? { kind: 'none' };
    const restore = async (): Promise<SessionInfo> => {
      if (returned.kind === 'proof') {
        try { return await settleReturn(returned, clients.action); }
        catch (error) { if (current) setMessage(identityFailure(error, Boolean(returned.enrollmentToken))); }
      } else if (returned.kind === 'failed' && current) setMessage('DSA sign-in did not complete. Try again, or use your enrollment token.');
      return clients.action.current();
    };
    restore().then((value) => { if (current) { setSession(value); setMessage(undefined); } }, (error: unknown) => {
      if (current && !(error instanceof MeetingActionError && error.code === 'AUTHENTICATION_REQUIRED')) setMessage('The meeting could not be reached. Reload the page to try again.');
    }).finally(() => { if (current) setChecking(false); });
    return () => { current = false; };
  }, [clients, identity, linkToken]);

  if (checking) return <Status title="Opening the meeting"/>;
  return session
    ? <LiveMeeting clients={clients} session={session} onSignedOut={signedOut}/>
    : <SignIn meetingId={meetingId} action={clients.action} identity={identity} linkToken={unusedLink} message={message} onMessage={setMessage} onSignedIn={(value) => { setMessage(undefined); setUnusedLink(undefined); setSession(value); }}/>;
}

function LiveMeeting({ clients, session, onSignedOut }: { clients: MeetingPageClients; session: SessionInfo; onSignedOut: (reason: string) => void }) {
  const [projection, setProjection] = useState<Projection>({ status: 'connecting', clockOffset: 0 });
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string>();

  useEffect(() => {
    const unsubscribe = clients.projection.subscribe((value) => { if (value.status === 'ended') onSignedOut(sessionOver); else setProjection(value); });
    void clients.projection.start();
    return () => { unsubscribe(); clients.projection.stop(); };
  }, [clients, onSignedOut]);

  const { state, profile, info, status, clockOffset } = projection;
  if (!state || !profile || !info) return <Status title="Connecting to the meeting"/>;

  async function send(command: MeetingCommand): Promise<boolean> {
    setMessage(undefined);
    setPending(true);
    try {
      const decision = await clients.action.submit(command, state!.version);
      if (!decision.accepted) setMessage(rejection(decision));
      return decision.accepted;
    } catch (error) {
      if (error instanceof MeetingActionError && error.code === 'AUTHENTICATION_REQUIRED') onSignedOut(sessionOver);
      else setMessage(commandFailure(error));
      return false;
    } finally { setPending(false); }
  }
  async function leave(): Promise<boolean> {
    try {
      // Leaving matters more than the attendance record, so a refused check-out does not stop it.
      if (state!.attendance[session.actorId]?.checkedIn) await clients.action.submit({ type: 'CheckOutParticipant', participantId: session.actorId }, state!.version);
      await clients.action.revoke();
      onSignedOut('You left the meeting.');
      return true;
    } catch (error) { setMessage(commandFailure(error)); return false; }
  }
  return <FloorPage state={state} profile={profile} info={info} me={session} clockOffset={clockOffset} disabled={pending || status !== 'live'} send={send}
    connection={status} message={message} onDismiss={() => setMessage(undefined)} onLeave={leave}/>;
}

function SignIn({ meetingId, action, identity, linkToken, message, onMessage, onSignedIn }: {
  meetingId: string; action: ActionPort; identity?: MeetingIdentity; linkToken?: string; message?: string; onMessage: (message?: string) => void; onSignedIn: (session: SessionInfo) => void;
}) {
  const [config, setConfig] = useState<IdentityConfig>({ enabled: false });
  const [pending, setPending] = useState(false);
  const [fromLink, setFromLink] = useState(Boolean(linkToken));
  const [token, setToken] = useState(linkToken ?? '');
  const [linkHandle, setLinkHandle] = useState('');
  const [handle, setHandle] = useState('');
  useEffect(() => {
    let current = true;
    void action.identityConfig().then((value) => { if (current) setConfig(value); });
    return () => { current = false; };
  }, [action]);
  const canUseIdentity = identity !== undefined && config.enabled;

  async function startIdentity(value: string, enrollmentToken?: string) {
    if (!identity || !config.enabled) return;
    try { await identity.start({ handle: value, meetingId, foundationBaseUrl: config.foundationBaseUrl, ...(enrollmentToken ? { enrollmentToken } : {}) }); }
    catch { onMessage('Could not start DSA sign-in. Check the handle and try again.'); }
  }
  async function enter(event: FormEvent) {
    event.preventDefault();
    const value = token.trim();
    const link = linkHandle.trim();
    setToken('');
    setFromLink(false);
    onMessage(undefined);
    if (canUseIdentity && link) return startIdentity(link, value);
    setPending(true);
    try { onSignedIn(await action.redeem(value)); }
    catch (error) {
      if (!(error instanceof MeetingActionError && error.code === 'ENROLLMENT_INVALID')) onMessage(commandFailure(error));
      else if (!fromLink) onMessage('Enrollment token is invalid or expired.');
      // People open their link again to come back. The token is spent, but this browser may still be signed in.
      else await action.current().then(onSignedIn, () => onMessage('This link was already used, or it expired. Ask for a new one.'));
    } finally { setPending(false); }
  }
  const text = { type: 'text', autoComplete: 'username', autoCapitalize: 'none', spellCheck: false, className: controlLook } as const;
  return <main className="mx-auto max-w-lg space-y-6 px-4 py-8">
    <h1 className="font-heading text-3xl font-bold">Enter the meeting</h1>
    {message && <div role="status"><Notice>{message}</Notice></div>}
    <form className="space-y-4" onSubmit={(event) => void enter(event)}>
      {fromLink ? <p>This link is yours alone, and it works once. Press the button to enter on this device.</p> : <Field label="Enrollment token" hint="The person running the meeting gives you this. It works once.">{(id) => <input id={id} type="password" autoComplete="off" value={token} onChange={(event) => setToken(event.target.value)} className={controlLook}/>}</Field>}
      {canUseIdentity && <Field label="DSA handle to link (optional)" hint="Link your handle to this seat so you can sign in again without a new token.">{(id) => <input id={id} {...text} value={linkHandle} onChange={(event) => setLinkHandle(event.target.value)}/>}</Field>}
      <Button type="submit" look="main" disabled={pending || !token.trim()}>{canUseIdentity && linkHandle.trim() ? 'Enter and link handle' : 'Enter meeting'}</Button>
    </form>
    {canUseIdentity && <form className="space-y-4 border-t border-line pt-6" onSubmit={(event) => { event.preventDefault(); onMessage(undefined); void startIdentity(handle.trim()); }}>
      <h2 className="font-heading text-xl font-bold">Already linked your handle?</h2>
      <Field label="DSA handle">{(id) => <input id={id} {...text} value={handle} onChange={(event) => setHandle(event.target.value)}/>}</Field>
      <Button type="submit" disabled={!handle.trim()}>Sign in with DSA handle</Button>
    </form>}
  </main>;
}

function Status({ title }: { title: string }) {
  return <main className="mx-auto max-w-lg px-4 py-8"><h1 className="font-heading text-2xl font-bold" role="status">{title}</h1></main>;
}
