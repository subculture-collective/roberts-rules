import { Button, Panel } from '../ui';
import { useFloor } from './context';
import { MotionCorrections } from './Corrections';
import { motionOutcome } from './labels';

/** Every motion that is finished, in the order it was made. A member can move to bring one back. */
export function Decisions() {
  const { state, may, send, disabled } = useFloor();
  const finished = Object.values(state.motions).filter((motion) => ['disposed', 'tabled', 'withdrawn'].includes(motion.status));
  if (finished.length === 0) return null;
  return <Panel title="Decided so far"><ul className="space-y-3">{finished.map((motion) => {
    const reopen = motion.status === 'tabled' ? 'Move to take this up again' : 'Move to reconsider this';
    return <li key={motion.id} className="[overflow-wrap:anywhere]">
      <p>{motion.parentId && 'Amendment: '}{motion.text}</p><p className="font-bold">{motionOutcome(motion)}</p>
      <MotionCorrections motion={motion}/>
      {may({ type: 'MoveToReopen', motionId: 'new', targetId: motion.id }) && <Button className="mt-1" disabled={disabled} aria-label={`${reopen}: ${motion.text}`} onClick={() => void send({ type: 'MoveToReopen', motionId: crypto.randomUUID(), targetId: motion.id })}>{reopen}</Button>}
    </li>;
  })}</ul></Panel>;
}
