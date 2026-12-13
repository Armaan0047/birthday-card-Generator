import pg from 'pg';

const { Pool } = pg;

let pool = null;
let testExecutor = null;

/**
 * Override query executor for automated in-memory Postgres tests.
 */
export function setTestQueryExecutor(fn) {
  testExecutor = fn;
}

export function normalizeConnectionString(rawConnStr) {
  if (!rawConnStr) return '';
  try {
    const u = new URL(rawConnStr);
    u.searchParams.delete('sslmode');
    u.searchParams.delete('uselibpqcompat');
    return u.toString();
  } catch {
    return rawConnStr;
  }
}

export function getConnectionString() {
  return (
    process.env.POSTGRES_URL ||
    process.env.POSTGRES_PRISMA_URL ||
    process.env.POSTGRES_URL_NON_POOLING ||
    process.env.DATABASE_URL ||
    ''
  );
}

export function getPool() {
  if (pool) return pool;
  const rawConnStr = getConnectionString();
  if (!rawConnStr) {
    throw new Error('Database connection string is not configured in environment variables.');
  }

  const isLocal = rawConnStr.includes('localhost') || rawConnStr.includes('127.0.0.1');
  const connStr = isLocal ? rawConnStr : normalizeConnectionString(rawConnStr);
  pool = new Pool({
    connectionString: connStr,
    max: 4,
    idleTimeoutMillis: 15000,
    connectionTimeoutMillis: 8000,
    ssl: isLocal ? false : { rejectUnauthorized: false }
  });
  pool.on('error', (err) => {
    console.error('[db] Unexpected pool error:', err.message);
  });
  return pool;
}

export async function query(text, params = []) {
  if (testExecutor) {
    return testExecutor(text, params);
  }
  const p = getPool();
  return p.query(text, params);
}
