import { readFile, readdir } from 'node:fs/promises';
import type { Pool, PoolClient } from 'pg';

const migrationsUrl = new URL('../migrations/', import.meta.url);
const MIGRATION_LOCK = 7_261_992;

/**
 * Applies the migrations a database has not recorded yet. A current database is only read, so the operator
 * commands can call this during a meeting without taking the table locks that ALTER TABLE needs.
 */
export async function migrate(pool: Pool): Promise<void> {
  const files = (await readdir(migrationsUrl)).filter((file) => file.endsWith('.sql')).sort();
  const ledger = await pool.query<{ present: boolean }>("SELECT to_regclass('schema_migrations') IS NOT NULL AS present");
  if (ledger.rows[0]?.present && (await pending(pool, files)).length === 0) return;
  await withTransaction(pool, async (client) => {
    await client.query('SELECT pg_advisory_xact_lock($1)', [MIGRATION_LOCK]);
    await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
    // Databases older than this ledger run every file once more; the files are idempotent.
    for (const file of await pending(client, files)) {
      await client.query(await readFile(new URL(file, migrationsUrl), 'utf8'));
      await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [file]);
    }
  });
}

async function pending(database: Pick<Pool | PoolClient, 'query'>, files: readonly string[]): Promise<string[]> {
  const applied = new Set((await database.query<{ name: string }>('SELECT name FROM schema_migrations')).rows.map((row) => row.name));
  return files.filter((file) => !applied.has(file));
}

export async function withTransaction<T>(
  pool: Pool,
  callback: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  let broken: Error | undefined;
  try {
    await client.query('BEGIN');
    const result = await callback(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    // A connection that cannot roll back is discarded; the caller still sees the original error.
    await client.query('ROLLBACK').catch((failure: unknown) => { broken = failure instanceof Error ? failure : new Error(String(failure)); });
    throw error;
  } finally {
    client.release(broken);
  }
}
