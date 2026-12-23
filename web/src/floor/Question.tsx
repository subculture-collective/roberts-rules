import { Notice } from '../ui';
import { useFloor, useServerTime } from './context';
import { MotionCorrections } from './Corrections';
import { clock, rollCall, thresholdLabel, voteResult } from './labels';

/** What the meeting is deciding now, the same for everyone. */
export function Question() {
  const { state, question, vote, name } = useFloor();
  if (state.phase === 'uninitialized' || state.phase === 'initialized') return <Notice>The chair has not opened the meeting yet.</Notice>;
  if (state.phase === 'recessed') return <Notice>The meeting is in recess.</Notice>;
  if (state.phase === 'adjourned') return <Notice>The meeting has ended.</Notice>;
  const parent = question?.parentId ? state.motions[question.parentId] : undefined;
  const voters = Object.values(state.attendance).filter((record) => record.active).length;
  return <section aria-labelledby="question" className="rounded-lg border-2 border-ink bg-surface-raised p-4 sm:p-6">
    {!state.quorum.met && <Notice>There is no quorum, so the meeting cannot act: {state.quorum.present} voting members are here and {state.quorum.required} are needed.</Notice>}
    <h2 id="question" className="mt-1 font-bold text-brand-text">{!question ? 'No motion is being considered' : question.reopens ? 'Motion to bring one back' : parent ? 'Proposed amendment' : 'Motion'}</h2>
    {question && <>
      <p className="mt-2 font-heading text-2xl font-bold whitespace-pre-wrap [overflow-wrap:anywhere] sm:text-3xl">{question.text}</p>
      {question.replacementText && <div className="mt-3"><p className="font-bold">If adopted, the motion will read:</p><p className="mt-1 border-l-4 border-brand pl-3 whitespace-pre-wrap [overflow-wrap:anywhere]">{question.replacementText}</p></div>}
      {question.reopens && <p className="mt-3">{question.reopens.how === 'takeUp' ? 'If adopted, the meeting takes up this motion where it left off.' : 'If adopted, the earlier decision no longer counts, and the meeting debates and votes on this motion again.'}</p>}
      {parent && !question.reopens && <div className="mt-3 text-ink-muted"><p className="font-bold">The motion it would change:</p><p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{parent.text}</p></div>}
      <p className="mt-3 text-ink-muted">Moved by {name(question.moverId, 'you')}{question.seconderId ? `, seconded by ${name(question.seconderId, 'you')}` : ''}.</p>
      <MotionCorrections key={question.id} motion={question}/>
      {question.status === 'pendingSecond' && <p className="mt-3 font-bold">This needs a second before it can be discussed.</p>}
      <DebateClock/>
      <CurrentSpeaker/>
      <PointsOfOrder/>
      {vote && <div className="mt-4 space-y-2" aria-live="polite">
        {vote.status === 'open' && <Notice tone="ok">Voting is open. {Object.keys(vote.ballots).length} of {voters} have voted.</Notice>}
        {vote.status === 'closed' && <Notice>Voting is closed. The result has not been announced yet.</Notice>}
        {vote.status === 'recorded' && <Notice tone={vote.result === 'rejected' ? 'danger' : 'ok'}>{voteResult(vote)}</Notice>}
        {rollCall(vote, name) && <p className="[overflow-wrap:anywhere]">{rollCall(vote, name)}</p>}
        {vote.method !== 'plurality' && vote.method !== 'rankedChoice' && <p className="text-ink-muted">To pass, it needs {thresholdLabel(vote.rule.threshold)} of the yes and no votes.</p>}
      </div>}
    </>}
    {!question && <><CurrentSpeaker/><PointsOfOrder/></>}
  </section>;
}

function DebateClock() {
  const { debate } = useFloor().state;
  const now = useServerTime();
  // The clocks can differ by a second, so never show more than the whole debate.
  const left = debate?.status === 'open' ? Date.parse(debate.closesAt) - Math.max(now, Date.parse(debate.openedAt)) : undefined;
  return left === undefined ? null : <p className="mt-4 text-lg tabular-nums">{left > 0 ? <>Debate time left: <strong>{clock(left)}</strong></> : <strong>Debate time is over.</strong>}</p>;
}

function CurrentSpeaker() {
  const { state: { speaker }, profile, me, name } = useFloor();
  const now = useServerTime();
  const limit = profile.debate.speakerSeconds;
  return speaker && <p className="mt-2 text-lg tabular-nums"><strong>{name(speaker.participantId)}</strong> {speaker.participantId === me.actorId ? 'are' : 'is'} speaking{{ pro: ' for', con: ' against', general: '' }[speaker.side]}: {clock(now - Date.parse(speaker.recognizedAt))}{limit ? ` of ${clock(limit * 1_000)}` : ''}</p>;
}

/** The points raised on this motion. With no motion, only those still open, because earlier ones belong to business that is done. */
function PointsOfOrder() {
  const { state, question, name } = useFloor();
  const points = Object.values(state.pointsOfOrder).filter((point) => question ? point.motionId === question.id : point.motionId === undefined && point.status !== 'final');
  return points.map((point) => <div key={point.id} className="mt-4 border-l-4 border-brand pl-3 [overflow-wrap:anywhere]">
    <p><strong>Point of order</strong> from {name(point.raiserId, 'you')}: {point.text}</p>
    {point.ruling && <p>The chair {point.ruling === 'upheld' ? 'agreed with' : 'rejected'} the point: {point.rulingReason}</p>}
    {point.appeal && <p>{name(point.appeal.appellantId)} appealed the ruling{point.appeal.grounds ? `: ${point.appeal.grounds}` : ''}. {point.appeal.outcome ? `The ruling was ${point.appeal.outcome === 'sustained' ? 'kept' : 'overturned'}: ${point.appeal.reason}` : 'The meeting must decide.'}</p>}
  </div>);
}
