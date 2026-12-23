import { useState, type FormEvent } from 'react';
import type { MeetingCommand, VoteState } from '@subculture/roberts-rules-meeting-domain';
import { Button, Notice, Panel } from '../ui';
import { useFloor } from './context';
import { choiceLabels } from './labels';

const options = (vote: VoteState) => vote.optionIds ?? [];

export function Ballot() {
  const { vote, me, may } = useFloor();
  if (vote?.status !== 'open') return null;
  const mine = vote.ballots[me.actorId];
  if (mine) {
    const choice = 'choice' in mine ? choiceLabels[mine.choice] : 'optionId' in mine ? mine.optionId : 'ranking' in mine ? mine.ranking.join(', then ') : '';
    return <Notice tone="ok">You voted: <strong>{choice}</strong>. A ballot cannot be changed.</Notice>;
  }
  const sample: MeetingCommand = vote.method === 'plurality' ? { type: 'CastVote', voteId: vote.id, optionId: options(vote)[0]! }
    : vote.method === 'rankedChoice' ? { type: 'CastVote', voteId: vote.id, ranking: options(vote).slice(0, 1) }
      : { type: 'CastVote', voteId: vote.id, choice: 'yes' };
  if (!may(sample)) return null;
  return <Panel title="Your vote" tone="strong">
    {vote.method === 'rankedChoice' ? <RankedBallot key={vote.id} vote={vote}/> : <SingleBallot key={vote.id} vote={vote}/>}
    <p className="text-sm text-ink-muted">{vote.method === 'rollCall' ? 'This is a roll call: everyone sees how you vote, and the minutes record it.' : 'The others see that you voted, but not how. Your vote is still not secret: whoever runs this server can read it.'} This software simulates a meeting, and its votes are not binding.</p>
  </Panel>;
}

function SingleBallot({ vote }: { vote: VoteState }) {
  const { send, disabled } = useFloor();
  const [value, setValue] = useState<string>();
  const choices = vote.method === 'plurality' ? options(vote).map((option) => [option, option] as const) : Object.entries(choiceLabels);
  function submit(event: FormEvent) {
    event.preventDefault();
    if (value) void send(vote.method === 'plurality' ? { type: 'CastVote', voteId: vote.id, optionId: value } : { type: 'CastVote', voteId: vote.id, choice: value as 'yes' });
  }
  return <form onSubmit={submit}><fieldset className="grid gap-2 sm:grid-cols-3"><legend className="sr-only">Choose one</legend>
    {choices.map(([id, label]) => <label key={id} className="flex min-h-12 cursor-pointer items-center gap-3 rounded border border-ink px-4 py-2 text-lg font-bold has-checked:bg-ink has-checked:text-surface">
      <input type="radio" name="ballot" value={id} checked={value === id} onChange={() => setValue(id)} className="size-5"/>{label}
    </label>)}
  </fieldset><Button type="submit" look="main" disabled={disabled || !value} className="mt-3 w-full sm:w-auto">Cast my vote</Button></form>;
}

function RankedBallot({ vote }: { vote: VoteState }) {
  const { send, disabled } = useFloor();
  const [ranking, setRanking] = useState<string[]>([]);
  return <>
    <p>Choose your options in order, starting with your first choice. You do not have to rank them all.</p>
    <ul className="grid gap-2">{options(vote).map((option) => {
      const place = ranking.indexOf(option) + 1;
      return <li key={option}><Button className="w-full justify-start gap-3" look={place ? 'main' : 'plain'} aria-pressed={place > 0} onClick={() => setRanking(place ? ranking.filter((id) => id !== option) : [...ranking, option])}>
        <span className="w-6 tabular-nums">{place || '–'}</span>{option}
      </Button></li>;
    })}</ul>
    <Button look="main" disabled={disabled || ranking.length === 0} onClick={() => void send({ type: 'CastVote', voteId: vote.id, ranking })}>Cast my vote</Button>
  </>;
}
