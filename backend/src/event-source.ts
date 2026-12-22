import type { Pool, PoolClient } from 'pg';

/** Called with the meeting that changed, or null when notifications may have been missed and every subscriber must catch up. */
export type MeetingWakeup = (meetingId: string | null) => void;

export class PostgresMeetingEventSource {
  private client?: PoolClient;
  private running = false;
  private retryDelay = 250;
  private retryTimer?: NodeJS.Timeout;
  private readonly subscribers = new Set<MeetingWakeup>();
  constructor(private readonly pool: Pool) {}

  subscribe(callback: MeetingWakeup): () => void {
    this.subscribers.add(callback);
    return () => this.subscribers.delete(callback);
  }

  /** Listens for journal wake-ups. The first connection must succeed; later losses are retried until stop(). */
  async start(): Promise<void> {
    this.running = true;
    if (!this.client) await this.listen();
  }

  async stop(): Promise<void> {
    this.running = false;
    if (this.retryTimer) clearTimeout(this.retryTimer);
    const client = this.client; this.client = undefined;
    if (!client) return;
    await client.query('UNLISTEN meeting_events').catch(() => undefined);
    client.release();
  }

  private async listen(): Promise<void> {
    const client = await this.pool.connect();
    let failed = false;
    client.on('error', () => {
      failed = true;
      if (this.client !== client) return;
      this.client = undefined; client.release(true);
      this.retry();
    });
    client.on('notification', (message) => { if (message.channel === 'meeting_events' && message.payload) this.wake(message.payload); });
    try { await client.query('LISTEN meeting_events'); } catch (error) { client.release(true); throw error; }
    if (failed) { client.release(true); throw new Error('EVENT_SOURCE_LOST'); }
    if (!this.running) { client.release(true); return; }
    this.client = client; this.retryDelay = 250;
  }

  private retry(): void {
    if (!this.running) return;
    const delay = this.retryDelay; this.retryDelay = Math.min(this.retryDelay * 2, 10_000);
    this.retryTimer = setTimeout(() => {
      // Commits made while nobody was listening sent no wake-up, so everyone catches up after a reconnect.
      this.listen().then(() => this.wake(null), () => this.retry());
    }, delay);
  }

  private wake(meetingId: string | null): void { for (const subscriber of this.subscribers) subscriber(meetingId); }
}
