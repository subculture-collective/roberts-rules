import { useCallback, useEffect, useRef, useState } from 'react';
import { encode } from 'uqr';
import type { Admission, JoinRequests, NamedSeat, NewPerson } from '../meeting-actions';
import { Button, controlLook, Field, FormAction, Panel, type FormField } from '../ui';
import { useFloor } from './context';
import { roleLabels } from './labels';

/** The door of the meeting, for the chair and the secretary. `load` must stay the same between renders. */
export interface Desk {
  link: string;
  load(): Promise<JoinRequests>;
  /** These answer whether it worked, as `send` does. */
  setOpen(open: boolean): Promise<boolean>;
  admit(requestId: string, admission: Admission): Promise<boolean>;
  refuse(requestId: string): Promise<boolean>;
  refuseAll(): Promise<boolean>;
  add(person: NewPerson): Promise<boolean>;
  remove(participantId: string): Promise<boolean>;
}

/** Asks every few seconds who is waiting. Without a loader it does nothing. */
export function useJoinRequests(load: Desk['load'] | undefined) {
  const [requests, setRequests] = useState<JoinRequests>();
  const latest = useRef(0);
  const reload = useCallback(async () => {
    if (!load) return;
    const asked = latest.current += 1;
    // An answer that a newer question overtook would bring back people who were already let in.
    try { const next = await load(); if (asked === latest.current) setRequests(next); } catch { /* the next try may work */ }
  }, [load]);
  useEffect(() => {
    if (!load) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    // The next question waits for this answer, or on a slow connection no answer would ever be the latest.
    const poll = async () => { await reload(); if (!stopped) timer = setTimeout(() => void poll(), 4_000); };
    void poll();
    return () => { stopped = true; clearTimeout(timer); };
  }, [load, reload]);
  return { requests: load && requests, reload };
}

const seats = ['delegate', 'alternate', 'participant', 'observer'] as const;
const offices = ['teller', 'parliamentarian', 'secretary', 'chair'] as const;

const runsMeeting = ({ role }: NamedSeat) => role === 'chair' || role === 'secretary';
function sameName({ role, status }: NamedSeat): string {
  const place = `a place as ${roleLabels[role].toLowerCase()}`;
  return { here: `Someone with this name has ${place}, and is here now.`, left: `Someone with this name had ${place}, and left or was removed.`, expected: `Someone with this name has ${place}, and has not arrived yet.` }[status];
}

export function Joining({ desk, requests, reload }: { desk: Desk; requests: JoinRequests; reload: () => Promise<void> }) {
  const { state, info, me, disabled, name } = useFloor();
  const act = async (done: Promise<boolean>) => { const worked = await done; await reload(); return worked; };
  // Answering a request removes the button that was pressed. Keyboard focus goes to the next person, or to the line that says nobody waits.
  const next = useRef<HTMLParagraphElement>(null);
  const answered = useRef(false);
  const answer = (done: Promise<boolean>) => act(done.then((worked) => { answered.current = worked; return worked; }));
  useEffect(() => {
    if (answered.current && document.activeElement === document.body) next.current?.focus();
    answered.current = false;
  }, [requests]);
  const others = [...new Set([...Object.keys(info.names), ...Object.keys(state.attendance)])].filter((id) => id !== me.actorId);
  const personFields = (asked?: string): FormField<'name' | 'seat' | 'alternateFor'>[] => [
    { kind: 'text', name: 'name', label: 'Name', value: asked },
    { kind: 'choice', name: 'seat', label: 'Takes part as', options: seats.map((value) => ({ value, label: roleLabels[value] })) },
    { kind: 'choice', name: 'alternateFor', label: 'If an alternate, for whom?', options: [{ value: '', label: 'Not an alternate' }, ...Object.values(state.attendance).filter(({ role }) => role === 'delegate').map(({ participantId }) => ({ value: participantId, label: name(participantId) }))] },
  ];
  const person = (values: Record<'name' | 'seat' | 'alternateFor', string>): NewPerson => ({ name: values.name, seat: values.seat as NewPerson['seat'], ...(values.seat === 'alternate' && values.alternateFor ? { alternateFor: values.alternateFor } : {}) });

  return <Panel title="People joining" anchor="joining">
    {requests.waiting.length > 0 && <ul className="divide-y divide-line">{requests.waiting.map(({ id, name: asked, seat }, index) => {
      const mine = seat?.participantId === me.actorId;
      return <li key={id} className="space-y-2 py-3 first:pt-0">
        <p ref={index === 0 ? next : undefined} tabIndex={-1} className="font-bold [overflow-wrap:anywhere]">{asked}</p>
        {seat && <p className="text-sm">{mine ? 'This is your own name. Refuse them, or let them in under another name with “Other choices”.' : `${sameName(seat)} If this is the same person, let them back in. That signs out any device they used before.`}</p>}
        <div className="flex flex-wrap gap-2">
          {!seat && <Button look="main" disabled={disabled} aria-label={`Let in as a voting member: ${asked}`} onClick={() => void answer(desk.admit(id, { name: asked, seat: 'delegate' }))}>Let in as a voting member</Button>}
          {seat && !mine && <Button look={runsMeeting(seat) ? 'plain' : 'main'} disabled={disabled} aria-label={`Let back in as ${roleLabels[seat.role].toLowerCase()}: ${asked}`} onClick={() => void answer(desk.admit(id, { participantId: seat.participantId }))}>Let back in as {roleLabels[seat.role].toLowerCase()}</Button>}
          <Button disabled={disabled} aria-label={`Refuse: ${asked}`} onClick={() => void answer(desk.refuse(id))}>Refuse</Button>
          <FormAction label="Other choices" submitLabel="Let in" disabled={disabled} fields={[
            ...personFields(asked),
            { kind: 'choice', name: 'office', label: 'Office', options: [{ value: '', label: 'None' }, ...offices.map((value) => ({ value, label: roleLabels[value] }))] },
            { kind: 'choice', name: 'back', label: 'Coming back?', hint: 'Choose someone here to give this person that place instead, with the role it had. The choices above then do not count.', options: [{ value: '', label: 'No, a new person' }, ...others.map((participantId) => ({ value: participantId, label: name(participantId) }))] },
          ]} onSubmit={({ office, back, ...values }) => answer(desk.admit(id, back ? { participantId: back } : { ...person(values), ...(office ? { office: office as 'teller' } : {}) }))}/>
        </div>
      </li>;
    })}</ul>}
    {requests.waiting.length > 1 && <FormAction label="Refuse everyone waiting" submitLabel={`Refuse all ${requests.waiting.length}`} note="Use this when someone fills the list with made-up names. Stop new requests first if they keep coming. Anyone refused can ask again." disabled={disabled} fields={[]} onSubmit={() => answer(desk.refuseAll())}/>}
    <p ref={requests.waiting.length === 0 ? next : undefined} tabIndex={-1}>{requests.open ? `Anyone with the meeting link can ask to join.${requests.waiting.length ? '' : ' Nobody is waiting.'}` : 'Nobody new can ask to join.'}</p>
    <Button look={requests.open ? 'plain' : 'main'} disabled={disabled} onClick={() => void act(desk.setOpen(!requests.open))}>{requests.open ? 'Stop new requests' : 'Let people ask to join'}</Button>
    <MeetingLink link={desk.link}/>
    <FormAction label="Add someone without a device" submitLabel="Add" note="They count toward quorum, but they cannot vote here." disabled={disabled} fields={personFields()} onSubmit={(values) => act(desk.add(person(values)))}/>
    {others.length > 0 && <FormAction label="Remove someone" submitLabel="Remove" note="They are checked out, and every device they use here is signed out within half a minute. They can ask to join again." disabled={disabled}
      fields={[{ kind: 'choice', name: 'who', label: 'Who?', options: others.map((participantId) => ({ value: participantId, label: name(participantId) })) }]} onSubmit={({ who }) => act(desk.remove(who))}/>}
  </Panel>;
}

function MeetingLink({ link }: { link: string }) {
  const [copied, setCopied] = useState(false);
  return <div className="space-y-2">
    <Field label="Meeting link">{(id) => <input id={id} readOnly value={link} onFocus={(event) => event.currentTarget.select()} className={controlLook}/>}</Field>
    <Button onClick={() => void navigator.clipboard?.writeText(link).then(() => setCopied(true), () => undefined)}><span aria-live="polite">{copied ? 'Copied' : 'Copy the link'}</span></Button>
    <details><summary className="cursor-pointer py-2 font-bold">Show a QR code</summary><QrCode text={link}/></details>
  </div>;
}

function QrCode({ text }: { text: string }) {
  const { data, size } = encode(text, { border: 4 });
  const path = data.flatMap((row, y) => row.flatMap((dark, x) => dark ? [`M${x} ${y}h1v1h-1z`] : [])).join('');
  return <svg viewBox={`0 0 ${size} ${size}`} role="img" aria-label="QR code of the meeting link" shapeRendering="crispEdges" className="w-full max-w-sm bg-white"><path d={path} className="fill-black"/></svg>;
}
