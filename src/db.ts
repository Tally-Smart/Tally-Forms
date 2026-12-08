import fs from 'node:fs/promises';
import path from 'node:path';
import pg from 'pg';
import { config } from './config.js';

// Return dates as plain strings for DATE columns; timestamptz stays a Date.
pg.types.setTypeParser(1082, (v) => v);

export const pool = new pg.Pool({ connectionString: config.databaseUrl, max: 10 });

export type Queryable = pg.Pool | pg.PoolClient;

export async function query<T extends pg.QueryResultRow = any>(text: string, params: unknown[] = [], db: Queryable = pool) {
  return db.query<T>(text, params);
}

export async function one<T extends pg.QueryResultRow = any>(text: string, params: unknown[] = [], db: Queryable = pool): Promise<T | null> {
  const r = await db.query<T>(text, params);
  return r.rows[0] ?? null;
}

export async function tx<T>(fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

/** Wait for the database to accept connections (it may still be starting in Docker). */
export async function waitForDb(log: (msg: string) => void, attempts = 30): Promise<void> {
  for (let i = 1; i <= attempts; i++) {
    try {
      await pool.query('SELECT 1');
      return;
    } catch (e) {
      if (i === attempts) throw e;
      log(`Database not ready (${(e as Error).message}); retrying in 2 s…`);
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
}

/** Apply any .sql files in /migrations that have not been applied yet, in name order. */
export async function migrate(log: (msg: string) => void): Promise<void> {
  const dir = config.migrationsDir;
  const files = (await fs.readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
  await tx(async (c) => {
    await c.query('SELECT pg_advisory_xact_lock(7230101)');
    await c.query(`CREATE TABLE IF NOT EXISTS schema_migrations (
      name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())`);
    const done = new Set((await c.query('SELECT name FROM schema_migrations')).rows.map((r) => r.name));
    for (const f of files) {
      if (done.has(f)) continue;
      log(`Applying migration ${f}`);
      await c.query(await fs.readFile(path.join(dir, f), 'utf8'));
      await c.query('INSERT INTO schema_migrations(name) VALUES ($1)', [f]);
    }
  });
}
