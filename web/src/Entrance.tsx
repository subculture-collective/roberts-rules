import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import type { MeetingIdentity } from './MeetingPage';
import { MeetingActionError, type IdentityConfig, type JoinView, type MeetingActionClient, type SessionInfo } from './meeting-actions';
import { Button, controlLook, Field, FormAction, Notice } from './ui';

type EntrancePort = Pick<MeetingActionClient, 'current' | 'redeem' | 'identityConfig' | 'join' | 'askToJoin'>;
interface EntranceProps {
  meetingId: string; action: EntrancePort; identity?: MeetingIdentity;
  /** From a personal link, until `onLinkSpent`. */
  linkToken?: string; onLinkSpent: () => void;
  message?: string; onMessage: (message?: string) => void; onSignedIn: (session: SessionInfo) => void;
}
const codeOf = (error: unknown) => error instanceof MeetingActionError ? error.code : undefined;
const failed = (error: unknown) => codeOf(error) ? `The server refused this (${codeOf(error)}).` : 'This did not reach the server. Check your connection and try again.';

/** The meeting's page for someone who is not in the meeting. `onSignedIn` must stay the same between renders. */
export function Entrance({ meetingId, action, identity, linkToken, onLinkSpent, message, onMessage, onSignedIn }: EntranceProps) {
  const [view, setView] = useState<JoinView>();
  const [missing, setMissing] = useState(false);
  const [asks, setAsks] = useState(0);
  useEffect(() => {
    let current = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = async () => {
      let waiting = false;
      try {
        const next = await action.join();
        // With a personal link, the person enters as whoever the link is for, not as whoever used this browser before.
        if (next.admitted && !linkToken) { const session = await action.current(); if (current) onSignedIn(session); return; }
        if (!current) return;
        setView(next);
        waiting = next.request === 'waiting';
      } catch (error) {
        if (!current) return;
        if (codeOf(error) === 'MEETING_NOT_FOUND') { setMissing(true); return; }
      }
      if (current && !linkToken) timer = setTimeout(() => void look(), waiting ? 3_000 : 10_000);
    };
    void look();
    return () => { current = false; clearTimeout(timer); };
  }, [action, linkToken, asks, onSignedIn]);

  if (missing) return <Page title="There is no meeting at this link"><p>Check that you have the whole link, or ask the person who sent it.</p></Page>;
  return <Page title={view?.title ?? 'Enter the meeting'} organizationName={view?.organizationName}>
    <div role="status">{message && <Notice>{message}</Notice>}</div>
    {linkToken
      ? <TokenForm {...{ meetingId, action, identity, linkToken, onLinkSpent, onMessage, onSignedIn }}/>
      : <>
        {view && <Ask view={view} action={action} onMessage={onMessage} onAsked={() => setAsks((count) => count + 1)}/>}
        <details className="border-t border-line pt-4" open={(identity && identity.returned.kind !== 'none') || undefined}>
          <summary className="cursor-pointer py-2 font-bold">Other ways to get in</summary>
          <div className="mt-3"><TokenForm {...{ meetingId, action, identity, onLinkSpent, onMessage, onSignedIn }}/></div>
        </details>
      </>}
  </Page>;
}

function Page({ title, organizationName, children }: { title: string; organizationName?: string | null; children: ReactNode }) {
  return <main className="mx-auto max-w-lg space-y-6 px-4 py-8">
    <header><h1 className="font-heading text-3xl font-bold [overflow-wrap:anywhere]">{title}</h1>{organizationName && <p className="font-bold">{organizationName}</p>}</header>
    {children}
  </main>;
}

function Ask({ view, action, onMessage, onAsked }: { view: JoinView; action: EntrancePort; onMessage: (message?: string) => void; onAsked: () => void }) {
  const [pending, setPending] = useState(false);
  async function ask(name: string): Promise<boolean> {
    onMessage(undefined);
    setPending(true);
    try { await action.askToJoin(name); return true; }
    catch (error) {
      const reasons: Record<string, string> = {
        JOINING_CLOSED: 'The meeting just stopped letting people in.', JOINING_FULL: 'Too many people are waiting. Try again in a few minutes.', REQUEST_INVALID: 'That name cannot be shown. Write it another way.',
      };
      // Someone let them in just now, and the next look at the door takes them inside.
      if (codeOf(error) !== 'ALREADY_ADMITTED') onMessage(reasons[codeOf(error) ?? ''] ?? failed(error));
      return false;
    } finally { setPending(false); onAsked(); }
  }
  const nameHint = 'Use the name people here know you by. Everyone in the meeting will see it.';
  const open = view.doors === 'open';
  const waiting = view.request === 'waiting' && view.doors !== 'over';
  // One status region that stays on the page, so that screen readers announce each change in it.
  return <div className="space-y-4">
    <div role="status">
      {view.doors === 'over' ? <p className="text-lg">This meeting has ended.</p>
        : waiting ? <div className="space-y-4 rounded-lg border-2 border-ink bg-surface-raised p-4">
          <p className="text-lg">You asked to join as <strong className="[overflow-wrap:anywhere]">{view.name}</strong>.</p>
          <p>The chair or the secretary will let you in. Keep this page open.</p>
        </div>
          : <>{view.request === 'refused' && <Notice tone="danger">You were not let in. If that seems wrong, talk to the people running the meeting.</Notice>}
            {!open && <p className="mt-4 text-lg first:mt-0">The meeting is not letting people in right now. Keep this page open. It changes when they do.</p>}</>}
    </div>
    {open && (waiting
      ? <FormAction label="Change my name" submitLabel="Ask with this name" disabled={pending} fields={[{ kind: 'text', name: 'name', label: 'Your name', hint: nameHint, value: view.name ?? '' }]} onSubmit={({ name }) => ask(name)}/>
      : <form className="space-y-4" onSubmit={(event) => { event.preventDefault(); void ask(String(new FormData(event.currentTarget).get('name') ?? '').trim()); }}>
        <Field label="Your name" hint={nameHint}>{(id) => <input id={id} name="name" type="text" autoComplete="name" required maxLength={100} pattern=".*\S.*" defaultValue={view.name ?? ''} className={controlLook}/>}</Field>
        <Button type="submit" look="main" disabled={pending}>Ask to join</Button>
      </form>)}
  </div>;
}

/** Enters with a token, from a personal link or typed in, and optionally ties a DSA handle to the seat (ADR 0009). */
function TokenForm({ meetingId, action, identity, linkToken, onLinkSpent, onMessage, onSignedIn }: Omit<EntranceProps, 'message'>) {
  const [config, setConfig] = useState<IdentityConfig>({ enabled: false });
  const [pending, setPending] = useState(false);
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
    onMessage(undefined);
    if (canUseIdentity && link) return startIdentity(link, value);
    setPending(true);
    try { onSignedIn(await action.redeem(value)); }
    catch (error) {
      if (codeOf(error) !== 'ENROLLMENT_INVALID') onMessage(failed(error));
      else if (!linkToken) onMessage('Enrollment token is invalid or expired.');
      // People open their link again to come back. The token is spent, but this browser may still be signed in.
      else await action.current().then(onSignedIn, () => { onLinkSpent(); onMessage('This link was already used, or it expired. You can ask to join instead.'); });
    } finally { setPending(false); }
  }
  const text = { type: 'text', autoComplete: 'username', autoCapitalize: 'none', spellCheck: false, className: controlLook } as const;
  return <div className="space-y-6">
    <form className="space-y-4" onSubmit={(event) => void enter(event)}>
      {linkToken ? <p>This link is yours alone, and it works once. Press the button to enter on this device.</p> : <Field label="Enrollment token" hint="The person running the meeting gives you this. It works once.">{(id) => <input id={id} type="password" autoComplete="off" value={token} onChange={(event) => setToken(event.target.value)} className={controlLook}/>}</Field>}
      {canUseIdentity && <Field label="DSA handle to link (optional)" hint="Link your handle to this seat so you can sign in again without a new token.">{(id) => <input id={id} {...text} value={linkHandle} onChange={(event) => setLinkHandle(event.target.value)}/>}</Field>}
      <Button type="submit" look="main" disabled={pending || !token.trim()}>{canUseIdentity && linkHandle.trim() ? 'Enter and link handle' : 'Enter meeting'}</Button>
    </form>
    {canUseIdentity && <form className="space-y-4 border-t border-line pt-6" onSubmit={(event) => { event.preventDefault(); onMessage(undefined); void startIdentity(handle.trim()); }}>
      <h2 className="font-heading text-xl font-bold">Already linked your handle?</h2>
      <Field label="DSA handle">{(id) => <input id={id} {...text} value={handle} onChange={(event) => setHandle(event.target.value)}/>}</Field>
      <Button type="submit" disabled={!handle.trim()}>Sign in with DSA handle</Button>
    </form>}
  </div>;
}
