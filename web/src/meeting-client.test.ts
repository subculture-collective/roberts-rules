// @vitest-environment jsdom
import { createInitialState, reduce, type MeetingEvent } from '@subculture/roberts-rules-meeting-domain';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MeetingProjectionClient, type Projection, type SocketLike } from './meeting-client';

const profile = { id: 'standard', version: 1, quorum: { type: 'fixed' as const, minimum: 1 }, debate: { defaultDurationSeconds: 300 }, voteMethods: ['counted'] as const, motionThreshold: { numerator: 1, denominator: 2, basis: 'votesCast' as const }, tiePolicy: 'motionFails' as const, overrides: { quorumIndependentActions: [] } };
const event = (version: number, type: 'MeetingInitialized' | 'MeetingOpened' | 'MeetingRecessed') => ({
  id: `e${version}`, type, aggregateVersion: version, occurredAt: '2026-07-10T20:00:00.000Z', causationId: `c${version}`,
  payload: type === 'MeetingInitialized' ? { meetingId: 'm1', rulesProfileId: 'standard', rulesProfileVersion: 1 } : {},
}) as MeetingEvent;
const info = { title: 'December general meeting', organizationName: null, names: { 'chair-1': 'Rosa' } };
const state = reduce(createInitialState(profile), event(1, 'MeetingInitialized'));
class FakeSocket implements SocketLike { onopen: (() => void) | null = null; onmessage: ((message: { data: string }) => void) | null = null; onclose: ((event: { code: number }) => void) | null = null; close = vi.fn(); }

let sockets: (FakeSocket & { url: string })[];
let scheduled: (() => void)[];
let clock: number;
let seen: Projection[];
let fetcher: ReturnType<typeof vi.fn>;
let client: MeetingProjectionClient;
const snapshot = (status = 200) => ({ ok: status < 400, status, headers: new Headers({ date: new Date(clock + 60_000).toUTCString() }), json: async () => ({ state, profile, info }) });
const deliver = (socket: FakeSocket, value: object) => socket.onmessage?.({ data: JSON.stringify(value) });
const runScheduled = async () => { for (const next of scheduled.splice(0)) next(); await vi.waitFor(() => undefined); await new Promise((resolve) => { queueMicrotask(() => resolve(undefined)); }); };
const last = () => seen.at(-1)!;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  sockets = []; scheduled = []; seen = []; clock = Date.parse('2026-12-22T19:00:00Z');
  fetcher = vi.fn(async () => snapshot());
  client = new MeetingProjectionClient('', 'm1', fetcher as never, (url) => { const socket = Object.assign(new FakeSocket(), { url }); sockets.push(socket); return socket; }, (callback) => scheduled.push(callback), () => 0.5, () => clock);
  client.subscribe((projection) => seen.push(projection));
});
afterEach(() => { client.stop(); vi.useRealTimers(); });

describe('MeetingProjectionClient', () => {
  it('starts from a snapshot, applies new events and ignores repeated ones', async () => {
    await client.start();
    expect(sockets[0]!.url).toBe('ws://localhost:3000/api/meetings/m1/events?after=1');
    sockets[0]!.onopen?.();
    for (let index = 0; index < 2; index += 1) deliver(sockets[0]!, { type: 'event', event: event(2, 'MeetingOpened') });
    expect(last()).toMatchObject({ status: 'live', state: { version: 2, phase: 'open' }, profile: { id: 'standard' }, info, clockOffset: 60_000 });
  });

  it('learns the name of each person who arrives', async () => {
    await client.start(); sockets[0]!.onopen?.();
    const record = { participantId: 'p1', role: 'observer', checkedIn: true, active: false };
    deliver(sockets[0]!, { type: 'event', event: { ...event(2, 'MeetingOpened'), type: 'ParticipantCheckedIn', payload: { record, deactivatedAlternateIds: [] } }, name: 'Ana Ruiz' });
    expect(last()).toMatchObject({ state: { version: 2 }, info: { names: { 'chair-1': 'Rosa', p1: 'Ana Ruiz' } } });
  });

  it('resumes from the last event it applied after a dropped connection', async () => {
    await client.start(); sockets[0]!.onopen?.();
    deliver(sockets[0]!, { type: 'event', event: event(2, 'MeetingOpened') });
    sockets[0]!.onclose?.({ code: 1006 });
    expect(last().status).toBe('reconnecting');
    await runScheduled();
    expect(sockets[1]!.url).toContain('after=2'); expect(fetcher).toHaveBeenCalledOnce();
  });

  it('starts one new connection from a snapshot when an event is missing', async () => {
    await client.start(); sockets[0]!.onopen?.();
    deliver(sockets[0]!, { type: 'event', event: event(3, 'MeetingRecessed') });
    sockets[0]!.onclose?.({ code: 1005 });
    await runScheduled();
    expect(sockets[0]!.close).toHaveBeenCalled(); expect(sockets).toHaveLength(2); expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('keeps trying when the first snapshot fails', async () => {
    fetcher.mockRejectedValueOnce(new TypeError('offline')).mockResolvedValueOnce(snapshot(503));
    await client.start(); expect(last().status).toBe('connecting');
    await runScheduled(); expect(sockets).toHaveLength(0);
    await runScheduled(); expect(sockets).toHaveLength(1);
  });

  it('ends without reconnecting when the server says the session is over', async () => {
    await client.start(); sockets[0]!.onopen?.(); sockets[0]!.onclose?.({ code: 4401 });
    expect(last().status).toBe('ended'); expect(scheduled).toEqual([]);
    // Someone who gets back in follows the meeting afresh.
    client.stop(); const again = vi.fn(); client.subscribe(again);
    expect(again).toHaveBeenCalledExactlyOnceWith({ status: 'connecting', clockOffset: 0 });
  });

  it('learns from the next snapshot that a refused reconnection means the session is over', async () => {
    await client.start(); sockets[0]!.onopen?.(); sockets[0]!.onclose?.({ code: 1006 });
    await runScheduled();
    sockets[1]!.onclose?.({ code: 1006 });
    fetcher.mockResolvedValueOnce(snapshot(401));
    await runScheduled();
    expect(last().status).toBe('ended'); expect(scheduled).toEqual([]);
  });

  it('replaces a connection that went silent, but not a quiet one that still has heartbeats', async () => {
    await client.start(); sockets[0]!.onopen?.();
    clock += 60_000; deliver(sockets[0]!, { type: 'heartbeat' }); clock += 60_000; vi.advanceTimersByTime(5_000);
    expect(sockets[0]!.close).not.toHaveBeenCalled();
    clock += 20_000; document.dispatchEvent(new Event('visibilitychange'));
    expect(sockets[0]!.close).toHaveBeenCalledOnce(); expect(last().status).toBe('reconnecting');
  });

  it('follows the meeting once when it is started, stopped and started again', async () => {
    const first = client.start(); client.stop(); await Promise.all([first, client.start()]);
    expect(sockets).toHaveLength(1);
    sockets[0]!.onopen?.(); client.stop(); sockets[0]!.onclose?.({ code: 1000 });
    expect(scheduled).toEqual([]);
  });
});
