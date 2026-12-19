import express from 'express';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { config } from './src/config.js';
import { q, one, tx, migrate } from './src/db.js';
import { h, HttpError, bad, int } from './src/http.js';
import { hashPassword, createUser, verifyLogin, startSession, endSession, currentUser, requireUser, requireAdmin, publicUser, rateLimit } from './src/auth.js';
import { claimRefill, applyDelta, lossToday } from './src/wallet.js';
import { publicSeeds, rotateSeeds } from './src/fair.js';
import { playDice, playCrash, playWheel, WHEELS } from './src/games/instant.js';
import { minesStart, minesReveal, minesCashout, minesState } from './src/games/mines.js';
import { pulseState, pulseBet } from './src/games/pulse.js';

export const app = express();
app.set('trust proxy', true);
app.disable('x-powered-by');
app.use(express.json({ limit: '20kb' }));

app.use((req, res, next) => {
  res.set({
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'same-origin',
    'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:",
  });
  next();
});

// ---- Geo-blocking: runs before everything else, including static files ----
function countryOf(req) {
  for (const hdr of config.geoHeaders) {
    const v = req.headers[hdr];
    if (v && /^[A-Za-z]{2}$/.test(v)) return v.toUpperCase();
  }
  return null;
}
app.use((req, res, next) => {
  const country = countryOf(req);
  req.country = country;
  const blocked = country ? config.blockedCountries.includes(country) : config.requireGeo;
  if (!blocked) return next();
  const msg = country ? `This service is not available in your country (${country}).` : 'We could not confirm your location, so this service is unavailable.';
  if (req.path.startsWith('/api/')) return res.status(451).json({ error: msg });
  res.status(451).type('html').send(`<!doctype html><meta name=viewport content="width=device-width"><title>Unavailable</title><body style="font-family:system-ui;background:#0b0d17;color:#e8eaf6;display:grid;place-items:center;height:100vh;margin:0"><div style="max-width:420px;text-align:center;padding:24px"><h1>Not available</h1><p>${msg}</p></div>`);
});

// ---- Schema + admin bootstrap, once per instance ----
async function bootstrapAdmin() {
  const { ADMIN_USERNAME: u, ADMIN_PASSWORD: p } = process.env;
  if (!u || !p) return;
  const existing = await one('SELECT id FROM users WHERE lower(username) = lower($1)', [u]);
  if (existing) {
    // Keep the admin password in step with ADMIN_PASSWORD, so changing the env var rotates it.
    const salt = crypto.randomBytes(16).toString('hex');
    await q('UPDATE users SET is_admin = 1, salt = $1, pass_hash = $2 WHERE id = $3', [salt, await hashPassword(p, salt), existing.id]);
  }
  else await createUser(u, p, { isAdmin: true });
}
app.use('/api', (req, res, next) => migrate(bootstrapAdmin).then(() => next(), next));

// ---- Auth ----
app.post('/api/register', rateLimit(10, 10 * 60_000), h(async (req, res) => {
  const { username, password, ageConfirmed } = req.body || {};
  if (ageConfirmed !== true) throw bad('You must confirm you are 18 or older');
  const id = await createUser(username, password, { country: req.country });
  await startSession(res, id);
  return { user: publicUser(await one('SELECT * FROM users WHERE id = $1', [id])) };
}));
app.post('/api/login', rateLimit(20, 10 * 60_000), h(async (req, res) => {
  const u = await verifyLogin(req.body?.username, req.body?.password);
  await startSession(res, u.id);
  return { user: publicUser(u) };
}));
app.post('/api/logout', h(async (req, res) => { await endSession(req, res); return { ok: true }; }));
app.get('/api/me', h(async req => {
  const u = await currentUser(req);
  return { user: u ? publicUser(u) : null, lossToday: u ? await lossToday(u.id) : 0, config: { minStake: config.minStake, maxStake: config.maxStake, refillAmount: config.refillAmount, refillBelow: config.refillBelow } };
}));

// ---- Wallet & account ----
app.post('/api/wallet/refill', requireUser, h(async req => ({ balance: await tx(c => claimRefill(req.user.id, c)) })));
app.get('/api/wallet/ledger', requireUser, h(req =>
  q('SELECT id, type, amount, balance_after, ref, created_at FROM ledger WHERE user_id = $1 ORDER BY id DESC LIMIT 100', [req.user.id])));
app.get('/api/bets', requireUser, h(async req =>
  (await q('SELECT id, game, stake, payout, multiplier, status, round_id, details, seed_hash, client_seed, nonce, created_at FROM bets WHERE user_id = $1 ORDER BY id DESC LIMIT 100', [req.user.id]))
    .map(b => {
      const d = JSON.parse(b.details);
      if (b.game === 'mines' && b.status === 'open') delete d.positions; // never leak live mine positions
      return { ...b, details: d };
    })));

app.post('/api/limits', requireUser, h(async req => {
  const limit = int(req.body?.dailyLossLimit ?? 0, 'Daily loss limit', 0, 10_000_000);
  const current = req.user.daily_loss_limit;
  // Setting or lowering a limit applies at once; raising or removing one is not allowed from the app.
  if (current > 0 && (limit === 0 || limit > current)) throw bad('To protect you, limits can only be lowered here. Contact support to raise or remove one.');
  await q('UPDATE users SET daily_loss_limit = $1 WHERE id = $2', [limit, req.user.id]);
  return { ok: true, dailyLossLimit: limit };
}));
app.post('/api/self-exclude', requireUser, h(async req => {
  const days = { 1: 1, 7: 7, 30: 30, 180: 180 }[req.body?.days];
  if (!days) throw bad('Choose 1, 7, 30 or 180 days');
  const until = Date.now() + days * 86_400_000;
  await q('UPDATE users SET excluded_until = GREATEST(excluded_until, $1) WHERE id = $2', [until, req.user.id]);
  return { ok: true, excludedUntil: until };
}));

// ---- Provably fair ----
app.get('/api/fair', requireUser, h(req => publicSeeds(req.user.id)));
app.post('/api/fair/rotate', requireUser, h(async req => {
  const cs = req.body?.clientSeed;
  if (cs != null && !/^[\w-]{1,64}$/.test(cs)) throw bad('Client seed: up to 64 letters, numbers, _ or -');
  if (await minesState(req.user)) throw bad('Finish your Mines game before changing seeds');
  await tx(c => rotateSeeds(req.user.id, cs, c));
  return publicSeeds(req.user.id);
}));

// ---- Games ----
app.post('/api/games/dice', requireUser, h(req => playDice(req.user, req.body || {})));
app.post('/api/games/crash', requireUser, h(req => playCrash(req.user, req.body || {})));
app.get('/api/games/wheel', h(() => WHEELS));
app.post('/api/games/wheel', requireUser, h(req => playWheel(req.user, req.body || {})));
app.get('/api/games/mines', requireUser, h(async req => ({ game: await minesState(req.user) })));
app.post('/api/games/mines/start', requireUser, h(req => minesStart(req.user, req.body || {})));
app.post('/api/games/mines/reveal', requireUser, h(req => minesReveal(req.user, req.body || {})));
app.post('/api/games/mines/cashout', requireUser, h(req => minesCashout(req.user)));
app.get('/api/games/pulse', h(async req => pulseState(await currentUser(req))));
app.post('/api/games/pulse/bet', requireUser, h(req => pulseBet(req.user, req.body || {})));

// ---- Admin ----
app.get('/api/admin/stats', requireAdmin, h(async () => {
  const since = Date.now() - 86_400_000;
  const all = await one("SELECT COUNT(*) bets, COALESCE(SUM(stake),0) staked, COALESCE(SUM(payout),0) paid FROM bets WHERE status != 'open'");
  const day = await one("SELECT COUNT(*) bets, COALESCE(SUM(stake),0) staked, COALESCE(SUM(payout),0) paid FROM bets WHERE status != 'open' AND created_at >= $1", [since]);
  const byGame = await q("SELECT game, COUNT(*) bets, SUM(stake) staked, SUM(payout) paid FROM bets WHERE status != 'open' GROUP BY game");
  const users = await one('SELECT COUNT(*) n, COUNT(*) FILTER (WHERE created_at >= $1) new24h FROM users', [since]);
  return { users, all, day, byGame };
}));
app.get('/api/admin/users', requireAdmin, h(req => {
  const like = `%${String(req.query.q || '').replace(/[%_\\]/g, '\\$&')}%`;
  return q('SELECT id, username, balance, is_admin, banned, excluded_until, daily_loss_limit, country, created_at FROM users WHERE username ILIKE $1 ORDER BY id DESC LIMIT 100', [like]);
}));
app.post('/api/admin/users/:id/ban', requireAdmin, h(async req => {
  const id = int(req.params.id, 'User id', 1, Number.MAX_SAFE_INTEGER);
  if (id === req.user.id) throw bad('You cannot ban yourself');
  await q('UPDATE users SET banned = $1 WHERE id = $2', [req.body?.banned ? 1 : 0, id]);
  if (req.body?.banned) await q('DELETE FROM sessions WHERE user_id = $1', [id]);
  return { ok: true };
}));
app.post('/api/admin/users/:id/credits', requireAdmin, h(async req => {
  const id = int(req.params.id, 'User id', 1, Number.MAX_SAFE_INTEGER);
  const amount = int(req.body?.amount, 'Amount', -10_000_000, 10_000_000);
  if (!(await one('SELECT 1 FROM users WHERE id = $1', [id]))) throw new HttpError(404, 'No such user');
  return { balance: await tx(c => applyDelta(id, amount, 'admin_adjust', `by:${req.user.username}`, c)) };
}));
app.get('/api/admin/bets', requireAdmin, h(() =>
  q('SELECT b.id, u.username, b.game, b.stake, b.payout, b.status, b.created_at FROM bets b JOIN users u ON u.id = b.user_id ORDER BY b.id DESC LIMIT 100')));

// ---- Static frontend ----
const pub = path.join(path.dirname(fileURLToPath(import.meta.url)), 'web');
app.use(express.static(pub));
app.get(/^\/(?!api\/).*/, (req, res) => res.sendFile(path.join(pub, 'index.html')));

app.use((req, res) => res.status(404).json({ error: 'Not found' }));
app.use((err, req, res, next) => {
  const status = err.status || (err.type === 'entity.parse.failed' ? 400 : 500);
  if (status >= 500) console.error(err);
  res.status(status).json({ error: status >= 500 ? 'Server error' : err.message });
});

