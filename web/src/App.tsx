import { MeetingPage, meetingIdFromPath, type MeetingIdentity } from './MeetingPage';
import { MinutesPage } from './MinutesPage';
import { AppHeader } from './suite';

const steps = [
  ['Join', 'Members open the meeting link on their own phone or laptop. The secretary checks them in, and quorum is counted as they arrive.'],
  ['Discuss', 'Members make motions, second them, propose amendments and ask to speak. The chair calls on speakers and keeps time.'],
  ['Decide', 'The chair opens a vote and members cast ballots. The result follows the rules the meeting was set up with.'],
] as const;

function LandingPage() {
  return <main className="mx-auto max-w-4xl space-y-10 px-4 py-10 sm:px-6">
    <header className="space-y-4">
      <h1 className="font-heading text-4xl font-bold sm:text-5xl">Meetings</h1>
      <p className="max-w-2xl text-xl">Run a meeting by the rules, with motions, debate and votes on everyone&apos;s own screen. The chair stays in charge.</p>
      <p className="max-w-2xl rounded border-l-4 border-brand bg-surface-raised px-4 py-3 text-lg"><strong>Going to a meeting?</strong> Open the link its organizers sent you.</p>
    </header>
    <ol className="grid gap-4 sm:grid-cols-3">{steps.map(([title, text], index) => <li key={title} className="rounded-lg border border-line p-4"><h2 className="font-heading text-xl font-bold">{index + 1}. {title}</h2><p className="mt-2">{text}</p></li>)}</ol>
    <section aria-labelledby="limits" className="space-y-2">
      <h2 id="limits" className="font-heading text-2xl font-bold">Before you rely on it</h2>
      <p>This is an early test version. It simulates a meeting: its votes are not binding and not secret. Attendance, discussion and ballots stay with the meeting and are not published.</p>
    </section>
  </main>;
}

function Page({ pathname, identity, linkToken }: { pathname: string; identity?: MeetingIdentity; linkToken?: string }) {
  if (!pathname.startsWith('/meetings/')) return <LandingPage/>;
  const minutesOf = pathname.endsWith('/minutes') ? meetingIdFromPath(pathname.slice(0, -'/minutes'.length)) : null;
  if (minutesOf) return <MinutesPage meetingId={minutesOf}/>;
  const meetingId = meetingIdFromPath(pathname);
  return meetingId ? <MeetingPage meetingId={meetingId} identity={identity} linkToken={linkToken}/>
    : <main className="mx-auto max-w-lg space-y-3 px-4 py-8"><h1 className="font-heading text-3xl font-bold">This meeting link is not complete</h1><p>Ask the person who sent it for the whole link.</p></main>;
}

export default function App({ pathname = globalThis.location?.pathname ?? '/', identity, linkToken }: { pathname?: string; identity?: MeetingIdentity; linkToken?: string }) {
  return <><AppHeader/><Page pathname={pathname} identity={identity} linkToken={linkToken}/></>;
}
