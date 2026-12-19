import crypto from 'node:crypto';
import { q, one } from './db.js';

export const sha256 = s => crypto.createHash('sha256').update(s).digest('hex');
export const randomSeed = () => crypto.randomBytes(32).toString('hex');

// Deterministic floats in [0,1) from (serverSeed, clientSeed, nonce). Same algorithm is in web/verify.js.
export function floats(serverSeed, clientSeed, nonce, count) {
  const out = [];
  for (let cursor = 0; out.length < count; cursor++) {
    const buf = crypto.createHmac('sha256', serverSeed).update(`${clientSeed}:${nonce}:${cursor}`).digest();
    for (let i = 0; i < 32 && out.length < count; i += 4) out.push(buf.readUInt32BE(i) / 2 ** 32);
  }
  return out;
}

export async function ensureSeeds(userId, c) {
  await q('INSERT INTO seeds (user_id, server_seed, client_seed, nonce) VALUES ($1, $2, $3, 0) ON CONFLICT (user_id) DO NOTHING',
    [userId, randomSeed(), crypto.randomBytes(8).toString('hex')], c);
  return one('SELECT * FROM seeds WHERE user_id = $1', [userId], c);
}

// Take the next (seed, nonce) for a bet. Call inside a transaction that has locked the user row.
export async function nextRoll(userId, count, c) {
  await ensureSeeds(userId, c);
  const s = await one('UPDATE seeds SET nonce = nonce + 1 WHERE user_id = $1 RETURNING server_seed, client_seed, nonce - 1 AS nonce', [userId], c);
  return {
    seedHash: sha256(s.server_seed),
    clientSeed: s.client_seed,
    nonce: s.nonce,
    values: floats(s.server_seed, s.client_seed, s.nonce, count),
  };
}

export async function publicSeeds(userId) {
  const s = await ensureSeeds(userId);
  const history = await q(
    'SELECT server_seed, server_seed_hash, client_seed, last_nonce, revealed_at FROM seed_history WHERE user_id = $1 ORDER BY id DESC LIMIT 20', [userId]);
  return { serverSeedHash: sha256(s.server_seed), clientSeed: s.client_seed, nonce: s.nonce, history };
}

// Reveal the current server seed and start a new pair.
export async function rotateSeeds(userId, newClientSeed, c) {
  await ensureSeeds(userId, c);
  const s = await one('SELECT * FROM seeds WHERE user_id = $1 FOR UPDATE', [userId], c);
  await q('INSERT INTO seed_history (user_id, server_seed, server_seed_hash, client_seed, last_nonce, revealed_at) VALUES ($1, $2, $3, $4, $5, $6)',
    [userId, s.server_seed, sha256(s.server_seed), s.client_seed, s.nonce - 1, Date.now()], c);
  await q('UPDATE seeds SET server_seed = $1, client_seed = $2, nonce = 0 WHERE user_id = $3',
    [randomSeed(), newClientSeed || crypto.randomBytes(8).toString('hex'), userId], c);
}
