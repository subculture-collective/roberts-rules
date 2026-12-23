import { Button, FormAction, lines, Panel } from '../ui';
import { useFloor } from './context';
import { AgendaCorrection } from './Corrections';

export function Agenda() {
  const { state, may, send, disabled } = useFloor();
  const canAdopt = may({ type: 'AdoptAgenda', items: [{ id: 'new', title: 'new' }] });
  if (state.agenda.length === 0 && !canAdopt) return null;
  const later = state.agenda.filter((item) => item.status === 'pending');
  // An item that stays keeps its ID.
  const idOf = (title: string) => later.find((item) => item.title === title)?.id ?? crypto.randomUUID();
  return <Panel title="Agenda">
    <ol className="space-y-1">{state.agenda.map((item, index) => <li key={item.id} aria-current={item.status === 'current' ? 'step' : undefined} className={`flex gap-2 rounded px-2 py-1 [overflow-wrap:anywhere] ${item.status === 'current' ? 'bg-ink font-bold text-surface' : item.status === 'completed' ? 'text-ink-muted' : ''}`}>
      <span className="tabular-nums">{index + 1}.</span><span>{item.title}{item.status === 'completed' && ' (done)'}</span>
    </li>)}</ol>
    {canAdopt && <FormAction label="Set the agenda" disabled={disabled} fields={[{ kind: 'long', name: 'titles', label: 'Agenda items', hint: 'One on each line. You can still change the items that have not come up yet.' }]}
      onSubmit={({ titles }) => send({ type: 'AdoptAgenda', items: lines(titles).map((title, index) => ({ id: `item-${index + 1}`, title })) })}/>}
    <div className="flex flex-wrap gap-2">
      {may({ type: 'AdvanceAgenda' }) && <Button disabled={disabled} onClick={() => void send({ type: 'AdvanceAgenda' })}>Next agenda item</Button>}
      {may({ type: 'ChangeAgenda', items: [{ id: 'new', title: 'new' }] }) && <FormAction label="Change the agenda" disabled={disabled} note="If your rules ask the meeting to agree to this, let it decide first." fields={[
        { kind: 'long', name: 'titles', label: 'Items still to come', hint: 'One on each line, in order. Leave out what the meeting will not take up.', value: later.map(({ title }) => title).join('\n'), optional: true },
      ]} onSubmit={({ titles }) => send({ type: 'ChangeAgenda', items: lines(titles).map((title) => ({ id: idOf(title), title })) })}/>}
      <AgendaCorrection/>
    </div>
  </Panel>;
}
