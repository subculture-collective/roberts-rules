import type { MeetingPhase, MeetingRole, Motion, VoteMethod, VoteState, VoteThreshold } from '@subculture/roberts-rules-meeting-domain';

export const roleLabels: Record<MeetingRole, string> = {
  administrator: 'Administrator', chair: 'Chair', parliamentarian: 'Parliamentarian', secretary: 'Secretary', teller: 'Teller',
  delegate: 'Voting member', alternate: 'Alternate', participant: 'Guest', observer: 'Observer', technicalOperator: 'Technical operator',
};
export const phaseLabels: Record<MeetingPhase, string> = {
  uninitialized: 'Not set up', initialized: 'Not started', open: 'In session', recessed: 'In recess', adjourned: 'Adjourned',
};
export const methodLabels: Record<VoteMethod, string> = {
  counted: 'Yes or no, counted', rollCall: 'Yes or no, by roll call', weighted: 'Yes or no, weighted', plurality: 'Choose one option', rankedChoice: 'Rank the options',
};
export const choiceLabels = { yes: 'Yes', no: 'No', abstain: 'Abstain' } as const;

/** A tie never passes, so one half means a majority. */
export function thresholdLabel({ numerator, denominator }: VoteThreshold): string {
  return numerator * 2 === denominator ? 'a majority' : `at least ${numerator}/${denominator}`;
}

/** The recorded result of a vote in one line, or undefined while there is none. */
export function voteResult(vote: VoteState): string | undefined {
  if (!vote.result) return undefined;
  if (vote.method === 'plurality' || vote.method === 'rankedChoice') {
    return vote.result === 'selected' ? `Selected: ${vote.winnerOptionId}` : `Tied: ${vote.tiedOptionIds?.join(', ')}`;
  }
  const count = `${vote.yes} yes, ${vote.no} no, ${vote.abstain} abstaining`;
  const result = { adopted: 'Adopted', rejected: 'Rejected', tied: 'Tied', selected: 'Selected' }[vote.result];
  return `${result}: ${count}${vote.tieBreak ? '. The chair decided the tie' : ''}`;
}

/** Who voted how, for a roll call. Undefined for every other vote, and while nobody has voted. */
export function rollCall({ method, ballots }: VoteState, name: (participantId: string) => string): string | undefined {
  if (method !== 'rollCall' || Object.keys(ballots).length === 0) return undefined;
  return `Roll call: ${Object.entries(ballots).map(([voter, ballot]) => `${name(voter)}, ${'choice' in ballot ? choiceLabels[ballot.choice].toLowerCase() : ''}`).join('; ')}.`;
}

export function motionOutcome(motion: Motion): string {
  if (motion.status === 'withdrawn') return motion.completionReason ? `Withdrawn: ${motion.completionReason}` : 'Withdrawn';
  if (motion.status === 'tabled') return `Tabled: ${motion.completionReason}`;
  return motion.disposition ?? '';
}

export function clock(milliseconds: number): string {
  const seconds = Math.max(0, Math.round(milliseconds / 1_000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
}
