#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { Pool } from 'pg';

const usage = `Usage: meeting:retention --days <1-3650> [--delete]
  --days    delete meetings with no activity for this many days
  --delete  really delete them; without it, only say how many there are`;

/** Deletes whole meetings: the journal, names, seats, sessions and links all go with the meeting row. */
export async function main(args: string[], env: NodeJS.ProcessEnv = process.env): Promise<string> {
  const { values } = parseArgs({ args: args[0] === '--' ? args.slice(1) : args, options: { days: { type: 'string' }, delete: { type: 'boolean', default: false } } });
  const days = /^\d{1,4}$/.test(values.days ?? '') ? Number(values.days) : 0;
  // There is no default period: each organization decides its own.
  if (days < 1 || days > 3650) throw new Error(usage);
  if (!env.DATABASE_URL) throw new Error('DATABASE_URL is required');
  const pool = new Pool({ connectionString: env.DATABASE_URL });
  const expired = `m.created_at < now() - make_interval(days => $1)
    AND NOT EXISTS (SELECT 1 FROM command_decisions d WHERE d.meeting_id = m.id AND d.created_at >= now() - make_interval(days => $1))
    AND NOT EXISTS (SELECT 1 FROM meeting_enrollments e WHERE e.meeting_id = m.id AND e.created_at >= now() - make_interval(days => $1))`;
  try {
    if (!values.delete) {
      const { rows } = await pool.query<{ count: string }>(`SELECT count(*) FROM meetings m WHERE ${expired}`, [days]);
      return `${rows[0]!.count} meetings have had no activity for ${days} days. Nothing was deleted.`;
    }
    const { rowCount } = await pool.query(`DELETE FROM meetings m WHERE ${expired}`, [days]);
    return `Deleted ${rowCount ?? 0} meetings with no activity for ${days} days.`;
  } finally { await pool.end(); }
}

if (process.argv[1]?.endsWith('meeting-retention-cli.ts') || process.argv[1]?.endsWith('meeting-retention-cli.js')) {
  main(process.argv.slice(2)).then((line) => process.stdout.write(`${line}\n`), (error: unknown) => {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  });
}
