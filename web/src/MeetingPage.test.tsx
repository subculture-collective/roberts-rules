// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createInitialState, type MeetingRole } from '@subculture/roberts-rules-meeting-domain';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MeetingActionError, type JoinRequests, type JoinView } from './meeting-actions';
import type { Projection } from './meeting-client';
import { MeetingPage, meetingIdFromPath, type MeetingIdentity, type MeetingPageClients } from './MeetingPage';

const meetingId = '00000000-0000-4000-8000-000000000600';
const profile = { id: 'browser', version: 1, quorum: { type: 'fixed' as const, minimum: 1 }, debate: { defaultDurationSeconds: 60 }, voteMethods: ['counted'] as const, motionThreshold: { numerator: 1, denominator: 2, basis: 'votesCast' as const }, tiePolicy: 'motionFails' as const, overrides: { quorumIndependentActions: [] } };
const state = { ...createInitialState(profile), phase: 'open' as const, version: 2, quorum: { met: true, present: 2, required: 1 } };
const info = { title: null, organizationName: null, names: {} };
afterEach(cleanup);

const door: JoinView = { admitted: false, doors: 'open', request: 'none', name: null, title: 'December general meeting', organizationName: null };
const unauthenticated = async () => { throw new MeetingActionError('AUTHENTICATION_REQUIRED'); };
const proof = { code: 'c'.repeat(43), verifier: 'v'.repeat(43) };
function clients(current: () => Promise<{meetingId:string;actorId:string;role:MeetingRole}>, identityEnabled = false) {
  let listener: ((projection: Projection) => void) | undefined;
  return {
    action: {
      current,
      redeem: vi.fn(async () => ({ meetingId, actorId: 'chair-1', role: 'chair' as MeetingRole })),
      signIn: vi.fn(async () => ({ meetingId, actorId: 'delegate-1', role: 'delegate' as MeetingRole })),
      identityConfig: vi.fn(async () => identityEnabled ? { enabled: true as const, foundationBaseUrl: 'https://foundation.example.org' } : { enabled: false as const }),
      revoke: vi.fn(async () => undefined),
      join: vi.fn(async () => door), askToJoin: vi.fn(async () => undefined),
      joinRequests: vi.fn(async (): Promise<JoinRequests> => ({ open: true, waiting: [] })), setDoors: vi.fn(async () => undefined), refuse: vi.fn(async () => undefined), refuseAll: vi.fn(async () => undefined),
      admit: vi.fn<MeetingPageClients['action']['admit']>(async () => ({ accepted: true, events: [] })), addPerson: vi.fn(async () => ({ accepted: true as const, events: [] })), removePerson: vi.fn(async () => ({ accepted: true as const, events: [] })),
      submit: vi.fn<MeetingPageClients['action']['submit']>(async () => ({ accepted: true, events: [] })),
    },
    projection: {
      start: vi.fn(async () => undefined), stop: vi.fn(),
      subscribe: (next: (projection: Projection) => void) => { listener = next; next({ status: 'live', state, profile, info, clockOffset: 0 }); return () => undefined; },
    },
    end: () => act(() => listener?.({ status: 'ended', state, profile, info, clockOffset: 0 })),
  } satisfies MeetingPageClients & { end: () => void };
}

describe('MeetingPage', () => {
  it('accepts only a UUID meeting route', () => {
    expect(meetingIdFromPath(`/meetings/${meetingId}`)).toBe(meetingId);
    expect(meetingIdFromPath('/meetings/not-a-meeting')).toBeNull();
    expect(meetingIdFromPath('/')).toBeNull();
  });

  it('restores a current session and renders role-aware live controls', async () => {
    render(<MeetingPage meetingId={meetingId} clients={clients(async()=>({meetingId,actorId:'chair-1',role:'chair'}))}/>);
    expect(screen.getByText('Opening the meeting')).toBeTruthy();
    await screen.findByText(/In session/);
    expect(screen.getByRole('button', { name: 'Recess' })).toBeTruthy();
  });

  it('enters by a personal link only when the person asks, and forgets the link after', async () => {
    const current = vi.fn(unauthenticated);
    const value = clients(current);
    render(<MeetingPage meetingId={meetingId} clients={value} linkToken="single-use-secret-token"/>);
    const enter = screen.getByRole('button', { name: 'Enter meeting' });
    expect(screen.queryByLabelText('Enrollment token')).toBeNull();
    expect(value.action.redeem).not.toHaveBeenCalled();
    await act(async () => enter.click());
    expect(value.action.redeem).toHaveBeenCalledWith('single-use-secret-token');
    await screen.findByText(/In session/);
    value.end();
    expect(await screen.findByLabelText('Enrollment token')).toBeTruthy();
  });

  it('lets someone back in when they open their used link on the same device, and nobody else', async () => {
    const used = async () => { throw new MeetingActionError('ENROLLMENT_INVALID'); };
    const open = async (current: Parameters<typeof clients>[0]) => {
      cleanup();
      const value = clients(current);
      value.action.redeem = vi.fn(used);
      render(<MeetingPage meetingId={meetingId} clients={value} linkToken="single-use-secret-token"/>);
      await act(async () => screen.getByRole('button', { name: 'Enter meeting' }).click());
    };
    await open(async () => ({ meetingId, actorId: 'chair-1', role: 'chair' }));
    await screen.findByText(/In session/);
    await open(unauthenticated);
    expect(screen.getByText('This link was already used, or it expired. You can ask to join instead.')).toBeTruthy();
    expect(await screen.findByRole('button', { name: 'Ask to join' })).toBeTruthy();
  });

  it('redeems a pasted token, clears it, and logs out', async () => {
    const value=clients(async()=>{throw Object.assign(new Error('AUTHENTICATION_REQUIRED'),{code:'AUTHENTICATION_REQUIRED'})});
    render(<MeetingPage meetingId={meetingId} clients={value}/>);
    const input=await screen.findByLabelText('Enrollment token') as HTMLInputElement;
    fireEvent.change(input,{target:{value:'single-use-secret-token'}});fireEvent.submit(input.closest('form')!);
    await screen.findByText(/In session/);expect(input.value).toBe('');
    await act(async()=>screen.getByRole('button',{name:'Leave'}).click());await act(async()=>screen.getByRole('button',{name:'Leave the meeting'}).click());
    await waitFor(()=>expect(screen.getByLabelText('Enrollment token')).toBeTruthy());
    expect(value.action.revoke).toHaveBeenCalledOnce();expect(value.projection.stop).toHaveBeenCalled();
  });

  it('asks to join by name, waits, and enters once someone lets the person in', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      let admitted = false;
      const value = clients(async () => { if (!admitted) return unauthenticated(); return { meetingId, actorId: 'ana', role: 'delegate' }; });
      render(<MeetingPage meetingId={meetingId} clients={value}/>);
      await screen.findByRole('heading', { name: 'December general meeting' });
      fireEvent.change(screen.getByLabelText('Your name'), { target: { value: ' Ana Ruiz ' } });
      value.action.join.mockResolvedValue({ ...door, request: 'waiting', name: 'Ana Ruiz' });
      await act(async () => screen.getByRole('button', { name: 'Ask to join' }).click());
      expect(value.action.askToJoin).toHaveBeenCalledWith('Ana Ruiz');
      expect((await screen.findByText(/You asked to join as/)).textContent).toBe('You asked to join as Ana Ruiz.');
      admitted = true;
      value.action.join.mockResolvedValue({ ...door, admitted: true });
      await act(async () => vi.advanceTimersByTimeAsync(3_000));
      await screen.findByText(/In session/);
    } finally { vi.useRealTimers(); }
  });

  it('lets someone who waits change their name or keep it, and keeps their place when the door closes', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const value = clients(unauthenticated);
      value.action.join.mockResolvedValue({ ...door, request: 'waiting', name: 'Ana' });
      render(<MeetingPage meetingId={meetingId} clients={value}/>);
      const press = async (name: string) => act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
      await screen.findByText(/You asked to join as/);
      await press('Change my name'); await press('Cancel');
      expect(document.activeElement?.textContent).toBe('Change my name'); expect(value.action.askToJoin).not.toHaveBeenCalled();
      await press('Change my name'); fireEvent.change(screen.getByLabelText('Your name'), { target: { value: 'Ana Ruiz' } });
      value.action.join.mockResolvedValue({ ...door, request: 'waiting', name: 'Ana Ruiz' });
      await press('Ask with this name');
      expect(value.action.askToJoin).toHaveBeenCalledWith('Ana Ruiz');
      await press('Change my name'); value.action.join.mockResolvedValue({ ...door, doors: 'closed', request: 'waiting', name: 'Ana Ruiz' });
      await act(async () => vi.advanceTimersByTimeAsync(3_000));
      expect(screen.getByText(/You asked to join as/).textContent).toBe('You asked to join as Ana Ruiz.');
      expect(screen.queryByLabelText('Your name')).toBeNull(); expect(screen.queryByText(/not letting people in/)).toBeNull();
      // Every change is announced from the same region.
      const region = screen.getByText(/You asked to join as/).closest('[role=status]');
      value.action.join.mockResolvedValue({ ...door, request: 'refused', name: 'Ana Ruiz' });
      await act(async () => vi.advanceTimersByTimeAsync(3_000));
      expect(screen.getByText(/You were not let in/).closest('[role=status]')).toBe(region);
    } finally { vi.useRealTimers(); }
  });

  it('says why someone cannot ask to join', async () => {
    const show = async (view: Partial<JoinView>) => { cleanup(); const value = clients(unauthenticated); value.action.join.mockResolvedValue({ ...door, ...view }); render(<MeetingPage meetingId={meetingId} clients={value}/>); await screen.findByRole('heading', { name: 'December general meeting' }); return value; };
    await show({ doors: 'closed' }); expect(screen.getByText(/not letting people in right now/)).toBeTruthy(); expect(screen.queryByLabelText('Your name')).toBeNull();
    await show({ doors: 'over' }); expect(screen.getByText('This meeting has ended.')).toBeTruthy();
    const refused = await show({ request: 'refused', name: 'Ana' }); expect(screen.getByText(/You were not let in/)).toBeTruthy();
    refused.action.askToJoin.mockRejectedValueOnce(new MeetingActionError('JOINING_FULL'));
    expect((screen.getByLabelText('Your name') as HTMLInputElement).value).toBe('Ana');
    await act(async () => screen.getByRole('button', { name: 'Ask to join' }).click());
    expect(screen.getByText('Too many people are waiting. Try again in a few minutes.')).toBeTruthy();
    cleanup();
    const nowhere = clients(unauthenticated); nowhere.action.join.mockRejectedValue(new MeetingActionError('MEETING_NOT_FOUND'));
    render(<MeetingPage meetingId={meetingId} clients={nowhere}/>);
    await screen.findByText('There is no meeting at this link');
  });

  it('shows an officer who is waiting, and explains a name that is taken', async () => {
    const value = clients(async () => ({ meetingId, actorId: 'chair-1', role: 'chair' }));
    value.action.joinRequests.mockResolvedValue({ open: true, waiting: [{ id: 'r1', name: 'Ana', askedAt: '2026-12-22T19:00:00.000Z' }] });
    value.action.admit.mockRejectedValueOnce(new MeetingActionError('NAME_TAKEN'));
    render(<MeetingPage meetingId={meetingId} clients={value}/>);
    const admit = await screen.findByRole('button', { name: 'Let in as a voting member: Ana' });
    await act(async () => admit.click());
    expect(value.action.admit).toHaveBeenCalledWith('r1', { name: 'Ana', seat: 'delegate' });
    expect(screen.getByText(/already has that name/)).toBeTruthy();
    expect((screen.getByLabelText('Meeting link') as HTMLInputElement).value).toBe(`http://localhost:3000/meetings/${meetingId}`);
  });

  it('hides DSA sign-in when the server has it off', async () => {
    render(<MeetingPage meetingId={meetingId} clients={clients(unauthenticated)} identity={{ returned: { kind: 'none' }, start: vi.fn() }}/>);
    await screen.findByLabelText('Enrollment token');
    expect(screen.queryByLabelText('DSA handle')).toBeNull();
    expect(screen.queryByLabelText('DSA handle to link (optional)')).toBeNull();
  });

  it('starts a DSA sign-in, and a link that carries the token through the handoff instead of redeeming it', async () => {
    const identity: MeetingIdentity = { returned: { kind: 'none' }, start: vi.fn(async () => undefined) };
    const value = clients(unauthenticated, true);
    render(<MeetingPage meetingId={meetingId} clients={value} identity={identity}/>);
    fireEvent.change(await screen.findByLabelText('DSA handle'), { target: { value: ' member.example.org ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Sign in with DSA handle' }));
    await waitFor(() => expect(identity.start).toHaveBeenCalledWith({ handle: 'member.example.org', meetingId, foundationBaseUrl: 'https://foundation.example.org' }));
    fireEvent.change(screen.getByLabelText('Enrollment token'), { target: { value: 'single-use-secret-token' } });
    fireEvent.change(screen.getByLabelText('DSA handle to link (optional)'), { target: { value: 'member.example.org' } });
    fireEvent.click(screen.getByRole('button', { name: 'Enter and link handle' }));
    await waitFor(() => expect(identity.start).toHaveBeenLastCalledWith({ handle: 'member.example.org', meetingId, foundationBaseUrl: 'https://foundation.example.org', enrollmentToken: 'single-use-secret-token' }));
    expect(value.action.redeem).not.toHaveBeenCalled();
  });

  it('redeems a returned link once with the token and the proof', async () => {
    const value = clients(unauthenticated, true);
    const identity: MeetingIdentity = { returned: { kind: 'proof', proof, enrollmentToken: 'single-use-secret-token' }, start: vi.fn() };
    render(<MeetingPage meetingId={meetingId} clients={value} identity={identity}/>);
    await screen.findByText(/In session/);
    expect(value.action.redeem).toHaveBeenCalledOnce();
    expect(value.action.redeem).toHaveBeenCalledWith('single-use-secret-token', proof);
  });

  it('signs in with a returned proof, and shows a refusal without revealing more', async () => {
    const value = clients(unauthenticated, true);
    render(<MeetingPage meetingId={meetingId} clients={value} identity={{ returned: { kind: 'proof', proof }, start: vi.fn() }}/>);
    await screen.findByText(/In session/);
    expect(value.action.signIn).toHaveBeenCalledWith(proof);
    cleanup();
    const refused = clients(unauthenticated, true);
    refused.action.signIn = vi.fn(async () => { throw new MeetingActionError('IDENTITY_INVALID'); });
    render(<MeetingPage meetingId={meetingId} clients={refused} identity={{ returned: { kind: 'proof', proof }, start: vi.fn() }}/>);
    await screen.findByText('That DSA handle cannot enter this meeting. Enter with your token to link it to your seat.');
    expect(screen.getByLabelText('Enrollment token')).toBeTruthy();
  });

  it('asks for sign-in when the session ends, and says so', async () => {
    const value = clients(async () => ({ meetingId, actorId: 'chair-1', role: 'chair' }));
    render(<MeetingPage meetingId={meetingId} clients={value}/>);
    await screen.findByText(/In session/);
    value.end();
    await screen.findByText('Your access to this meeting ended. Ask to join again to come back.');
    expect(screen.getByLabelText('Enrollment token')).toBeTruthy(); expect(value.projection.stop).toHaveBeenCalled();
  });

  it('explains a refused command, and signs out when the session is gone', async () => {
    const value = clients(async () => ({ meetingId, actorId: 'chair-1', role: 'chair' }));
    value.action.submit.mockResolvedValueOnce({ accepted: false, code: 'STALE_VERSION', explanation: 'x' }).mockRejectedValueOnce(new TypeError('offline')).mockRejectedValueOnce(new MeetingActionError('AUTHENTICATION_REQUIRED'));
    render(<MeetingPage meetingId={meetingId} clients={value}/>);
    const recess = async () => { const button = await screen.findByRole('button', { name: 'Recess' }); await act(async () => button.click()); };
    await recess(); expect(screen.getByText(/The meeting moved on before this arrived/)).toBeTruthy();
    await recess(); expect(screen.getByText(/This did not reach the server/)).toBeTruthy();
    await recess(); await screen.findByText(/Your access to this meeting ended/);
  });

  it('checks a member out when they leave', async () => {
    const value = clients(async () => ({ meetingId, actorId: 'ana', role: 'delegate' }));
    value.projection.subscribe = (next) => { next({ status: 'live', profile, info, clockOffset: 0, state: { ...state, attendance: { ana: { participantId: 'ana', role: 'delegate', checkedIn: true, active: true } } } }); return () => undefined; };
    render(<MeetingPage meetingId={meetingId} clients={value}/>);
    for (const name of ['Leave', 'Leave the meeting']) { const button = await screen.findByRole('button', { name }); await act(async () => button.click()); }
    expect(value.action.submit).toHaveBeenCalledWith({ type: 'CheckOutParticipant', participantId: 'ana' }, 2);
    expect(value.action.revoke).toHaveBeenCalledOnce();
  });
});
