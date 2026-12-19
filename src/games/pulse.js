// Pulse: shared 30-second rounds. A number 0-9 is drawn from a seed whose hash is published when the round opens.
// Serverless-friendly: rounds are created and settled lazily whenever anyone loads or bets.
import crypto from 'node:crypto';
import { q, one, tx } from '../db.js';
import { config } from '../config.js';
import { bad } from '../http.js';
import { takeStake, applyDelta, balanceOf } from '../wallet.js';
import { randomSeed, sha256 } from '../fair.js';

// Every pick returns 96% on average.
export const PICKS = {
  blue: { label: 'Blue (0-3)', mult: 2.4, wins: n => n <= 3 },
  amber: { label: 'Amber (4-6)', mult: 3.2, wins: n => n >= 4 && n <= 6 },
  rose: { label: 'Rose (7-9)', mult: 3.2, wins: n => n >= 7 },
  odd: { label: 'Odd', mult: 1.92, wins: n => n % 2 === 1 },
  even: { label: 'Even', mult: 1.92, wins: n => n % 2 === 0 },
};
for (let i = 0; i <= 9; i++) PICKS[`n${i}`] = { label: `Number ${i}`, mult: 9.6, wins: n => n === i };

export function pulseResult(serverSeed, period) {
  const buf = crypto.createHmac('sha256', serverSeed).update(`pulse:${period}`).digest();
  return Math.floor((buf.readUInt32BE(0) / 2 ** 32) * 10);
}

const periodFor = t => Math.floor(t / config.pulseRoundMs);

async function ensureRound(period, c) {
  const seed = randomSeed();
  await q('INSERT INTO pulse_rounds (period, server_seed, seed_hash, starts_at, ends_at) VALUES ($1, $2, $3, $4, $5) ON CONFLICT (period) DO NOTHING',
    [period, seed, sha256(seed), period * config.pulseRoundMs, (period + 1) * config.pulseRoundMs], c);
  return one('SELECT * FROM pulse_rounds WHERE period = $1', [period], c);
}

// Settle every finished round that still has open bets or no result. SKIP LOCKED lets concurrent requests share the work.
export async function settleDue() {
  const now = Date.now();
  for (;;) {
    const done = await tx(async c => {
      const r = await one('SELECT * FROM pulse_rounds WHERE settled = 0 AND ends_at <= $1 ORDER BY period LIMIT 1 FOR UPDATE SKIP LOCKED', [now], c);
      if (!r) return true;
      const result = pulseResult(r.server_seed, r.period);
      const bets = await q("SELECT * FROM bets WHERE game = 'pulse' AND round_id = $1 AND status = 'open' ORDER BY user_id", [r.period], c);
      for (const b of bets) {
        const p = PICKS[JSON.parse(b.details).pick];
        const mult = p.wins(result) ? p.mult : 0;
        const payout = Math.floor(b.stake * mult);
        await q('UPDATE bets SET status = $1, payout = $2, multiplier = $3, settled_at = $4 WHERE id = $5',
          [payout > 0 ? 'won' : 'lost', payout, mult, Date.now(), b.id], c);
        if (payout > 0) await applyDelta(b.user_id, payout, 'payout', b.id, c);
      }
      await q('UPDATE pulse_rounds SET result = $1, settled = 1 WHERE period = $2', [result, r.period], c);
      return false;
    });
    if (done) return;
  }
}

export async function pulseState(user) {
  await settleDue();
  const now = Date.now();
  const r = await ensureRound(periodFor(now));
  const history = await q('SELECT period, result, seed_hash, server_seed FROM pulse_rounds WHERE settled = 1 ORDER BY period DESC LIMIT 20');
  const myBets = user ? (await q("SELECT id, round_id, stake, payout, status, details FROM bets WHERE user_id = $1 AND game = 'pulse' ORDER BY id DESC LIMIT 15", [user.id]))
    .map(({ details, ...b }) => ({ ...b, pick: JSON.parse(details).pick })) : [];
  return {
    period: r.period, seedHash: r.seed_hash, endsAt: r.ends_at, now,
    locked: r.ends_at - now <= config.pulseLockMs,
    picks: Object.fromEntries(Object.entries(PICKS).map(([k, v]) => [k, { label: v.label, mult: v.mult }])),
    history, myBets,
  };
}

export async function pulseBet(user, body) {
  const stake = Number(body.stake);
  if (!PICKS[body.pick]) throw bad('Unknown pick');
  await settleDue();
  return tx(async c => {
    const now = Date.now();
    const r = await ensureRound(periodFor(now), c);
    if (r.ends_at - now <= config.pulseLockMs) throw bad('Betting is closed for this round, wait for the next one');
    await takeStake(user.id, stake, 'pulse', c);
    await q("INSERT INTO bets (user_id, game, stake, status, round_id, details, seed_hash, created_at) VALUES ($1, 'pulse', $2, 'open', $3, $4, $5, $6)",
      [user.id, stake, r.period, JSON.stringify({ pick: body.pick }), r.seed_hash, now], c);
    return { ok: true, period: r.period, balance: await balanceOf(user.id, c) };
  });
}
