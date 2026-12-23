// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { createInitialState, decide, reduce, viewState, type MeetingCommand, type MeetingRole, type MeetingState, type RulesProfile } from '@subculture/roberts-rules-meeting-domain';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { JoinRequests } from '../meeting-actions';
import { FloorPage } from './FloorPage';
import type { Desk } from './Joining';

const rules: RulesProfile = {
  id: 'chapter', version: 1, quorum: { type: 'fixed', minimum: 2 }, debate: { defaultDurationSeconds: 600, speakerSeconds: 120 },
  voteMethods: ['counted', 'rollCall', 'weighted', 'plurality', 'rankedChoice'], motionThreshold: { numerator: 1, denominator: 2, basis: 'votesCast' },
  thresholds: { twoThirds: { numerator: 2, denominator: 3, basis: 'votesCast' } }, tiePolicy: 'chairDecides',
};
const roles: Record<string, MeetingRole> = { chair: 'chair', secretary: 'secretary', ana: 'delegate', ben: 'delegate', cam: 'delegate', dee: 'observer' };

let requests: JoinRequests;
let asked: unknown[][];
const record = (kind: string) => async (...args: unknown[]) => { asked.push([kind, ...args]); return true; };
const desk: Desk = { link: 'https://meetings.example.org/meetings/m', load: async () => requests, setOpen: record('setOpen'), admit: record('admit'), refuse: record('refuse'), refuseAll: record('refuseAll'), add: record('add'), remove: record('remove') };
const info = { title: null, organizationName: 'Example Chapter', names: {} };

let profile: RulesProfile;
let state: MeetingState;
let count: number;
let viewer: string;
let refused: string[];
let page: ReturnType<typeof render>;

/** The page as one person sees it, holding only what their browser gets, with the real rules deciding every command. */
const view = (at: Desk = desk) => <FloorPage desk={at} state={viewState(state, viewer)} profile={profile} me={{ actorId: viewer, role: roles[viewer]! }} info={info} clockOffset={0} disabled={false}
  connection="live" onDismiss={() => undefined} onLeave={async () => true} send={async (command) => as(viewer, command)}/>;
function as(actorId: string, command: MeetingCommand): boolean {
  count += 1;
  const decision = decide(profile, state, { id: `c${count}`, expectedVersion: state.version, actorId, role: roles[actorId]!, occurredAt: new Date(Date.now() + count).toISOString(), command });
  if (!decision.accepted) { refused.push(`${command.type}: ${decision.explanation}`); return false; }
  for (const event of decision.events) state = reduce(state, event);
  page?.rerender(view());
  return true;
}
function look(actorId: string) { viewer = actorId; page?.unmount(); page = render(view()); }
const button = (name: string | RegExp) => screen.queryByRole('button', { name });
async function press(name: string | RegExp) { await act(async () => { fireEvent.click(screen.getByRole('button', { name })); }); }
async function fill(form: string, values: Record<string, string>) {
  for (const [label, value] of Object.entries(values)) fireEvent.change(within(screen.getByRole('form', { name: form })).getByLabelText(label), { target: { value } });
  await act(async () => { fireEvent.submit(screen.getByRole('form', { name: form })); });
}

beforeEach(() => {
  profile = rules; state = createInitialState(rules); count = 0; refused = []; requests = { open: true, waiting: [] }; asked = []; viewer = 'chair'; page = undefined as never;
  as('chair', { type: 'InitializeMeeting', meetingId: 'm1' });
  for (const participantId of ['ana', 'ben', 'cam']) as('secretary', { type: 'CheckInParticipant', participantId, participantRole: 'delegate' });
});
afterEach(() => { cleanup(); expect(refused).toEqual([]); });
const open = () => as('chair', { type: 'OpenMeeting' });
const motion = () => { open(); as('ana', { type: 'IntroduceMotion', motionId: 'm', text: 'Hold a picnic' }); as('ben', { type: 'SecondMotion', motionId: 'm' }); };

describe('FloorPage', () => {
  it('takes a motion from the member who makes it to the recorded decision', async () => {
    look('chair'); await press('Open the meeting');
    look('ana'); await press('Make a motion'); await fill('Make a motion', { 'What should the meeting decide?': 'Hold a picnic' });
    expect(screen.getByText('Hold a picnic')).toBeTruthy(); expect(button('Second this')).toBeNull();
    look('ben'); await press('Second this');
    await press('Ask to speak for');
    look('chair'); await press('Open debate'); await fill('Open debate', { Minutes: '5' });
    await press('Call on ben'); expect(screen.getByText(/is speaking for/)).toBeTruthy();
    expect(button('Open a vote')).toBeNull();
    await press('Close debate early'); await fill('Close debate early', {});
    await press('Open a vote'); await fill('Open a vote', { 'Needed to pass': 'twoThirds' });
    for (const [person, choice] of [['ana', 'Yes'], ['ben', 'Yes'], ['cam', 'No']] as const) {
      look(person); fireEvent.click(screen.getByLabelText(choice)); await press('Cast my vote');
      expect(screen.getByText(/A ballot cannot be changed/).textContent).toContain(`You voted: ${choice}`);
    }
    look('chair'); expect(screen.getByText(/3 of 3 have voted/)).toBeTruthy();
    await press('Close voting'); await press('Announce the result');
    expect(screen.getByText('Adopted: 2 yes, 1 no, 0 abstaining')).toBeTruthy();
    await press('Finish this motion');
    expect(state.motions[Object.keys(state.motions)[0]!]).toMatchObject({ status: 'disposed', result: 'adopted' });
    expect(within(screen.getByRole('region', { name: 'Decided so far' })).getByText('Adopted: 2 yes, 1 no, 0 abstaining')).toBeTruthy();
  });

  it('offers each person only what the rules allow', () => {
    motion();
    look('dee'); expect(screen.queryByRole('region', { name: 'What you can do' })).toBeNull(); expect(screen.queryByRole('region', { name: 'Run the meeting' })).toBeNull();
    look('chair'); expect(button(/Ask to speak/)).toBeNull(); expect(button('Make a motion')).toBeNull(); expect(button('Open a vote')).toBeTruthy();
    look('ana'); expect(button('Ask to speak for')).toBeTruthy(); expect(button('Open a vote')).toBeNull(); expect(button(/Check out/)).toBeNull();
    as('chair', { type: 'OpenVote', voteId: 'v', motionId: 'm', method: 'counted' });
    look('dee'); expect(button('Cast my vote')).toBeNull();
    look('secretary'); expect(button('Close voting')).toBeNull(); expect(button('Check out ana')).toBeTruthy();
  });

  it('changes the motion when an amendment passes', async () => {
    motion(); look('cam');
    await press('Propose an amendment');
    await fill('Propose an amendment', { 'What do you want to change?': 'Add music', 'The full motion with your change': 'Hold a picnic with music' });
    expect(screen.getByRole('heading', { name: 'Proposed amendment' })).toBeTruthy(); expect(screen.getByText('Hold a picnic with music')).toBeTruthy();
    as('ben', { type: 'SecondMotion', motionId: state.motionStack.at(-1)! });
    look('chair'); await press('Decide without a ballot'); await fill('Decide without a ballot', { Result: 'Adopted by unanimous consent' });
    expect(within(screen.getByRole('region', { name: 'Motion' })).getByText('Hold a picnic with music')).toBeTruthy();
  });

  it('lets the chair decide a tie', async () => {
    motion(); as('chair', { type: 'OpenVote', voteId: 'v', motionId: 'm', method: 'counted' });
    as('ana', { type: 'CastVote', voteId: 'v', choice: 'yes' }); as('ben', { type: 'CastVote', voteId: 'v', choice: 'no' });
    look('chair'); await press('Close voting'); await press('Announce the result');
    expect(button('Finish this motion')).toBeNull();
    await press('Break the tie: reject'); await press('Finish this motion');
    expect(state.motions.m).toMatchObject({ result: 'rejected' });
  });

  it.each([
    ['plurality', () => fireEvent.click(screen.getByLabelText('Park')), { optionId: 'Park' }],
    ['rankedChoice', () => { fireEvent.click(screen.getByRole('button', { name: /Beach/ })); fireEvent.click(screen.getByRole('button', { name: /Park/ })); }, { ranking: ['Beach', 'Park'] }],
  ] as const)('runs a %s vote', async (method, choose, ballot) => {
    motion(); look('chair');
    await press('Open a vote'); fireEvent.change(screen.getByLabelText('How to vote'), { target: { value: method } });
    await fill('Open a vote', { Options: 'Park\n\n Beach \nPark' });
    look('ana'); choose(); await press('Cast my vote');
    const vote = Object.values(state.votes)[0]!;
    expect(vote.optionIds).toEqual(['Park', 'Beach']); expect(vote.ballots.ana).toMatchObject(ballot);
    look('chair'); await press('Close voting'); await press('Announce the result'); await press('Finish this motion');
    expect(state.motions.m!.disposition).toMatch(/^Selected: /);
  });

  it('shows how each person voted in a roll call, and in no other vote', () => {
    motion(); as('chair', { type: 'OpenVote', voteId: 'v', motionId: 'm', method: 'rollCall' });
    look('ana'); expect(screen.getByText(/everyone sees how you vote/)).toBeTruthy();
    as('ana', { type: 'CastVote', voteId: 'v', choice: 'yes' }); as('ben', { type: 'CastVote', voteId: 'v', choice: 'no' });
    look('dee'); expect(screen.getByText('Roll call: ana, yes; ben, no.')).toBeTruthy();
    for (const type of ['CloseVote', 'RecordVoteOutcome'] as const) as('chair', { type, voteId: 'v' });
    as('chair', { type: 'BreakTie', voteId: 'v', result: 'rejected' }); as('chair', { type: 'DisposeMotion', motionId: 'm', disposition: 'Rejected' });
    as('ana', { type: 'IntroduceMotion', motionId: 'n', text: 'Buy a tent' }); as('ben', { type: 'SecondMotion', motionId: 'n' });
    as('chair', { type: 'OpenVote', voteId: 'w', motionId: 'n', method: 'counted' });
    look('ana'); expect(screen.getByText(/The others see that you voted, but not how/)).toBeTruthy();
    as('ana', { type: 'CastVote', voteId: 'w', choice: 'yes' });
    look('dee'); expect(screen.getByText(/1 of 3 have voted/)).toBeTruthy(); expect(screen.queryByText(/Roll call/)).toBeNull();
  });

  it('gives each member their own number of votes', async () => {
    motion(); look('chair');
    await press('Open a vote'); fireEvent.change(screen.getByLabelText('How to vote'), { target: { value: 'weighted' } });
    await fill('Open a vote', { ben: '3' });
    expect(Object.values(state.votes)[0]!.weights).toEqual({ ana: 1, ben: 3, cam: 1 });
  });

  it('handles a point of order and an appeal, and says plainly what the outcome means', async () => {
    motion(); look('ana'); await press('Raise a point of order'); await fill('Raise a point of order', { 'Which rule is not being followed?': 'Notice was not given' });
    look('chair'); await press('Rule on the point of order'); await fill('Rule on the point of order', { Ruling: 'denied', Reason: 'It was in the call' });
    look('ben'); await press("Appeal the chair's ruling"); await fill("Appeal the chair's ruling", {});
    look('secretary'); const form = "Record the meeting's decision on the appeal";
    await press(form); await fill(form, { Decision: 'overturned' });
    expect(Object.values(state.pointsOfOrder)[0]).toMatchObject({ appeal: { outcome: 'overturned' } });
    expect(screen.getByText(/The ruling was overturned/)).toBeTruthy();
  });

  it('runs a report and a point of order while there is no motion', async () => {
    open(); look('ana'); await press('Ask to speak'); expect(button('Ask to speak for')).toBeNull(); expect(button('Stop asking to speak')).toBeTruthy();
    look('chair'); await press('Call on ana'); expect(screen.getByText(/is speaking:/)).toBeTruthy(); expect(button("End the speaker's turn")).toBeTruthy();
    look('ben'); expect(button('I am done speaking')).toBeNull();
    await press('Raise a point of order'); await fill('Raise a point of order', { 'Which rule is not being followed?': 'I cannot hear the report' });
    expect(button('Make a motion')).toBeNull();
    look('chair'); await press('Rule on the point of order'); await fill('Rule on the point of order', { Ruling: 'upheld', Reason: 'Please speak up' });
    expect(screen.getByText(/The chair agreed with the point: Please speak up/)).toBeTruthy();
    look('ana'); await press('I am done speaking'); expect(state.speaker).toBeNull();
    look('ben'); await press('Make a motion'); await fill('Make a motion', { 'What should the meeting decide?': 'Accept the report' });
    expect(screen.queryByText(/I cannot hear the report/)).toBeNull(); expect(screen.queryByText('Waiting to speak')).toBeNull();
  });

  it('checks people in and out, and seats an alternate', async () => {
    open(); as('secretary', { type: 'CheckInParticipant', participantId: 'alt', participantRole: 'alternate', alternateFor: 'cam' }); look('secretary');
    expect(button('Let vote')).toBeNull();
    await press('Check out cam'); await press('Let vote');
    expect(state.attendance.alt).toMatchObject({ active: true, alternateFor: 'cam' });
    await press('Check in cam'); expect(state.attendance.alt!.active).toBe(false);
  });

  it('lets people in with one press, or with another part or office', async () => {
    requests = { open: true, waiting: [{ id: 'r1', name: 'Dee Lopez', askedAt: '' }, { id: 'r2', name: 'ana', askedAt: '' }] };
    open(); look('secretary');
    expect(await screen.findByText('2 people are waiting to join')).toBeTruthy();
    await press('Let in as a voting member: Dee Lopez');
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Other choices' })[0]!); });
    await fill('Other choices', { 'Takes part as': 'alternate', 'If an alternate, for whom?': 'cam', Office: 'teller' });
    await press('Refuse: Dee Lopez');
    await act(async () => { fireEvent.click(screen.getAllByRole('button', { name: 'Other choices' })[0]!); });
    await fill('Other choices', { 'Coming back?': 'ben' });
    expect(asked).toEqual([
      ['admit', 'r1', { name: 'Dee Lopez', seat: 'delegate' }], ['admit', 'r1', { name: 'Dee Lopez', seat: 'alternate', alternateFor: 'cam', office: 'teller' }],
      ['refuse', 'r1'], ['admit', 'r1', { participantId: 'ben' }],
    ]);
  });

  it('offers the seat back to someone who asks again under their name', async () => {
    requests = { open: true, waiting: [
      { id: 'r1', name: 'ANA RUIZ', askedAt: '', seat: { participantId: 'ana', role: 'delegate', status: 'left' } }, { id: 'r2', name: 'Rosa', askedAt: '', seat: { participantId: 'chair', role: 'chair', status: 'here' } },
      { id: 'r3', name: 'Eugene', askedAt: '', seat: { participantId: 'secretary', role: 'secretary', status: 'here' } }] };
    look('secretary');
    await screen.findByText('3 people are waiting to join');
    expect(screen.getByText(/had a place as voting member, and left or was removed/)).toBeTruthy();
    expect(screen.getByText(/has a place as chair, and is here now/)).toBeTruthy();
    expect(screen.getByText(/This is your own name/)).toBeTruthy(); expect(button(/^Let.*: Eugene/)).toBeNull();
    await press('Let back in as voting member: ANA RUIZ'); await press('Let back in as chair: Rosa');
    expect(asked).toEqual([['admit', 'r1', { participantId: 'ana' }], ['admit', 'r2', { participantId: 'chair' }]]);
  });

  it('keeps keyboard focus at the door while people are let in or refused', async () => {
    const [dee, eli, fay] = ['Dee', 'Eli', 'Fay'].map((name) => ({ id: name, name, askedAt: '' }));
    requests = { open: true, waiting: [dee!, eli!, fay!] };
    look('secretary'); await screen.findByText('3 people are waiting to join');
    screen.getByRole('button', { name: 'Let in as a voting member: Dee' }).focus();
    requests = { open: true, waiting: [eli!, fay!] }; await press('Let in as a voting member: Dee');
    expect(document.activeElement?.textContent).toBe('Eli');
    await press('Refuse everyone waiting'); requests = { open: true, waiting: [] }; await press('Refuse all 2');
    expect(asked.at(-1)).toEqual(['refuseAll']); expect(document.activeElement?.textContent).toContain('Nobody is waiting.');
  });

  it('shows who waits when each answer takes longer than the pause between questions', async () => {
    vi.useFakeTimers();
    try {
      requests = { open: true, waiting: [{ id: 'r1', name: 'Dee', askedAt: '' }] };
      const load = vi.fn(async () => { await new Promise((resolve) => setTimeout(resolve, 4_500)); return requests; });
      viewer = 'secretary'; page = render(view({ ...desk, load }));
      await act(() => vi.advanceTimersByTimeAsync(4_600));
      expect(screen.getByText('1 person is waiting to join')).toBeTruthy(); expect(load).toHaveBeenCalledTimes(1);
      await act(() => vi.advanceTimersByTimeAsync(4_000)); expect(load).toHaveBeenCalledTimes(2);
    } finally { vi.useRealTimers(); }
  });

  it('opens and closes the door, shares the link, and adds and removes people', async () => {
    requests = { open: false, waiting: [] };
    look('chair'); await screen.findByText('Nobody new can ask to join.');
    await press('Let people ask to join');
    expect((screen.getByLabelText('Meeting link') as HTMLInputElement).value).toBe(desk.link);
    expect(screen.getByRole('img', { name: 'QR code of the meeting link', hidden: true })).toBeTruthy();
    await press('Add someone without a device'); await fill('Add someone without a device', { Name: 'Eli' });
    await press('Remove someone'); await fill('Remove someone', { 'Who?': 'ben' });
    expect(asked).toEqual([['setOpen', true], ['add', { name: 'Eli', seat: 'delegate' }], ['remove', 'ben']]);
    look('ana'); expect(screen.queryByRole('region', { name: 'People joining' })).toBeNull();
  });

  it('lets a secretary who is a member vote, and a chair vote but not debate', async () => {
    motion();
    for (const officer of ['secretary', 'chair']) { look(officer); await press('Count me as a voting member'); expect(button('Count me as a voting member')).toBeNull(); }
    expect(state.quorum.present).toBe(5);
    look('secretary'); expect(button('Ask to speak for')).toBeTruthy();
    look('chair'); expect(button('Ask to speak for')).toBeNull();
    as('chair', { type: 'OpenVote', voteId: 'v', motionId: 'm', method: 'counted' });
    expect(button('Cast my vote')).toBeTruthy();
  });

  it('lets the chair of a small body move and speak', async () => {
    profile = { ...rules, debate: { ...rules.debate, chairTakesPart: true } };
    open(); look('chair'); expect(button('Make a motion')).toBeNull();
    expect(screen.getByText('You will count toward quorum and can vote, make motions and speak.')).toBeTruthy();
    as('secretary', { type: 'CheckInParticipant', participantId: 'chair', participantRole: 'delegate' });
    await press('Make a motion'); await fill('Make a motion', { 'What should the meeting decide?': 'Hold a picnic' });
    expect(button('Withdraw my motion')).toBeNull(); expect(button('Raise a point of order')).toBeNull();
    as('ana', { type: 'SecondMotion', motionId: state.motionStack[0]! });
    await press('Ask to speak for'); await press('Call on You');
    expect(state.speaker).toMatchObject({ participantId: 'chair' });
    expect(button('I am done speaking')).toBeNull(); await press("End the speaker's turn");
    expect(state.speaker).toBeNull();
  });

  it('lets a member bring back a tabled motion, and one who won reconsider a decision', async () => {
    motion(); as('chair', { type: 'TableMotion', motionId: 'm', reason: 'Too late today' });
    look('cam'); await press('Move to take this up again: Hold a picnic');
    expect(screen.getByRole('heading', { name: 'Motion to bring one back' })).toBeTruthy(); expect(screen.getByText(/takes up this motion where it left off/)).toBeTruthy();
    look('ana'); await press('Second this');
    look('chair'); expect(button('Set the motion aside')).toBeNull();
    await press('Decide without a ballot'); await fill('Decide without a ballot', { Result: 'Adopted by voice vote' });
    expect(state.motionStack).toEqual(['m']);
    as('chair', { type: 'OpenVote', voteId: 'v', motionId: 'm', method: 'counted' });
    for (const [person, choice] of [['ana', 'yes'], ['ben', 'yes'], ['cam', 'no']] as const) as(person, { type: 'CastVote', voteId: 'v', choice });
    for (const type of ['CloseVote', 'RecordVoteOutcome'] as const) as('chair', { type, voteId: 'v' });
    look('chair'); await press('Finish this motion');
    look('cam'); expect(button(/^Move to reconsider this/)).toBeNull();
    look('ben'); await press('Move to reconsider this: Hold a picnic'); as('ana', { type: 'SecondMotion', motionId: state.motionStack[0]! });
    look('chair'); await press('Open a vote'); expect(screen.getByText(/Needed to pass: a majority/)).toBeTruthy(); expect(screen.queryByRole('option', { name: 'Choose one option' })).toBeNull();
    await fill('Open a vote', {});
    as('ana', { type: 'CastVote', voteId: Object.keys(state.votes)[1]!, choice: 'yes' });
    await press('Close voting'); await press('Announce the result'); await press('Finish this motion');
    look('cam'); expect(screen.getByRole('heading', { name: 'Motion' })).toBeTruthy(); expect(screen.queryByText(/have voted/)).toBeNull();
    look('chair'); expect(button('Open a vote')).toBeTruthy();
  });

  it('sets the agenda from plain lines and moves through it', async () => {
    open(); look('chair'); await press('Set the agenda'); await fill('Set the agenda', { 'Agenda items': 'Reports\nNew business' });
    await press('Next agenda item');
    expect(screen.getByText('New business').closest('li')!.getAttribute('aria-current')).toBe('step');
  });

  it('lets the chair correct the record, and tells everyone why', async () => {
    motion(); look('chair');
    await press('Correct the record: Hold a picnic');
    await fill('Correct the record: Hold a picnic', { 'The motion': 'Hold a picnic in June', 'What was wrong': 'The month was missing' });
    expect(screen.getByText('Hold a picnic in June')).toBeTruthy();
    look('ana'); expect(screen.getByText('Corrected by the chair: The month was missing')).toBeTruthy(); expect(button(/^Correct/)).toBeNull();
    as('chair', { type: 'OpenVote', voteId: 'v', motionId: 'm', method: 'counted' });
    look('chair'); expect(button(/^Correct the record/)).toBeNull();
    as('ana', { type: 'CastVote', voteId: 'v', choice: 'yes' });
    await press('Close voting'); await press('Announce the result'); await press('Finish this motion');
    await press('Correct the record: Hold a picnic in June');
    await fill('Correct the record: Hold a picnic in June', { 'How it ended': 'Adopted, 1 to 0', 'What was wrong': 'No numbers' });
    expect(state.motions.m).toMatchObject({ text: 'Hold a picnic in June', disposition: 'Adopted, 1 to 0', result: 'adopted' });
    expect(state.corrections).toHaveLength(2);
    as('chair', { type: 'AdoptAgenda', items: [{ id: 'a', title: 'Reprots' }] });
    await press('Correct a title'); await fill('Correct a title', { 'Correct title': 'Reports', 'What was wrong': 'Spelling' });
    expect(state.agenda[0]!.title).toBe('Reports');
    as('chair', { type: 'AdjournMeeting' }); expect(button('Correct the record: Hold a picnic in June')).toBeTruthy();
  });

  it('changes the items that are still to come, and keeps the ones that stay', async () => {
    open(); look('chair'); await press('Set the agenda'); expect(button('Change the agenda')).toBeNull();
    await fill('Set the agenda', { 'Agenda items': 'Reports\nElections\nPicnic' });
    const picnic = state.agenda[2]!.id;
    await press('Change the agenda'); expect((screen.getByLabelText('Items still to come') as HTMLTextAreaElement).value).toBe('Elections\nPicnic');
    await fill('Change the agenda', { 'Items still to come': 'Picnic\nBudget' });
    expect(state.agenda.map(({ title }) => title)).toEqual(['Reports', 'Picnic', 'Budget']); expect(state.agenda[1]!.id).toBe(picnic);
    look('ana'); expect(button('Change the agenda')).toBeNull();
  });

  it('calls the meeting and its people by name', () => {
    open(); as('ana', { type: 'IntroduceMotion', motionId: 'm', text: 'Hold a picnic' });
    page = render(<FloorPage desk={desk} state={state} profile={rules} info={{ title: 'December general meeting', organizationName: 'Example Chapter', names: { ana: 'Ana Ruiz' } }} me={{ actorId: 'ben', role: 'delegate' }}
      clockOffset={0} disabled={false} connection="live" onDismiss={() => undefined} onLeave={async () => true} send={async () => false}/>);
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('December general meeting');
    expect(screen.getByText('Example Chapter')).toBeTruthy();
    expect(screen.getByText(/Moved by Ana Ruiz/)).toBeTruthy();
    // Someone without a name, such as a person an operator enrolled, still shows as something.
    expect(within(screen.getByRole('region', { name: 'People' })).getByText('cam')).toBeTruthy();
  });

  it('says why the meeting cannot act without quorum', async () => {
    open(); as('secretary', { type: 'CheckOutParticipant', participantId: 'ana' }); as('secretary', { type: 'CheckOutParticipant', participantId: 'ben' });
    look('cam'); expect(screen.getByText(/There is no quorum/).textContent).toContain('1 voting members are here and 2 are needed');
    expect(button('Make a motion')).toBeNull();
  });

  it('keeps what was typed when a command is not accepted, and returns focus when a form closes', async () => {
    open(); viewer = 'ana';
    page = render(<FloorPage desk={desk} state={state} profile={rules} me={{ actorId: 'ana', role: 'delegate' }} info={info} clockOffset={0} disabled={false} connection="reconnecting" onDismiss={() => undefined} onLeave={async () => true} send={async () => false}/>);
    expect(screen.getByText(/What you see may be out of date/)).toBeTruthy();
    await press('Make a motion'); await fill('Make a motion', { 'What should the meeting decide?': 'Hold a picnic' });
    expect((screen.getByLabelText('What should the meeting decide?') as HTMLTextAreaElement).value).toBe('Hold a picnic');
    await press('Cancel'); await waitFor(() => expect(document.activeElement).toBe(button('Make a motion')));
  });
});
