import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { normalizeConnectionString } from '../lib/db.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

async function main() {
  const rawConnStr =
    process.env.POSTGRES_URL_NON_POOLING ||
    process.env.POSTGRES_URL ||
    process.env.DATABASE_URL ||
    '';

  if (!rawConnStr) {
    console.error('Error: POSTGRES_URL or DATABASE_URL is not set.');
    process.exit(1);
  }

  const schemaPath = path.join(rootDir, 'supabase', 'schema.sql');
  const sql = await fs.readFile(schemaPath, 'utf8');

  const isLocal = rawConnStr.includes('localhost') || rawConnStr.includes('127.0.0.1');
  const connStr = isLocal ? rawConnStr : normalizeConnectionString(rawConnStr);
  const client = new pg.Client({
    connectionString: connStr,
    ssl: isLocal ? false : { rejectUnauthorized: false }
  });

  await client.connect();
  try {
    await client.query(sql);
    console.log('Database schema and RLS policies applied successfully.');
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error('Failed to initialize database:', err);
  process.exit(1);
});
