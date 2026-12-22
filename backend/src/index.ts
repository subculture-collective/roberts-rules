import { Pool } from 'pg';
import { migrate } from './db.js';
import { PostgresMeetingEventSource } from './event-source.js';
import { MeetingEventStream } from './event-stream.js';
import { identityFromEnv } from './identity.js';
import { logFailure } from './log.js';
import { MeetingService } from './meeting-service.js';
import { FoundationOrganizationLookup } from './organization.js';
import { isWritablePrimary } from './readiness.js';
import { createApp, getConfig } from './server.js';
import { SessionPrincipalProvider } from './session-principal.js';

const config = getConfig();
const allowedOrigin=process.env.APP_ORIGIN??'http://localhost:5173';
// Fails at startup on a half-set or non-HTTPS identity configuration.
const identity=identityFromEnv(process.env,allowedOrigin);
const pool = new Pool({ connectionString: config.DATABASE_URL, connectionTimeoutMillis: 2_000, query_timeout: 2_000 });
// Without a listener, losing an idle connection (a database restart) would end the process.
pool.on('error', (error) => logFailure('database_connection_lost', error));
await migrate(pool);
const service = new MeetingService(pool);
const principals=new SessionPrincipalProvider(pool,allowedOrigin,identity);
const source = new PostgresMeetingEventSource(pool); await source.start();
const app = createApp({
  application: service,
  principals,
  sessions: principals,
  allowedOrigin,
  foundationBaseUrl: identity?.foundationBaseUrl,
  // Same Foundation as sign-in; unset means meeting creation does no organization check.
  organizations: identity ? FoundationOrganizationLookup.forFoundation(identity.foundationBaseUrl) : undefined,
  secureCookies: config.COOKIE_SECURE ?? process.env.NODE_ENV === 'production',
  readiness: () => isWritablePrimary(pool),
});
const stream = new MeetingEventStream(app, principals, service, source);
app.listen(config.PORT, () => {
  console.log(`api listening on ${config.PORT}`);
});

let stopping = false;
async function shutdown(): Promise<void> {
  if (stopping) return;
  stopping = true;
  // Browsers see 1001 and reconnect to the next instance from their last applied version.
  stream.close();
  await source.stop();
  await new Promise<void>((resolve) => { app.close(() => resolve()); app.closeIdleConnections(); });
  await pool.end();
}
for (const signal of ['SIGTERM', 'SIGINT'] as const) process.on(signal, () => {
  setTimeout(() => process.exit(1), 5_000).unref();
  shutdown().then(() => process.exit(0), (error: unknown) => { logFailure('shutdown_failed', error); process.exit(1); });
});
