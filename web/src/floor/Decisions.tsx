import { Panel } from '../ui';
import { useFloor } from './context';
import { motionOutcome } from './labels';

/** Every motion that is finished, in the order it was made. */
export function Decisions() {
  const { state } = useFloor();
  const finished = Object.values(state.motions).filter((motion) => ['disposed', 'tabled', 'withdrawn'].includes(motion.status));
  if (finished.length === 0) return null;
  return <Panel title="Decided so far"><ul className="space-y-3">{finished.map((motion) => <li key={motion.id} className="[overflow-wrap:anywhere]">
    <p>{motion.parentId && 'Amendment: '}{motion.text}</p><p className="font-bold">{motionOutcome(motion)}</p>
  </li>)}</ul></Panel>;
}
