import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import type { MeetingEvent } from '@subculture/roberts-rules-meeting-domain';
import { WebSocket } from 'ws';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { MeetingEventStream, SESSION_ENDED, type MeetingEventLoader } from './event-stream.js';
import type { PrincipalProvider } from './principal.js';

const meetingId = '00000000-0000-4000-8000-000000000050';
const event = (version: number): MeetingEvent => ({ id: `e${version}`, type: 'MeetingOpened', aggregateVersion: version, occurredAt: '2026-07-10T20:00:00.000Z', causationId: `c${version}`, payload: {} });
const named = (version: number, name: string | null = null) => ({ event: event(version), name });
const closers: (() => void)[] = [];
afterEach(() => { for (const close of closers.splice(0)) close(); });

const observer = { actorId: 'observer-1', role: 'observer' as const };
interface Overrides { authenticate?: PrincipalProvider['authenticate']; loadAfter?: MeetingEventLoader['loadAfter']; heartbeatMs?: number }
async function fixture({ authenticate = async () => observer, loadAfter = async (_id, after) => [named(2), named(3)].filter(({ event: { aggregateVersion } }) => aggregateVersion > after), heartbeatMs }: Overrides = {}) {
  const http = createServer((_request, response) => response.end('ok')); let wake: (id: string | null) => void = () => undefined;
  const stream = new MeetingEventStream(http, { authenticate }, { loadAfter }, { subscribe: (callback) => { wake = callback; return () => undefined; } }, heartbeatMs);
  await new Promise<void>((resolve) => http.listen(0, resolve));
  closers.push(() => { stream.close(); http.close(); });
  const origin = `127.0.0.1:${(http.address() as AddressInfo).port}`;
  return { origin, url: `ws://${origin}/api/meetings/${meetingId}/events?after=1`, wakeup: (id: string | null) => wake(id) };
}
const refusal = (url: string) => new Promise<number>((resolve) => { const socket = new WebSocket(url); socket.on('error', () => undefined); socket.on('unexpected-response', (_request, response) => resolve(response.statusCode ?? 0)); });
const closeCode = (socket: WebSocket) => new Promise<number>((resolve) => socket.once('close', resolve));

describe('MeetingEventStream', () => {
  it('replays ordered durable events after the reconnect cursor', async () => {
    const { url } = await fixture(); const socket = new WebSocket(url); closers.push(() => socket.close());
    const messages: unknown[] = [];
    await new Promise<void>((resolve, reject) => { socket.on('message', (data) => { messages.push(JSON.parse(data.toString())); if (messages.length === 3) resolve(); }); socket.on('error', reject); });
    expect(messages).toEqual([
      { type: 'ready', meetingId, after: 1 },
      { type: 'event', meetingId, version: 2, event: event(2) },
      { type: 'event', meetingId, version: 3, event: event(3) },
    ]);
  });

  it('asks for the events that the signed-in person may see', async () => {
    const viewers: string[] = [];
    const { url } = await fixture({ loadAfter: async (_id, _after, viewerId) => { viewers.push(viewerId); return []; } });
    const socket = new WebSocket(url); closers.push(() => socket.close());
    await vi.waitFor(() => expect(viewers).toEqual(['observer-1']));
  });

  it('rejects anonymous upgrades', async () => {
    const { url } = await fixture({ authenticate: async () => null }); const socket = new WebSocket(url);
    const status = await new Promise<number>((resolve) => socket.on('unexpected-response', (_request, response) => resolve(response.statusCode ?? 0)));
    expect(status).toBe(401);
  });

  it('rejects invalid cursors and client command frames', async () => {
    const { url } = await fixture();
    const invalid = new WebSocket(url.replace('after=1', 'after=-1'));
    await expect(new Promise<number>((resolve) => invalid.on('unexpected-response', (_request, response) => resolve(response.statusCode ?? 0)))).resolves.toBe(400);
    const socket = new WebSocket(url); await new Promise<void>((resolve) => socket.once('open', resolve));
    socket.send(JSON.stringify({ type: 'command' }));
    await expect(new Promise<number>((resolve) => socket.once('close', resolve))).resolves.toBe(1008);
  });

  it('answers instead of crashing when the session check fails or the meeting ID is not a UUID', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { url, origin } = await fixture({ authenticate: async () => { throw new URIError('URI malformed'); } });
    await expect(refusal(url)).resolves.toBe(503);
    await expect(refusal(`ws://${origin}/api/meetings/abc/events`)).resolves.toBe(400);
    expect((await fetch(`http://${origin}/`)).status).toBe(200);
  });

  it('delivers an event committed while an earlier query is still running', async () => {
    const committed = [named(2)]; let release: () => void = () => undefined; let queries = 0;
    const { url, wakeup } = await fixture({ loadAfter: async (_id, after) => {
      const rows = committed.filter((item) => item.event.aggregateVersion > after);
      if (++queries === 1) await new Promise<void>((resolve) => { release = resolve; });
      return rows;
    } });
    const socket = new WebSocket(url); closers.push(() => socket.close());
    const versions: number[] = [];
    const received = new Promise<void>((resolve) => socket.on('message', (data) => { const frame = JSON.parse(data.toString()) as { version?: number }; if (frame.version) versions.push(frame.version); if (versions.length === 2) resolve(); }));
    await vi.waitFor(() => expect(queries).toBe(1));
    committed.push(named(3)); wakeup(meetingId); release();
    await received;
    expect(versions).toEqual([2, 3]);
  });

  it('asks the client to reconnect when the journal cannot be read', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { url } = await fixture({ loadAfter: async () => { throw new Error('connection terminated'); } });
    await expect(closeCode(new WebSocket(url))).resolves.toBe(1013);
  });

  it('closes a stream whose session has ended, with a code that means sign in again', async () => {
    let active = true;
    const { url } = await fixture({ authenticate: async () => active ? observer : null, heartbeatMs: 20 });
    const socket = new WebSocket(url); await new Promise<void>((resolve) => socket.once('open', () => resolve()));
    active = false;
    await expect(closeCode(socket)).resolves.toBe(SESSION_ENDED);
  });

  it('wakes every meeting after missed notifications, and names people as they arrive', async () => {
    const committed: ReturnType<typeof named>[] = [];
    const { url, wakeup } = await fixture({ loadAfter: async (_id, after) => committed.filter((item) => item.event.aggregateVersion > after) });
    const socket = new WebSocket(url); closers.push(() => socket.close());
    await new Promise<void>((resolve) => socket.once('message', () => resolve()));
    const next = new Promise<{ version?: number; name?: string }>((resolve) => socket.once('message', (data) => resolve(JSON.parse(data.toString()) as { version?: number; name?: string })));
    committed.push(named(2, 'Ana Ruiz')); wakeup(null);
    expect(await next).toMatchObject({ version: 2, name: 'Ana Ruiz' });
  });
});
