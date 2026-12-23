// @vitest-environment jsdom
import { cleanup, render, screen, waitFor, within } from '@testing-library/react';
import type { Minutes, Motion, VoteState } from '@subculture/roberts-rules-meeting-domain';
import { afterEach, describe, expect, it } from 'vitest';
import { MeetingActionError, type MeetingMinutes } from './meeting-actions';
import { MinutesPage } from './MinutesPage';

const at = (hour: number, minute: number) => new Date(2026, 11, 22, hour, minute).toISOString();
const motion = (value: Partial<Motion>): Motion => ({ id: 'm', text: 'Hold a picnic', moverId: 'ana', status: 'disposed', ...value }) as Motion;
const vote = (value: Partial<VoteState>): VoteState => ({ id: 'v', motionId: 'm', method: 'counted', status: 'recorded', ballots: {}, yes: 1, no: 1, abstain: 0, ...value }) as VoteState;
const nothing: Minutes = { recesses: [], quorum: { required: 2, changes: [] }, attendance: [], agenda: [], business: [] };
const record = (minutes: Partial<Minutes>): MeetingMinutes => ({
  minutes: { ...nothing, ...minutes },
  info: { title: 'December general meeting', organizationName: 'Example Chapter', names: { rosa: 'Rosa', eugene: 'Eugene', ana: 'Ana Ruiz', ben: 'Ben' } },
  officers: [{ participantId: 'rosa', role: 'chair' }, { participantId: 'eugene', role: 'secretary' }],
});
/** The page's text, one line for each paragraph, heading or list item. */
async function minutesOf(value: Partial<Minutes>): Promise<string[]> {
  render(<MinutesPage meetingId="m" action={{ minutes: async () => record(value) }}/>);
  const article = await screen.findByRole('article');
  return [...article.querySelectorAll('h1,h2,h3,p,li')].map((line) => line.textContent!.replace(/\s+/g, ' ').trim());
}
afterEach(cleanup);

describe('MinutesPage', () => {
  it('tells when the meeting sat and who came, by name', async () => {
    const lines = await minutesOf({
      openedAt: at(19, 0), adjournedAt: at(20, 30), recesses: [{ startedAt: at(19, 40), endedAt: at(19, 50) }], agenda: ['Reports'],
      quorum: { required: 2, atOpening: 1, changes: [{ at: at(19, 5), present: 2, met: true }] },
      attendance: [{ participantId: 'ana', role: 'delegate', arrivedAt: at(18, 50) }, { participantId: 'ben', role: 'delegate', arrivedAt: at(19, 5), leftAt: at(20, 0) }, { participantId: 'cam', role: 'alternate', alternateFor: 'ana', arrivedAt: at(18, 55) }],
    });
    await waitFor(() => expect(document.title).toBe('Draft minutes, December general meeting'));
    expect(lines).toEqual([
      'December general meeting', 'Example Chapter, Draft minutes, Tuesday, December 22, 2026', 'Chair: Rosa', 'Secretary: Eugene',
      'The chair called the meeting to order at 7:00 PM. 1 voting member was present, and quorum was 2, so there was no quorum.',
      'At 7:05 PM, 2 voting members were present, and there was a quorum.', 'The meeting was in recess from 7:40 PM to 7:50 PM.',
      'Agenda', 'Reports', 'Business', 'No motions were made.', 'The chair adjourned the meeting at 8:30 PM.',
      'Attendance', 'Voting members (2)', 'Ana Ruiz', 'Ben, arrived at 7:05 PM, left at 8:00 PM', 'Alternates (1)', 'cam, alternate for Ana Ruiz',
    ]);
  });

  it('says that the agenda changed', async () => {
    expect(await minutesOf({ agenda: ['Reports', 'Picnic'], agendaChanges: { adopted: ['Reports', 'Elections'], at: [at(19, 40), at(20, 5)] } }))
      .toContain('The agenda changed at 7:40 PM, 8:05 PM. It was adopted as: Reports; Elections.');
  });

  it('gives each motion its movers, changes, votes and outcome', async () => {
    const lines = await minutesOf({ openedAt: at(19, 0), quorum: { required: 1, atOpening: 2, changes: [] }, business: [
      { type: 'motion', entry: {
        motion: motion({ text: 'Hold a picnic in June', seconderId: 'ben', disposition: 'Rejected: 1 yes, 1 no, 0 abstaining' }), originalText: 'Hold a picnic',
        votes: [vote({ method: 'rollCall', result: 'rejected', ballots: { ana: { choice: 'yes' }, ben: { choice: 'no' } } as unknown as VoteState['ballots'] })],
        amendments: [{ motion: motion({ id: 'a', parentId: 'm', text: 'Add "in June"', moverId: 'ben', disposition: 'Adopted without objection' }), votes: [], amendments: [] }],
      } },
      { type: 'pointOfOrder', point: { id: 'p', text: 'The door is locked', raiserId: 'ben', motionId: 'm', raisedAt: at(19, 5), status: 'final', ruling: 'denied', rulingReason: 'It is open', appeal: { id: 'x', appellantId: 'ben', appealedAt: at(19, 6), status: 'decided', outcome: 'sustained', reason: 'Two to one' } } },
      { type: 'motion', entry: { motion: motion({ id: 's', text: 'Buy a tent', status: 'pendingSecond' }), votes: [], amendments: [] } },
      { type: 'motion', entry: { motion: motion({ id: 't', text: 'Buy a grill', seconderId: 'ben', status: 'active' }), votes: [vote({ status: 'open' })], amendments: [] } },
    ] });
    expect(lines.slice(lines.indexOf('Business') + 1)).toEqual([
      'Motion: Hold a picnic in June', 'Moved by Ana Ruiz, seconded by Ben. First proposed as: “Hold a picnic”',
      'Amendment: Add "in June"', 'Moved by Ben.', 'Adopted without objection.',
      'Roll call: Ana Ruiz, yes; Ben, no.', 'Rejected: 1 yes, 1 no, 0 abstaining.',
      'Point of order: The door is locked', 'Raised by Ben. The chair ruled that the point was not right: It is open.', 'Ben appealed the ruling. The ruling was kept: Two to one.',
      'Motion: Buy a tent', 'Moved by Ana Ruiz.', 'Not seconded.',
      'Motion: Buy a grill', 'Moved by Ana Ruiz, seconded by Ben.', 'Vote: No result was recorded.', 'Not decided.',
    ]);
    expect(screen.getByText(/The meeting is not over/)).toBeTruthy();
  });

  it('tells how a motion ended before it came back, and how it ended then', async () => {
    const lines = await minutesOf({ business: [
      { type: 'motion', entry: { motion: motion({ text: 'Hold a picnic', disposition: 'Rejected by voice vote' }), votes: [], amendments: [], earlier: [
        { motion: motion({ text: 'Hold a picnic', status: 'tabled', completionReason: 'Waiting for the budget' }), votes: [], reopenedAt: at(19, 40), how: 'takeUp' },
        { motion: motion({ text: 'Hold a picnic', disposition: 'Adopted: 2 yes, 1 no, 0 abstaining' }), votes: [vote({ method: 'rollCall', result: 'adopted', yes: 2, ballots: { ana: { choice: 'yes' } } as unknown as VoteState['ballots'] })], reopenedAt: at(20, 5), how: 'reconsider' },
      ] } },
      { type: 'motion', entry: { motion: motion({ id: 'r', text: 'Reconsider: Hold a picnic', reopens: { motionId: 'm', how: 'reconsider' }, disposition: 'Adopted by voice vote' }), votes: [], amendments: [] } },
    ] });
    expect(lines.slice(lines.indexOf('Business') + 1)).toEqual([
      'Motion: Hold a picnic', 'Moved by Ana Ruiz.',
      'Tabled: Waiting for the budget. The meeting took it up again at 7:40 PM.',
      'Roll call: Ana Ruiz, yes.', 'Adopted: 2 yes, 1 no, 0 abstaining. The meeting agreed to reconsider it at 8:05 PM.',
      'Rejected by voice vote.',
      'Motion to bring one back: Reconsider: Hold a picnic', 'Moved by Ana Ruiz.', 'Adopted by voice vote.',
    ]);
  });

  it('says why there is nothing to show', async () => {
    const refuse = (code: string) => { cleanup(); render(<MinutesPage meetingId="m" action={{ minutes: async () => { throw new MeetingActionError(code); } }}/>); };
    refuse('ROLE_FORBIDDEN');
    expect(await screen.findByText('Only the chair and the secretary can draft the minutes.')).toBeTruthy();
    expect(within(screen.getByRole('main')).getByRole('link', { name: 'Go to the meeting' }).getAttribute('href')).toBe('/meetings/m');
    refuse('AUTHENTICATION_REQUIRED');
    expect(await screen.findByText(/Enter the meeting first/)).toBeTruthy();
  });
});
