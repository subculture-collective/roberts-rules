import { reduce, type MeetingEvent, type MeetingState, type RulesProfile } from '@subculture/roberts-rules-meeting-domain';

/** `ended`: the server no longer accepts this session. Only signing in again helps. */
export type ConnectionStatus = 'connecting' | 'live' | 'reconnecting' | 'ended';
/** What the page calls the meeting and the people in it. `names` is keyed by participant ID. */
export interface MeetingInfo { title: string | null; organizationName: string | null; names: Readonly<Record<string, string>> }
interface Snapshot { state: MeetingState; profile: RulesProfile; info: MeetingInfo }
/** `clockOffset` is what to add to this device's clock to get the server's, in milliseconds. */
export interface Projection extends Partial<Snapshot> { status: ConnectionStatus; clockOffset: number }
export interface SocketLike { onopen: (() => void) | null; onmessage: ((event: { data: string }) => void) | null; onclose: ((event: { code: number }) => void) | null; close(): void }

const SESSION_ENDED = 4401;
/** The server sends something at least every 30 seconds, so a longer silence means the connection is dead. */
const SILENCE_MS = 75_000;

/** Follows one meeting: a snapshot first, then the event stream, for as long as the session lasts. */
export class MeetingProjectionClient {
  private projection: Projection = { status: 'connecting', clockOffset: 0 };
  private readonly listeners = new Set<(projection: Projection) => void>();
  private socket?: SocketLike;
  private attempt = 0;
  private heardAt = 0;
  private watchdog?: ReturnType<typeof setInterval>;
  /** Goes up on every start and stop, so callbacks from an earlier run do nothing. */
  private run = 0;

  constructor(
    private readonly apiBase: string,
    private readonly meetingId: string,
    private readonly fetcher: typeof fetch = (input, init) => fetch(input, init),
    private readonly sockets: (url: string) => SocketLike = (url) => new WebSocket(url) as unknown as SocketLike,
    private readonly schedule: (callback: () => void, delay: number) => unknown = setTimeout,
    private readonly random: () => number = Math.random,
    private readonly now: () => number = Date.now,
  ) {}

  subscribe(listener: (projection: Projection) => void): () => void {
    this.listeners.add(listener);
    listener(this.projection);
    return () => this.listeners.delete(listener);
  }

  async start(): Promise<void> {
    this.stop();
    this.attempt = 0;
    this.update({ status: 'connecting' });
    this.watchdog = setInterval(this.checkSilence, 5_000);
    globalThis.document?.addEventListener('visibilitychange', this.checkSilence);
    await this.load(this.run);
  }

  stop(): void {
    this.run += 1;
    clearInterval(this.watchdog);
    globalThis.document?.removeEventListener('visibilitychange', this.checkSilence);
    this.socket?.close();
    this.socket = undefined;
    // Whoever subscribes next, perhaps after signing in again, must not hear how this run ended.
    this.projection = { status: 'connecting', clockOffset: 0 };
  }

  private async load(run: number): Promise<void> {
    try {
      const response = await this.fetcher(`${this.apiBase}/api/meetings/${this.meetingId}/snapshot`, { credentials: 'include' });
      if (run !== this.run) return;
      if (response.status === 401) return this.end();
      if (!response.ok) throw new Error(`snapshot:${response.status}`);
      const { state, profile, info } = await response.json() as Snapshot;
      if (run !== this.run) return;
      const serverTime = Date.parse(response.headers.get('date') ?? '');
      this.update({ state, profile, info, ...(Number.isNaN(serverTime) ? {} : { clockOffset: serverTime - this.now() }) });
      this.connect(run, state.version);
    } catch {
      if (run === this.run) this.retry(run, () => void this.load(run));
    }
  }

  private connect(run: number, after: number): void {
    const url = new URL(this.apiBase, globalThis.location?.href ?? 'http://localhost');
    const socket = this.sockets(`${url.protocol === 'https:' ? 'wss:' : 'ws:'}//${url.host}/api/meetings/${this.meetingId}/events?after=${after}`);
    this.socket = socket;
    this.heardAt = this.now();
    const current = () => run === this.run && socket === this.socket;
    let opened = false;
    socket.onopen = () => {
      if (!current()) return;
      opened = true;
      this.attempt = 0;
      this.heardAt = this.now();
      this.update({ status: 'live' });
    };
    socket.onmessage = (message) => {
      if (!current()) return;
      this.heardAt = this.now();
      if (!this.apply(message.data)) this.replace(run);
    };
    socket.onclose = ({ code }) => {
      if (!current()) return;
      this.socket = undefined;
      if (code === SESSION_ENDED) return this.end();
      // A refused connection gives no reason, so ask for a snapshot next: it says whether the session ended.
      this.retry(run, () => opened ? this.connect(run, this.projection.state!.version) : void this.load(run));
    };
  }

  /** Applies one message. False when this copy of the meeting can no longer follow the journal. */
  private apply(data: string): boolean {
    const message = JSON.parse(data) as { type: string; event?: MeetingEvent; name?: string };
    const { state, info } = this.projection as Snapshot;
    if (message.type !== 'event' || !message.event || message.event.aggregateVersion <= state.version) return true;
    try {
      const arrived = message.event.type === 'ParticipantCheckedIn' && message.name !== undefined ? { [message.event.payload.record.participantId]: message.name } : {};
      this.update({ state: reduce(state, message.event), info: { ...info, names: { ...info.names, ...arrived } } });
      return true;
    } catch { return false; }
  }

  /** Drops the current connection and starts again from a snapshot. */
  private replace(run: number): void {
    const socket = this.socket;
    this.socket = undefined;
    socket?.close();
    this.retry(run, () => void this.load(run));
  }

  private retry(run: number, next: () => void): void {
    this.update({ status: this.projection.state ? 'reconnecting' : 'connecting' });
    const delay = Math.min(500 * 2 ** this.attempt, 10_000) * (0.75 + this.random() * 0.5);
    this.attempt += 1;
    this.schedule(() => { if (run === this.run) next(); }, delay);
  }

  private readonly checkSilence = (): void => {
    if (this.socket && this.now() - this.heardAt > SILENCE_MS) this.replace(this.run);
  };

  private end(): void {
    this.stop();
    this.update({ status: 'ended' });
  }

  private update(change: Partial<Projection>): void {
    this.projection = { ...this.projection, ...change };
    for (const listener of this.listeners) listener(this.projection);
  }
}
