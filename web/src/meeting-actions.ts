import type { Decision, MeetingCommand, MeetingRole, Minutes } from '@subculture/roberts-rules-meeting-domain';
import type { MeetingInfo } from './meeting-client';

export class MeetingActionError extends Error { constructor(readonly code: string) { super(code); } }
export interface SessionInfo { meetingId: string; actorId: string; role: MeetingRole }
export interface IdentityProof { code: string; verifier: string }
/** What the meeting link shows to someone who is not in the meeting. `name` is the one they asked with. */
export interface JoinView { admitted: boolean; doors: 'closed' | 'open' | 'over'; request: 'none' | 'waiting' | 'refused'; name: string | null; title: string | null; organizationName: string | null }
/** The place that already has the name someone asks with. `expected`: nobody has used it yet. */
export interface NamedSeat { participantId: string; role: MeetingRole; status: 'here' | 'left' | 'expected' }
export interface JoinRequests { open: boolean; waiting: readonly { id: string; name: string; askedAt: string; seat?: NamedSeat }[] }
export interface NewPerson { name: string; seat: 'delegate' | 'alternate' | 'participant' | 'observer'; alternateFor?: string }
/** Someone new, who may hold an office too, or someone who already has a place in this meeting. */
export type Admission = (NewPerson & { office?: 'chair' | 'secretary' | 'teller' | 'parliamentarian' }) | { participantId: string };
export interface MeetingMinutes { minutes: Minutes; info: MeetingInfo; officers: readonly { participantId: string; role: 'chair' | 'secretary' }[] }
export type IdentityConfig = { enabled: false } | { enabled: true; foundationBaseUrl: string }

const RETRY_DELAYS_MS = [500, 2_000];
/** On bad wifi a request can hang for minutes, and what waits for it would hang too. */
const TIMEOUT_MS = 30_000;

export class MeetingActionClient {
  private readonly url: string;

  constructor(
    private readonly apiBase: string,
    meetingId: string,
    private readonly fetcher: typeof fetch = (input, init) => fetch(input, init),
    private readonly id: () => string = () => crypto.randomUUID(),
    private readonly wait: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  ) { this.url = `${apiBase}/api/meetings/${meetingId}`; }

  async current(): Promise<SessionInfo> { return this.json(await this.send('/session', 'GET')); }

  redeem(enrollmentToken: string, identityProof?: IdentityProof): Promise<SessionInfo> {
    return this.createSession(identityProof ? { enrollmentToken, identityProof } : { enrollmentToken });
  }

  /** Signs in with a Foundation identity proof alone; the server answers 401 IDENTITY_INVALID for every refusal. */
  signIn(identityProof: IdentityProof): Promise<SessionInfo> { return this.createSession({ identityProof }); }

  /** Looks at the meeting's door, and says whether this browser has been let in since. */
  async join(): Promise<JoinView> { return this.json(await this.send('/join', 'GET')); }
  async askToJoin(name: string): Promise<void> { await this.json(await this.send('/join', 'POST', { name })); }

  // For the chair and the secretary.
  async minutes(): Promise<MeetingMinutes> { return this.json(await this.send('/minutes', 'GET')); }
  async joinRequests(): Promise<JoinRequests> { return this.json(await this.send('/join-requests', 'GET')); }
  async setDoors(open: boolean): Promise<void> { await this.json(await this.send('/join-requests', 'PUT', { open })); }
  async admit(requestId: string, admit: Admission): Promise<Decision> { return this.json(await this.send(`/join-requests/${requestId}`, 'POST', { admit })); }
  async refuse(requestId: string): Promise<void> { await this.json(await this.send(`/join-requests/${requestId}`, 'POST', { refuse: true })); }
  async refuseAll(): Promise<void> { await this.json(await this.send('/join-requests', 'DELETE')); }
  async removePerson(participantId: string): Promise<Decision> { return this.json(await this.send(`/people/${encodeURIComponent(participantId)}`, 'DELETE')); }
  async addPerson(person: NewPerson): Promise<Decision> { return this.json(await this.send('/people', 'POST', person)); }

  async identityConfig(): Promise<IdentityConfig> {
    try {
      const value = await this.json<{ enabled?: unknown; foundationBaseUrl?: unknown }>(await this.fetcher(`${this.apiBase}/api/identity/config`, { credentials: 'same-origin' }));
      return value.enabled === true && typeof value.foundationBaseUrl === 'string' ? { enabled: true, foundationBaseUrl: value.foundationBaseUrl } : { enabled: false };
    } catch { return { enabled: false }; }
  }

  /**
   * Sends one command. A lost connection or a failing server is tried again with the same command ID,
   * so the server answers with the first result instead of acting twice.
   */
  async submit(command: MeetingCommand, expectedVersion: number): Promise<Decision> {
    const body = { commandId: this.id(), expectedVersion, command };
    for (let attempt = 0; ; attempt += 1) {
      const last = attempt >= RETRY_DELAYS_MS.length;
      try {
        const response = await this.send('/commands', 'POST', body);
        if (response.status < 500 || last) return await this.json<Decision>(response);
      } catch (error) {
        if (last || error instanceof MeetingActionError) throw error;
      }
      await this.wait(RETRY_DELAYS_MS[attempt]!);
    }
  }

  async revoke(): Promise<void> {
    const response = await this.send('/session', 'DELETE');
    if (!response.ok) throw await this.failure(response);
  }

  private async createSession(body: object): Promise<SessionInfo> { return this.json(await this.send('/session', 'POST', body)); }

  private send(path: string, method: string, body?: object): Promise<Response> {
    return this.fetcher(`${this.url}${path}`, {
      method, credentials: 'include', signal: AbortSignal.timeout(TIMEOUT_MS),
      ...(body ? { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}),
    });
  }

  private async json<T>(response: Response): Promise<T> {
    if (!response.ok) throw await this.failure(response);
    return response.json() as Promise<T>;
  }

  private async failure(response: Response): Promise<MeetingActionError> {
    const code = await response.json().then((body: { error?: string }) => body.error, () => undefined);
    return new MeetingActionError(code ?? `HTTP_${response.status}`);
  }
}
