// Skyrocket game client. The server (Supabase) decides every launch; this file draws it.
(() => {
const $ = id => document.getElementById(id);
const fmt = n => (+n || 0).toLocaleString('en-US', {minimumFractionDigits: 2, maximumFractionDigits: 2});
const esc = s => String(s).replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const reduce = matchMedia('(prefers-reduced-motion: reduce)').matches;
const store = {
  get(k, d) { try { const v = localStorage.getItem('skyrocket.' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
  set(k, v) { try { localStorage.setItem('skyrocket.' + k, JSON.stringify(v)); } catch (e) {} }
};

// ---- config (RATE must match public._rate() in supabase/setup.sql)
const RATE = 0.00012;
const mAt = ms => Math.floor(Math.exp(RATE * Math.max(0, ms)) * 100) / 100;
const ZONES = [
  {m: 1, name: 'Lower atmosphere', top: '#0b3446', bot: '#1a5a6c'},
  {m: 2, name: 'Stratosphere', top: '#082636', bot: '#124257'},
  {m: 5, name: 'Low orbit', top: '#051722', bot: '#0b2a3a'},
  {m: 10, name: 'Lunar approach', top: '#030d14', bot: '#081d28'},
  {m: 25, name: 'Deep space', top: '#02060a', bot: '#0b1320'}
];
const SKINS = [
  {id: 'classic', name: 'Classic', lvl: 1, body: '#f6efe3', trim: '#ff5b3a', shade: '#d9cfbf', glass: '#5fd8ff'},
  {id: 'glacier', name: 'Glacier', lvl: 3, body: '#eef8ff', trim: '#5fd8ff', shade: '#c5dbe8', glass: '#ff5b3a'},
  {id: 'solar', name: 'Solar flare', lvl: 5, body: '#ffd166', trim: '#ff5b3a', shade: '#e7b23f', glass: '#0a2633'},
  {id: 'nightjar', name: 'Nightjar', lvl: 8, body: '#2e3d47', trim: '#ff4fa3', shade: '#1d2830', glass: '#ff4fa3'},
  {id: 'chrome', name: 'Chrome comet', lvl: 12, body: '#c9d3da', trim: '#7a8a96', shade: '#a3b0ba', glass: '#ffd166'}
];
const REWARD = {xp: 60, cr: 100};

// ---- state
let sb = null, me = null;                 // Supabase client, signed-in user
let prof = null;                           // my profile row
let settings = {min_bet: 1, max_bet: 1000, refuel_below: 100, paused: false};
let missionTitles = {};
let rounds = [];                           // latest first (at most 2)
let hist = [];                             // recent crash points
let off = 0, bestRtt = Infinity, rtts = [];// server clock offset
const hnow = () => Date.now() + off;
let phase = 'sync', R = null, dispId = null; // R = {t0: lift-off ms, c: crash} for drawing
let bets = new Map();                      // bets of the displayed rounds, by id
let bet = null;                            // my bet on the displayed round
let queued = null;                         // amount waiting for the next launch
let busy = false, mNow = 1, zoneNow = 0, online = 0;
let muted = store.get('muted', false);

const level = () => Math.floor((prof ? prof.xp : 0) / 150) + 1;
const skin = () => SKINS.find(s => prof && s.id === prof.skin && s.lvl <= level()) || SKINS[0];
const ts = v => v ? Date.parse(v) : 0;
const norm = r => (r.staged = r.stage_at != null, r);

// ---- sound and haptics
let ac = null, eng = null;
function initAudio() {
  if (muted) return;
  try { if (!ac) ac = new (window.AudioContext || window.webkitAudioContext)(); if (ac.state === 'suspended') ac.resume(); } catch (e) { ac = null; }
}
const live = () => !muted && ac && ac.state === 'running' ? ac : null;
function tone(f, d, type, v, when) {
  const a = live(); if (!a) return;
  const o = a.createOscillator(), g = a.createGain(), t = a.currentTime + (when || 0);
  o.type = type || 'sine'; o.frequency.setValueAtTime(f, t);
  g.gain.setValueAtTime(v || .12, t); g.gain.exponentialRampToValueAtTime(.001, t + d);
  o.connect(g).connect(a.destination); o.start(t); o.stop(t + d + .02);
}
function engineOn() {
  const a = live(); if (!a || eng) return;
  const o = a.createOscillator(), f = a.createBiquadFilter(), g = a.createGain();
  o.type = 'sawtooth'; o.frequency.value = 50; f.type = 'lowpass'; f.frequency.value = 300;
  g.gain.setValueAtTime(0, a.currentTime); g.gain.linearRampToValueAtTime(.04, a.currentTime + .4);
  o.connect(f).connect(g).connect(a.destination); o.start(); eng = {o, f, g};
}
function engineSet(m) { if (eng) { eng.o.frequency.value = 50 + Math.min(180, (m - 1) * 14); eng.f.frequency.value = 300 + Math.min(1800, (m - 1) * 140); } }
function engineOff() {
  if (!eng || !ac) { eng = null; return; }
  const t = ac.currentTime; eng.g.gain.cancelScheduledValues(t); eng.g.gain.setValueAtTime(eng.g.gain.value, t);
  eng.g.gain.linearRampToValueAtTime(0, t + .12); eng.o.stop(t + .15); eng = null;
}
function boomSound() {
  const a = live(); if (!a) return;
  const len = Math.floor(a.sampleRate * .9), b = a.createBuffer(1, len, a.sampleRate), d = b.getChannelData(0);
  for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * (1 - i / len) ** 2;
  const s = a.createBufferSource(), f = a.createBiquadFilter(), g = a.createGain();
  s.buffer = b; f.type = 'lowpass'; f.frequency.value = 800; g.gain.value = .45;
  s.connect(f).connect(g).connect(a.destination); s.start();
}
const chime = () => { tone(880, .25, 'sine', .12); tone(1320, .35, 'sine', .1, .09); };
const fanfare = () => [660, 880, 1100, 1320].forEach((f, i) => tone(f, .3, 'triangle', .08, i * .08));
const buzz = p => { try { navigator.vibrate && navigator.vibrate(p); } catch (e) {} };
function renderMute() {
  $('mute').setAttribute('aria-label', muted ? 'Sound off' : 'Sound on');
  $('mute').innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M11 5 6 9H3v6h3l5 4z" fill="currentColor"/>${muted ? '<path d="m22 9-6 6M16 9l6 6"/>' : '<path d="M15.5 8.5a5 5 0 0 1 0 7M19 5a10 10 0 0 1 0 14"/>'}</svg>`;
}


// ---- UI helpers
let toastT, bannerT;
const toastQ = [];
function toast(msg, kind) {
  const t = $('toast'); t.textContent = msg; t.className = 'toast show ' + (kind || '');
  clearTimeout(toastT); toastT = setTimeout(() => t.className = 'toast ' + (kind || ''), 2800);
}
// Queue toasts that arrive together (mission rewards, level ups) so none is hidden.
function toastLater(msg, kind, sfx) { toastQ.push([msg, kind, sfx]); if (toastQ.length === 1) setTimeout(nextToast, 700); }
function nextToast() { const q = toastQ[0]; if (!q) return; toast(q[0], q[1]); if (q[2]) q[2](); setTimeout(() => { toastQ.shift(); nextToast(); }, 2900); }
function banner(msg) {
  const b = $('banner'); b.textContent = msg; b.className = 'show';
  clearTimeout(bannerT); bannerT = setTimeout(() => b.className = '', 1800);
}
function notice(h, p) { $('noticeH').textContent = h; $('noticeP').innerHTML = p; $('notice').className = 'on'; }
function renderBal() {
  if (!prof) return;
  $('bal').textContent = fmt(prof.balance);
  $('sStreak').textContent = prof.streak;
  $('sBest').textContent = +prof.best ? (+prof.best).toFixed(2) + '×' : '—';
  const n = $('sNet'), net = +prof.net; n.textContent = (net > 0 ? '+' : '') + fmt(net); n.className = net > 0 ? 'pos' : net < 0 ? 'neg' : '';
  $('lvl').textContent = 'Lv ' + level();
  $('xp').style.width = (prof.xp % 150) / 1.5 + '%';
  const low = +prof.balance < +settings.refuel_below;
  $('refuel').className = 'ghost' + (low ? '' : ' refuel-off');
  $('refuel').title = `Top up to ${fmt(settings.start_balance || 1000)} credits`;
}
const chipCls = c => c >= 10 ? 'chip hi' : c >= 2 ? 'chip mid' : 'chip';
function renderHist() { $('hist').innerHTML = hist.map(h => `<span class="${chipCls(h.c)}">${h.c.toFixed(2)}×</span>`).join(''); }
function renderMissions() {
  const ms = prof && Array.isArray(prof.missions) ? prof.missions : [];
  $('mis').innerHTML = ms.map(m => {
    const d = missionTitles[m.id] || {title: m.id, goal: 1};
    return `<li><div class="t"><span>${esc(d.title)}</span><span>${Math.min(m.p, d.goal)}/${d.goal}</span></div><div class="p"><i style="width:${Math.min(100, m.p / d.goal * 100)}%"></i></div></li>`;
  }).join('');
  $('misDone').textContent = `+${REWARD.cr} credits and ${REWARD.xp} XP each`;
}
function rocketSvg(s) {
  return `<svg viewBox="0 0 32 32" aria-hidden="true"><g transform="rotate(45 16 16)"><path d="M14 22l2 6 2-6z" fill="#ffb38a"/><path d="M11 17l-3 5 4-1zM21 17l3 5-4-1z" fill="${s.trim}"/><path d="M16 4c4 3 5 8 5 13l-5 4-5-4c0-5 1-10 5-13z" fill="${s.body}"/><path d="M16 4c2 1.5 3.4 3.5 4.2 6h-8.4C12.6 7.5 14 5.5 16 4z" fill="${s.trim}"/><circle cx="16" cy="13" r="2.2" fill="${s.glass}"/></g></svg>`;
}
function renderSkins() {
  const L = level(), cur = skin().id;
  $('skins').innerHTML = SKINS.map(s => `<button class="skin ${s.id === cur ? 'sel' : ''}" data-s="${s.id}" ${s.lvl > L ? 'disabled' : ''} aria-pressed="${s.id === cur}">${rocketSvg(s)}<b>${s.name}</b><span>${s.lvl > L ? 'Unlocks at level ' + s.lvl : s.id === cur ? 'Flying now' : 'Tap to fly'}</span></button>`).join('');
}
function amount() { return Math.max(0.01, Math.round((parseFloat($('amt').value) || 0) * 100) / 100); }
const flying = () => bet && bet.cashed_at == null;
function renderBtn() {
  const g = $('go'); let cls = 'go', html;
  if (phase === 'fly' && flying()) { cls += ' cash'; html = `Cash out<small>${fmt(bet.amount * mNow)}</small>`; }
  else if (phase === 'wait' && bet) { cls += ' cancel'; html = `Cancel bet<small>${fmt(bet.stake)} on this launch</small>`; }
  else if (phase !== 'wait' && queued) { cls += ' cancel'; html = `Cancel<small>${fmt(queued)} waiting for next launch</small>`; }
  else if (phase === 'wait') { html = `Place bet<small>${fmt(amount())} credits</small>`; }
  else { html = `Bet next launch<small>${fmt(amount())} credits</small>`; }
  g.className = cls; g.innerHTML = html; g.disabled = phase === 'sync';
  const st = $('stageBtn'), on = phase === 'fly' && flying() && !bet.staged;
  st.className = on ? 'on' : '';
  if (on) st.querySelector('small').textContent = `Bank ${fmt(bet.amount / 2 * mNow)}, keep ${fmt(bet.amount / 2)} flying`;
  $('limits').textContent = `${fmt(settings.min_bet)} to ${fmt(settings.max_bet)}`;
}
function renderCrew() {
  const rows = [...bets.values()].filter(b => b.round_id === dispId)
    .sort((a, b) => (b.user_id === me?.id) - (a.user_id === me?.id) || b.stake - a.stake);
  $('crew').innerHTML = rows.length ? rows.slice(0, 40).map(p => {
    const mine = me && p.user_id === me.id;
    let s = p.staged ? 'half banked' : '—', c = '';
    if (p.cashed_at != null) { s = (+p.cashed_at).toFixed(2) + '×'; c = 'won'; }
    else if (phase === 'crash') { s = p.staged ? 'half banked' : 'lost'; c = 'lost'; }
    return `<li class="${mine ? 'me' : ''}"><span>${esc(p.nick)}${mine ? ' (you)' : ''}</span><span class="r">${fmt(p.stake)}</span><span class="r ${c}">${s}</span></li>`;
  }).join('') : '<li><span class="muted">No bets on this launch yet</span></li>';
  $('crewNote').textContent = rows.length > 40 ? `Showing the 40 biggest of ${rows.length} bets.` : 'Everyone flies the same rocket. Bets and cash outs show live.';
  $('onN').textContent = online ? `${online} online` : 'Online';
  $('online').className = 'pill online' + (online ? ' live' : '');
}

// ---- canvas
const cv = $('cv'), ctx = cv.getContext('2d');
let W = 0, H = 0, dpr = 1;
const ro = new ResizeObserver(() => { dpr = Math.min(2, devicePixelRatio || 1); W = cv.clientWidth; H = cv.clientHeight; cv.width = W * dpr; cv.height = H * dpr; });
ro.observe(cv);
const stars = Array.from({length: 160}, () => ({x: Math.random(), y: Math.random(), z: .2 + Math.random() * .8, tw: Math.random() * 6}));
const parts = [], debris = [], tags = [];
let shake = 0, rocketPos = {x: 0, y: 0, a: -.5};
const hexRgb = h => [1, 3, 5].map(i => parseInt(h.slice(i, i + 2), 16));
const mix = (a, b, f) => { const A = hexRgb(a), B = hexRgb(b); return `rgb(${A.map((v, i) => Math.round(v + (B[i] - v) * f)).join(',')})`; };

function boom() {
  if (reduce) return;
  shake = 14;
  for (let i = 0; i < 90; i++) {
    const a = Math.random() * Math.PI * 2, s = 1 + Math.random() * 6;
    parts.push({x: rocketPos.x, y: rocketPos.y, vx: Math.cos(a) * s, vy: Math.sin(a) * s, life: 1, d: .012 + Math.random() * .02, r: 2 + Math.random() * 4, boom: true});
  }
}
function stageFx() {
  if (reduce) return;
  debris.push({x: rocketPos.x - Math.cos(rocketPos.a) * 30, y: rocketPos.y - Math.sin(rocketPos.a) * 30, a: rocketPos.a, va: .05, vx: -1.5, vy: 1, life: 1});
}
function drawRocket(x, y, a, s, flame, sk) {
  ctx.save(); ctx.translate(x, y); ctx.rotate(a);
  if (flame) {
    const L = s * (0.7 + Math.random() * .45);
    const g = ctx.createLinearGradient(-s * .55, 0, -s * .55 - L, 0);
    g.addColorStop(0, '#fff6d8'); g.addColorStop(.35, '#ffb38a'); g.addColorStop(1, 'rgba(255,91,58,0)');
    ctx.fillStyle = g; ctx.beginPath(); ctx.moveTo(-s * .55, -s * .17); ctx.quadraticCurveTo(-s * .55 - L * .6, -s * .1, -s * .55 - L, 0); ctx.quadraticCurveTo(-s * .55 - L * .6, s * .1, -s * .55, s * .17); ctx.fill();
  }
  ctx.fillStyle = sk.trim;
  for (const k of [-1, 1]) { ctx.beginPath(); ctx.moveTo(-s * .2, k * s * .22); ctx.lineTo(-s * .72, k * s * .52); ctx.lineTo(-s * .6, k * s * .18); ctx.closePath(); ctx.fill(); }
  ctx.fillStyle = sk.body;
  ctx.beginPath(); ctx.moveTo(s, 0); ctx.bezierCurveTo(s * .7, -s * .34, -s * .3, -s * .3, -s * .6, -s * .22); ctx.lineTo(-s * .6, s * .22); ctx.bezierCurveTo(-s * .3, s * .3, s * .7, s * .34, s, 0); ctx.fill();
  ctx.save(); ctx.clip(); ctx.fillStyle = sk.trim; ctx.fillRect(s * .55, -s, s, s * 2); ctx.fillStyle = sk.shade; ctx.fillRect(-s, s * .12, s * 2, s); ctx.restore();
  ctx.fillStyle = '#0a2633'; ctx.beginPath(); ctx.arc(s * .18, 0, s * .15, 0, 7); ctx.fill();
  ctx.fillStyle = sk.glass; ctx.beginPath(); ctx.arc(s * .18, 0, s * .1, 0, 7); ctx.fill();
  ctx.fillStyle = '#ffffffaa'; ctx.beginPath(); ctx.arc(s * .21, -s * .035, s * .035, 0, 7); ctx.fill();
  ctx.restore();
}
function drawMoon(p) {
  if (p <= 0) return;
  const r = Math.min(W, H) * .2, x = W * .8, y = H * (1.25 - .95 * p);
  const g = ctx.createRadialGradient(x - r * .3, y - r * .3, r * .1, x, y, r);
  g.addColorStop(0, '#f1ece0'); g.addColorStop(1, '#a9a596');
  ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, r, 0, 7); ctx.fill();
  ctx.fillStyle = '#8f8b7e66';
  [[-.3, -.2, .18], [.25, .1, .12], [-.05, .35, .1], [.35, -.35, .08], [-.45, .25, .07]].forEach(([dx, dy, rr]) => { ctx.beginPath(); ctx.arc(x + dx * r, y + dy * r, rr * r, 0, 7); ctx.fill(); });
  ctx.font = '600 12px Sora, sans-serif'; ctx.fillStyle = '#ecf5f399'; ctx.textAlign = 'center'; ctx.fillText('Moon', x, y + r + 16); ctx.textAlign = 'start';
}
function drawRinged(p) {
  if (p <= 0) return;
  const r = Math.min(W, H) * .13, x = W * .28, y = H * (1.3 - 1.05 * p);
  ctx.save(); ctx.translate(x, y); ctx.rotate(-.35);
  ctx.strokeStyle = '#ffb38a88'; ctx.lineWidth = r * .12; ctx.beginPath(); ctx.ellipse(0, 0, r * 1.9, r * .45, 0, Math.PI, 2 * Math.PI); ctx.stroke();
  const g = ctx.createLinearGradient(0, -r, 0, r); g.addColorStop(0, '#ff8a6b'); g.addColorStop(1, '#7a2f4a');
  ctx.fillStyle = g; ctx.beginPath(); ctx.arc(0, 0, r, 0, 7); ctx.fill();
  ctx.beginPath(); ctx.ellipse(0, 0, r * 1.9, r * .45, 0, 0, Math.PI); ctx.stroke();
  ctx.restore();
}
function niceStep(span) { for (const s of [.2, .5, 1, 2, 5, 10, 20, 50, 100, 200, 500]) if (span / s <= 4) return s; return 1000; }

function draw(now) {
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const t = phase === 'fly' && R ? Math.max(0, hnow() - R.t0) : phase === 'crash' && R ? Math.log(R.c) / RATE : 0;
  const mv = phase === 'fly' || phase === 'crash' ? Math.exp(RATE * t) : 1;
  const speed = phase === 'fly' ? Math.min(3, .4 + mNow * .15) : phase === 'crash' ? .15 : .05;
  let sx = 0, sy = 0;
  if (shake > .3) { sx = (Math.random() - .5) * shake; sy = (Math.random() - .5) * shake; shake *= .9; }
  ctx.translate(sx, sy);

  const zi = zoneOf(mv), z = ZONES[zi], nz = ZONES[Math.min(zi + 1, ZONES.length - 1)];
  const f = nz === z ? 0 : Math.min(1, Math.log(mv / z.m) / Math.log(nz.m / z.m));
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, mix(z.top, nz.top, f)); g.addColorStop(1, mix(z.bot, nz.bot, f));
  ctx.fillStyle = g; ctx.fillRect(-20, -20, W + 40, H + 40);

  const starA = Math.min(1, .45 + Math.log(mv) * .4);
  for (const s of stars) {
    if (!reduce) { s.y += .0009 * speed * s.z; s.x -= .0004 * speed * s.z; if (s.y > 1) s.y -= 1; if (s.x < 0) s.x += 1; }
    ctx.globalAlpha = starA * (.35 + .5 * s.z * (.7 + .3 * Math.sin(now / 600 + s.tw)));
    ctx.fillStyle = '#ecf5f3'; ctx.fillRect(s.x * W, s.y * H, s.z * 2, s.z * 2);
  }
  ctx.globalAlpha = 1;

  drawMoon(Math.min(1, Math.max(0, Math.log(mv / 6) / Math.log(2))));
  drawRinged(Math.min(1, Math.max(0, Math.log(mv / 18) / Math.log(40 / 18))));

  const drop = phase === 'fly' || phase === 'crash' ? Math.min(1, t / 6000) : 0;
  const py = H * (.93 + drop * .5);
  const pg = ctx.createRadialGradient(W * .3, py + W, W * .2, W * .3, py + W, W * 1.05);
  pg.addColorStop(0, '#1d6e7d'); pg.addColorStop(.97, '#14505e'); pg.addColorStop(1, 'rgba(95,216,255,0)');
  ctx.fillStyle = pg; ctx.beginPath(); ctx.arc(W * .3, py + W, W * 1.05, 0, 7); ctx.fill();

  const pad = Math.max(28, W * .06), left = pad + 44, bot = H - pad - 16;
  const xMax = Math.max(9000, t * 1.12), yMax = Math.max(2, mv * 1.18);
  const X = ms => left + (W - left - pad * 1.6) * ms / xMax;
  const Y = m => bot - (bot - pad * 1.3) * (m - 1) / (yMax - 1);

  const step = niceStep(yMax - 1);
  ctx.font = '600 12px Sora, sans-serif'; ctx.textBaseline = 'middle';
  for (let v = 1 + step; v < yMax; v += step) {
    const y = Y(v); ctx.strokeStyle = '#ffffff12'; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(left, y); ctx.lineTo(W - pad * .5, y); ctx.stroke();
    ctx.fillStyle = '#8fb3b6'; ctx.fillText(v.toFixed(step < 1 ? 1 : 0) + '×', 6, y);
  }

  let rx = X(0), ry = Y(1), ra = -.55;
  if (phase === 'fly' || phase === 'crash') {
    const N = 90, pts = [];
    for (let i = 0; i <= N; i++) { const ms = t * i / N; pts.push([X(ms), Y(Math.exp(RATE * ms))]); }
    const fill = ctx.createLinearGradient(0, pad, 0, bot);
    fill.addColorStop(0, phase === 'crash' ? 'rgba(255,91,58,.18)' : 'rgba(255,91,58,.32)'); fill.addColorStop(1, 'rgba(255,91,58,0)');
    ctx.fillStyle = fill; ctx.beginPath(); ctx.moveTo(X(0), bot);
    for (const p of pts) ctx.lineTo(p[0], p[1]);
    ctx.lineTo(pts[N][0], bot); ctx.fill();
    ctx.strokeStyle = phase === 'crash' ? '#ff5b3a88' : '#ff5b3a'; ctx.lineWidth = 4; ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.beginPath(); pts.forEach((p, i) => i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])); ctx.stroke();
    for (const zz of ZONES.slice(1)) if (mv >= zz.m) {
      const ms = Math.log(zz.m) / RATE;
      ctx.fillStyle = '#5fd8ff'; ctx.beginPath(); ctx.arc(X(ms), Y(zz.m), 4, 0, 7); ctx.fill();
    }
    rx = pts[N][0]; ry = pts[N][1];
    const [ax, ay] = pts[N - 3];
    if (t > 0) ra = Math.max(-1.35, Math.min(-.3, Math.atan2(ry - ay, rx - ax)));
  }
  rocketPos = {x: rx, y: ry, a: ra};
  const sk = skin(), size = Math.max(26, Math.min(42, W * .045));

  if (phase !== 'crash' && !reduce) {
    const n = phase === 'fly' ? 3 : 1;
    for (let i = 0; i < n; i++) parts.push({x: rx - Math.cos(ra) * size * .7, y: ry - Math.sin(ra) * size * .7, vx: -Math.cos(ra) * (1 + Math.random() * 2) + (Math.random() - .5), vy: -Math.sin(ra) * (1 + Math.random() * 2) + (Math.random() - .5) + (phase === 'fly' ? .6 : 0), life: 1, d: .03 + Math.random() * .03, r: 3 + Math.random() * 5});
  }
  for (let i = parts.length - 1; i >= 0; i--) {
    const p = parts[i]; p.x += p.vx; p.y += p.vy; p.life -= p.d;
    if (p.boom) { p.vx *= .97; p.vy = p.vy * .97 + .05; }
    if (p.life <= 0) { parts.splice(i, 1); continue; }
    ctx.globalAlpha = p.life * (p.boom ? 1 : .55);
    ctx.fillStyle = p.boom ? (p.life > .6 ? '#fff6d8' : p.life > .3 ? '#ffb38a' : '#ff5b3a') : (p.life > .7 ? '#ffd9b8' : '#8fb3b6');
    ctx.beginPath(); ctx.arc(p.x, p.y, p.r * (p.boom ? p.life + .3 : 1.6 - p.life), 0, 7); ctx.fill();
  }
  for (let i = debris.length - 1; i >= 0; i--) {
    const d = debris[i]; d.x += d.vx; d.y += d.vy; d.vy += .08; d.a += d.va; d.life -= .012;
    if (d.life <= 0) { debris.splice(i, 1); continue; }
    ctx.globalAlpha = d.life; ctx.save(); ctx.translate(d.x, d.y); ctx.rotate(d.a);
    ctx.fillStyle = sk.shade; ctx.fillRect(-size * .35, -size * .22, size * .5, size * .44);
    ctx.fillStyle = sk.trim; ctx.fillRect(-size * .4, -size * .22, size * .08, size * .44);
    ctx.restore();
  }
  ctx.globalAlpha = 1;

  if (phase !== 'crash') drawRocket(rx, ry, ra, size * (bet && bet.staged && phase === 'fly' ? .85 : 1), true, sk);
  if (phase === 'wait' || phase === 'sync') { ctx.fillStyle = '#1f4858'; ctx.fillRect(rx - size * .9, ry + size * .55, size * 1.8, 5); }

  // floating cash-out tags
  ctx.font = '600 13px Sora, sans-serif'; ctx.textAlign = 'center';
  for (let i = tags.length - 1; i >= 0; i--) {
    const tg = tags[i];
    if (tg.x == null) { tg.x = rx + tg.dx; tg.y = ry + 20; }
    tg.y -= reduce ? 0 : .7; tg.life -= .008;
    if (tg.life <= 0) { tags.splice(i, 1); continue; }
    const w = ctx.measureText(tg.text).width + 16;
    ctx.globalAlpha = Math.min(1, tg.life * 2);
    ctx.fillStyle = tg.me ? '#f6efe3' : '#5fd8ff'; ctx.beginPath(); if (ctx.roundRect) ctx.roundRect(tg.x - w / 2, tg.y - 12, w, 24, 12); else ctx.rect(tg.x - w / 2, tg.y - 12, w, 24); ctx.fill();
    ctx.fillStyle = '#04202b'; ctx.fillText(tg.text, tg.x, tg.y + 1);
  }
  ctx.globalAlpha = 1; ctx.textAlign = 'start';
}

// ---- rounds: the server runs the clock, this page follows it
const zoneOf = m => { let i = 0; ZONES.forEach((z, k) => { if (m >= z.m) i = k; }); return i; };
const altitude = m => Math.round((m - 1) * 60 + (m - 1) ** 1.6 * 25);
function view(hn) {
  const L = rounds[0], P = rounds[1];
  if (!L) return {ph: 'sync'};
  if (L.crash != null) return {r: L, ph: 'crash'};
  if (hn < ts(L.betting_at) && P && P.crash != null) return {r: P, ph: 'crash', next: L};
  if (hn < ts(L.fly_at)) return {r: L, ph: 'wait'};
  return {r: L, ph: 'fly'};
}
const mine = rid => me && bets.get(rid + ':' + me.id) || null;
function refreshMine() { bet = dispId != null ? mine(dispId) : null; }
function step(v) {
  const id = v.r ? v.r.id : null;
  if (id === dispId && v.ph === phase) return;
  const sameRound = id === dispId, was = phase;
  dispId = id; refreshMine();
  if (v.r) R = {t0: ts(v.r.fly_at), c: v.r.crash != null ? +v.r.crash : null};
  if (v.ph === 'wait') enterWait();
  else if (v.ph === 'fly') enterFly(!(sameRound && was === 'wait'));
  else if (v.ph === 'crash') enterCrash(+v.r.crash, !(sameRound && (was === 'fly' || was === 'wait')));
  else { phase = v.ph; renderBtn(); }
}
function enterWait() {
  phase = 'wait'; mNow = 1; zoneNow = 0;
  $('mult').className = 'num wait'; $('barW').style.visibility = 'visible';
  $('zone').textContent = 'On the pad';
  if (!bet && queued) { const a = queued; queued = null; placeBet(false, a); }
  else if (!bet && $('autoBet').checked) placeBet(true);
  renderBtn(); renderCrew();
}
function enterFly(joined) {
  phase = 'fly';
  $('mult').className = 'num'; $('barW').style.visibility = 'hidden';
  $('status').textContent = joined && !bet ? 'Joined mid-flight. Bet on the next launch.' : '';
  engineOn(); if (!joined) tone(160, .5, 'square', .05);
  renderBtn(); renderCrew();
}
function enterCrash(c, joined) {
  phase = 'crash'; mNow = c;
  engineOff();
  if (!joined) { boomSound(); buzz(120); boom(); }
  $('mult').className = 'num boom'; $('mult').textContent = c.toFixed(2) + '×';
  $('barW').style.visibility = 'hidden';
  $('status').textContent = `Exploded in ${ZONES[zoneOf(c)].name.toLowerCase()}`;
  renderHist(); renderBtn(); renderCrew();
  const rid = dispId, had = bet && !joined ? {...bet} : null;
  // The server settles bets (including auto cash outs) the moment it reveals the crash.
  setTimeout(async () => {
    await Promise.all([loadBets([rid]), loadProfile(true)]);
    const b = mine(rid);
    if (had && b && had.cashed_at == null) {
      if (b.cashed_at != null) toast(`Auto cashed out at ${(+b.cashed_at).toFixed(2)}×  +${fmt(b.payout + b.stage_payout - b.stake)}`, 'gold');
      else if (b.staged) toast(`Exploded at ${c.toFixed(2)}×. Your dropped stage banked ${fmt(b.stage_payout)}.`);
      else toast(`Exploded at ${c.toFixed(2)}×. Bet lost.`, 'bad');
    }
    renderCrew();
  }, 250);
}

// ---- server calls
async function rpc(name, args) {
  const {data, error} = await sb.rpc(name, args || {});
  if (error) throw new Error(error.message || 'Something went wrong');
  return data;
}
function mergeRound(r) {
  if (!r || r.id == null) return;
  const i = rounds.findIndex(x => x.id === r.id);
  if (i >= 0) rounds[i] = {...rounds[i], ...r}; else rounds.push(r);
  rounds.sort((a, b) => b.id - a.id); rounds = rounds.slice(0, 2);
  if (r.crash != null && !hist.some(h => h.id === r.id)) {
    hist.unshift({id: r.id, c: +r.crash}); hist.sort((a, b) => b.id - a.id); hist = hist.slice(0, 30); renderHist();
  }
  const ids = new Set(rounds.map(x => x.id));
  for (const [k, b] of bets) if (!ids.has(b.round_id)) bets.delete(k);
}
function putBet(b) { norm(b); bets.set(b.round_id + ':' + b.user_id, b); }
async function loadBets(ids) {
  ids = ids.filter(x => x != null); if (!ids.length) return;
  const {data} = await sb.from('bets').select('*').in('round_id', ids);
  if (!data) return;
  // Keep a bet we just placed if this answer was sent before the server stored it.
  for (const [k, b] of bets) if (ids.includes(b.round_id) && b.id != null) bets.delete(k);
  data.forEach(putBet); refreshMine(); renderCrew(); renderBtn();
}
async function loadProfile(announce) {
  const {data} = await sb.from('profiles').select('*').eq('id', me.id).maybeSingle();
  if (!data) return null;
  const old = prof; prof = data;
  if (announce && old) {
    const ids = (prof.missions || []).map(m => m.id);
    for (const m of old.missions || []) if (!ids.includes(m.id)) {
      const t = missionTitles[m.id] ? missionTitles[m.id].title : 'Mission';
      toastLater(`Mission complete: ${t}. +${REWARD.cr} credits`, 'gold', fanfare);
    }
    const before = Math.floor(old.xp / 150) + 1;
    if (level() > before) {
      const un = SKINS.find(s => s.lvl > before && s.lvl <= level());
      toastLater(`Level ${level()}!` + (un ? ` ${un.name} rocket unlocked in the Hangar.` : ''), 'gold', () => { fanfare(); buzz([30, 40, 30]); });
    }
  }
  if (document.activeElement !== $('nick')) $('nick').value = prof.nick;
  renderBal(); renderMissions(); renderSkins();
  return prof;
}
async function doSync() {
  const t0 = Date.now(), res = await rpc('sync'), rtt = Date.now() - t0;
  rtts.push([rtt, res.now - (t0 + rtt / 2)]); if (rtts.length > 10) rtts.shift();
  off = rtts.reduce((a, b) => b[0] < a[0] ? b : a)[1];
  settings.paused = res.paused;
  const known = new Set(rounds.map(r => r.id));
  (res.rounds || []).forEach(mergeRound);
  if (!rtLive || rounds.some(r => !known.has(r.id))) loadBets(rounds.map(r => r.id));
}
let fails = 0;
async function syncLoop() {
  try { await doSync(); fails = 0; }
  catch (e) { if (++fails > 2) $('status').textContent = 'Reconnecting…'; }
  const L = rounds[0], hn = hnow();
  const soon = L && L.crash == null && hn > ts(L.fly_at) - 1500;
  setTimeout(syncLoop, soon ? 450 + Math.random() * 500 : 2000 + Math.random() * 500);
}
let rtLive = false, chan = null;
function startRealtime() {
  chan = sb.channel('skyrocket', {config: {presence: {key: me.id}}})
    .on('postgres_changes', {event: '*', schema: 'public', table: 'rounds'}, p => { if (p.new && p.new.id != null) mergeRound(p.new); })
    .on('postgres_changes', {event: '*', schema: 'public', table: 'bets'}, p => {
      if (p.eventType === 'DELETE') {
        for (const [k, b] of bets) if (b.id === (p.old && p.old.id)) bets.delete(k);
      } else if (p.new && rounds.some(r => r.id === p.new.round_id)) {
        const prev = bets.get(p.new.round_id + ':' + p.new.user_id);
        if (me && p.new.user_id === me.id && prev && prev.cashed_at != null && p.new.cashed_at == null) return; // keep newer local state
        putBet(p.new);
        if (p.new.user_id !== me.id && phase === 'fly' && p.new.round_id === dispId) {
          if (p.new.cashed_at != null && (!prev || prev.cashed_at == null)) tags.push({text: `${p.new.nick} ${(+p.new.cashed_at).toFixed(2)}×`, life: 1, dx: (Math.random() - .5) * 40});
        }
      }
      refreshMine(); renderCrew();
    })
    .on('postgres_changes', {event: 'UPDATE', schema: 'public', table: 'settings'}, p => { if (p.new) { settings = {...settings, ...p.new}; renderBtn(); renderBal(); } })
    .on('presence', {event: 'sync'}, () => { online = Object.keys(chan.presenceState()).length; renderCrew(); })
    .subscribe(status => {
      rtLive = status === 'SUBSCRIBED';
      if (rtLive) chan.track({nick: prof ? prof.nick : ''}).catch(() => {});
    });
}

// ---- player actions
async function placeBet(silent, amt) {
  const a = amt || amount();
  if (a < +settings.min_bet || a > +settings.max_bet) { if (!silent) toast(`Bets are ${fmt(settings.min_bet)} to ${fmt(settings.max_bet)} credits.`, 'bad'); return; }
  if (!prof || a > +prof.balance) {
    if (silent) $('autoBet').checked = false;
    toast(+prof.balance < +settings.refuel_below ? 'Not enough credits. Tap Refuel to top up.' : 'Not enough credits for that bet.', 'bad'); return;
  }
  const L = rounds[0];
  if (phase !== 'wait' || !L || L.id !== dispId) { queued = a; renderBtn(); return; }
  if (busy) return; busy = true;
  const auto = $('autoOn').checked ? Math.max(1.01, parseFloat($('autoAt').value) || 2) : null;
  try {
    const res = await rpc('place_bet', {p_round: L.id, p_amount: a, p_auto: auto});
    prof.balance = res.balance;
    putBet({id: null, round_id: L.id, user_id: me.id, nick: prof.nick, stake: a, amount: a, auto_at: auto, cashed_at: null, payout: 0, stage_at: null, stage_payout: 0});
    refreshMine(); tone(520, .12, 'triangle', .08);
  } catch (e) { toast(e.message, 'bad'); if (silent) $('autoBet').checked = false; }
  busy = false; renderBal(); renderBtn(); renderCrew();
}
async function cancelBet() {
  if (busy || !bet) return; busy = true;
  try {
    const res = await rpc('cancel_bet', {p_round: bet.round_id});
    prof.balance = res.balance; bets.delete(bet.round_id + ':' + me.id); refreshMine();
  } catch (e) { toast(e.message, 'bad'); }
  busy = false; renderBal(); renderBtn(); renderCrew();
}
async function cashOut(claim) {
  if (busy || phase !== 'fly' || !flying()) return; busy = true;
  const b = bet, at = claim || mNow;
  try {
    const res = await rpc('cash_out', {p_round: b.round_id, p_at: at});
    if (res.ok) {
      b.cashed_at = res.at; b.payout = res.win; prof.balance = res.balance;
      chime(); buzz(40);
      tags.push({text: `${prof.nick} ${(+res.at).toFixed(2)}×`, life: 1, dx: 0, me: true});
      const profit = +res.win + +b.stage_payout - +b.stake;
      toast(`Cashed out at ${(+res.at).toFixed(2)}×  +${fmt(profit)}`, profit > 0 ? 'gold' : '');
    } else toast('Too late: the rocket exploded first.', 'bad');
  } catch (e) { toast(e.message, 'bad'); }
  busy = false; renderBal(); renderBtn(); renderCrew();
}
async function dropStage() {
  if (busy || !(phase === 'fly' && flying() && !bet.staged)) return; busy = true;
  const b = bet;
  try {
    const res = await rpc('drop_stage', {p_round: b.round_id, p_at: mNow});
    if (res.ok) {
      const half = Math.round(b.amount / 2 * 100) / 100;
      b.amount -= half; b.stage_at = res.at; b.stage_payout = res.win; b.staged = true; prof.balance = res.balance;
      tone(300, .3, 'sawtooth', .06); tone(600, .2, 'sine', .08, .1); buzz(30); stageFx();
      toast(`Stage dropped at ${(+res.at).toFixed(2)}×. Banked ${fmt(res.win)}`);
      loadProfile(true);
    } else toast('Too late: the rocket exploded first.', 'bad');
  } catch (e) { toast(e.message, 'bad'); }
  busy = false; renderBal(); renderBtn(); renderCrew();
}
function press() {
  if (phase === 'sync' || !prof) return;
  if (phase === 'fly' && flying()) return cashOut();
  if (phase === 'wait') { if (bet) cancelBet(); else placeBet(false); return; }
  if (queued) { queued = null; renderBtn(); } else placeBet(false);
}

// ---- account: guest by default, Google to keep progress
let googleOn = null; // null = unknown yet
async function checkGoogle() {
  // Supabase lists which sign-in providers are switched on. Hide Google buttons when it's off.
  try {
    const cfg = window.SKYROCKET_CONFIG;
    const r = await fetch(cfg.SUPABASE_URL.replace(/\/$/, '') + '/auth/v1/settings', {headers: {apikey: cfg.SUPABASE_KEY}});
    const j = await r.json(); googleOn = !!(j.external && j.external.google);
  } catch (e) { googleOn = null; }
  return googleOn;
}
const here = () => location.origin + location.pathname;
const G = '<svg viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>';
function renderAcct() {
  const b = $('acct');
  if (!me) { b.style.display = 'none'; return; }
  b.style.display = '';
  b.textContent = me.is_anonymous ? (googleOn === false ? 'Guest' : 'Save progress') : 'Account';
  b.className = 'ghost acct' + (me.is_anonymous ? '' : ' saved');
}
function openAcct(mode) {
  const d = $('acctDlg'); $('dlgErr').textContent = '';
  if (mode === 'conflict') {
    $('dlgBody').innerHTML = `<h2>That Google account already has a pilot</h2><p>Sign in to continue with that pilot. The guest pilot in this browser (${fmt(prof ? prof.balance : 0)} credits) will be left behind.</p><button class="gbtn" id="gIn">${G}Sign in with Google</button><button class="linkbtn" id="stay">Keep playing as guest</button>`;
  } else if (me && !me.is_anonymous) {
    const email = me.email || (me.user_metadata && me.user_metadata.email) || 'your Google account';
    $('dlgBody').innerHTML = `<h2>Your account</h2><p>Signed in as <b>${esc(email)}</b>. Your credits, level and rockets are saved, so you can play on any device.</p><button class="ghost" id="out" style="min-height:44px;padding:8px 18px">Sign out</button>`;
  } else if (googleOn === false) {
    $('dlgBody').innerHTML = `<h2>Playing as a guest</h2><p>Your credits, level and rockets are saved in this browser. Saving progress to a Google account isn't available yet, so keep using this browser to keep your pilot.</p><button class="linkbtn" id="stay">OK</button>`;
  } else {
    $('dlgBody').innerHTML = `<h2>Keep your progress</h2><p>You're playing as a guest, so your credits and level live in this browser only. Link Google to keep them safe and play on any device.</p><button class="gbtn" id="gLink">${G}Continue with Google</button><button class="linkbtn" id="gIn">Already saved a pilot before? Sign in instead</button>`;
  }
  const on = (id, fn) => { const el = $(id); if (el) el.onclick = fn; };
  on('gLink', async () => {
    const {error} = await sb.auth.linkIdentity({provider: 'google', options: {redirectTo: here()}});
    if (error) $('dlgErr').textContent = /manual linking/i.test(error.message) ? 'Google linking isn\'t switched on yet. The site owner needs to enable "Manual linking" in Supabase.' : /provider is not enabled/i.test(error.message) ? 'Google sign-in isn\'t set up yet.' : error.message;
  });
  on('gIn', async () => {
    if (googleOn !== true && await checkGoogle() === false) { $('dlgErr').textContent = 'Google sign-in isn\'t set up yet.'; return; }
    const {error} = await sb.auth.signInWithOAuth({provider: 'google', options: {redirectTo: here()}});
    if (error) $('dlgErr').textContent = /provider is not enabled/i.test(error.message) ? 'Google sign-in isn\'t set up yet.' : error.message;
  });
  on('stay', () => d.close());
  on('out', async () => { await sb.auth.signOut(); location.replace(here()); });
  if (!d.open) d.showModal();
}
function urlError() {
  const q = new URLSearchParams(location.search), h = new URLSearchParams(location.hash.replace(/^#/, ''));
  const code = q.get('error_code') || h.get('error_code'), desc = q.get('error_description') || h.get('error_description');
  if (!code && !desc) return null;
  history.replaceState(null, '', here());
  return {code: code || '', desc: (desc || '').replace(/\+/g, ' ')};
}

// ---- loop
let lastSec = 0;
function tick(now) {
  const hn = hnow();
  step(view(hn));
  if (phase === 'sync') {
    $('mult').className = 'num wait';
    $('mult').textContent = settings.paused ? 'Launches paused' : 'Connecting';
    $('status').textContent = settings.paused ? 'Mission control has paused launches. Check back soon.' : 'Joining launch control…';
  } else if (phase === 'wait') {
    const L = rounds[0], span = ts(L.fly_at) - ts(L.betting_at), left = ts(L.fly_at) - hn;
    $('bar').style.width = Math.max(0, Math.min(100, 100 * (1 - left / span))) + '%';
    $('mult').textContent = 'Next launch';
    $('status').textContent = `Lift-off in ${(Math.max(0, left) / 1000).toFixed(1)}s. Place your bets.`;
    const sec = Math.ceil(left / 1000); if (sec <= 3 && sec > 0 && sec !== lastSec) { lastSec = sec; tone(440, .08, 'square', .04); }
  } else if (phase === 'fly') {
    lastSec = 0;
    const m = mAt(hn - R.t0);
    mNow = m; engineSet(m);
    $('mult').textContent = m.toFixed(2) + '×';
    const zi = zoneOf(m);
    if (zi !== zoneNow) { zoneNow = zi; banner('Entering ' + ZONES[zi].name.toLowerCase()); tone(990, .4, 'sine', .07); buzz(20); }
    $('zone').innerHTML = `${ZONES[zi].name}<span>${altitude(m).toLocaleString('en-US')} km</span>`;
    if (flying()) {
      const at = parseFloat($('autoAt').value);
      if ($('autoOn').checked && at >= 1.01 && m >= at) cashOut(at);
      $('go').querySelector('small').textContent = fmt(bet.amount * m);
      if (!bet.staged) $('stageBtn').querySelector('small').textContent = `Bank ${fmt(bet.amount / 2 * m)}, keep ${fmt(bet.amount / 2)} flying`;
    }
  } else if (phase === 'crash') {
    const L = rounds[0];
    if (L && L.crash == null && ts(L.betting_at) > hn) $('status').textContent = `Next launch in ${Math.ceil((ts(L.betting_at) - hn) / 1000)}s`;
    else if (settings.paused) $('status').textContent = 'Mission control has paused launches. Check back soon.';
  }
  if (W) draw(now);
  requestAnimationFrame(tick);
}

// ---- events
document.addEventListener('pointerdown', initAudio);
$('go').addEventListener('click', press);
$('stageBtn').addEventListener('click', dropStage);
document.addEventListener('keydown', e => {
  if (document.activeElement.tagName === 'INPUT' || $('acctDlg').open) return;
  initAudio();
  if (e.code === 'Space' && document.activeElement.tagName !== 'BUTTON') { e.preventDefault(); press(); }
  else if (e.key === 's' || e.key === 'S') dropStage();
  else if (e.key === 'm' || e.key === 'M') $('mute').click();
});
const setAmt = v => { $('amt').value = Math.max(+settings.min_bet || 1, Math.round(v * 100) / 100); renderBtn(); };
$('minus').addEventListener('click', () => setAmt(amount() - (amount() > 50 ? 10 : 1)));
$('plus').addEventListener('click', () => setAmt(amount() + (amount() >= 50 ? 10 : 1)));
$('amt').addEventListener('input', renderBtn);
$('quick').innerHTML = [['10', 10], ['50', 50], ['½', 'h'], ['2×', 'd']].map(([l, q]) => `<button data-q="${q}">${l}</button>`).join('');
$('quick').addEventListener('click', e => {
  const q = e.target.dataset.q; if (!q) return;
  setAmt(q === 'h' ? amount() / 2 : q === 'd' ? Math.min(prof ? +prof.balance : 0, +settings.max_bet, amount() * 2) : +q);
});
$('autoAt').addEventListener('change', e => { const v = Math.max(1.01, parseFloat(e.target.value) || 2); e.target.value = v.toFixed(2); store.set('autoAt', v); });
$('autoOn').addEventListener('change', e => store.set('autoOn', e.target.checked));
$('refuel').addEventListener('click', async () => {
  try { const r = await rpc('refuel'); prof.balance = r.balance; renderBal(); toast(`Tank refilled: ${fmt(r.balance)} play credits`); }
  catch (e) { toast(e.message, 'bad'); }
});
$('mute').addEventListener('click', () => { muted = !muted; store.set('muted', muted); if (muted) engineOff(); else { initAudio(); if (phase === 'fly') setTimeout(engineOn, 50); } renderMute(); });
$('skins').addEventListener('click', async e => {
  const b = e.target.closest('.skin'); if (!b || b.disabled || !prof) return;
  try { await rpc('set_skin', {p_skin: b.dataset.s}); prof.skin = b.dataset.s; renderSkins(); tone(700, .15, 'triangle', .08); }
  catch (err) { toast(err.message, 'bad'); }
});
$('nick').addEventListener('change', async e => {
  try {
    const r = await rpc('set_nick', {p_nick: e.target.value});
    prof.nick = r.nick; e.target.value = r.nick;
    for (const b of bets.values()) if (b.user_id === me.id) b.nick = r.nick;
    if (chan && rtLive) chan.track({nick: r.nick}).catch(() => {});
    renderCrew(); toast('Pilot name saved');
  } catch (err) { toast(err.message, 'bad'); e.target.value = prof.nick; }
});
$('acct').addEventListener('click', () => openAcct());
$('dlgClose').addEventListener('click', () => $('acctDlg').close());

$('autoAt').value = (+store.get('autoAt', 2)).toFixed(2);
$('autoOn').checked = !!store.get('autoOn', false);
renderMute(); renderHist(); renderSkins(); renderCrew(); renderBtn(); renderAcct();
requestAnimationFrame(tick);

// ---- start up
(async () => {
  const cfg = window.SKYROCKET_CONFIG || {};
  if (!window.supabase || !cfg.SUPABASE_URL || /YOUR-/.test(cfg.SUPABASE_URL + cfg.SUPABASE_KEY)) {
    return notice('Almost ready for launch', window.supabase ? 'Add your Supabase project URL and key to <code>config.js</code>. The steps are in <code>SETUP.md</code>.' : 'Couldn\'t load the Supabase library. Check your internet connection and reload.');
  }
  sb = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_KEY);
  const err = urlError();
  let {data: {session}} = await sb.auth.getSession();
  if (!session) {
    const {data, error} = await sb.auth.signInAnonymously();
    if (error) return notice('Guest play is switched off', 'In Supabase, open <b>Authentication → Sign In / Providers</b> and turn on <b>Allow anonymous sign-ins</b>, then reload.');
    session = data.session;
  }
  me = session.user; renderAcct();
  checkGoogle().then(renderAcct);
  sb.auth.onAuthStateChange((ev, s) => {
    if (!s || !s.user) return;
    const switched = me && s.user.id !== me.id;
    me = s.user; renderAcct();
    if (switched) location.replace(here());
  });
  const [, st, md] = await Promise.all([loadProfile(), sb.from('settings').select('*').maybeSingle(), sb.from('missions_def').select('*')]);
  if (st.error || !prof) {
    return notice('The database isn\'t set up yet', 'Run <code>supabase/setup.sql</code> in the Supabase SQL Editor (see <code>SETUP.md</code>), then reload.');
  }
  settings = {...settings, ...st.data};
  (md.data || []).forEach(m => missionTitles[m.id] = m);
  const {data: h} = await sb.from('rounds').select('id,crash').not('crash', 'is', null).order('id', {ascending: false}).limit(30);
  hist = (h || []).map(r => ({id: r.id, c: +r.crash}));
  renderHist(); renderMissions(); renderBtn();
  if (err) {
    if (/already|exists|linked/i.test(err.code + ' ' + err.desc)) openAcct('conflict');
    else toast(err.desc || 'Sign-in was cancelled', 'bad');
  } else if (!me.is_anonymous && store.get('wasGuest', false)) toast('Progress saved to your Google account', 'gold');
  store.set('wasGuest', !!me.is_anonymous);
  startRealtime(); syncLoop();
})();
})();
