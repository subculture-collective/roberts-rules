import { useCallback, useEffect, useMemo, useState } from 'react';
import type { Decision, MeetingCommand } from '@subculture/roberts-rules-meeting-domain';
import { Entrance } from './Entrance';
import type { CompletedReturn } from './identity-handoff';
import { FloorPage } from './floor/FloorPage';
import type { Desk } from './floor/Joining';
import { MeetingActionClient, MeetingActionError, type SessionInfo } from './meeting-actions';
import { MeetingProjectionClient, type Projection } from './meeting-client';

const meetingPath = /^\/meetings\/([0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})\/?$/i;

export function meetingIdFromPath(pathname: string): string | null { return pathname.match(meetingPath)?.[1] ?? null; }

type ActionPort = Pick<MeetingActionClient, 'current' | 'redeem' | 'signIn' | 'identityConfig' | 'revoke' | 'submit' | 'join' | 'askToJoin' | 'joinRequests' | 'setDoors' | 'admit' | 'refuse' | 'refuseAll' | 'addPerson' | 'removePerson'>;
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
  if (code === 'IDENTITY_INVALID') return linking ? 'Your DSA sign-in could not be confirmed, so the token was not used. Try again.' : 'That DSA handle cannot enter this meeting. Enter with your token to link it to your seat.';
  return `DSA sign-in failed (${code}).`;
}

function createClients(meetingId: string): MeetingPageClients {
  return { action: new MeetingActionClient('', meetingId), projection: new MeetingProjectionClient('', meetingId) };
}

const sessionOver = 'Your access to this meeting ended. Ask to join again to come back.';
const refusals: Record<string, string> = {
  NAME_TAKEN: 'Someone in this meeting already has that name. Open “Other choices” and add an initial, or let them back in if it is the same person.',
  REQUEST_GONE: 'This request was already answered, or the person asked again.',
};
function commandFailure(error: unknown): string {
  if (error instanceof MeetingActionError && refusals[error.code]) return refusals[error.code]!;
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
  const signedIn = useCallback((value: SessionInfo) => { setMessage(undefined); setUnusedLink(undefined); setSession(value); }, []);
  const forgetLink = useCallback(() => setUnusedLink(undefined), []);
  const signedOut = useCallback((reason: string) => { setSession(undefined); setMessage(reason); }, []);

  useEffect(() => {
    if (linkToken) return;
    let current = true;
    const returned = identity?.returned ?? { kind: 'none' };
    const restore = async (): Promise<SessionInfo> => {
      if (returned.kind === 'proof') {
        try { return await settleReturn(returned, clients.action); }
        catch (error) { if (current) setMessage(identityFailure(error, Boolean(returned.enrollmentToken))); }
      } else if (returned.kind === 'failed' && current) setMessage('DSA sign-in did not complete. Try again, or ask to join.');
      return clients.action.current();
    };
    restore().then((value) => { if (current) { setSession(value); setMessage(undefined); } }, (error: unknown) => {
      if (current && !(error instanceof MeetingActionError && error.code === 'AUTHENTICATION_REQUIRED')) setMessage('The meeting could not be reached. Reload the page to try again.');
    }).finally(() => { if (current) setChecking(false); });
    return () => { current = false; };
  }, [clients, identity, linkToken]);

  if (checking) return <Status title="Opening the meeting"/>;
  return session
    ? <LiveMeeting meetingId={meetingId} clients={clients} session={session} onSignedOut={signedOut}/>
    : <Entrance meetingId={meetingId} action={clients.action} identity={identity} linkToken={unusedLink} onLinkSpent={forgetLink} message={message} onMessage={setMessage} onSignedIn={signedIn}/>;
}

function LiveMeeting({ meetingId, clients, session, onSignedOut }: { meetingId: string; clients: MeetingPageClients; session: SessionInfo; onSignedOut: (reason: string) => void }) {
  const [projection, setProjection] = useState<Projection>({ status: 'connecting', clockOffset: 0 });
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState<string>();

  useEffect(() => {
    const unsubscribe = clients.projection.subscribe((value) => { if (value.status === 'ended') onSignedOut(sessionOver); else setProjection(value); });
    void clients.projection.start();
    return () => { unsubscribe(); clients.projection.stop(); };
  }, [clients, onSignedOut]);

  const load = useCallback(() => clients.action.joinRequests(), [clients]);

  const { state, profile, info, status, clockOffset } = projection;
  if (!state || !profile || !info) return <Status title="Connecting to the meeting"/>;

  /** Runs one action, and says on the page why if it did not work. */
  async function attempt(action: () => Promise<Decision | void>): Promise<boolean> {
    setMessage(undefined);
    setPending(true);
    try {
      const decision = await action();
      if (decision && !decision.accepted) { setMessage(rejection(decision)); return false; }
      return true;
    } catch (error) {
      if (error instanceof MeetingActionError && error.code === 'AUTHENTICATION_REQUIRED') onSignedOut(sessionOver);
      else setMessage(commandFailure(error));
      return false;
    } finally { setPending(false); }
  }
  const send = (command: MeetingCommand) => attempt(() => clients.action.submit(command, state.version));
  const desk: Desk = {
    link: new URL(`/meetings/${meetingId}`, window.location.href).href, load,
    setOpen: (open) => attempt(() => clients.action.setDoors(open)),
    admit: (id, admission) => attempt(() => clients.action.admit(id, admission)),
    refuse: (id) => attempt(() => clients.action.refuse(id)),
    refuseAll: () => attempt(() => clients.action.refuseAll()),
    add: (person) => attempt(() => clients.action.addPerson(person)),
    remove: (participantId) => attempt(() => clients.action.removePerson(participantId)),
  };
  async function leave(): Promise<boolean> {
    try {
      // Leaving matters more than the attendance record, so a refused check-out does not stop it.
      if (state!.attendance[session.actorId]?.checkedIn) await clients.action.submit({ type: 'CheckOutParticipant', participantId: session.actorId }, state!.version);
      await clients.action.revoke();
      onSignedOut('You left the meeting.');
      return true;
    } catch (error) { setMessage(commandFailure(error)); return false; }
  }
  return <FloorPage state={state} profile={profile} info={info} me={session} clockOffset={clockOffset} disabled={pending || status !== 'live'} send={send} desk={desk}
    connection={status} message={message} onDismiss={() => setMessage(undefined)} onLeave={leave}/>;
}

function Status({ title }: { title: string }) {
  return <main className="mx-auto max-w-lg px-4 py-8"><h1 className="font-heading text-2xl font-bold" role="status">{title}</h1></main>;
}
