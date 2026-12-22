import { Button, FormAction, lines, Panel } from '../ui';
import { useFloor } from './context';

export function Agenda() {
  const { state, may, send, disabled } = useFloor();
  const canAdopt = may({ type: 'AdoptAgenda', items: [{ id: 'new', title: 'new' }] });
  if (state.agenda.length === 0 && !canAdopt) return null;
  return <Panel title="Agenda">
    <ol className="space-y-1">{state.agenda.map((item, index) => <li key={item.id} aria-current={item.status === 'current' ? 'step' : undefined} className={`flex gap-2 rounded px-2 py-1 [overflow-wrap:anywhere] ${item.status === 'current' ? 'bg-ink font-bold text-surface' : item.status === 'completed' ? 'text-ink-muted' : ''}`}>
      <span className="tabular-nums">{index + 1}.</span><span>{item.title}{item.status === 'completed' && ' (done)'}</span>
    </li>)}</ol>
    {canAdopt && <FormAction label="Set the agenda" disabled={disabled} fields={[{ kind: 'long', name: 'titles', label: 'Agenda items', hint: 'One on each line. The agenda cannot be changed after this.' }]}
      onSubmit={({ titles }) => send({ type: 'AdoptAgenda', items: lines(titles).map((title, index) => ({ id: `item-${index + 1}`, title })) })}/>}
    {may({ type: 'AdvanceAgenda' }) && <Button disabled={disabled} onClick={() => void send({ type: 'AdvanceAgenda' })}>Next agenda item</Button>}
  </Panel>;
}
