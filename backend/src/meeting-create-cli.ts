#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { text } from 'node:stream/consumers';
import { parseArgs } from 'node:util';
import { Pool } from 'pg';
import { z } from 'zod';
import { migrate } from './db.js';
import { defaultRules, setUpMeeting, type NewMeeting } from './meeting-setup.js';
import { FoundationOrganizationLookup } from './organization.js';

const usage = `Usage: meeting:create --title <text> --chair <name> --secretary <name> (--quorum <number> | --rules <file>)
  --quorum <number>     voting members needed, with the default rules
  --rules <file>        a rules profile in JSON instead, or - to read it from standard input
  --organization <did>  the DSA organization this meeting belongs to
  --link-hours <1-168>  how long the personal links work (default 24)`;

export async function main(args: string[], env: NodeJS.ProcessEnv = process.env, input: NodeJS.ReadableStream = process.stdin): Promise<NewMeeting> {
  const option = { type: 'string' } as const;
  // `pnpm run <script> -- …` passes the separator through.
  const { values } = parseArgs({ args: args[0] === '--' ? args.slice(1) : args, options: { title: option, chair: option, secretary: option, quorum: option, rules: option, organization: option, 'link-hours': option } });
  const { title, chair, secretary, quorum, organization } = values;
  if (!env.DATABASE_URL) throw new Error('DATABASE_URL is required');
  if (!title || !chair || !secretary || (quorum === undefined) === (values.rules === undefined)) throw new Error(usage);
  const rules: unknown = values.rules === undefined ? defaultRules(Number(quorum)) : JSON.parse(values.rules === '-' ? await text(input) : await readFile(values.rules, 'utf8'));
  const origin = new URL(env.APP_ORIGIN ?? 'http://localhost:5173').origin;
  const pool = new Pool({ connectionString: env.DATABASE_URL });
  try {
    await migrate(pool);
    return await setUpMeeting(pool, origin, { title, chair, secretary, rules, organization, linkHours: values['link-hours'] === undefined ? undefined : Number(values['link-hours']) },
      env.FOUNDATION_BASE_URL ? FoundationOrganizationLookup.forFoundation(env.FOUNDATION_BASE_URL) : undefined);
  } finally { await pool.end(); }
}

function report({ meetingUrl, officers, linksExpireAt }: NewMeeting): string {
  return `Send each of these links to that person only. Each works once, until ${linksExpireAt}.
${officers.map(({ role, name, url }) => `${role} (${name}): ${url}`).join('\n')}

This link is for everyone else: ${meetingUrl}
People can ask to join there after the chair or the secretary turns that on.
`;
}

if (process.argv[1]?.endsWith('meeting-create-cli.ts') || process.argv[1]?.endsWith('meeting-create-cli.js')) {
  main(process.argv.slice(2)).then((meeting) => process.stdout.write(report(meeting)), (error: unknown) => {
    process.stderr.write(`${error instanceof z.ZodError ? z.prettifyError(error) : error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
