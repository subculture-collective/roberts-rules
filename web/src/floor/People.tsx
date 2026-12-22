import type { AttendanceRecord, MeetingRole } from '@subculture/roberts-rules-meeting-domain';
import { Button, FormAction, Panel } from '../ui';
import { useFloor } from './context';
import { roleLabels } from './labels';

export function People() {
  const { state, me, may, send, disabled, name } = useFloor();
  const records = Object.values(state.attendance);
  const canManage = may({ type: 'CheckInParticipant', participantId: 'new', participantRole: 'observer' });
  const delegates = records.filter((record) => record.role === 'delegate');
  const status = (record: AttendanceRecord) => !record.checkedIn ? 'left'
    : record.role === 'alternate' ? `${record.active ? 'voting for' : 'alternate for'} ${name(record.alternateFor!, 'you')}` : '';
  return <Panel title="People">
    <p>{state.quorum.present} voting members here. Quorum is {state.quorum.required}.</p>
    <details open={canManage || undefined}><summary className="cursor-pointer py-1 font-bold">Show everyone ({records.filter((record) => record.checkedIn).length})</summary>
      <ul className="mt-2 divide-y divide-line">{records.map((record) => {
        const { participantId, role, alternateFor } = record;
        const back = { type: 'CheckInParticipant', participantId, participantRole: role, ...(alternateFor ? { alternateFor } : {}) } as const;
        return <li key={participantId} className="flex flex-wrap items-center justify-between gap-2 py-2">
          <span className="[overflow-wrap:anywhere]"><strong>{name(participantId)}</strong> <span className="text-ink-muted">{[roleLabels[role], status(record)].filter(Boolean).join(', ')}</span></span>
          <span className="flex flex-wrap gap-2">
            {alternateFor && !record.active && may({ type: 'ActivateAlternate', alternateId: participantId, delegateId: alternateFor })
              && <Button disabled={disabled} onClick={() => void send({ type: 'ActivateAlternate', alternateId: participantId, delegateId: alternateFor })}>Let vote</Button>}
            {canManage && may({ type: 'CheckOutParticipant', participantId }) && <Button disabled={disabled} aria-label={`Check out ${name(participantId)}`} onClick={() => void send({ type: 'CheckOutParticipant', participantId })}>Check out</Button>}
            {!record.checkedIn && may(back) && <Button disabled={disabled} aria-label={`Check in ${name(participantId)}`} onClick={() => void send(back)}>Check in</Button>}
          </span>
        </li>;
      })}</ul>
    </details>
    {!state.attendance[me.actorId] && canManage && <div className="space-y-1"><Button disabled={disabled} onClick={() => void send({ type: 'CheckInParticipant', participantId: me.actorId, participantRole: 'delegate' })}>Count me as a voting member</Button>
      <p className="text-sm text-ink-muted">You will count toward quorum and can vote{me.role === 'chair' ? '. The chair does not make motions or speak in debate' : ', make motions and speak'}.</p></div>}
    {canManage && <FormAction label="Check in someone else" submitLabel="Check in" disabled={disabled} fields={[
      { kind: 'text', name: 'participantId', label: 'Participant ID', hint: 'The ID their enrollment was issued for.' },
      { kind: 'choice', name: 'role', label: 'Role', options: Object.entries(roleLabels).map(([value, label]) => ({ value, label })), value: 'delegate' },
      { kind: 'choice', name: 'alternateFor', label: 'If an alternate, for whom?', options: [{ value: '', label: 'Not an alternate' }, ...delegates.map(({ participantId }) => ({ value: participantId, label: name(participantId) }))] },
    ]} onSubmit={({ participantId, role, alternateFor }) => send({ type: 'CheckInParticipant', participantId, participantRole: role as MeetingRole, ...(role === 'alternate' && alternateFor ? { alternateFor } : {}) })}/>}
  </Panel>;
}
