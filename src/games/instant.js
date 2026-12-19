// Single-round games: stake, roll, settle in one request.
import { one, tx } from '../db.js';
import { bad, int, num } from '../http.js';
import { takeStake, applyDelta, balanceOf } from '../wallet.js';
import { nextRoll } from '../fair.js';

const floor2 = x => Math.floor(x * 100) / 100;
const floor4 = x => Math.floor(x * 10000) / 10000;
export const HOUSE = 0.99; // 1% house edge (dice, crash, mines)

async function settle(c, userId, game, stake, roll, multiplier, details) {
  const payout = Math.floor(stake * multiplier);
  const status = payout > 0 ? 'won' : 'lost';
  const now = Date.now();
  const { id } = await one(
    `INSERT INTO bets (user_id, game, stake, payout, multiplier, status, details, seed_hash, client_seed, nonce, created_at, settled_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $11) RETURNING id`,
    [userId, game, stake, payout, multiplier, status, JSON.stringify(details), roll.seedHash, roll.clientSeed, roll.nonce, now], c);
  const balance = payout > 0 ? await applyDelta(userId, payout, 'payout', id, c) : await balanceOf(userId, c);
  return { betId: id, stake, payout, multiplier, status, balance, ...details,
    fair: { seedHash: roll.seedHash, clientSeed: roll.clientSeed, nonce: roll.nonce } };
}

// Dice: roll 0.00-99.99. "under" wins if roll < target, "over" wins if roll >= target.
export function playDice(user, body) {
  const stake = Number(body.stake);
  const target = int(body.target, 'Target', 2, 98);
  const direction = body.direction === 'over' ? 'over' : 'under';
  const chance = direction === 'under' ? target : 100 - target;
  const winMult = floor4(HOUSE * 100 / chance);
  return tx(async c => {
    await takeStake(user.id, stake, 'dice', c);
    const r = await nextRoll(user.id, 1, c);
    const roll = Math.floor(r.values[0] * 10000) / 100;
    const win = direction === 'under' ? roll < target : roll >= target;
    return settle(c, user.id, 'dice', stake, r, win ? winMult : 0, { roll, target, direction, winMultiplier: winMult });
  });
}

// Crash (instant): pick a cash-out multiplier; win if the curve reaches it before crashing.
export function playCrash(user, body) {
  const stake = Number(body.stake);
  const cashout = floor2(num(body.cashout, 'Cash-out', 1.01, 1000));
  return tx(async c => {
    await takeStake(user.id, stake, 'crash', c);
    const r = await nextRoll(user.id, 1, c);
    const crashAt = Math.min(1_000_000, Math.max(1, Math.floor(99 / (1 - r.values[0])) / 100));
    return settle(c, user.id, 'crash', stake, r, crashAt >= cashout ? cashout : 0, { crashAt, cashout });
  });
}

// Wheel: 10 segments, expected return 97% for every risk level.
export const WHEELS = {
  low: [1.5, 1.2, 1.2, 1.2, 0, 1.2, 1.2, 1.5, 0, 0.7],
  medium: [0, 1.5, 0, 2, 0, 1.5, 0, 3, 0, 1.7],
  high: [0, 0, 0, 0, 0, 0, 0, 0, 0, 9.7],
};
export function playWheel(user, body) {
  const stake = Number(body.stake);
  if (!WHEELS[body.risk]) throw bad('Risk must be low, medium or high');
  const risk = body.risk;
  return tx(async c => {
    await takeStake(user.id, stake, 'wheel', c);
    const r = await nextRoll(user.id, 1, c);
    const segment = Math.floor(r.values[0] * 10);
    return settle(c, user.id, 'wheel', stake, r, WHEELS[risk][segment], { risk, segment });
  });
}
