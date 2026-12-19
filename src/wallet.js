import { q, one } from './db.js';
import { config } from './config.js';
import { HttpError, bad } from './http.js';

// Lock and re-read the user inside a transaction so concurrent bets can't overspend.
export const lockUser = (userId, c) => one('SELECT * FROM users WHERE id = $1 FOR UPDATE', [userId], c);

// Every balance change goes through here and is written to the ledger. Call inside a transaction.
export async function applyDelta(userId, delta, type, ref, c) {
  const u = await one('UPDATE users SET balance = balance + $1 WHERE id = $2 RETURNING balance', [delta, userId], c);
  if (u.balance < 0) throw bad('Not enough credits'); // transaction rolls back
  await q('INSERT INTO ledger (user_id, type, amount, balance_after, ref, created_at) VALUES ($1, $2, $3, $4, $5, $6)',
    [userId, type, delta, u.balance, ref == null ? null : String(ref), Date.now()], c);
  return u.balance;
}

const startOfUtcDay = () => { const d = new Date(); d.setUTCHours(0, 0, 0, 0); return d.getTime(); };

export async function lossToday(userId, c) {
  const r = await one('SELECT COALESCE(SUM(stake - payout), 0) AS loss FROM bets WHERE user_id = $1 AND created_at >= $2', [userId, startOfUtcDay()], c);
  return r.loss;
}

// Responsible-gambling checks before any stake is taken.
export async function checkCanBet(user, stake, c) {
  if (user.banned) throw new HttpError(403, 'Account suspended');
  if (user.excluded_until > Date.now()) throw new HttpError(403, `Self-exclusion active until ${new Date(user.excluded_until).toUTCString()}`);
  if (!Number.isInteger(stake) || stake < config.minStake || stake > config.maxStake)
    throw bad(`Stake must be a whole number from ${config.minStake} to ${config.maxStake}`);
  if (user.daily_loss_limit > 0 && (await lossToday(user.id, c)) + stake > user.daily_loss_limit)
    throw new HttpError(403, 'This stake would go over your daily loss limit');
}

// Locks the user, checks limits and takes the stake. Returns the fresh user row.
export async function takeStake(userId, stake, game, c) {
  const user = await lockUser(userId, c);
  await checkCanBet(user, stake, c);
  await applyDelta(userId, -stake, 'stake', game, c);
  return user;
}

export async function claimRefill(userId, c) {
  const user = await lockUser(userId, c);
  const now = Date.now();
  if (user.balance >= config.refillBelow) throw bad(`Refill is available when your balance is below ${config.refillBelow}`);
  if (now - user.last_refill < config.refillCooldownMs) throw bad('Refill already claimed recently, try again later');
  await q('UPDATE users SET last_refill = $1 WHERE id = $2', [now, userId], c);
  return applyDelta(userId, config.refillAmount, 'refill', null, c);
}

export const balanceOf = async (userId, c) => (await one('SELECT balance FROM users WHERE id = $1', [userId], c)).balance;
