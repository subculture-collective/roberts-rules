import type { Decision, MeetingCommand, MeetingRole } from '@subculture/roberts-rules-meeting-domain';

export class MeetingActionError extends Error { constructor(readonly code: string) { super(code); } }
export interface SessionInfo { meetingId: string; actorId: string; role: MeetingRole }
export interface IdentityProof { code: string; verifier: string }
/** The organization stored with the meeting. `name` is null when it was not resolved or the meeting has none. */
export interface OrganizationInfo { did: string | null; name: string | null }
export type IdentityConfig = { enabled: false } | { enabled: true; foundationBaseUrl: string }

const RETRY_DELAYS_MS = [500, 2_000];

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

  /** Display-only. Any failure reads as no organization, so the meeting stays usable. */
  async organization(): Promise<OrganizationInfo> {
    try {
      const value = await this.json<{ did?: unknown; name?: unknown }>(await this.send('/organization', 'GET'));
      return { did: typeof value.did === 'string' ? value.did : null, name: typeof value.name === 'string' && value.name ? value.name : null };
    } catch { return { did: null, name: null }; }
  }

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
      method, credentials: 'include',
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
