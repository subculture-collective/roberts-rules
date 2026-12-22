import type { ConnectionStatus } from '../meeting-client';
import { Button, Notice } from '../ui';
import { Agenda } from './Agenda';
import { Ballot } from './Ballot';
import { FloorProvider, type FloorInput } from './context';
import { Decisions } from './Decisions';
import { phaseLabels, roleLabels } from './labels';
import { MemberActions } from './MemberActions';
import { People } from './People';
import { Question } from './Question';
import { RunMeeting } from './RunMeeting';
import { Speakers } from './Speakers';

export function FloorPage({ organizationName, connection, message, onDismiss, onLeave, ...floor }: FloorInput & {
  organizationName: string | null; connection: ConnectionStatus; message?: string; onDismiss: () => void; onLeave: () => void;
}) {
  return <FloorProvider {...floor}><div className="mx-auto max-w-6xl px-4 pb-28 sm:px-6">
    <header className="flex items-center justify-between gap-3 border-b border-line py-4">
      <div><h1 className="font-heading text-2xl font-bold">{organizationName ?? 'Meeting'}</h1><p>{phaseLabels[floor.state.phase]}. You are here as: {roleLabels[floor.me.role].toLowerCase()}.</p></div>
      <Button className="shrink-0" onClick={onLeave}>Leave</Button>
    </header>
    {connection !== 'live' && <div className="mt-4" role="status"><Notice>Reconnecting. What you see may be out of date, and you cannot act until the connection is back.</Notice></div>}
    <main className="mt-4 grid items-start gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
      <div className="space-y-4"><Question/><Ballot/><RunMeeting/><MemberActions/></div>
      <div className="space-y-4"><Speakers/><Agenda/><People/><Decisions/></div>
    </main>
    <div aria-live="assertive" className="fixed inset-x-0 bottom-0 mx-auto max-w-6xl p-4">
      {message && <div className="flex items-center justify-between gap-3 rounded border-2 border-danger-text bg-danger-tint p-3 text-danger-text"><p>{message}</p><Button onClick={onDismiss}>OK</Button></div>}
    </div>
  </div></FloorProvider>;
}
