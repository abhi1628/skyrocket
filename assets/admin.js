// Skyrocket mission control (admin page). Every action is checked again in the database.
(() => {
const $ = id => document.getElementById(id);
const fmt = n => (+n || 0).toLocaleString('en-US', {minimumFractionDigits: 2, maximumFractionDigits: 2});
const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const when = t => t ? new Date(t).toLocaleString(undefined, {dateStyle: 'medium', timeStyle: 'short'}) : '';
const here = () => location.origin + location.pathname;
let sb, me, settings = null, players = [];
let toastT;
function toast(m, bad) { const t = $('toast'); t.textContent = m; t.className = 'toast show' + (bad ? ' bad' : ''); clearTimeout(toastT); toastT = setTimeout(() => t.className = 'toast', 2800); }
async function rpc(name, args) {
  const {data, error} = await sb.rpc(name, args || {});
  if (error) throw new Error(error.message);
  return data;
}
const show = id => ['signin', 'notAdmin', 'dash'].forEach(x => $(x).hidden = x !== id);

async function loadOverview() {
  const o = await rpc('admin_overview');
  settings = o.settings;
  const house = o.wagered_24h - o.paid_24h;
  $('tiles').innerHTML = [
    ['Players', o.players.toLocaleString()], ['Active today', o.active_24h.toLocaleString()],
    ['Credits held by players', fmt(o.credits)], ['Launches', o.rounds_24h.toLocaleString()],
    ['Wagered', fmt(o.wagered_24h)], ['Paid out', fmt(o.paid_24h)],
    ['House result', `${house >= 0 ? '+' : ''}${fmt(house)}`, house >= 0 ? 'pos' : 'neg']
  ].map(([k, v, c]) => `<div class="tile"><b class="${c || ''}">${v}</b><span>${k}</span></div>`).join('');
  const f = $('setForm');
  for (const k of ['min_bet', 'max_bet', 'max_multiplier', 'start_balance', 'refuel_below', 'wait_seconds']) f.elements[k].value = +settings[k];
  f.elements.house_edge.value = Math.round(settings.house_edge * 1000) / 10;
  const p = settings.paused;
  $('gameStatus').className = 'status' + (p ? ' off' : '');
  $('gameStatus').querySelector('span').textContent = p ? 'Paused' : 'Running';
  $('pauseBtn').textContent = p ? 'Resume launches' : 'Pause launches';
  $('pauseBtn').className = 'btn' + (p ? '' : ' warn');
  $('pauseNote').textContent = p ? 'No new launches start until you resume.' : 'Pausing lets the current launch finish, then stops.';
}
async function loadPlayers() {
  players = await rpc('admin_players', {p_search: $('q').value.trim(), p_limit: 200});
  $('players').innerHTML = players.length ? players.map((p, i) => `<tr>
    <td>${esc(p.nick)} ${p.is_admin ? '<span class="tag">admin</span>' : ''} ${p.banned ? '<span class="tag ban">banned</span>' : ''}</td>
    <td>${p.guest ? '<span class="tag">guest</span>' : esc(p.email || 'Google')}</td>
    <td class="n">${fmt(p.balance)}</td><td class="n">${p.level}</td><td class="n">${p.games}</td>
    <td class="n ${p.net > 0 ? 'pos' : p.net < 0 ? 'neg' : ''}">${fmt(p.net)}</td>
    <td>${when(p.last_seen)}</td>
    <td><button class="btn ghost sm" data-i="${i}">Manage</button></td></tr>`).join('') : '<tr><td colspan="8" class="muted">No players found</td></tr>';
}
async function loadRounds() {
  const rs = await rpc('admin_rounds', {p_limit: 50});
  $('rounds').innerHTML = rs.length ? rs.map(r => { const h = r.wagered - r.paid; return `<tr><td>${r.id}</td><td>${when(r.fly_at)}</td>
    <td class="n">${(+r.crash).toFixed(2)}×</td><td class="n">${r.bets}</td><td class="n">${fmt(r.wagered)}</td><td class="n">${fmt(r.paid)}</td>
    <td class="n ${h >= 0 ? 'pos' : 'neg'}">${h >= 0 ? '+' : ''}${fmt(h)}</td></tr>`; }).join('') : '<tr><td colspan="7" class="muted">No launches yet</td></tr>';
}
const loadAll = () => Promise.all([loadOverview(), loadPlayers(), loadRounds()]).catch(e => toast(e.message, true));

async function manage(p) {
  const d = $('dlg');
  $('dlgBody').innerHTML = `<h2 style="font-size:18px">${esc(p.nick)}</h2>
    <p class="muted" style="margin:4px 0 12px">${p.guest ? 'Guest' : esc(p.email || 'Google account')} · ${fmt(p.balance)} credits · level ${p.level}</p>
    <label class="f">Add or remove credits (use a minus sign to remove)<input class="in" id="delta" type="number" step="0.01" placeholder="e.g. 500 or -200"></label>
    <label class="f" style="margin-top:8px">Reason<input class="in" id="reason" placeholder="e.g. tournament prize"></label>
    <div class="row" style="margin-top:12px"><button class="btn" id="doAdj">Apply</button>
    <button class="btn ${p.banned ? '' : 'warn'}" id="doBan">${p.banned ? 'Unban' : 'Ban from betting'}</button>
    <button class="btn ghost" id="doClose">Close</button></div>
    <h3 style="font-size:14px;margin:16px 0 6px">Balance changes</h3><div id="log" class="muted">Loading…</div>`;
  $('doClose').onclick = () => d.close();
  $('doAdj').onclick = async () => {
    const v = parseFloat($('delta').value);
    if (!v) return toast('Enter an amount', true);
    try { const r = await rpc('admin_adjust', {p_user: p.id, p_delta: v, p_reason: $('reason').value.trim()}); toast(`New balance: ${fmt(r.balance)}`); d.close(); loadPlayers(); }
    catch (e) { toast(e.message, true); }
  };
  $('doBan').onclick = async () => {
    try { await rpc('admin_set_ban', {p_user: p.id, p_banned: !p.banned}); toast(p.banned ? 'Player unbanned' : 'Player banned from betting'); d.close(); loadPlayers(); }
    catch (e) { toast(e.message, true); }
  };
  d.showModal();
  try {
    const log = await rpc('admin_player_log', {p_user: p.id});
    $('log').innerHTML = log.length ? '<table class="tbl">' + log.map(l => `<tr><td>${when(l.created_at)}</td><td>${esc(l.reason)}</td><td class="n ${l.delta >= 0 ? 'pos' : 'neg'}">${l.delta >= 0 ? '+' : ''}${fmt(l.delta)}</td></tr>`).join('') + '</table>' : 'None yet';
  } catch (e) { $('log').textContent = e.message; }
}

$('players').addEventListener('click', e => { const b = e.target.closest('button[data-i]'); if (b) manage(players[+b.dataset.i]); });
$('search').onclick = () => loadPlayers().catch(e => toast(e.message, true));
$('q').addEventListener('keydown', e => { if (e.key === 'Enter') $('search').click(); });
$('refresh').onclick = loadAll;
$('pauseBtn').onclick = async () => {
  try { await rpc('admin_update_settings', {p: {paused: !settings.paused}}); if (settings.paused) await rpc('sync'); await loadOverview(); toast(settings.paused ? 'Launches paused' : 'Launches resumed'); }
  catch (e) { toast(e.message, true); }
};
$('setForm').addEventListener('submit', async e => {
  e.preventDefault();
  const f = e.target.elements, p = {};
  for (const k of ['min_bet', 'max_bet', 'max_multiplier', 'start_balance', 'refuel_below', 'wait_seconds']) p[k] = +f[k].value;
  p.house_edge = +f.house_edge.value / 100;
  try { await rpc('admin_update_settings', {p}); await loadOverview(); toast('Settings saved'); }
  catch (err) { toast(err.message, true); }
});
$('cleanup').onclick = async () => {
  try { const r = await rpc('admin_cleanup', {p_days: 30}); toast(`Deleted ${r.deleted_rounds} old launches`); loadRounds(); }
  catch (e) { toast(e.message, true); }
};
// Show the Google button only when Google sign-in is switched on in Supabase.
async function checkGoogle() {
  try {
    const cfg = window.SKYROCKET_CONFIG;
    const r = await fetch(cfg.SUPABASE_URL.replace(/\/$/, '') + '/auth/v1/settings', {headers: {apikey: cfg.SUPABASE_KEY}});
    const j = await r.json(); $('gBox').hidden = !(j.external && j.external.google);
  } catch (e) { $('gBox').hidden = true; }
}
$('gIn').onclick = async () => {
  const {error} = await sb.auth.signInWithOAuth({provider: 'google', options: {redirectTo: here()}});
  if (error) $('signMsg').textContent = /not enabled/i.test(error.message) ? 'Google sign-in isn\'t set up yet. Use the email link instead.' : error.message;
};
$('sendLink').onclick = async () => {
  const email = $('email').value.trim();
  if (!/^\S+@\S+\.\S+$/.test(email)) return ($('signMsg').textContent = 'Enter your email address.');
  $('signMsg').textContent = 'Sending…';
  const {error} = await sb.auth.signInWithOtp({email, options: {emailRedirectTo: here()}});
  $('signMsg').textContent = error ? (/rate limit/i.test(error.message) ? 'Too many emails sent. Wait an hour and try again.' : error.message) : `Link sent to ${email}. Open it on this device (check spam too).`;
};
$('signOut').onclick = async () => { await sb.auth.signOut(); location.replace(here()); };
$('copySql').onclick = () => navigator.clipboard.writeText($('adminSql').textContent).then(() => toast('Copied'));

async function route(session) {
  me = session && session.user;
  $('signOut').hidden = !me || me.is_anonymous;
  $('who').textContent = me && !me.is_anonymous ? (me.email || '') : '';
  if (!me || me.is_anonymous) { checkGoogle(); return show('signin'); }
  const admin = await rpc('is_admin').catch(() => false);
  if (!admin) {
    $('adminSql').textContent = `update public.profiles set is_admin = true\nwhere id = '${me.id}';`;
    return show('notAdmin');
  }
  show('dash'); loadAll();
}

(async () => {
  const cfg = window.SKYROCKET_CONFIG || {};
  if (!window.supabase || !cfg.SUPABASE_URL || /YOUR-/.test(cfg.SUPABASE_URL + cfg.SUPABASE_KEY)) {
    show('signin'); $('signMsg').textContent = 'Add your Supabase URL and key to config.js first (see SETUP.md).'; return;
  }
  sb = window.supabase.createClient(cfg.SUPABASE_URL, cfg.SUPABASE_KEY);
  const {data: {session}} = await sb.auth.getSession();
  await route(session);
  sb.auth.onAuthStateChange((ev, s) => { if (ev === 'SIGNED_IN' && (!me || !s || s.user.id !== me.id)) route(s); });
})();
})();
