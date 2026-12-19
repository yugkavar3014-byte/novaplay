// Mines: 5x5 grid, reveal safe tiles to raise the multiplier, cash out any time.
import { one, q, tx } from '../db.js';
import { bad, int } from '../http.js';
import { takeStake, applyDelta, lockUser, balanceOf } from '../wallet.js';
import { nextRoll } from '../fair.js';
import { HOUSE } from './instant.js';

const TILES = 25;

export function minesMultiplier(mines, revealed) {
  let m = HOUSE;
  for (let i = 0; i < revealed; i++) m *= (TILES - i) / (TILES - mines - i);
  return Math.floor(m * 10000) / 10000;
}

// Fisher-Yates shuffle driven by provably-fair floats; first `mines` tiles are mines.
export function minePositions(values, mines) {
  const tiles = [...Array(TILES).keys()];
  for (let i = TILES - 1; i > 0; i--) {
    const j = Math.floor(values[TILES - 1 - i] * (i + 1));
    [tiles[i], tiles[j]] = [tiles[j], tiles[i]];
  }
  return tiles.slice(0, mines).sort((a, b) => a - b);
}

const openGame = (userId, c) => one("SELECT * FROM bets WHERE user_id = $1 AND game = 'mines' AND status = 'open'", [userId], c);

function view(bet) {
  const d = JSON.parse(bet.details);
  const out = {
    betId: bet.id, stake: bet.stake, status: bet.status, mines: d.mines, revealed: d.revealed,
    multiplier: minesMultiplier(d.mines, d.revealed.length),
    nextMultiplier: minesMultiplier(d.mines, d.revealed.length + 1),
    payout: bet.payout,
    fair: { seedHash: bet.seed_hash, clientSeed: bet.client_seed, nonce: bet.nonce },
  };
  if (bet.status !== 'open') out.minePositions = d.positions;
  return out;
}

export const minesState = async user => { const b = await openGame(user.id); return b ? view(b) : null; };

export function minesStart(user, body) {
  const stake = Number(body.stake);
  const mines = int(body.mines, 'Mines', 1, 24);
  return tx(async c => {
    await lockUser(user.id, c);
    if (await openGame(user.id, c)) throw bad('Finish your current Mines game first');
    await takeStake(user.id, stake, 'mines', c);
    const r = await nextRoll(user.id, TILES - 1, c);
    const details = { mines, positions: minePositions(r.values, mines), revealed: [] };
    const bet = await one(
      `INSERT INTO bets (user_id, game, stake, status, details, seed_hash, client_seed, nonce, created_at)
       VALUES ($1, 'mines', $2, 'open', $3, $4, $5, $6, $7) RETURNING *`,
      [user.id, stake, JSON.stringify(details), r.seedHash, r.clientSeed, r.nonce, Date.now()], c);
    return { ...view(bet), balance: await balanceOf(user.id, c) };
  });
}

async function finish(c, bet, d, won) {
  const multiplier = won ? minesMultiplier(d.mines, d.revealed.length) : 0;
  const payout = Math.floor(bet.stake * multiplier);
  await q('UPDATE bets SET status = $1, payout = $2, multiplier = $3, details = $4, settled_at = $5 WHERE id = $6',
    [won ? 'won' : 'lost', payout, multiplier, JSON.stringify(d), Date.now(), bet.id], c);
  if (payout > 0) await applyDelta(bet.user_id, payout, 'payout', bet.id, c);
}

export function minesReveal(user, body) {
  const tile = int(body.tile, 'Tile', 0, TILES - 1);
  return tx(async c => {
    await lockUser(user.id, c);
    const bet = await openGame(user.id, c);
    if (!bet) throw bad('No Mines game in progress');
    const d = JSON.parse(bet.details);
    if (d.revealed.includes(tile)) throw bad('Tile already revealed');
    d.revealed.push(tile);
    const hitMine = d.positions.includes(tile);
    if (hitMine) await finish(c, bet, d, false);
    else if (d.revealed.length === TILES - d.mines) await finish(c, bet, d, true);
    else await q('UPDATE bets SET details = $1 WHERE id = $2', [JSON.stringify(d), bet.id], c);
    const updated = await one('SELECT * FROM bets WHERE id = $1', [bet.id], c);
    return { ...view(updated), hitMine, balance: await balanceOf(user.id, c) };
  });
}

export function minesCashout(user) {
  return tx(async c => {
    await lockUser(user.id, c);
    const bet = await openGame(user.id, c);
    if (!bet) throw bad('No Mines game in progress');
    const d = JSON.parse(bet.details);
    if (d.revealed.length === 0) throw bad('Reveal at least one tile first');
    await finish(c, bet, d, true);
    const updated = await one('SELECT * FROM bets WHERE id = $1', [bet.id], c);
    return { ...view(updated), balance: await balanceOf(user.id, c) };
  });
}
