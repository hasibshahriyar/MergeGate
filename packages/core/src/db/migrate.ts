import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createDbPool } from './client.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

async function runMigrations(): Promise<void> {
  const databaseUrl = process.env.DATABASE_URL;
  if (!databaseUrl) {
    throw new Error('DATABASE_URL environment variable is required to run migrations.');
  }

  const sqlPath = path.join(__dirname, 'migrations', '0000_initial.sql');
  const sql = await readFile(sqlPath, 'utf8');
  const pool = createDbPool(databaseUrl);

  try {
    await pool.query(sql);
    console.log('[mergegate] Applied migration 0000_initial.sql successfully.');
  } finally {
    await pool.end();
  }
}

runMigrations().catch((err: unknown) => {
  console.error('[mergegate] Migration failed:', err);
  process.exit(1);
});
