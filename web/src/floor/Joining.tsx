import { useCallback, useEffect, useRef, useState } from 'react';
import { encode } from 'uqr';
import type { Admission, JoinRequests, NewPerson } from '../meeting-actions';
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
    void reload();
    const timer = setInterval(() => void reload(), 4_000);
    return () => clearInterval(timer);
  }, [load, reload]);
  return { requests: load && requests, reload };
}

const seats = ['delegate', 'alternate', 'participant', 'observer'] as const;
const offices = ['teller', 'parliamentarian', 'secretary', 'chair'] as const;

export function Joining({ desk, requests, reload }: { desk: Desk; requests: JoinRequests; reload: () => Promise<void> }) {
  const { state, info, me, disabled, name } = useFloor();
  const act = async (done: Promise<boolean>) => { const worked = await done; await reload(); return worked; };
  const others = [...new Set([...Object.keys(info.names), ...Object.keys(state.attendance)])].filter((id) => id !== me.actorId);
  const personFields = (asked?: string): FormField<'name' | 'seat' | 'alternateFor'>[] => [
    { kind: 'text', name: 'name', label: 'Name', value: asked },
    { kind: 'choice', name: 'seat', label: 'Takes part as', options: seats.map((value) => ({ value, label: roleLabels[value] })) },
    { kind: 'choice', name: 'alternateFor', label: 'If an alternate, for whom?', options: [{ value: '', label: 'Not an alternate' }, ...Object.values(state.attendance).filter(({ role }) => role === 'delegate').map(({ participantId }) => ({ value: participantId, label: name(participantId) }))] },
  ];
  const person = (values: Record<'name' | 'seat' | 'alternateFor', string>): NewPerson => ({ name: values.name, seat: values.seat as NewPerson['seat'], ...(values.seat === 'alternate' && values.alternateFor ? { alternateFor: values.alternateFor } : {}) });

  return <Panel title="People joining" anchor="joining">
    {requests.waiting.length > 0 && <ul className="divide-y divide-line">{requests.waiting.map(({ id, name: asked }) => {
      const known = others.find((participantId) => info.names[participantId]?.toLowerCase() === asked.toLowerCase());
      return <li key={id} className="space-y-2 py-3 first:pt-0">
        <p className="font-bold [overflow-wrap:anywhere]">{asked}</p>
        {known && <p className="text-sm">Someone with this name is already in the meeting. If this is the same person on another device, let them back in. Their earlier device is signed out.</p>}
        <div className="flex flex-wrap gap-2">
          {known ? <Button look="main" disabled={disabled} aria-label={`Let back in: ${asked}`} onClick={() => void act(desk.admit(id, { participantId: known }))}>Let back in</Button>
            : <Button look="main" disabled={disabled} aria-label={`Let in as a voting member: ${asked}`} onClick={() => void act(desk.admit(id, { name: asked, seat: 'delegate' }))}>Let in as a voting member</Button>}
          <Button disabled={disabled} aria-label={`Refuse: ${asked}`} onClick={() => void act(desk.refuse(id))}>Refuse</Button>
          <FormAction label="Other choices" submitLabel="Let in" disabled={disabled} fields={[
            ...personFields(asked),
            { kind: 'choice', name: 'office', label: 'Office', options: [{ value: '', label: 'None' }, ...offices.map((value) => ({ value, label: roleLabels[value] }))] },
            { kind: 'choice', name: 'back', label: 'Coming back?', hint: 'Choose someone here to give this person that place instead, with the role it had. The choices above then do not count.', options: [{ value: '', label: 'No, a new person' }, ...others.map((participantId) => ({ value: participantId, label: name(participantId) }))] },
          ]} onSubmit={({ office, back, ...values }) => act(desk.admit(id, back ? { participantId: back } : { ...person(values), ...(office ? { office: office as 'teller' } : {}) }))}/>
        </div>
      </li>;
    })}</ul>}
    <p>{requests.open ? `Anyone with the meeting link can ask to join.${requests.waiting.length ? '' : ' Nobody is waiting.'}` : 'Nobody new can ask to join.'}</p>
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
  return <svg viewBox={`0 0 ${size} ${size}`} role="img" aria-label="QR code of the meeting link" shapeRendering="crispEdges" className="w-full max-w-sm bg-white"><path d={path} fill="#000"/></svg>;
}
