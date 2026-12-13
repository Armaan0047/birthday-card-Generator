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

    // Recover URLs exclusively for known administrator-owned verification cards
    // (preserves private/unlisted NULL invariants for all other users' personal cards)
    const recoverRes = await client.query(
      `UPDATE generated_cards
       SET
         is_admin_test = true,
         admin_authorized = true,
         source_origin = 'admin_verification',
         share_url = COALESCE(share_url, 'https://happybirthday16-12-26.vercel.app/index.html?card=' || card_id)
       WHERE card_id IN ('tz8IkYT4', 'XzdRJ5rU', 'abK4NCOr')
         AND (share_url IS NULL OR is_admin_test = false)
       RETURNING card_id`
    );

    console.log(
      `Database schema and RLS policies applied successfully. Recovered admin verification cards: ${recoverRes.rowCount}`
    );
  } finally {
    await client.end();
  }
}

main().catch((err) => {
  console.error('Failed to initialize database:', err);
  process.exit(1);
});
