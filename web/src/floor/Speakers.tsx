import type { RecognitionSide } from '@subculture/roberts-rules-meeting-domain';
import { Button, Panel } from '../ui';
import { useFloor } from './context';

const titles: Record<RecognitionSide, string> = { pro: 'For', con: 'Against' };

export function Speakers() {
  const { state, question, vote, may, send, disabled, name } = useFloor();
  if (question?.status !== 'active' || vote) return null;
  return <Panel title="Waiting to speak"><div className="grid grid-cols-2 gap-4">{(Object.keys(titles) as RecognitionSide[]).map((side) => <div key={side}>
    <h3 className="font-bold">{titles[side]}</h3>
    {state.recognitionQueues[side].length === 0 ? <p className="text-ink-muted">No one</p> : <ol className="mt-1 list-inside list-decimal space-y-2">{state.recognitionQueues[side].map((participantId) => <li key={participantId} className="[overflow-wrap:anywhere]">
      {name(participantId)}
      {may({ type: 'RecognizeSpeaker', side, participantId }) && <Button className="mt-1 w-full" disabled={disabled} aria-label={`Call on ${name(participantId)}`} onClick={() => void send({ type: 'RecognizeSpeaker', side, participantId })}>Call on</Button>}
    </li>)}</ol>}
  </div>)}</div></Panel>;
}
