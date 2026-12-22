#!/usr/bin/env node
import { createHash, randomBytes } from 'node:crypto';
import { Pool } from 'pg';
import { z } from 'zod';
import { migrate, withTransaction } from './db.js';
import { PostgresSessionStore, type MeetingSession } from './session-store.js';

const inputSchema = z.object({
  meetingId: z.string().uuid(),
  participantId: z.string().min(1).max(200),
  role: z.enum(['administrator','chair','parliamentarian','secretary','teller','delegate','alternate','participant','observer','technicalOperator']),
  ttlMinutes: z.number().int().min(1).max(15).default(15),
}).strict();

const revokeSchema = z.object({ meetingId: z.string().uuid(), participantId: z.string().min(1).max(200) }).strict();
export interface IdentityLinkRevoker { revokeIdentityLinks(meetingId: string, participantId: string, now: string): Promise<number> }

/** Revokes a participant's Foundation identity links (ADR 0009). Existing sessions end through the usual session revocation. */
export async function revokeIdentityLinks(store: IdentityLinkRevoker, input: unknown, now = new Date()): Promise<number> {
  const parsed = revokeSchema.parse(input);
  return store.revokeIdentityLinks(parsed.meetingId, parsed.participantId, now.toISOString());
}

export interface EnrollmentWriter { createEnrollment(input: MeetingSession & { tokenHash: string }): Promise<void> }

/** Returns a new single-use token for a seat. Only its hash is stored, so this is the only time anyone sees it. */
export async function createEnrollmentToken(writer: EnrollmentWriter, seat: MeetingSession, random = randomBytes): Promise<string> {
  const token = random(32).toString('base64url');
  await writer.createEnrollment({ ...seat, tokenHash: createHash('sha256').update(token).digest('hex') });
  return token;
}

export async function issueEnrollment(writer: EnrollmentWriter, input: unknown, now = new Date(), random = randomBytes): Promise<string> {
  const { ttlMinutes, ...seat } = inputSchema.parse(input);
  return createEnrollmentToken(writer, { ...seat, expiresAt: new Date(now.getTime() + ttlMinutes * 60_000).toISOString() }, random);
}

function argValues(args: string[]) {
  const values = new Map<string,string>();
  for (let index=0; index<args.length; index+=2) { const key=args[index]; const value=args[index+1]; if (!key?.startsWith('--') || value===undefined) throw new Error('Arguments must be --key value pairs'); values.set(key.slice(2),value); }
  return values;
}

function parseArgs(args: string[]) {
  const values = argValues(args);
  return { meetingId:values.get('meeting'), participantId:values.get('participant'), role:values.get('role'), ttlMinutes:values.has('ttl')?Number(values.get('ttl')):15 };
}

export async function main(args: string[], env: NodeJS.ProcessEnv = process.env): Promise<void> {
  // `pnpm run <script> -- …` passes the separator through.
  if (args[0] === '--') args = args.slice(1);
  if (!env.DATABASE_URL) throw new Error('DATABASE_URL is required');
  const pool=new Pool({connectionString:env.DATABASE_URL});
  if (args[0] === 'revoke-identity-links') {
    const values = argValues(args.slice(1));
    try { await migrate(pool); const count=await withTransaction(pool,(client)=>revokeIdentityLinks(new PostgresSessionStore(client),{meetingId:values.get('meeting'),participantId:values.get('participant')})); process.stdout.write(`revoked ${count} identity link(s)\n`); }
    finally { await pool.end(); }
    return;
  }
  try { await migrate(pool); const token=await withTransaction(pool,(client)=>issueEnrollment(new PostgresSessionStore(client),parseArgs(args))); process.stdout.write(`${token}\n`); }
  finally { await pool.end(); }
}

if (process.argv[1]?.endsWith('enrollment-cli.ts') || process.argv[1]?.endsWith('enrollment-cli.js')) {
  main(process.argv.slice(2)).catch((error:unknown)=>{process.stderr.write(`${error instanceof Error?error.message:String(error)}\n`);process.exitCode=1;});
}
