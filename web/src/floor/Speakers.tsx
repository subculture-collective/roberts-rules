import type { RecognitionSide } from '@subculture/roberts-rules-meeting-domain';
import { Button, Panel } from '../ui';
import { useFloor } from './context';

/** Who waits to speak: for and against the motion, or in one line while there is no motion. */
export function Speakers() {
  const { state, question, vote, may } = useFloor();
  if (!question) {
    const waiting = state.phase === 'open' && (state.recognitionQueues.general.length > 0 || may({ type: 'JoinRecognitionQueue', side: 'general' }));
    return waiting ? <Panel title="Waiting to speak"><Queue side="general"/></Panel> : null;
  }
  if (question.status !== 'active' || vote) return null;
  return <Panel title="Waiting to speak"><div className="grid grid-cols-2 gap-4">
    <div><h3 className="font-bold">For</h3><Queue side="pro"/></div>
    <div><h3 className="font-bold">Against</h3><Queue side="con"/></div>
  </div></Panel>;
}

function Queue({ side }: { side: RecognitionSide }) {
  const { state, may, send, disabled, name } = useFloor();
  const queue = state.recognitionQueues[side];
  if (queue.length === 0) return <p className="text-ink-muted">No one</p>;
  return <ol className="mt-1 list-inside list-decimal space-y-2">{queue.map((participantId) => <li key={participantId} className="[overflow-wrap:anywhere]">
    {name(participantId)}
    {may({ type: 'RecognizeSpeaker', side, participantId }) && <Button className="mt-1 w-full" disabled={disabled} aria-label={`Call on ${name(participantId)}`} onClick={() => void send({ type: 'RecognizeSpeaker', side, participantId })}>Call on</Button>}
  </li>)}</ol>;
}
