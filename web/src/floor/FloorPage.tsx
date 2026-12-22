import type { ConnectionStatus } from '../meeting-client';
import { Button, FormAction, Notice } from '../ui';
import { Agenda } from './Agenda';
import { Ballot } from './Ballot';
import { FloorProvider, type FloorInput } from './context';
import { Decisions } from './Decisions';
import { Joining, useJoinRequests, type Desk } from './Joining';
import { phaseLabels, roleLabels } from './labels';
import { MemberActions } from './MemberActions';
import { People } from './People';
import { Question } from './Question';
import { RunMeeting } from './RunMeeting';
import { Speakers } from './Speakers';

export function FloorPage({ desk, connection, message, onDismiss, onLeave, ...floor }: FloorInput & {
  desk: Desk; connection: ConnectionStatus; message?: string; onDismiss: () => void; onLeave: () => Promise<boolean>;
}) {
  const { title, organizationName } = floor.info;
  const officer = floor.me.role === 'chair' || floor.me.role === 'secretary';
  const atDoor = officer && floor.state.phase !== 'adjourned';
  const { requests, reload } = useJoinRequests(atDoor ? desk.load : undefined);
  const waiting = requests?.waiting.length ?? 0;
  return <FloorProvider {...floor}><div className="mx-auto max-w-6xl px-4 pb-28 sm:px-6">
    <header className="flex flex-wrap items-center justify-between gap-3 border-b border-line py-4">
      <div className="min-w-0 flex-1"><h1 className="font-heading text-2xl font-bold [overflow-wrap:anywhere]">{title ?? organizationName ?? 'Meeting'}</h1>{title && organizationName && <p className="font-bold">{organizationName}</p>}<p>{phaseLabels[floor.state.phase]}. You are here as: {roleLabels[floor.me.role].toLowerCase()}.</p></div>
      <FormAction label="Leave" submitLabel="Leave the meeting" note="You will no longer count toward quorum. To come back, you need to be let in again." disabled={false} fields={[]} onSubmit={onLeave}/>
    </header>
    {connection !== 'live' && <div className="mt-4" role="status"><Notice>Reconnecting. What you see may be out of date, and you cannot act until the connection is back.</Notice></div>}
    <div role="status">{waiting > 0 && <p className="mt-4 rounded bg-warn-tint px-3 py-2 text-warn-text"><a href="#joining" className="font-bold underline">{waiting === 1 ? '1 person is' : `${waiting} people are`} waiting to join</a></p>}</div>
    <main className="mt-4 grid items-start gap-4 lg:grid-cols-[minmax(0,2fr)_minmax(0,1fr)]">
      <div className="space-y-4"><Question/><Ballot/><RunMeeting/><MemberActions/></div>
      <div className="space-y-4"><Speakers/><Agenda/>{requests && <Joining desk={desk} requests={requests} reload={reload}/>}<People/><Decisions/>{officer && <p><a href={`${desk.link}/minutes`} target="_blank" className="font-bold underline">Draft minutes (opens in a new tab)</a></p>}</div>
    </main>
    <div aria-live="assertive" className="fixed inset-x-0 bottom-0 mx-auto max-w-6xl p-4">
      {message && <div className="flex items-center justify-between gap-3 rounded border-2 border-danger-text bg-danger-tint p-3 text-danger-text"><p>{message}</p><Button onClick={onDismiss}>OK</Button></div>}
    </div>
  </div></FloorProvider>;
}
