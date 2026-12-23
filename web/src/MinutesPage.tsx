import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import type { MeetingRole, MinutesMotion, PointOfOrder } from '@subculture/roberts-rules-meeting-domain';
import { motionOutcome, roleLabels, rollCall, voteResult } from './floor/labels';
import { MeetingActionClient, MeetingActionError, type MeetingMinutes } from './meeting-actions';
import { Button, Notice } from './ui';

type Name = (participantId: string) => string;
const day = (time: string) => new Date(time).toLocaleDateString(undefined, { weekday: 'long', year: 'numeric', month: 'long', day: 'numeric' });
const clockTime = (time: string) => new Date(time).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
const members = (count: number) => count === 1 ? '1 voting member was' : `${count} voting members were`;
const sentence = (text: string) => /[.!?]$/.test(text) ? text : `${text}.`;

/** Draft minutes on a page of their own, to copy into a document or print. */
export function MinutesPage({ meetingId, action }: { meetingId: string; action?: Pick<MeetingActionClient, 'minutes'> }) {
  const client = useMemo(() => action ?? new MeetingActionClient('', meetingId), [action, meetingId]);
  const [record, setRecord] = useState<MeetingMinutes>();
  const [failure, setFailure] = useState<string>();
  const [copied, setCopied] = useState<string>();
  const article = useRef<HTMLElement>(null);
  useEffect(() => {
    client.minutes().then(setRecord, (error: unknown) => {
      const code = error instanceof MeetingActionError ? error.code : undefined;
      setFailure(code === 'AUTHENTICATION_REQUIRED' ? 'Enter the meeting first, then open this page again.' : code === 'ROLE_FORBIDDEN' ? 'Only the chair and the secretary can draft the minutes.' : 'The minutes could not be loaded. Reload the page to try again.');
    });
  }, [client]);
  const title = record?.info.title;
  // A saved PDF gets its file name from here.
  useEffect(() => { document.title = title ? `Draft minutes, ${title}` : 'Draft minutes'; }, [title]);
  if (!record) return <main className="mx-auto max-w-lg space-y-3 px-4 py-8"><h1 className="font-heading text-3xl font-bold">Draft minutes</h1><p role="status">{failure ?? 'Loading the minutes'}</p>{failure && <a className="underline" href={`/meetings/${meetingId}`}>Go to the meeting</a>}</main>;

  async function copy() {
    const { innerHTML, innerText } = article.current!;
    const part = (type: string, text: string) => ({ [type]: new Blob([text], { type }) });
    try { await navigator.clipboard.write([new ClipboardItem({ ...part('text/html', innerHTML), ...part('text/plain', innerText) })]); setCopied('Copied. Paste it into your document.'); }
    catch { window.getSelection()?.selectAllChildren(article.current!); setCopied('This browser did not allow that. The minutes are selected, so copy them yourself.'); }
  }
  return <main className="mx-auto max-w-3xl space-y-6 px-4 py-8 print:max-w-none print:p-0">
    <div className="space-y-4 print:hidden">
      <Notice>This is a draft from an early test version. Check it against your own notes, and change what your rules handle differently, before you send it out.{!record.minutes.adjournedAt && ' The meeting is not over, so more may follow. Reload this page for the latest.'}</Notice>
      <div className="flex flex-wrap gap-2"><Button look="main" onClick={() => void copy()}>Copy</Button><Button onClick={() => window.print()}>Print or save as PDF</Button></div>
      <p role="status">{copied}</p>
    </div>
    <article ref={article} className="space-y-6 leading-relaxed [overflow-wrap:anywhere]"><MinutesText {...record}/></article>
  </main>;
}

function MinutesText({ minutes, info, officers }: MeetingMinutes) {
  const { openedAt, adjournedAt, recesses, quorum, attendance, agenda, agendaChanges, business } = minutes;
  const name: Name = (id) => info.names[id] ?? id;
  const holding = (role: 'chair' | 'secretary') => officers.filter((officer) => officer.role === role).map(({ participantId }) => name(participantId)).join(', ');
  const present = (roles: readonly MeetingRole[]) => attendance.filter(({ role }) => roles.includes(role));
  const groups = [{ title: 'Voting members', people: present(['delegate']) }, { title: 'Alternates', people: present(['alternate']) }, { title: 'Others', people: attendance.filter(({ role }) => role !== 'delegate' && role !== 'alternate') }].filter(({ people }) => people.length > 0);
  const heading = 'font-heading text-xl font-bold';
  return <>
    <header>
      <h1 className="font-heading text-3xl font-bold">{info.title ?? 'Meeting'}</h1>
      <p>{[info.organizationName, 'Draft minutes', openedAt && day(openedAt)].filter(Boolean).join(', ')}</p>
      {holding('chair') && <p>Chair: {holding('chair')}</p>}
      {holding('secretary') && <p>Secretary: {holding('secretary')}</p>}
    </header>
    <section className="space-y-2">
      {openedAt ? <p>The chair called the meeting to order at {clockTime(openedAt)}. {members(quorum.atOpening!)} present, and quorum was {quorum.required}{quorum.atOpening! < quorum.required ? ', so there was no quorum' : ''}.</p> : <p>The meeting has not been called to order.</p>}
      {quorum.changes.map(({ at, met, present: count }) => <p key={at}>At {clockTime(at)}, {members(count)} present, and {met ? 'there was a quorum' : 'quorum was lost'}.</p>)}
      {recesses.map(({ startedAt, endedAt }) => <p key={startedAt}>The meeting was in recess from {clockTime(startedAt)}{endedAt ? ` to ${clockTime(endedAt)}` : ''}.</p>)}
    </section>
    {agenda.length > 0 && <section className="space-y-2"><h2 className={heading}>Agenda</h2><ol className="list-decimal pl-6">{agenda.map((title, index) => <li key={index}>{title}</li>)}</ol>
      {agendaChanges && <p>The agenda changed at {agendaChanges.at.map(clockTime).join(', ')}. It was adopted as: {agendaChanges.adopted.join('; ')}.</p>}</section>}
    <section className="space-y-4"><h2 className={heading}>Business</h2>
      {business.length === 0 && <p>No motions were made.</p>}
      {business.map((item) => item.type === 'motion' ? <MotionText key={item.entry.motion.id} entry={item.entry} name={name}/> : <PointText key={item.point.id} point={item.point} name={name}/>)}
    </section>
    {adjournedAt && <p>The chair adjourned the meeting at {clockTime(adjournedAt)}.</p>}
    {groups.length > 0 && <section className="space-y-2"><h2 className={heading}>Attendance</h2>
      {groups.map(({ title, people }) => <div key={title}><h3 className="font-bold">{title} ({people.length})</h3>
        <ul className="list-disc pl-6">{people.map((person) => <li key={person.participantId}>{name(person.participantId)}{person.alternateFor && `, alternate for ${name(person.alternateFor)}`}{!['delegate', 'alternate', 'participant'].includes(person.role) && `, ${roleLabels[person.role].toLowerCase()}`}
          {openedAt && person.arrivedAt > openedAt && `, arrived at ${clockTime(person.arrivedAt)}`}{person.leftAt && `, left at ${clockTime(person.leftAt)}`}</li>)}</ul></div>)}
    </section>}
  </>;
}

function MotionText({ entry: { motion, originalText, votes, amendments, earlier }, name }: { entry: MinutesMotion; name: Name }) {
  const outcome = motionOutcome(motion) || (motion.status === 'pendingSecond' ? 'Not seconded' : 'Not decided');
  const label = motion.reopens ? 'Motion to bring one back' : motion.parentId ? 'Amendment' : 'Motion';
  return <div className="space-y-1">
    <p><strong>{label}:</strong> {motion.text}</p>
    <p>Moved by {name(motion.moverId)}{motion.seconderId && `, seconded by ${name(motion.seconderId)}`}.{originalText && ` First proposed as: “${originalText}”`}</p>
    {amendments.length > 0 && <div className="space-y-3 border-l-2 border-line pl-4">{amendments.map((amendment) => <MotionText key={amendment.motion.id} entry={amendment} name={name}/>)}</div>}
    {earlier?.map((round) => <Fragment key={round.reopenedAt}>
      <VoteText votes={round.votes} outcome={motionOutcome(round.motion)} name={name}/>
      <p>{sentence(motionOutcome(round.motion))} The meeting {round.how === 'takeUp' ? 'took it up again' : 'agreed to reconsider it'} at {clockTime(round.reopenedAt)}.</p>
    </Fragment>)}
    <VoteText votes={votes} outcome={outcome} name={name}/>
    <p><strong>{sentence(outcome)}</strong></p>
  </div>;
}

/** Each vote, unless the outcome already gives its result. */
function VoteText({ votes, outcome, name }: { votes: MinutesMotion['votes']; outcome: string; name: Name }) {
  return votes.map((vote) => <Fragment key={vote.id}>{voteResult(vote) !== outcome && <p>Vote: {sentence(voteResult(vote) ?? 'No result was recorded')}</p>}
    {rollCall(vote, name) && <p>{rollCall(vote, name)}</p>}</Fragment>);
}

function PointText({ point: { text, raiserId, ruling, rulingReason, appeal }, name }: { point: PointOfOrder; name: Name }) {
  return <div className="space-y-1">
    <p><strong>Point of order:</strong> {text}</p>
    <p>Raised by {name(raiserId)}. {ruling ? sentence(`The chair ruled that the point was ${ruling === 'upheld' ? 'right' : 'not right'}: ${rulingReason}`) : 'The chair did not rule on it.'}</p>
    {appeal && <p>{name(appeal.appellantId)} appealed the ruling. {appeal.outcome ? sentence(`The ruling was ${appeal.outcome === 'sustained' ? 'kept' : 'overturned'}: ${appeal.reason}`) : 'The appeal was not decided.'}</p>}
  </div>;
}
