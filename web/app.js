const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const fmt = n => Number(n).toLocaleString('en-US');
const when = t => new Date(t).toLocaleString();
const state = { user: null, config: {}, timers: [] };

async function api(path, body) {
  const res = await fetch('/api' + path, body === undefined ? {} : { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}
function toast(msg, err = false) {
  const t = $('#toast'); t.textContent = msg; t.className = 'show' + (err ? ' err' : '');
  clearTimeout(toast.t); toast.t = setTimeout(() => (t.className = ''), 2600);
}
const fail = e => toast(e.message, true);
function setBalance(b) { if (state.user) { state.user.balance = b; renderAccount(); } }

async function refreshMe() {
  const me = await api('/me');
  state.user = me.user; state.config = me.config; state.lossToday = me.lossToday;
  renderAccount();
}
function renderAccount() {
  const el = $('#account');
  if (!state.user) { el.innerHTML = '<a href="#/login">Log in</a>'; return; }
  el.innerHTML = `<div class="row"><span class="bal">◆ ${fmt(state.user.balance)}</span>${state.user.isAdmin ? '<a href="#/admin">Admin</a>' : ''}<a href="#" id="logout" class="small muted">Log out</a></div>`;
  $('#logout').onclick = async e => { e.preventDefault(); await api('/logout', {}); state.user = null; location.hash = '#/login'; renderAccount(); };
}

function stakeField(id = 'stake', value = 100) {
  return `<label>Stake</label><input id="${id}" type="number" min="${state.config.minStake}" max="${state.config.maxStake}" value="${value}">
  <div class="chips"><button data-s="half">½</button><button data-s="double">2×</button><button data-s="min">Min</button><button data-s="max">Max</button></div>`;
}
function wireStake(id = 'stake') {
  const input = document.getElementById(id);
  input.parentElement.querySelectorAll('[data-s]').forEach(b => b.onclick = () => {
    const v = Number(input.value) || 0;
    const m = { half: Math.floor(v / 2), double: v * 2, min: state.config.minStake, max: Math.min(state.config.maxStake, state.user?.balance ?? 0) }[b.dataset.s];
    input.value = Math.max(state.config.minStake, Math.min(state.config.maxStake, m));
  });
  return () => Number(input.value);
}
function needLogin() { if (!state.user) { location.hash = '#/login'; return true; } return false; }
const fairLine = f => f ? `<div class="small muted mono">Seed hash ${esc(f.seedHash.slice(0, 16))}… · client ${esc(f.clientSeed)} · nonce ${f.nonce}</div>` : '';

// ---------- Views ----------
const views = {};

views.login = () => {
  $('#view').innerHTML = `<div class="auth card">
    <h1 id="authTitle">Log in</h1>
    <label>Username</label><input id="u" autocomplete="username">
    <label>Password</label><input id="p" type="password" autocomplete="current-password">
    <div id="regExtra" hidden><label class="row"><input type="checkbox" id="age"> I confirm I am 18 or older and understand credits have no cash value.</label></div>
    <button class="big" id="go">Log in</button>
    <p class="small muted" style="text-align:center"><a href="#" id="switch">New here? Create an account</a></p></div>`;
  let reg = false;
  $('#switch').onclick = e => {
    e.preventDefault(); reg = !reg;
    $('#authTitle').textContent = $('#go').textContent = reg ? 'Create account' : 'Log in';
    $('#switch').textContent = reg ? 'Have an account? Log in' : 'New here? Create an account';
    $('#regExtra').hidden = !reg;
  };
  $('#go').onclick = async () => {
    try {
      const body = { username: $('#u').value.trim(), password: $('#p').value };
      if (reg) body.ageConfirmed = $('#age').checked;
      await api(reg ? '/register' : '/login', body);
      await refreshMe(); location.hash = '#/';
      if (reg) toast(`Welcome! You got ${fmt(state.user.balance)} demo credits.`);
    } catch (e) { fail(e); }
  };
};

views.lobby = () => {
  const games = [
    ['pulse', 'Pulse', 'Live 30-second rounds. Pick a colour band, odd/even or a number 0-9.'],
    ['crash', 'Rocket', 'Set your cash-out multiplier and see if the rocket gets there.'],
    ['mines', 'Mines', 'Uncover safe tiles on a 5×5 grid. Cash out before you hit a mine.'],
    ['dice', 'Dice', 'Choose your win chance. Roll over or under the target.'],
    ['wheel', 'Wheel', 'Spin a 10-segment wheel at low, medium or high risk.'],
  ];
  $('#view').innerHTML = `<h1>Games</h1><div class="grid-games">${games.map(([k, n, d]) => `<a class="game-tile g-${k}" href="#/${k}"><h3>${n}</h3><p>${d}</p></a>`).join('')}</div>
  <p class="small muted">Every result is provably fair. See <a href="#/fair">Fairness</a> to check any bet.</p>`;
};

views.dice = () => {
  if (needLogin()) return;
  $('#view').innerHTML = `<h1>Dice</h1><div class="card"><div class="result" id="res">--.--</div><div id="info" class="muted small" style="text-align:center"></div></div>
  <div class="card">${stakeField()}
    <label>Target: <b id="tv">50</b> · Win chance <b id="ch">50</b>% · Pays <b id="mu"></b>×</label><input id="target" type="range" min="2" max="98" value="50">
    <div class="row" style="margin-top:10px"><button class="ghost grow" id="under">Roll under</button><button class="ghost grow" id="over">Roll over</button></div>
    <button class="big" id="go">Roll</button></div>`;
  const stake = wireStake(); let dir = 'under';
  const upd = () => {
    const t = Number($('#target').value), c = dir === 'under' ? t : 100 - t;
    $('#tv').textContent = t; $('#ch').textContent = c; $('#mu').textContent = (Math.floor(99 / c * 10000) / 10000).toFixed(4);
    $('#under').className = 'grow ' + (dir === 'under' ? '' : 'ghost'); $('#over').className = 'grow ' + (dir === 'over' ? '' : 'ghost');
  };
  $('#target').oninput = upd; $('#under').onclick = () => { dir = 'under'; upd(); }; $('#over').onclick = () => { dir = 'over'; upd(); }; upd();
  $('#go').onclick = async () => {
    try {
      const r = await api('/games/dice', { stake: stake(), target: Number($('#target').value), direction: dir });
      $('#res').textContent = r.roll.toFixed(2); $('#res').className = 'result ' + (r.status === 'won' ? 'win' : 'lose');
      $('#info').innerHTML = (r.status === 'won' ? `Won ${fmt(r.payout)}` : 'No win') + fairLine(r.fair);
      setBalance(r.balance);
    } catch (e) { fail(e); }
  };
};

views.crash = () => {
  if (needLogin()) return;
  $('#view').innerHTML = `<h1>Rocket</h1><div class="card"><div class="crash-box"><canvas id="cv"></canvas><div class="result" id="res">1.00×</div></div><div id="info" class="muted small" style="text-align:center;margin-top:8px"></div></div>
  <div class="card">${stakeField()}<label>Auto cash-out at (×)</label><input id="co" type="number" step="0.01" min="1.01" max="1000" value="2.00">
  <div class="chips"><button data-c="1.5">1.5×</button><button data-c="2">2×</button><button data-c="5">5×</button><button data-c="10">10×</button></div>
  <button class="big" id="go">Launch</button></div>`;
  const stake = wireStake();
  document.querySelectorAll('[data-c]').forEach(b => b.onclick = () => ($('#co').value = b.dataset.c));
  const cv = $('#cv'), ctx = cv.getContext('2d');
  const draw = (m, color) => {
    cv.width = cv.clientWidth * 2; cv.height = cv.clientHeight * 2;
    const W = cv.width, H = cv.height, max = Math.max(2, m * 1.1);
    ctx.clearRect(0, 0, W, H); ctx.strokeStyle = color; ctx.lineWidth = 6; ctx.beginPath();
    for (let x = 0; x <= 1.0001; x += 0.01) { const v = Math.pow(m, x); const px = x * W, py = H - ((v - 1) / (max - 1)) * H * 0.9; x === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py); }
    ctx.stroke();
  };
  $('#go').onclick = async () => {
    const btn = $('#go'); btn.disabled = true;
    try {
      const r = await api('/games/crash', { stake: stake(), cashout: Number($('#co').value) });
      const end = r.status === 'won' ? r.cashout : r.crashAt, dur = Math.min(3000, 600 + Math.log(end) * 900), t0 = performance.now();
      await new Promise(done => {
        const step = now => {
          const p = Math.min(1, (now - t0) / dur), m = Math.pow(end, p);
          $('#res').textContent = m.toFixed(2) + '×'; $('#res').className = 'result'; draw(m, '#22d3ee');
          if (p < 1) requestAnimationFrame(step); else done();
        };
        requestAnimationFrame(step);
      });
      $('#res').className = 'result ' + (r.status === 'won' ? 'win' : 'lose');
      draw(end, r.status === 'won' ? '#22c55e' : '#ef4444');
      $('#info').innerHTML = (r.status === 'won' ? `Cashed out at ${r.cashout}× · won ${fmt(r.payout)} (rocket went to ${r.crashAt}×)` : `Crashed at ${r.crashAt}×`) + fairLine(r.fair);
      setBalance(r.balance);
    } catch (e) { fail(e); }
    btn.disabled = false;
  };
};

views.wheel = async () => {
  if (needLogin()) return;
  const wheels = await api('/games/wheel');
  $('#view').innerHTML = `<h1>Wheel</h1><div class="card"><div class="wheel-strip" id="strip"></div><div class="result" id="res">–</div><div id="info" class="muted small" style="text-align:center"></div></div>
  <div class="card">${stakeField()}<label>Risk</label><select id="risk"><option value="low">Low</option><option value="medium" selected>Medium</option><option value="high">High</option></select>
  <button class="big" id="go">Spin</button></div>`;
  const stake = wireStake();
  const cls = m => m === 0 ? 'm0' : m < 2 ? 'mlow' : m < 5 ? 'mmid' : 'mhigh';
  const strip = (hit = -1) => ($('#strip').innerHTML = wheels[$('#risk').value].map((m, i) => `<div class="seg ${cls(m)} ${i === hit ? 'hit' : ''}">${m}×</div>`).join(''));
  $('#risk').onchange = () => strip(); strip();
  $('#go').onclick = async () => {
    const btn = $('#go'); btn.disabled = true;
    try {
      const r = await api('/games/wheel', { stake: stake(), risk: $('#risk').value });
      for (let i = 0; i < 20 + r.segment; i++) { strip(i % 10); await new Promise(z => setTimeout(z, 40 + i * 4)); }
      strip(r.segment);
      $('#res').textContent = r.multiplier + '×'; $('#res').className = 'result ' + (r.payout > 0 ? 'win' : 'lose');
      $('#info').innerHTML = (r.payout > 0 ? `Returned ${fmt(r.payout)}` : 'No win') + fairLine(r.fair);
      setBalance(r.balance);
    } catch (e) { fail(e); }
    btn.disabled = false;
  };
};

views.mines = async () => {
  if (needLogin()) return;
  $('#view').innerHTML = `<h1>Mines</h1><div class="card"><div class="board" id="board"></div><div id="info" class="muted small" style="text-align:center;margin-top:10px"></div></div>
  <div class="card" id="ctrl"></div>`;
  let game = (await api('/games/mines')).game;
  const render = () => {
    const done = game && game.status !== 'open', mines = new Set(game?.minePositions || []), rev = new Set(game?.revealed || []);
    $('#board').innerHTML = Array.from({ length: 25 }, (_, i) => {
      let c = 'tile', t = '';
      if (rev.has(i)) { c += mines.has(i) ? ' mine' : ' safe'; t = mines.has(i) ? '✹' : '◆'; }
      else if (done && mines.has(i)) { c += ' mine ghost'; t = '✹'; }
      return `<button class="${c}" data-t="${i}" ${!game || done || rev.has(i) ? 'disabled' : ''}>${t}</button>`;
    }).join('');
    document.querySelectorAll('[data-t]').forEach(b => b.onclick = () => reveal(Number(b.dataset.t)));
    if (game && game.status === 'open') {
      $('#ctrl').innerHTML = `<div class="row"><div class="grow">Stake <b>${fmt(game.stake)}</b> · ${game.mines} mines</div><div>Now <b>${game.multiplier}×</b> · next ${game.nextMultiplier}×</div></div>
        <button class="big win" id="cash" ${game.revealed.length ? '' : 'disabled'}>Cash out ${fmt(Math.floor(game.stake * game.multiplier))}</button>`;
      $('#cash').onclick = cashout;
      $('#info').innerHTML = fairLine(game.fair);
    } else {
      $('#ctrl').innerHTML = `${stakeField()}<label>Mines</label><select id="mn">${Array.from({ length: 24 }, (_, i) => `<option ${i + 1 === 3 ? 'selected' : ''}>${i + 1}</option>`).join('')}</select><button class="big" id="start">Start game</button>`;
      const stake = wireStake();
      $('#start').onclick = async () => { try { game = await api('/games/mines/start', { stake: stake(), mines: Number($('#mn').value) }); setBalance(state.user.balance - game.stake); $('#info').textContent = ''; render(); } catch (e) { fail(e); } };
      if (done) $('#info').innerHTML = (game.status === 'won' ? `<span class="pos">Won ${fmt(game.payout)}</span>` : '<span class="neg">Hit a mine</span>') + fairLine(game.fair);
    }
  };
  const reveal = async t => { try { const r = await api('/games/mines/reveal', { tile: t }); game = r; setBalance(r.balance); render(); } catch (e) { fail(e); } };
  const cashout = async () => { try { const r = await api('/games/mines/cashout', {}); game = r; setBalance(r.balance); render(); } catch (e) { fail(e); } };
  render();
};

views.pulse = async () => {
  const ballClass = n => n <= 3 ? 'b-blue' : n <= 6 ? 'b-amber' : 'b-rose';
  $('#view').innerHTML = `<h1>Pulse</h1>
  <div class="card row"><div class="grow"><div class="muted small">Round</div><div id="period" class="mono"></div><div class="small muted mono" id="hash"></div></div><div style="text-align:right"><div class="muted small" id="status">Closes in</div><div class="timer" id="timer">--</div></div></div>
  <div class="card"><div class="picks" id="picks"></div>${state.user ? stakeField() + '<button class="big" id="go">Place bet</button>' : '<p><a href="#/login">Log in</a> to play.</p>'}</div>
  <div class="card"><h2>Recent results</h2><div class="row" id="hist"></div></div>
  <div class="card scroll"><h2>My bets</h2><table><thead><tr><th>Round</th><th>Pick</th><th class="num">Stake</th><th class="num">Return</th><th></th></tr></thead><tbody id="mine"></tbody></table></div>`;
  let s = null, pick = null, lastPeriod = null;
  const stake = state.user ? wireStake() : null;
  const renderPicks = () => {
    const order = ['blue', 'amber', 'rose', 'odd', 'even', ...Array.from({ length: 10 }, (_, i) => `n${i}`)];
    $('#picks').innerHTML = order.map(k => {
      const p = s.picks[k], color = k.startsWith('n') ? { 0: 'blue', 1: 'blue', 2: 'blue', 3: 'blue', 4: 'amber', 5: 'amber', 6: 'amber' }[k[1]] || 'rose' : ['blue', 'amber', 'rose'].includes(k) ? k : '';
      return `<div class="pick ${color} ${pick === k ? 'sel' : ''}" data-k="${k}">${k.startsWith('n') ? k[1] : esc(p.label.split(' ')[0])}<small>${p.mult}×</small></div>`;
    }).join('');
    document.querySelectorAll('[data-k]').forEach(el => el.onclick = () => { pick = el.dataset.k; renderPicks(); });
  };
  const load = async () => {
    s = await api('/games/pulse'); s.offset = s.now - Date.now();
    $('#period').textContent = '#' + s.period; $('#hash').textContent = 'Seed hash ' + s.seedHash.slice(0, 20) + '…';
    $('#hist').innerHTML = s.history.map(h => `<span class="ball ${ballClass(h.result)}" title="Round ${h.period}">${h.result}</span>`).join('') || '<span class="muted">No rounds yet</span>';
    $('#mine').innerHTML = s.myBets.map(b => `<tr><td class="mono">${b.round_id}</td><td>${esc(s.picks[b.pick]?.label)}</td><td class="num">${fmt(b.stake)}</td><td class="num">${b.status === 'open' ? '–' : fmt(b.payout)}</td><td><span class="pill ${b.status}">${b.status}</span></td></tr>`).join('') || '<tr><td colspan=5 class="muted">No bets yet</td></tr>';
    if (lastPeriod !== null && lastPeriod !== s.period && state.user) { await refreshMe(); const r = s.history[0]; if (r) toast(`Round ${r.period} result: ${r.result}`); }
    lastPeriod = s.period; renderPicks();
  };
  await load();
  if (state.user) $('#go').onclick = async () => {
    if (!pick) return toast('Choose a pick first', true);
    try { const r = await api('/games/pulse/bet', { pick, stake: stake() }); setBalance(r.balance); toast('Bet placed'); await load(); } catch (e) { fail(e); }
  };
  state.timers.push(setInterval(async () => {
    const left = s.endsAt - (Date.now() + s.offset);
    $('#timer').textContent = Math.max(0, Math.ceil(left / 1000)) + 's';
    const locked = left <= 5000; $('#status').textContent = locked ? 'Betting closed' : 'Closes in';
    if ($('#go')) $('#go').disabled = locked;
    if (left <= -1200) { try { await load(); } catch {} }
  }, 250));
};

views.wallet = async () => {
  if (needLogin()) return;
  const [ledger, bets] = await Promise.all([api('/wallet/ledger'), api('/bets')]);
  await refreshMe();
  const canRefill = state.user.balance < state.config.refillBelow;
  $('#view').innerHTML = `<h1>Wallet</h1>
  <div class="card row"><div class="grow"><div class="muted small">Demo balance</div><div class="timer">◆ ${fmt(state.user.balance)}</div></div>
    <button id="refill" ${canRefill ? '' : 'disabled'}>Free refill +${fmt(state.config.refillAmount)}</button></div>
  <p class="small muted">Refill is available when your balance is under ${fmt(state.config.refillBelow)}, once every 12 hours. Demo credits cannot be bought or cashed out.</p>
  <div class="card scroll"><h2>Bet history</h2><table><thead><tr><th>Time</th><th>Game</th><th class="num">Stake</th><th class="num">Return</th><th></th></tr></thead><tbody>
  ${bets.map(b => `<tr><td class="small">${when(b.created_at)}</td><td>${esc(b.game)}</td><td class="num">${fmt(b.stake)}</td><td class="num">${fmt(b.payout)}</td><td><span class="pill ${b.status}">${b.status}</span></td></tr>`).join('') || '<tr><td colspan=5 class="muted">No bets yet</td></tr>'}</tbody></table></div>
  <div class="card scroll"><h2>Ledger</h2><table><thead><tr><th>Time</th><th>Type</th><th class="num">Amount</th><th class="num">Balance</th></tr></thead><tbody>
  ${ledger.map(l => `<tr><td class="small">${when(l.created_at)}</td><td>${esc(l.type)}</td><td class="num ${l.amount >= 0 ? 'pos' : 'neg'}">${l.amount >= 0 ? '+' : ''}${fmt(l.amount)}</td><td class="num">${fmt(l.balance_after)}</td></tr>`).join('')}</tbody></table></div>`;
  $('#refill').onclick = async () => { try { const r = await api('/wallet/refill', {}); setBalance(r.balance); toast('Credits added'); views.wallet(); } catch (e) { fail(e); } };
};

views.fair = async () => {
  if (needLogin()) return;
  const f = await api('/fair');
  $('#view').innerHTML = `<h1>Provably fair</h1>
  <div class="card"><p class="small muted">Before you bet, we show you a hash of our secret server seed. Each result comes from HMAC-SHA256(server seed, "client seed:nonce:cursor"). When you rotate seeds we reveal the old server seed, so you can recompute every past result and check the hash matches.</p>
  <label>Current server seed hash</label><div class="mono">${esc(f.serverSeedHash)}</div>
  <label>Client seed (you choose)</label><input id="cs" value="${esc(f.clientSeed)}">
  <label>Next nonce</label><div class="mono">${f.nonce}</div>
  <button class="big" id="rot">Reveal server seed and start new pair</button></div>
  <div class="card"><h2>Verify a result</h2>
  <label>Server seed (revealed)</label><input id="vs"><label>Client seed</label><input id="vc"><label>Nonce</label><input id="vn" type="number" value="0">
  <button class="big ghost" id="ver">Compute</button><div id="vout" class="small mono" style="margin-top:10px"></div></div>
  <div class="card scroll"><h2>Revealed seeds</h2><table><thead><tr><th>Server seed</th><th>Client seed</th><th class="num">Nonces</th></tr></thead><tbody>
  ${f.history.map(h => `<tr><td class="mono">${esc(h.server_seed)}</td><td class="mono">${esc(h.client_seed)}</td><td class="num">0–${h.last_nonce}</td></tr>`).join('') || '<tr><td colspan=3 class="muted">None yet</td></tr>'}</tbody></table></div>`;
  $('#rot').onclick = async () => { try { await api('/fair/rotate', { clientSeed: $('#cs').value.trim() || undefined }); toast('New seed pair active'); views.fair(); } catch (e) { fail(e); } };
  $('#ver').onclick = async () => {
    const { verify } = await import('/verify.js');
    try { $('#vout').innerHTML = await verify($('#vs').value.trim(), $('#vc').value.trim(), Number($('#vn').value)); } catch (e) { fail(e); }
  };
};

views.safer = async () => {
  if (needLogin()) return;
  await refreshMe();
  const u = state.user, excluded = u.excludedUntil > Date.now();
  $('#view').innerHTML = `<h1>Limits and breaks</h1>
  <div class="card"><h2>Daily loss limit</h2><p class="small muted">Lost today: ${fmt(state.lossToday)}${u.dailyLossLimit ? ` of ${fmt(u.dailyLossLimit)}` : ''}. Limits reset at 00:00 UTC. You can lower a limit any time; raising or removing one needs support.</p>
  <label>Limit (0 = none)</label><input id="lim" type="number" min="0" value="${u.dailyLossLimit}"><button class="big" id="setlim">Save limit</button></div>
  <div class="card"><h2>Take a break</h2>${excluded ? `<p>You are on a break until <b>${when(u.excludedUntil)}</b>. Betting is disabled.</p>` : '<p class="small muted">Block betting on your account for a set time. This cannot be undone early.</p>'}
  <div class="row">${[1, 7, 30, 180].map(d => `<button class="ghost grow" data-d="${d}">${d === 1 ? '24 hours' : d + ' days'}</button>`).join('')}</div></div>
  <div class="card"><h2>Reality check</h2><p class="small muted">We'll remind you how long you've been playing every 30 minutes.</p></div>`;
  $('#setlim').onclick = async () => { try { await api('/limits', { dailyLossLimit: Number($('#lim').value) }); toast('Limit saved'); views.safer(); } catch (e) { fail(e); } };
  document.querySelectorAll('[data-d]').forEach(b => b.onclick = async () => {
    if (!confirm(`Block betting for ${b.textContent}? This cannot be undone early.`)) return;
    try { await api('/self-exclude', { days: Number(b.dataset.d) }); toast('Break started'); views.safer(); } catch (e) { fail(e); }
  });
};

views.admin = async () => {
  if (needLogin()) return;
  if (!state.user.isAdmin) { $('#view').innerHTML = '<p>Admins only.</p>'; return; }
  const [st, users, bets] = await Promise.all([api('/admin/stats'), api('/admin/users'), api('/admin/bets')]);
  const edge = x => x.staked ? ((1 - x.paid / x.staked) * 100).toFixed(2) + '%' : '–';
  $('#view').innerHTML = `<h1>Admin</h1>
  <div class="card"><div class="row"><div class="grow">Users <b>${fmt(st.users.n)}</b> (+${fmt(st.users.new24h || 0)} today)</div><div class="grow">Bets 24h <b>${fmt(st.day.bets)}</b></div><div class="grow">Staked 24h <b>${fmt(st.day.staked)}</b></div><div class="grow">Hold 24h <b>${edge(st.day)}</b></div></div></div>
  <div class="card scroll"><h2>By game (all time)</h2><table><thead><tr><th>Game</th><th class="num">Bets</th><th class="num">Staked</th><th class="num">Paid</th><th class="num">Hold</th></tr></thead><tbody>
  ${st.byGame.map(g => `<tr><td>${esc(g.game)}</td><td class="num">${fmt(g.bets)}</td><td class="num">${fmt(g.staked)}</td><td class="num">${fmt(g.paid)}</td><td class="num">${edge(g)}</td></tr>`).join('')}</tbody></table></div>
  <div class="card scroll"><h2>Users</h2><table><thead><tr><th>User</th><th>Country</th><th class="num">Balance</th><th>Status</th><th></th></tr></thead><tbody>
  ${users.map(u => `<tr><td>${esc(u.username)}${u.is_admin ? ' <span class="pill">admin</span>' : ''}</td><td>${esc(u.country || '–')}</td><td class="num">${fmt(u.balance)}</td><td>${u.banned ? '<span class="pill lost">banned</span>' : u.excluded_until > Date.now() ? '<span class="pill open">on break</span>' : ''}</td>
    <td class="row"><button class="ghost" data-credit="${u.id}">± Credits</button><button class="ghost" data-ban="${u.id}" data-v="${u.banned ? 0 : 1}">${u.banned ? 'Unban' : 'Ban'}</button></td></tr>`).join('')}</tbody></table></div>
  <div class="card scroll"><h2>Latest bets</h2><table><thead><tr><th>Time</th><th>User</th><th>Game</th><th class="num">Stake</th><th class="num">Return</th></tr></thead><tbody>
  ${bets.map(b => `<tr><td class="small">${when(b.created_at)}</td><td>${esc(b.username)}</td><td>${esc(b.game)}</td><td class="num">${fmt(b.stake)}</td><td class="num">${fmt(b.payout)}</td></tr>`).join('')}</tbody></table></div>`;
  document.querySelectorAll('[data-credit]').forEach(b => b.onclick = async () => {
    const amt = prompt('Credits to add (negative to remove):'); if (!amt) return;
    try { await api(`/admin/users/${b.dataset.credit}/credits`, { amount: Number(amt) }); toast('Updated'); views.admin(); } catch (e) { fail(e); }
  });
  document.querySelectorAll('[data-ban]').forEach(b => b.onclick = async () => {
    try { await api(`/admin/users/${b.dataset.ban}/ban`, { banned: b.dataset.v === '1' }); views.admin(); } catch (e) { fail(e); }
  });
};

// ---------- Router ----------
async function route() {
  state.timers.forEach(clearInterval); state.timers = [];
  const name = (location.hash.replace(/^#\/?/, '') || 'lobby').split('?')[0];
  document.querySelectorAll('.tabs a').forEach(a => a.classList.toggle('on', a.getAttribute('href') === '#/' + (name === 'lobby' ? '' : name)));
  try { await (views[name] || views.lobby)(); } catch (e) { fail(e); }
}
window.addEventListener('hashchange', route);

// Reality check every 30 minutes of play.
const started = Date.now();
setInterval(() => { if (state.user) alert(`Reality check: you've been playing for ${Math.round((Date.now() - started) / 60000)} minutes. Take a break if you need one.`); }, 30 * 60 * 1000);

refreshMe().then(route).catch(e => { fail(e); route(); });
