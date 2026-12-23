import type { CorrectionPatch, MeetingCommand, Motion } from '@subculture/roberts-rules-meeting-domain';
import { FormAction, type FormField } from '../ui';
import { useFloor } from './context';

const correction = (patch: CorrectionPatch, reason: string): MeetingCommand => ({ type: 'ApplyChairCorrection', correctionId: crypto.randomUUID(), reason, patch });
const reason: FormField<'reason'> = { kind: 'text', name: 'reason', label: 'What was wrong', hint: 'Everyone in the meeting can read this.' };

/** Who corrected how a motion was written down, and why. The chair can add a correction. */
export function MotionCorrections({ motion }: { motion: Motion }) {
  const { state, may, send, disabled } = useFloor();
  const wording = (correctedText: string): CorrectionPatch => ({ type: 'motionText', motionId: motion.id, correctedText });
  const outcome = (correctedDisposition: string): CorrectionPatch => ({ type: 'motionDisposition', motionId: motion.id, correctedDisposition });
  const parts = [
    { name: 'text', label: 'The motion', value: motion.text, patch: wording },
    ...(motion.disposition === undefined ? [] : [{ name: 'outcome', label: 'How it ended', value: motion.disposition, patch: outcome }]),
  ].filter(({ patch, value }) => may(correction(patch(value), 'new')));
  async function submit(values: Record<string, string>) {
    for (const { name, value, patch } of parts) if (values[name] !== value && !await send(correction(patch(values[name]!), values.reason!))) return false;
    return true;
  }
  return <>
    {state.corrections.filter(({ patch }) => 'motionId' in patch && patch.motionId === motion.id).map((made) => <p key={made.correctionId} className="text-sm text-ink-muted">Corrected by the {made.actorRole}: {made.reason}</p>)}
    {parts.length > 0 && <div className="mt-1"><FormAction label="Correct the record" about={motion.text} disabled={disabled} note="This fixes how it was written down. It does not change what the meeting decided."
      fields={[...parts.map(({ name, label, value }): FormField<string> => ({ kind: 'long', name, label, value })), reason]} onSubmit={submit}/></div>}
  </>;
}

/** For the chair: fix the title of an agenda item, also one that is done. */
export function AgendaCorrection() {
  const { state: { agenda }, may, send, disabled } = useFloor();
  const title = (itemId: string, correctedTitle: string): CorrectionPatch => ({ type: 'agendaTitle', itemId, correctedTitle });
  if (!agenda[0] || !may(correction(title(agenda[0].id, 'new'), 'new'))) return null;
  return <FormAction label="Correct a title" disabled={disabled} fields={[
    { kind: 'choice', name: 'item', label: 'Agenda item', options: agenda.map((item) => ({ value: item.id, label: item.title })) },
    { kind: 'text', name: 'title', label: 'Correct title' }, reason,
  ]} onSubmit={(values) => send(correction(title(values.item, values.title), values.reason))}/>;
}
