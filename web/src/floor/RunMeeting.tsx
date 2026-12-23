import { useState, type FormEvent } from 'react';
import { fixedThreshold, type MeetingCommand, type MeetingState, type MotionResult, type VoteMethod } from '@subculture/roberts-rules-meeting-domain';
import { Button, controlLook, Field, FormAction, lines, Panel } from '../ui';
import { useFloor, useServerTime } from './context';
import { methodLabels, thresholdLabel, voteResult } from './labels';

const withoutBallot = ['Adopted by unanimous consent', 'Adopted by voice vote', 'Rejected by voice vote', 'Adopted by show of hands', 'Rejected by show of hands'];

/** The chair's controls, and the few that the secretary and tellers share. */
export function RunMeeting() {
  const { state, profile, me, question, vote, may, send, disabled } = useFloor();
  const act = (label: string, command: MeetingCommand, main = false) => may(command)
    && <Button key={label} look={main ? 'main' : 'plain'} disabled={disabled} onClick={() => void send(command)}>{label}</Button>;
  const point = Object.values(state.pointsOfOrder).find((entry) => entry.status === 'pending');
  const appealed = Object.values(state.pointsOfOrder).find((entry) => entry.appeal?.status === 'pending');
  const result = vote?.result;
  const motionId = question?.id ?? '';
  const active = question?.status === 'active';

  const actions = [
    act('Open the meeting', { type: 'OpenMeeting' }, true),
    act('Resume the meeting', { type: 'ResumeMeeting' }, true),
    point && may({ type: 'RuleOnPointOfOrder', pointId: point.id, ruling: 'upheld', reason: 'new' })
      && <FormAction key="rule" label="Rule on the point of order" disabled={disabled} fields={[
        { kind: 'choice', name: 'ruling', label: 'Ruling', options: [{ value: 'upheld', label: 'The point is right' }, { value: 'denied', label: 'The point is not right' }] },
        { kind: 'long', name: 'reason', label: 'Reason' },
      ]} onSubmit={({ ruling, reason }) => send({ type: 'RuleOnPointOfOrder', pointId: point.id, ruling: ruling as 'upheld', reason })}/>,
    appealed && may({ type: 'RecordAppealOutcome', pointId: appealed.id, appealId: appealed.appeal!.id, outcome: 'sustained', reason: 'new' })
      && <FormAction key="appeal" label="Record the meeting's decision on the appeal" disabled={disabled} fields={[
        { kind: 'choice', name: 'outcome', label: 'Decision', options: [{ value: 'sustained', label: "Keep the chair's ruling" }, { value: 'overturned', label: "Overturn the chair's ruling" }] },
        { kind: 'text', name: 'reason', label: 'How it was decided', value: 'By voice vote' },
      ]} onSubmit={({ outcome, reason }) => send({ type: 'RecordAppealOutcome', pointId: appealed.id, appealId: appealed.appeal!.id, outcome: outcome as 'sustained', reason })}/>,
    me.role === 'chair' && act("End the speaker's turn", { type: 'FinishSpeaking' }),
    may({ type: 'OpenDebate', motionId, durationSeconds: 60 })
      && <FormAction key="debate" label="Open debate" disabled={disabled} fields={[{ kind: 'number', name: 'minutes', label: 'Minutes', min: 1, max: 240, value: String(Math.max(1, Math.round(profile.debate.defaultDurationSeconds / 60))) }]}
        onSubmit={({ minutes }) => send({ type: 'OpenDebate', motionId, durationSeconds: Number(minutes) * 60 })}/>,
    may({ type: 'CloseDebate', motionId }) && <CloseDebate key="close-debate"/>,
    active && profile.voteMethods.some((method) => may(sampleVote(motionId, method, voterIds(state)))) && <OpenVote key={`open-vote-${motionId}`}/>,
    vote && act('Close voting', { type: 'CloseVote', voteId: vote.id }, true),
    vote && act('Announce the result', { type: 'RecordVoteOutcome', voteId: vote.id }, true),
    vote && act('Break the tie: adopt', { type: 'BreakTie', voteId: vote.id, result: 'adopted' }),
    vote && act('Break the tie: reject', { type: 'BreakTie', voteId: vote.id, result: 'rejected' }),
    ...(active && may({ type: 'DisposeMotion', motionId, disposition: 'new' }) ? [
      vote && result !== 'tied' && <Button key="finish" look="main" disabled={disabled} onClick={() => void send({ type: 'DisposeMotion', motionId, disposition: voteResult(vote)! })}>Finish this motion</Button>,
      vote && result === 'tied' && <FormAction key="tied" label="Record what happens after the tie" disabled={disabled} fields={[{ kind: 'text', name: 'disposition', label: 'Decision' }]}
        onSubmit={({ disposition }) => send({ type: 'DisposeMotion', motionId, disposition })}/>,
      !vote && <FormAction key="no-ballot" label="Decide without a ballot" disabled={disabled} fields={[{ kind: 'choice', name: 'disposition', label: 'Result', options: withoutBallot.map((value) => ({ value, label: value })) }]}
        onSubmit={({ disposition }) => send({ type: 'DisposeMotion', motionId, disposition, result: (disposition.startsWith('Adopted') ? 'adopted' : 'rejected') satisfies MotionResult })}/>,
    ] : []),
    active && may({ type: 'TableMotion', motionId, reason: 'new' })
      && <FormAction key="table" label="Set the motion aside" disabled={disabled} fields={[{ kind: 'text', name: 'reason', label: 'Reason' }]} onSubmit={({ reason }) => send({ type: 'TableMotion', motionId, reason })}/>,
    question && me.role === 'chair' && may({ type: 'WithdrawMotion', motionId, reason: 'new' })
      && <FormAction key="withdraw" label="Remove the motion" disabled={disabled} fields={[{ kind: 'text', name: 'reason', label: 'Reason', value: question.status === 'pendingSecond' ? 'No second' : '' }]} onSubmit={({ reason }) => send({ type: 'WithdrawMotion', motionId, reason })}/>,
    act('Recess', { type: 'RecessMeeting' }),
    may({ type: 'AdjournMeeting' }) && <FormAction key="adjourn" label="Adjourn" submitLabel="End the meeting for everyone" note="An adjourned meeting cannot be opened again." disabled={disabled} fields={[]} onSubmit={() => send({ type: 'AdjournMeeting' })}/>,
  ].filter(Boolean);
  if (actions.length === 0) return null;
  return <Panel title="Run the meeting" tone="strong"><div className="flex flex-wrap gap-2">{actions}</div></Panel>;
}

function CloseDebate() {
  const { state, send, disabled } = useFloor();
  const now = useServerTime();
  const { motionId, closesAt } = state.debate!;
  // Ending early needs a reason; the rules check the same thing with the server's clock.
  return now >= Date.parse(closesAt)
    ? <Button look="main" disabled={disabled} onClick={() => void send({ type: 'CloseDebate', motionId })}>Close debate</Button>
    : <FormAction label="Close debate early" disabled={disabled} fields={[{ kind: 'text', name: 'reason', label: 'Reason', value: 'No one else wants to speak' }]} onSubmit={({ reason }) => send({ type: 'CloseDebate', motionId, reason })}/>;
}

const voterIds = (state: MeetingState) => Object.values(state.attendance).filter((record) => record.active).map((record) => record.participantId);

/** A valid vote by this method, for asking whether one can open now. */
function sampleVote(motionId: string, method: VoteMethod, voters: readonly string[]): MeetingCommand {
  const vote = { type: 'OpenVote', voteId: 'new', motionId } as const;
  if (method === 'plurality' || method === 'rankedChoice') return { ...vote, method, optionIds: ['a', 'b'] };
  return method === 'weighted' ? { ...vote, method, weights: Object.fromEntries(voters.map((id) => [id, 1])) } : { ...vote, method };
}

/** Its fields depend on the voting method, so it does not use FormAction. */
function OpenVote() {
  const { state, profile, question, send, disabled } = useFloor();
  const [open, setOpen] = useState(false);
  const fixed = fixedThreshold(profile, question!);
  const methods = profile.voteMethods.filter((value) => !fixed || (value !== 'plurality' && value !== 'rankedChoice'));
  const [method, setMethod] = useState<VoteMethod>(methods[0] ?? 'counted');
  const vote = { type: 'OpenVote', voteId: 'new', motionId: question!.id } as const;
  const voters = voterIds(state);
  if (!open) return <Button look="main" disabled={disabled} onClick={() => setOpen(true)}>Open a vote</Button>;
  const choosesOption = method === 'plurality' || method === 'rankedChoice';
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const voteId = crypto.randomUUID();
    const threshold = String(data.get('threshold') ?? '');
    const rule = threshold ? { threshold } : {};
    const accepted = await send(
      method === 'plurality' || method === 'rankedChoice' ? { ...vote, voteId, method, optionIds: lines(data.get('options')) }
        : method === 'weighted' ? { ...vote, voteId, method, ...rule, weights: Object.fromEntries(voters.map((id) => [id, Number(data.get(`weight:${id}`))])) }
          : { ...vote, voteId, method, ...rule });
    if (accepted) setOpen(false);
  }
  return <form aria-label="Open a vote" onSubmit={(event) => void submit(event)} className="w-full space-y-3 rounded border border-line bg-surface p-3">
    <Field label="How to vote">{(id) => <select id={id} className={controlLook} value={method} onChange={(event) => setMethod(event.target.value as VoteMethod)}>{methods.map((value) => <option key={value} value={value}>{methodLabels[value]}</option>)}</select>}</Field>
    {choosesOption
      ? <Field label="Options" hint="One on each line, at least two.">{(id) => <textarea id={id} name="options" rows={4} required className={controlLook}/>}</Field>
      : fixed ? <p>Needed to pass: {thresholdLabel(fixed.name ? profile.thresholds![fixed.name]! : profile.motionThreshold)}. Your rules set this for bringing a motion back.</p>
      : <Field label="Needed to pass">{(id) => <select id={id} name="threshold" className={controlLook}><option value="">{`Usual: ${thresholdLabel(profile.motionThreshold)}`}</option>{Object.entries(profile.thresholds ?? {}).map(([key, value]) => <option key={key} value={key}>{`${key}: ${thresholdLabel(value)}`}</option>)}</select>}</Field>}
    {method === 'weighted' && <WeightFields voters={voters}/>}
    <div className="flex flex-wrap gap-2"><Button type="submit" look="main" disabled={disabled}>Open voting</Button><Button onClick={() => setOpen(false)}>Cancel</Button></div>
  </form>;
}

function WeightFields({ voters }: { voters: readonly string[] }) {
  const { name } = useFloor();
  return <fieldset className="space-y-2"><legend className="font-bold">Votes each member casts</legend>
    {voters.map((id) => <label key={id} className="flex items-center justify-between gap-3"><span className="[overflow-wrap:anywhere]">{name(id)}</span><input type="number" inputMode="numeric" name={`weight:${id}`} min={1} defaultValue={1} required className={`${controlLook} max-w-24`}/></label>)}
  </fieldset>;
}
