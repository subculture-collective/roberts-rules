// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { createInitialState, type MeetingRole } from '@subculture/roberts-rules-meeting-domain';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MeetingActionError } from './meeting-actions';
import type { Projection } from './meeting-client';
import { MeetingPage, meetingIdFromPath, type MeetingIdentity, type MeetingPageClients } from './MeetingPage';

const meetingId = '00000000-0000-4000-8000-000000000600';
const profile = { id: 'browser', version: 1, quorum: { type: 'fixed' as const, minimum: 1 }, debate: { defaultDurationSeconds: 60 }, voteMethods: ['counted'] as const, motionThreshold: { numerator: 1, denominator: 2, basis: 'votesCast' as const }, tiePolicy: 'motionFails' as const, overrides: { quorumIndependentActions: [] } };
const state = { ...createInitialState(profile), phase: 'open' as const, version: 2, quorum: { met: true, present: 2, required: 1 } };
afterEach(cleanup);

const unauthenticated = async () => { throw new MeetingActionError('AUTHENTICATION_REQUIRED'); };
const proof = { code: 'c'.repeat(43), verifier: 'v'.repeat(43) };
function clients(current: () => Promise<{meetingId:string;actorId:string;role:MeetingRole}>, identityEnabled = false, organization: () => Promise<{did:string|null;name:string|null}> = async () => ({ did: null, name: null })) {
  let listener: ((projection: Projection) => void) | undefined;
  return {
    action: {
      current,
      redeem: vi.fn(async () => ({ meetingId, actorId: 'chair-1', role: 'chair' as MeetingRole })),
      signIn: vi.fn(async () => ({ meetingId, actorId: 'delegate-1', role: 'delegate' as MeetingRole })),
      identityConfig: vi.fn(async () => identityEnabled ? { enabled: true as const, foundationBaseUrl: 'https://foundation.example.org' } : { enabled: false as const }),
      organization: vi.fn(organization),
      revoke: vi.fn(async () => undefined),
      submit: vi.fn<MeetingPageClients['action']['submit']>(async () => ({ accepted: true, events: [] })),
    },
    projection: {
      start: vi.fn(async () => undefined), stop: vi.fn(),
      subscribe: (next: (projection: Projection) => void) => { listener = next; next({ status: 'live', state, profile, clockOffset: 0 }); return () => undefined; },
    },
    end: () => act(() => listener?.({ status: 'ended', state, profile, clockOffset: 0 })),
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

  it('shows the stored organization name and keeps working without one', async () => {
    const named = render(<MeetingPage meetingId={meetingId} clients={clients(async()=>({meetingId,actorId:'chair-1',role:'chair'}), false, async()=>({did:'did:plc:org',name:'Example Chapter'}))}/>);
    await screen.findByText(/In session/);
    await screen.findByText('Example Chapter');
    named.unmount();
    render(<MeetingPage meetingId={meetingId} clients={clients(async()=>({meetingId,actorId:'chair-1',role:'chair'}), false, async()=>{throw new Error('down')})}/>);
    await screen.findByText(/In session/);
    expect(screen.queryByText('Example Chapter')).toBeNull();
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
    await screen.findByText('That DSA handle cannot enter this meeting. Enter your enrollment token to link it to your seat.');
    expect(screen.getByLabelText('Enrollment token')).toBeTruthy();
  });

  it('asks for sign-in when the session ends, and says so', async () => {
    const value = clients(async () => ({ meetingId, actorId: 'chair-1', role: 'chair' }));
    render(<MeetingPage meetingId={meetingId} clients={value}/>);
    await screen.findByText(/In session/);
    value.end();
    await screen.findByText('Your access to this meeting ended. Sign in again to come back.');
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
    value.projection.subscribe = (next) => { next({ status: 'live', profile, clockOffset: 0, state: { ...state, attendance: { ana: { participantId: 'ana', role: 'delegate', checkedIn: true, active: true } } } }); return () => undefined; };
    render(<MeetingPage meetingId={meetingId} clients={value}/>);
    for (const name of ['Leave', 'Leave the meeting']) { const button = await screen.findByRole('button', { name }); await act(async () => button.click()); }
    expect(value.action.submit).toHaveBeenCalledWith({ type: 'CheckOutParticipant', participantId: 'ana' }, 2);
    expect(value.action.revoke).toHaveBeenCalledOnce();
  });
});
