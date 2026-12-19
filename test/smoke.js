// End-to-end smoke test: starts the server on a temp DB and exercises every route.
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import pg from 'pg';

// Uses a throwaway database on the Postgres server in TEST_PG (default: local socket).
const admin = process.env.TEST_PG || 'postgres://postgres@localhost:5433/postgres?host=/tmp';
const dbName = 'novaplay_test_' + Date.now();
const root = new pg.Client({ connectionString: admin }); await root.connect(); await root.query(`CREATE DATABASE ${dbName}`);
const dbUrl = admin.replace(/\/postgres(\?|$)/, `/${dbName}$1`);
const PORT = 3900 + Math.floor(Math.random() * 90);
const base = `http://localhost:${PORT}/api`;
const srv = spawn(process.execPath, ['--no-warnings', 'server.js'], {
  env: { ...process.env, PORT, DATABASE_URL: dbUrl, ADMIN_USERNAME: 'admin', ADMIN_PASSWORD: 'adminpass123' }, stdio: ['ignore', 'pipe', 'inherit'],
});
await new Promise(r => srv.stdout.on('data', d => String(d).includes('running') && r()));

function client() {
  let cookie = '';
  return async (p, body, headers = {}) => {
    const res = await fetch(base + p, { method: body === undefined ? 'GET' : 'POST', headers: { 'Content-Type': 'application/json', cookie, ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
    const sc = res.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
    return { status: res.status, data: await res.json() };
  };
}
let passed = 0;
const ok = (name, cond) => { assert.ok(cond, name); passed++; console.log('  ✓', name); };

try {
  const c = client();
  ok('geo-block India (451)', (await c('/me', undefined, { 'cf-ipcountry': 'IN' })).status === 451);
  ok('allow Germany', (await c('/me', undefined, { 'cf-ipcountry': 'DE' })).status === 200);
  ok('register requires age confirmation', (await c('/register', { username: 'alice', password: 'password123' })).status === 400);
  let r = await c('/register', { username: 'alice', password: 'password123', ageConfirmed: true });
  ok('register gives 10,000 demo credits', r.status === 200 && r.data.user.balance === 10000);
  ok('duplicate username rejected', (await client()('/register', { username: 'ALICE', password: 'password123', ageConfirmed: true })).status === 409);

  r = await c('/games/dice', { stake: 100, target: 50, direction: 'under' });
  ok('dice settles', r.status === 200 && ['won', 'lost'].includes(r.data.status) && r.data.roll >= 0 && r.data.roll < 100);
  ok('dice rejects stake over balance', (await c('/games/dice', { stake: 100000, target: 50 })).status === 400);
  ok('dice rejects bad target', (await c('/games/dice', { stake: 100, target: 99 })).status === 400);
  r = await c('/games/crash', { stake: 100, cashout: 2 });
  ok('crash settles', r.status === 200 && r.data.crashAt >= 1 && (r.data.status === 'won') === (r.data.crashAt >= 2));
  r = await c('/games/wheel', { stake: 100, risk: 'medium' });
  ok('wheel settles', r.status === 200 && r.data.segment >= 0 && r.data.segment < 10);

  r = await c('/games/mines/start', { stake: 100, mines: 3 });
  ok('mines start hides positions', r.status === 200 && r.data.minePositions === undefined);
  ok('cannot start second mines game', (await c('/games/mines/start', { stake: 100, mines: 3 })).status === 400);
  const bets = await c('/bets');
  ok('bet history hides live mine positions', bets.data.find(b => b.game === 'mines').details.positions === undefined);
  let g; for (let t = 0; t < 25; t++) { g = (await c('/games/mines/reveal', { tile: t })).data; if (g.status !== 'open') break; if (g.revealed.length === 2) { g = (await c('/games/mines/cashout', {})).data; break; } }
  ok('mines finishes (cash-out or mine)', ['won', 'lost'].includes(g.status) && g.minePositions.length === 3);

  r = await c('/games/pulse');
  const lockedNow = r.data.locked;
  r = await c('/games/pulse/bet', { pick: 'blue', stake: 50 });
  ok('pulse bet accepted (or closed in lock window)', lockedNow ? r.status === 400 : r.status === 200);
  ok('pulse rejects unknown pick', (await c('/games/pulse/bet', { pick: 'purple', stake: 50 })).status === 400);

  // ledger must reconcile with balance
  const me = (await c('/me')).data.user;
  const ledger = (await c('/wallet/ledger')).data;
  ok('ledger sums to balance', ledger.reduce((s, l) => s + l.amount, 0) === me.balance && ledger[0].balance_after === me.balance);
  ok('refill refused when balance high', (await c('/wallet/refill', {})).status === 400);

  // provably fair: rotate, then recompute a dice roll from the revealed seed
  const before = (await c('/fair')).data;
  const d = (await c('/games/dice', { stake: 10, target: 50 })).data;
  const after = (await c('/fair/rotate', { clientSeed: 'my-seed' })).data;
  const revealed = after.history[0];
  const { createHmac, createHash } = await import('node:crypto');
  ok('revealed seed matches pre-bet hash', createHash('sha256').update(revealed.server_seed).digest('hex') === before.serverSeedHash);
  const f = createHmac('sha256', revealed.server_seed).update(`${d.fair.clientSeed}:${d.fair.nonce}:0`).digest().readUInt32BE(0) / 2 ** 32;
  ok('dice roll recomputes from revealed seed', Math.floor(f * 10000) / 100 === d.roll);
  ok('new client seed active, nonce reset', after.clientSeed === 'my-seed' && after.nonce === 0);

  // limits
  const loss = (await c('/me')).data.lossToday;
  const lim = Math.max(loss, 0) + 50;
  ok('set loss limit', (await c('/limits', { dailyLossLimit: lim })).status === 200);
  ok('limit cannot be raised', (await c('/limits', { dailyLossLimit: lim + 1 })).status === 400);
  ok('bet over limit blocked', (await c('/games/dice', { stake: 100, target: 50 })).status === 403);
  const b = client();
  await b('/register', { username: 'bob', password: 'password123', ageConfirmed: true });
  ok('self-exclusion', (await b('/self-exclude', { days: 1 })).status === 200);
  ok('excluded user cannot bet', (await b('/games/dice', { stake: 100, target: 50 })).status === 403);

  // concurrency: 20 parallel max bets from a fresh account can't take the balance below zero
  const cc = client();
  await cc('/register', { username: 'carol', password: 'password123', ageConfirmed: true });
  const rs = await Promise.all(Array.from({ length: 20 }, () => cc('/games/crash', { stake: 1000, cashout: 1000 })));
  const carol = (await cc('/me')).data.user;
  const carolLedger = (await cc('/wallet/ledger')).data;
  ok('parallel bets never overspend', carol.balance >= 0 && rs.filter(r => r.status === 200).length <= 10 && carolLedger.reduce((s, l) => s + l.amount, 0) === carol.balance);

  // admin
  ok('non-admin blocked from admin', (await c('/admin/stats')).status === 403);
  const a = client();
  await a('/login', { username: 'admin', password: 'adminpass123' });
  const st = await a('/admin/stats');
  ok('admin stats', st.status === 200 && st.data.users.n === 4);
  const users = (await a('/admin/users')).data;
  const alice = users.find(u => u.username === 'alice');
  ok('admin credit adjust', (await a(`/admin/users/${alice.id}/credits`, { amount: 500 })).status === 200);
  await a(`/admin/users/${alice.id}/ban`, { banned: true });
  ok('banned user logged out', (await c('/me')).data.user === null);
  ok('banned user cannot log in', (await client()('/login', { username: 'alice', password: 'password123' })).status === 403);
  ok('wrong password rejected', (await client()('/login', { username: 'bob', password: 'nope-nope' })).status === 401);

  console.log(`\n${passed} checks passed`);
} catch (e) {
  console.error('\nFAILED:', e.message); process.exitCode = 1;
} finally {
  srv.kill(); await new Promise(r => setTimeout(r, 300));
  await root.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`); await root.end();
}
