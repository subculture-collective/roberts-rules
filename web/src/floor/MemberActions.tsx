import type { RecognitionSide } from '@subculture/roberts-rules-meeting-domain';
import { Button, FormAction, Panel } from '../ui';
import { useFloor } from './context';

const sides = { pro: ' for', con: ' against', general: '' } as const satisfies Record<RecognitionSide, string>;
const id = () => crypto.randomUUID();

/** What a voting member can do at this moment. */
export function MemberActions() {
  const { state, me, question, vote, may, send, disabled } = useFloor();
  const ruled = Object.values(state.pointsOfOrder).filter((point) => point.status === 'ruled' && !point.appeal).at(-1);
  const queue = (Object.keys(sides) as RecognitionSide[]).flatMap((side) => [
    may({ type: 'JoinRecognitionQueue', side }) && <Button key={side} disabled={disabled} onClick={() => void send({ type: 'JoinRecognitionQueue', side })}>Ask to speak{sides[side]}</Button>,
    may({ type: 'WithdrawRecognitionQueue', side }) && <Button key={`leave-${side}`} disabled={disabled} onClick={() => void send({ type: 'WithdrawRecognitionQueue', side })}>Stop asking to speak{sides[side]}</Button>,
  ]);
  const actions = [
    me.role !== 'chair' && may({ type: 'FinishSpeaking' })
      && <Button key="done" look="main" disabled={disabled} onClick={() => void send({ type: 'FinishSpeaking' })}>I am done speaking</Button>,
    question && may({ type: 'SecondMotion', motionId: question.id })
      && <Button key="second" look="main" disabled={disabled} onClick={() => void send({ type: 'SecondMotion', motionId: question.id })}>Second this</Button>,
    may({ type: 'IntroduceMotion', motionId: 'new', text: 'new' })
      && <FormAction key="motion" label="Make a motion" disabled={disabled} fields={[{ kind: 'long', name: 'text', label: 'What should the meeting decide?' }]}
        onSubmit={({ text }) => send({ type: 'IntroduceMotion', motionId: id(), text })}/>,
    ...(!question || (question.status === 'active' && !vote) ? queue : []),
    question && may({ type: 'AmendMotion', motionId: 'new', parentId: question.id, text: 'new' })
      && <FormAction key="amend" label="Propose an amendment" disabled={disabled} fields={[
        { kind: 'long', name: 'text', label: 'What do you want to change?' },
        { kind: 'long', name: 'replacementText', label: 'The full motion with your change', hint: 'If the amendment passes, the motion will read like this.', value: question.text },
      ]} onSubmit={({ text, replacementText }) => send({ type: 'AmendMotion', motionId: id(), parentId: question.id, text, replacementText })}/>,
    question?.status === 'pendingSecond' && may({ type: 'WithdrawMotion', motionId: question.id })
      && <Button key="withdraw" disabled={disabled} onClick={() => void send({ type: 'WithdrawMotion', motionId: question.id })}>Withdraw my motion</Button>,
    may({ type: 'RaisePointOfOrder', pointId: 'new', text: 'new' })
      && <FormAction key="point" label="Raise a point of order" disabled={disabled} fields={[{ kind: 'long', name: 'text', label: 'Which rule is not being followed?' }]}
        onSubmit={({ text }) => send({ type: 'RaisePointOfOrder', pointId: id(), text })}/>,
    ruled && may({ type: 'AppealRuling', pointId: ruled.id, appealId: 'new' })
      && <FormAction key="appeal" label="Appeal the chair's ruling" disabled={disabled} fields={[{ kind: 'long', name: 'grounds', label: 'Why should the ruling change?', optional: true }]}
        onSubmit={({ grounds }) => send({ type: 'AppealRuling', pointId: ruled.id, appealId: id(), ...(grounds ? { grounds } : {}) })}/>,
  ].filter(Boolean);
  if (actions.length === 0) return null;
  return <Panel title="What you can do"><div className="flex flex-wrap gap-2">{actions}</div></Panel>;
}
