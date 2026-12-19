import pg from 'pg';
import { config } from './config.js';

// BIGINT / COUNT / SUM come back as strings by default; all our values fit in a JS number.
pg.types.setTypeParser(20, Number);   // int8
pg.types.setTypeParser(1700, Number); // numeric

export const pool = new pg.Pool({
  connectionString: config.databaseUrl.replace('sslmode=require', 'sslmode=verify-full'),
  max: config.production ? 3 : 10,
  ssl: /sslmode=require|neon\.tech/.test(config.databaseUrl) ? { rejectUnauthorized: true } : undefined,
});

export const q = async (sql, params = [], c = pool) => (await c.query(sql, params)).rows;
export const one = async (sql, params = [], c = pool) => (await c.query(sql, params)).rows[0];

export async function tx(fn) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const out = await fn(c);
    await c.query('COMMIT');
    return out;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS users (
  id BIGSERIAL PRIMARY KEY,
  username TEXT NOT NULL,
  pass_hash TEXT NOT NULL,
  salt TEXT NOT NULL,
  balance BIGINT NOT NULL DEFAULT 0,
  is_admin INT NOT NULL DEFAULT 0,
  banned INT NOT NULL DEFAULT 0,
  excluded_until BIGINT NOT NULL DEFAULT 0,
  daily_loss_limit BIGINT NOT NULL DEFAULT 0,
  last_refill BIGINT NOT NULL DEFAULT 0,
  country TEXT,
  created_at BIGINT NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS users_username ON users (lower(username));
CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS ledger (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id),
  type TEXT NOT NULL,
  amount BIGINT NOT NULL,
  balance_after BIGINT NOT NULL,
  ref TEXT,
  created_at BIGINT NOT NULL
);
CREATE INDEX IF NOT EXISTS ledger_user ON ledger(user_id, id);
CREATE TABLE IF NOT EXISTS seeds (
  user_id BIGINT PRIMARY KEY REFERENCES users(id),
  server_seed TEXT NOT NULL,
  client_seed TEXT NOT NULL,
  nonce BIGINT NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS seed_history (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id),
  server_seed TEXT NOT NULL,
  server_seed_hash TEXT NOT NULL,
  client_seed TEXT NOT NULL,
  last_nonce BIGINT NOT NULL,
  revealed_at BIGINT NOT NULL
);
CREATE TABLE IF NOT EXISTS bets (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT NOT NULL REFERENCES users(id),
  game TEXT NOT NULL,
  stake BIGINT NOT NULL,
  payout BIGINT NOT NULL DEFAULT 0,
  multiplier DOUBLE PRECISION NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  round_id BIGINT,
  details TEXT NOT NULL DEFAULT '{}',
  seed_hash TEXT,
  client_seed TEXT,
  nonce BIGINT,
  created_at BIGINT NOT NULL,
  settled_at BIGINT
);
CREATE INDEX IF NOT EXISTS bets_user ON bets(user_id, id);
CREATE INDEX IF NOT EXISTS bets_round ON bets(game, round_id, status);
CREATE UNIQUE INDEX IF NOT EXISTS bets_one_open_mines ON bets(user_id) WHERE game = 'mines' AND status = 'open';
CREATE TABLE IF NOT EXISTS pulse_rounds (
  period BIGINT PRIMARY KEY,
  server_seed TEXT NOT NULL,
  seed_hash TEXT NOT NULL,
  starts_at BIGINT NOT NULL,
  ends_at BIGINT NOT NULL,
  result INT,
  settled INT NOT NULL DEFAULT 0
);
`;

// Runs once per process (each serverless cold start). The transaction-scoped advisory lock works through
// Neon's PgBouncer pooler; CREATE ... IF NOT EXISTS is idempotent.
let ready;
export const migrate = (afterSchema = async () => {}) =>
  (ready ??= (async () => {
    await tx(async c => {
      await c.query('SELECT pg_advisory_xact_lock(424242)');
      await c.query(SCHEMA);
    });
    await afterSchema();
  })().catch(e => { ready = undefined; throw e; }));
