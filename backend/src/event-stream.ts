import type { IncomingMessage, Server } from 'node:http';
import type { Duplex } from 'node:stream';
import { WebSocket, WebSocketServer } from 'ws';
import { logFailure } from './log.js';
import type { NamedEvent } from './meeting-store.js';
import type { PrincipalProvider } from './principal.js';

/** `viewerId` is who the events are for, because they leave out what that person may not see (ADR 0015). */
export interface MeetingEventLoader { loadAfter(meetingId: string, version: number, viewerId: string): Promise<NamedEvent[]> }
export interface MeetingWakeupSource { subscribe(callback: (meetingId: string | null) => void): () => void }
interface ClientState { socket: WebSocket; request: IncomingMessage; meetingId: string; viewerId: string; cursor: number; alive: boolean; flushing: boolean; dirty: boolean }

/** The session behind this stream expired or was revoked. The browser must sign in again rather than reconnect. */
export const SESSION_ENDED = 4401;
const EVENTS_PATH = /^\/api\/meetings\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})\/events$/i;

export class MeetingEventStream {
  // Clients never send data frames, so a small limit is enough.
  private readonly server = new WebSocketServer({ noServer: true, maxPayload: 1_024 });
  private readonly clients = new Set<ClientState>();
  private readonly unsubscribe: () => void;
  private readonly heartbeat: NodeJS.Timeout;

  constructor(http: Server, private readonly principals: PrincipalProvider, private readonly loader: MeetingEventLoader, wakeups: MeetingWakeupSource, heartbeatMs = 30_000) {
    http.on('upgrade', (request, socket, head) => {
      socket.on('error', () => socket.destroy());
      // Nothing awaits this handler, so a rejection here would end the process.
      this.upgrade(request, socket, head).catch((error: unknown) => { logFailure('stream_upgrade_failed', error); this.reject(socket, 503, 'STREAM_UNAVAILABLE'); });
    });
    this.unsubscribe = wakeups.subscribe((meetingId) => { for (const client of this.clients) if (meetingId === null || client.meetingId === meetingId) void this.flush(client); });
    this.heartbeat = setInterval(() => { for (const client of this.clients) void this.beat(client); }, heartbeatMs);
  }

  private async upgrade(request: IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    const [path = '', query = ''] = (request.url ?? '').split('?', 2);
    const meetingId = path.match(EVENTS_PATH)?.[1];
    const after = Number(new URLSearchParams(query).get('after') ?? '0');
    if (!meetingId || !Number.isSafeInteger(after) || after < 0) return this.reject(socket, 400, 'INVALID_EVENT_CURSOR');
    // A session row references its meeting, so an authenticated principal also proves the meeting exists.
    const principal = await this.principals.authenticate(request, meetingId);
    if (!principal) return this.reject(socket, 401, 'AUTHENTICATION_REQUIRED');
    this.server.handleUpgrade(request, socket, head, (ws) => {
      const state: ClientState = { socket: ws, request, meetingId, viewerId: principal.actorId, cursor: after, alive: true, flushing: false, dirty: false };
      this.clients.add(state);
      ws.on('error', () => ws.terminate());
      ws.on('pong', () => { state.alive = true; });
      ws.on('message', () => ws.close(1008, 'server-stream-only'));
      ws.on('close', () => this.clients.delete(state));
      ws.send(JSON.stringify({ type: 'ready', meetingId, after }));
      void this.flush(state);
    });
  }

  /** Sends everything after the client's cursor. A wake-up that arrives while a query is running causes another pass. */
  private async flush(client: ClientState): Promise<void> {
    client.dirty = true;
    if (client.flushing) return;
    client.flushing = true;
    try {
      while (client.dirty && client.socket.readyState === WebSocket.OPEN) {
        client.dirty = false;
        for (const { event, name } of await this.loader.loadAfter(client.meetingId, client.cursor, client.viewerId)) {
          if (client.socket.bufferedAmount > 262_144) { client.socket.close(1013, 'backpressure'); return; }
          client.socket.send(JSON.stringify({ type: 'event', meetingId: client.meetingId, version: event.aggregateVersion, event, ...(name === null ? {} : { name }) }));
          client.cursor = event.aggregateVersion;
        }
      }
    } catch (error) {
      // The client reconnects with its last applied version and misses nothing.
      logFailure('stream_flush_failed', error);
      client.socket.close(1013, 'journal-unavailable');
    } finally { client.flushing = false; }
  }

  /** Drops dead sockets, and closes streams whose session has expired or been revoked since the upgrade. */
  private async beat(client: ClientState): Promise<void> {
    if (!client.alive) { client.socket.terminate(); return; }
    client.alive = false; client.socket.ping();
    // Browsers cannot see a ping, so they need a message to tell a quiet meeting from a dead connection.
    client.socket.send(JSON.stringify({ type: 'heartbeat' }));
    try { if (!(await this.principals.authenticate(client.request, client.meetingId))) client.socket.close(SESSION_ENDED, 'session-ended'); }
    catch (error) { logFailure('stream_session_check_failed', error); }
  }

  private reject(socket: Duplex, status: number, code: string): void {
    if (!socket.writable) { socket.destroy(); return; }
    socket.end(`HTTP/1.1 ${status} Rejected\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n${JSON.stringify({ error: code })}`);
  }

  close(): void { clearInterval(this.heartbeat); this.unsubscribe(); for (const client of this.clients) client.socket.close(1001, 'server-shutdown'); this.server.close(); }
}
