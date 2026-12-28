import { drizzle } from 'drizzle-orm/node-postgres';
import type { PgDatabase, PgQueryResultHKT } from 'drizzle-orm/pg-core';
import pg from 'pg';
import * as schema from './schema.js';

/**
 * Shared Drizzle database handle accepting both production node-postgres pools
 * and embedded PGlite databases in automated tests with strict typing.
 */
export type MergeGateDb = PgDatabase<PgQueryResultHKT, typeof schema>;

export function createDbPool(databaseUrl: string): pg.Pool {
  return new pg.Pool({
    connectionString: databaseUrl,
    max: 10,
    idleTimeoutMillis: 30_000,
    connectionTimeoutMillis: 5_000,
  });
}

export function createDb(pool: pg.Pool): MergeGateDb {
  return drizzle(pool, { schema });
}
