import crypto from 'node:crypto';
import { q, one, tx } from './db.js';
import { config } from './config.js';
import { HttpError, bad } from './http.js';
import { applyDelta } from './wallet.js';
import { ensureSeeds, sha256 } from './fair.js';

export const hashPassword = (pw, salt) => new Promise((ok, no) => crypto.scrypt(pw, salt, 64, (e, k) => (e ? no(e) : ok(k.toString('hex')))));

export async function createUser(username, password, { isAdmin = false, country = null } = {}) {
  if (!/^[a-zA-Z0-9_]{3,20}$/.test(username || '')) throw bad('Username: 3-20 letters, numbers or underscores');
  if (typeof password !== 'string' || password.length < 8) throw bad('Password must be at least 8 characters');
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = await hashPassword(password, salt);
  try {
    return await tx(async c => {
      const { id } = await one(
        'INSERT INTO users (username, pass_hash, salt, is_admin, country, created_at) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id',
        [username, hash, salt, isAdmin ? 1 : 0, country, Date.now()], c);
      await applyDelta(id, config.startingCredits, 'signup_bonus', null, c);
      await ensureSeeds(id, c);
      return id;
    });
  } catch (e) {
    if (e.code === '23505') throw new HttpError(409, 'Username taken');
    throw e;
  }
}

export async function verifyLogin(username, password) {
  const u = await one('SELECT * FROM users WHERE lower(username) = lower($1)', [String(username || '')]);
  if (!u || typeof password !== 'string') throw new HttpError(401, 'Wrong username or password');
  const a = Buffer.from(await hashPassword(password, u.salt), 'hex');
  if (!crypto.timingSafeEqual(a, Buffer.from(u.pass_hash, 'hex'))) throw new HttpError(401, 'Wrong username or password');
  if (u.banned) throw new HttpError(403, 'Account suspended');
  return u;
}

export async function startSession(res, userId) {
  const token = crypto.randomBytes(32).toString('hex');
  await q('INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1, $2, $3)', [sha256(token), userId, Date.now() + config.sessionMs]);
  res.cookie('sid', token, { httpOnly: true, sameSite: 'lax', secure: config.production, maxAge: config.sessionMs, path: '/' });
}

export async function endSession(req, res) {
  const t = readCookie(req, 'sid');
  if (t) await q('DELETE FROM sessions WHERE token_hash = $1', [sha256(t)]);
  res.clearCookie('sid', { path: '/' });
}

function readCookie(req, name) {
  for (const part of (req.headers.cookie || '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === name) return decodeURIComponent(v.join('='));
  }
  return null;
}

export async function currentUser(req) {
  const t = readCookie(req, 'sid');
  if (!t) return null;
  return (await one('SELECT u.* FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.token_hash = $1 AND s.expires_at > $2', [sha256(t), Date.now()])) || null;
}

export async function requireUser(req, res, next) {
  try {
    const u = await currentUser(req);
    if (!u) throw new HttpError(401, 'Please log in');
    if (u.banned) throw new HttpError(403, 'Account suspended');
    req.user = u;
    next();
  } catch (e) { next(e); }
}

export function requireAdmin(req, res, next) {
  requireUser(req, res, err => {
    if (err) return next(err);
    if (!req.user.is_admin) return next(new HttpError(403, 'Admins only'));
    next();
  });
}

export const publicUser = u => ({
  id: u.id, username: u.username, balance: u.balance, isAdmin: !!u.is_admin,
  dailyLossLimit: u.daily_loss_limit, excludedUntil: u.excluded_until, lastRefill: u.last_refill,
});

// Best-effort in-memory rate limiter (per serverless instance).
const hits = new Map();
export function rateLimit(max, windowMs) {
  return (req, res, next) => {
    const key = `${req.path}:${req.ip}`;
    const now = Date.now();
    const arr = (hits.get(key) || []).filter(t => now - t < windowMs);
    arr.push(now);
    hits.set(key, arr);
    if (arr.length > max) return next(new HttpError(429, 'Too many attempts, wait a few minutes'));
    next();
  };
}
