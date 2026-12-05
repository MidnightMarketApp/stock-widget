// Stock Widget - renderer
const api = window.widget;
const $ = (id) => document.getElementById(id);

const ACCT_LABEL = { individual: 'Individual', roth: 'Roth IRA' };
const MODES = ['Today %', 'Today $', 'All-time $', 'All-time %'];
const MIN_W = 180, MIN_H = 180;
const CLOSED_SECS = 15;   // overnight / weekends

let store = null;
let quotes = {};       // SYMBOL -> quote
let errors = {};       // SYMBOL -> message
let lastPrices = {};   // key -> last price (for flash)
let lastUpdate = null;
let timer = null;
let editing = false;
let fetching = false;
let drafts = null;     // editor working copy { individual: [...], roth: [...] }
let edAcct = 'individual';
let preEditBounds = null;

const holdings = () => store.accounts[store.activeAccount] || [];
const allSymbols = () => [...new Set(Object.values(store.accounts).flat().map(h => h.symbol))];

// ---------- formatting ----------
const fmtMoney = (v, cur = 'USD') => {
  if (v == null || !isFinite(v)) return '—';
  try { return new Intl.NumberFormat('en-US', { style: 'currency', currency: cur, minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(v); }
  catch { return '$' + v.toFixed(2); }
};
const fmtSigned = (v) => (v == null || !isFinite(v)) ? '—' : (v >= 0 ? '+' : '−') + fmtMoney(Math.abs(v));
const fmtPct = (v) => (v == null || !isFinite(v)) ? '—' : (v >= 0 ? '+' : '−') + Math.abs(v * 100).toFixed(2) + '%';
const fmtArrowPct = (v) => (v == null || !isFinite(v)) ? '' : (v > 0 ? '▲ ' : v < 0 ? '▼ ' : '') + Math.abs(v * 100).toFixed(2) + '%';
const cls = (v) => (v == null || !isFinite(v) || Math.abs(v) < 1e-9) ? '' : (v > 0 ? 'up' : 'down');
const esc = (s) => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const extLabel = (s) => s === 'pre' ? 'Pre-Market' : 'After Hours';

// ---------- math ----------
function positionStats(h) {
  const q = quotes[h.symbol];
  if (!q || q.price == null) return null;
  const shares = +h.shares || 0;
  const cost = h.cost != null && h.cost !== '' ? +h.cost : null;
  const prev = q.prevClose ?? q.price;
  const hasExt = q.extPrice != null;
  return {
    q, shares,
    value: shares * q.price,
    prevValue: shares * prev,
    dayPct: prev ? (q.price - prev) / prev : 0,
    dayGain: shares * (q.price - prev),
    costBasis: cost != null ? shares * cost : null,
    lifeGain: cost != null ? shares * (q.price - cost) : null,
    lifePct: cost ? (q.price - cost) / cost : null,
    extChg: hasExt ? q.extPrice - q.price : null,
    extPct: hasExt && q.price ? (q.extPrice - q.price) / q.price : null,
    extGain: hasExt ? shares * (q.extPrice - q.price) : null
  };
}

function totals(list) {
  let value = 0, prevValue = 0, life = 0, basis = 0, ext = 0, extBase = 0;
  let any = false, anyLife = false, anyExt = false;
  const sessions = new Set();
  for (const h of list) {
    const s = positionStats(h);
    if (!s) continue;
    any = true;
    value += s.value; prevValue += s.prevValue;
    if (s.lifeGain != null) { anyLife = true; life += s.lifeGain; basis += s.costBasis; }
    if (s.extGain != null) { anyExt = true; ext += s.extGain; extBase += s.value; sessions.add(s.q.extSession); }
  }
  return {
    any, value,
    dayGain: value - prevValue,
    dayPct: prevValue ? (value - prevValue) / prevValue : 0,
    lifeGain: anyLife ? life : null,
    lifePct: anyLife && basis ? life / basis : null,
    extGain: anyExt ? ext : null,
    extPct: anyExt && extBase ? ext / extBase : null,
    extSession: sessions.has('pre') ? 'pre' : 'post'
  };
}

// ---------- sparkline ----------
function sparkSvg(q) {
  const pts = (q.spark || []).slice();
  if (pts.length < 2) return '<svg class="spark"></svg>';
  const base = q.prevClose ?? pts[0];
  const min = Math.min(...pts, base), max = Math.max(...pts, base);
  const W = 64, H = 28, pad = 2, span = (max - min) || 1;
  const x = (i) => (i / (pts.length - 1)) * W;
  const y = (v) => pad + (1 - (v - min) / span) * (H - pad * 2);
  const d = pts.map((v, i) => (i ? 'L' : 'M') + x(i).toFixed(1) + ' ' + y(v).toFixed(1)).join(' ');
  const color = q.price >= base ? 'var(--green)' : 'var(--red)';
  const by = y(base).toFixed(1);
  return `<svg class="spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
    <line x1="0" y1="${by}" x2="${W}" y2="${by}" stroke="rgba(255,255,255,.25)" stroke-width="1" stroke-dasharray="2 2"/>
    <path d="${d}" fill="none" stroke="${color}" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"/>
  </svg>`;
}

function badgeFor(s) {
  switch (store.displayMode) {
    case 1: return { text: fmtSigned(s.dayGain), c: cls(s.dayGain) };
    case 2: return s.lifeGain == null ? { text: 'add cost', c: '' } : { text: fmtSigned(s.lifeGain), c: cls(s.lifeGain) };
    case 3: return s.lifePct == null ? { text: 'add cost', c: '' } : { text: fmtPct(s.lifePct), c: cls(s.lifePct) };
    default: return { text: fmtPct(s.dayPct), c: cls(s.dayPct) };
  }
}

function setStat(id, amt, pct, hint) {
  const el = $(id);
  const a = el.querySelector('.amt'), p = el.querySelector('.pct');
  if (hint) { a.textContent = '—'; a.className = 'amt'; p.textContent = hint; p.className = 'pct hint'; return; }
  a.textContent = fmtSigned(amt); a.className = 'amt ' + cls(amt);
  p.textContent = fmtArrowPct(pct); p.className = 'pct ' + cls(pct);
}

function flash(el, key, val) {
  const old = lastPrices[key];
  if (old != null && val != null && val !== old) {
    el.classList.add(val > old ? 'flash-up' : 'flash-down');
    setTimeout(() => el.classList.remove('flash-up', 'flash-down'), 700);
  }
  if (val != null) lastPrices[key] = val;
}

// ---------- render ----------
function render() {
  const acct = store.activeAccount;
  const list = holdings();
  const everything = Object.values(store.accounts).flat();
  const t = totals(everything);          // top section = Individual + Roth combined
  const ta = totals(list);               // this tab only

  $('acctTitle').textContent = 'Total Portfolio';
  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.acct === acct));

  $('total').textContent = t.any ? fmtMoney(t.value) : (everything.length ? '…' : '$0.00');
  if (t.any) setStat('statDay', t.dayGain, t.dayPct); else setStat('statDay', null, null, everything.length ? 'loading' : ' ');
  if (t.lifeGain != null) setStat('statLife', t.lifeGain, t.lifePct);
  else setStat('statLife', null, null, t.any ? 'add avg cost' : ' ');
  const se = $('statExt');
  se.hidden = t.extGain == null;
  if (t.extGain != null) { se.querySelector('.lbl').textContent = extLabel(t.extSession); setStat('statExt', t.extGain, t.extPct); }

  // status pill
  const qs = Object.values(quotes);
  const sess = currentSession();
  const allFailed = allSymbols().length && !qs.length && Object.keys(errors).length;
  $('status').className = 'status ' + (allFailed ? 'err' : qs.length ? sess : '');
  $('statusText').textContent = allFailed ? 'Offline'
    : !qs.length ? (allSymbols().length ? 'Loading…' : '')
    : { open: 'Market Open', pre: 'Pre-Market', post: 'After Hours', closed: 'Market Closed' }[sess];

  $('modeLbl').textContent = MODES[store.displayMode] + ' ⇅';
  // caption: this account's own value and day change
  $('holdCount').innerHTML = `<b>${ACCT_LABEL[acct]}</b> · ${list.length} holding${list.length === 1 ? '' : 's'}` +
    (ta.any ? ` · ${fmtMoney(ta.value)} <span class="${cls(ta.dayGain)}">${fmtSigned(ta.dayGain)}</span>` : '');
  $('empty').hidden = list.length > 0;
  $('emptyText').textContent = `Add the stocks in your ${ACCT_LABEL[acct]} account to see live prices and your gains.`;

  const rows = list.map(h => ({ h, s: positionStats(h) }))
    .sort((a, b) => (b.s?.value ?? -1) - (a.s?.value ?? -1));

  $('list').innerHTML = rows.map(({ h, s }) => {
    if (!s) {
      const err = errors[h.symbol];
      return `<div class="row ${err ? 'err' : ''}">
        <div class="left"><div class="sym">${esc(h.symbol)}</div><div class="sub">${esc(+h.shares || 0)} shares</div></div>
        <svg class="spark"></svg>
        <div class="right"><div class="price">${err ? esc(err) : '…'}</div></div></div>`;
    }
    const b = badgeFor(s);
    const q = s.q;
    const tip = [
      q.name,
      `${s.shares} shares · ${fmtMoney(s.value)}`,
      `Today: ${fmtSigned(s.dayGain)} (${fmtPct(s.dayPct)})`,
      s.lifeGain != null ? `All time: ${fmtSigned(s.lifeGain)} (${fmtPct(s.lifePct)})` : 'All time: add avg cost in Edit Holdings',
      q.extPrice != null ? `${extLabel(q.extSession)}: ${fmtMoney(q.extPrice)} (${fmtPct(s.extPct)}) · position ${fmtSigned(s.extGain)}` : ''
    ].filter(Boolean).join('\n');
    const ext = q.extPrice != null ? `<div class="ext">
        <span class="ext-lbl">${extLabel(q.extSession)}</span>
        <span class="ext-px" data-k="x:${esc(h.symbol)}">${fmtMoney(q.extPrice, q.currency)}</span>
        <span class="${cls(s.extChg)}">${fmtSigned(s.extChg)} (${fmtPct(s.extPct)})</span>
      </div>` : '';
    return `<div class="row" title="${esc(tip)}">
      <div class="left"><div class="sym">${esc(h.symbol)}</div><div class="sub">${esc(q.name)}</div></div>
      ${sparkSvg(q)}
      <div class="right">
        <div class="price" data-k="p:${esc(h.symbol)}">${fmtMoney(q.price, q.currency)}</div>
        <button class="badge ${b.c}">${b.text}</button>
      </div>${ext}</div>`;
  }).join('');

  document.querySelectorAll('[data-k]').forEach(el => {
    const [kind, sym] = el.dataset.k.split(':');
    const q = quotes[sym];
    flash(el, el.dataset.k, kind === 'p' ? q?.price : q?.extPrice);
  });

  tickUpdated();
}

// "Live · updated 3s ago" ticker — makes it obvious the feed is alive
function tickUpdated() {
  const el = $('updated');
  if (!lastUpdate) { el.textContent = allSymbols().length ? 'Connecting…' : ''; el.style.color = ''; return; }
  const secs = Math.round((Date.now() - lastUpdate) / 1000);
  const fast = currentSession() !== 'closed';
  const expected = fast ? (+store.refreshSeconds || 5) : CLOSED_SECS;
  const stale = secs > expected * 3 + 10;
  const ago = secs < 60 ? `${secs}s ago` : `${Math.floor(secs / 60)}m ago`;
  el.textContent = (fast && !stale ? '● Live · ' : '') + 'Updated ' + ago;
  el.style.color = stale ? 'var(--red)' : (fast ? 'var(--green)' : '');
}
setInterval(() => { if (store && !editing) tickUpdated(); }, 1000);

// US market hours by the clock (Eastern Time), used alongside what Yahoo reports
function clockSession() {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', minute: 'numeric', hour12: false }).formatToParts(new Date());
  const get = (t) => (parts.find(x => x.type === t) || {}).value;
  const wd = get('weekday');
  if (wd === 'Sat' || wd === 'Sun') return 'closed';
  const mins = (+get('hour') % 24) * 60 + +get('minute');
  if (mins >= 240 && mins < 570) return 'pre';     // 4:00 - 9:30 AM
  if (mins >= 570 && mins < 960) return 'open';    // 9:30 AM - 4:00 PM
  if (mins >= 960 && mins < 1200) return 'post';   // 4:00 - 8:00 PM
  return 'closed';
}

function currentSession() {
  const qs = Object.values(quotes);
  for (const s of ['open', 'pre', 'post']) if (qs.some(q => q.session === s)) return s;
  return clockSession();   // Yahoo sometimes mislabels the session; trust the clock then
}

function applyLayout() {
  const w = $('widget');
  const W = window.innerWidth, H = window.innerHeight;
  const compact = !editing && (W < 300 || H < 230);
  const tiny = compact && H < 190;
  w.className = ['widget',
    store.theme === 'oled' ? 'theme-oled' : '',
    store.locked ? 'locked locked-size' : '',
    compact ? 'compact' : '', compact && H < 270 ? 'short' : '', tiny ? 'tiny' : ''].filter(Boolean).join(' ');
}
window.addEventListener('resize', () => store && applyLayout());

// ---------- polling ----------
async function refresh() {
  clearTimeout(timer);
  if (fetching) return;
  fetching = true;
  const syms = allSymbols();   // fetch both accounts so switching tabs is instant
  try {
    if (syms.length) {
      const res = await api.fetchQuotes(syms);
      let okCount = 0;
      for (const r of res) {
        if (r.ok) { quotes[r.symbol] = r.data; delete errors[r.symbol]; okCount++; }
        else errors[r.symbol] = r.error;
      }
      if (okCount) lastUpdate = Date.now();
    }
  } catch (e) { console.error(e); }
  fetching = false;
  if (!editing) render();
  // fast polling in pre-market, regular and after-hours sessions
  const secs = currentSession() !== 'closed' ? (+store.refreshSeconds || 5) : CLOSED_SECS;
  timer = setTimeout(refresh, secs * 1000);
}

// ---------- account tabs ----------
async function switchAccount(acct) {
  if (!ACCT_LABEL[acct] || acct === store.activeAccount) return;
  store = await api.setStore({ activeAccount: acct });
  render();
}
document.querySelectorAll('#tabs button').forEach(b => b.onclick = () => switchAccount(b.dataset.acct));

// ---------- resizing (custom handles = pixel-precise, works on transparent windows) ----------
const sizeTip = $('sizeTip');
let tipTimer;
function showSize(w, h, persist) {
  sizeTip.textContent = `${Math.round(w)} × ${Math.round(h)}`;
  sizeTip.hidden = false;
  clearTimeout(tipTimer);
  if (!persist) tipTimer = setTimeout(() => sizeTip.hidden = true, 900);
}

function initResize() {
  for (const d of ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']) {
    const el = document.createElement('div');
    el.className = 'rz rz-' + d;
    $('widget').appendChild(el);
    el.addEventListener('pointerdown', (e) => {
      if (store.locked || e.button !== 0) return;
      e.preventDefault();
      el.setPointerCapture(e.pointerId);
      const st = { x: e.screenX, y: e.screenY, bx: window.screenX, by: window.screenY, bw: window.outerWidth, bh: window.outerHeight };
      let last = null, raf = null;
      const move = (ev) => {
        let x = st.bx, y = st.by, w = st.bw, h = st.bh;
        const dx = ev.screenX - st.x, dy = ev.screenY - st.y;
        if (d.includes('e')) w = st.bw + dx;
        if (d.includes('s')) h = st.bh + dy;
        if (d.includes('w')) w = st.bw - dx;
        if (d.includes('n')) h = st.bh - dy;
        if (ev.shiftKey) { w = Math.round(w / 10) * 10; h = Math.round(h / 10) * 10; }
        w = Math.max(MIN_W, w); h = Math.max(MIN_H, h);
        if (d.includes('w')) x = st.bx + st.bw - w;   // keep the opposite edge pinned
        if (d.includes('n')) y = st.by + st.bh - h;
        last = { x, y, width: w, height: h };
        showSize(w, h, true);
        if (!raf) raf = requestAnimationFrame(() => { raf = null; api.setBounds(last); });
      };
      const up = () => {
        el.removeEventListener('pointermove', move);
        el.removeEventListener('pointerup', up);
        el.removeEventListener('pointercancel', up);
        if (last) { api.setBounds(last); showSize(last.width, last.height); } else sizeTip.hidden = true;
      };
      el.addEventListener('pointermove', move);
      el.addEventListener('pointerup', up);
      el.addEventListener('pointercancel', up);
    });
  }
}

// Ctrl + arrows: resize 1px (Ctrl+Shift: 10px)
document.addEventListener('keydown', (e) => {
  if (editing || store.locked || !e.ctrlKey) return;
  const step = e.shiftKey ? 10 : 1;
  const map = { ArrowRight: [step, 0], ArrowLeft: [-step, 0], ArrowDown: [0, step], ArrowUp: [0, -step] };
  const m = map[e.key];
  if (!m) return;
  e.preventDefault();
  const w = Math.max(MIN_W, window.outerWidth + m[0]), h = Math.max(MIN_H, window.outerHeight + m[1]);
  api.setBounds({ width: w, height: h });
  showSize(w, h);
});

// ---------- editor ----------
function edRow(h = {}) {
  const div = document.createElement('div');
  div.className = 'ed-row';
  div.innerHTML = `
    <input class="sym-in" placeholder="AAPL" maxlength="12" value="${esc(h.symbol || '')}">
    <input class="sh-in" placeholder="10" inputmode="decimal" value="${h.shares ?? ''}">
    <input class="cost-in" placeholder="150.00 (optional)" inputmode="decimal" value="${h.cost ?? ''}">
    <button class="del" title="Remove">✕</button>`;
  div.querySelector('.del').onclick = () => div.remove();
  return div;
}

function readRows() {
  return [...$('edRows').querySelectorAll('.ed-row')].map(r => ({
    el: r,
    symbol: r.querySelector('.sym-in').value.trim().toUpperCase(),
    shares: r.querySelector('.sh-in').value.trim(),
    cost: r.querySelector('.cost-in').value.trim()
  }));
}
function stashRows() {
  drafts[edAcct] = readRows().filter(r => r.symbol || r.shares || r.cost)
    .map(({ symbol, shares, cost }) => ({ symbol, shares, cost }));
}
function showEdAccount(acct) {
  edAcct = acct;
  document.querySelectorAll('#edTabs button').forEach(b => b.classList.toggle('on', b.dataset.acct === acct));
  const rows = $('edRows'); rows.innerHTML = '';
  (drafts[acct].length ? drafts[acct] : [{}]).forEach(h => rows.appendChild(edRow(h)));
}
document.querySelectorAll('#edTabs button').forEach(b => b.onclick = () => {
  if (b.dataset.acct === edAcct) return;
  stashRows(); $('edMsg').textContent = ''; showEdAccount(b.dataset.acct);
});

async function openEditor() {
  editing = true;
  api.setEditing(true);
  preEditBounds = await api.getBounds();
  drafts = {
    individual: (store.accounts.individual || []).map(h => ({ ...h })),
    roth: (store.accounts.roth || []).map(h => ({ ...h }))
  };
  $('front').hidden = true; $('back').hidden = false;
  applyLayout();
  showEdAccount(store.activeAccount);
  $('edMsg').textContent = ''; $('edMsg').className = 'ed-msg';
  $('setRefresh').value = String(store.refreshSeconds);
  $('setTop').checked = !!store.alwaysOnTop;
  $('setLock').checked = !!store.locked;
  $('setLogin').checked = !!store.launchAtLogin;
  markTheme(store.theme);
  if (preEditBounds) api.setBounds({ width: Math.max(380, preEditBounds.width), height: Math.max(600, preEditBounds.height), keepOnScreen: true });
}

function validate(list) {
  const out = [], seen = new Set(), problems = [];
  for (const r of list) {
    if (!r.symbol && !String(r.shares ?? '').trim()) continue;
    const symbol = String(r.symbol).trim().toUpperCase();
    const shares = parseFloat(String(r.shares ?? '').replace(/[,$]/g, ''));
    const costRaw = String(r.cost ?? '').replace(/[,$]/g, '').trim();
    const cost = costRaw === '' ? null : parseFloat(costRaw);
    const bad = { sym: !/^[A-Z0-9.\-^=]{1,12}$/.test(symbol) || seen.has(symbol), sh: !(shares > 0), cost: cost != null && !(cost >= 0) };
    if (seen.has(symbol)) problems.push(`${symbol} is listed twice — combine into one row.`);
    if (bad.sym || bad.sh || bad.cost) { problems.push(''); r.bad = bad; continue; }
    seen.add(symbol);
    out.push({ symbol, shares, cost });
  }
  return { out, problems };
}

async function closeEditor() {
  // validate the visible account with field highlighting
  const visible = readRows();
  visible.forEach(r => r.el.querySelectorAll('input').forEach(i => i.classList.remove('bad')));
  const v = validate(visible);
  if (v.problems.length) {
    visible.forEach(r => {
      if (!r.bad) return;
      if (r.bad.sym) r.el.querySelector('.sym-in').classList.add('bad');
      if (r.bad.sh) r.el.querySelector('.sh-in').classList.add('bad');
      if (r.bad.cost) r.el.querySelector('.cost-in').classList.add('bad');
    });
    $('edMsg').className = 'ed-msg';
    $('edMsg').textContent = v.problems.find(Boolean) || 'Fix the highlighted fields.';
    return;
  }
  stashRows();
  const other = edAcct === 'individual' ? 'roth' : 'individual';
  const vo = validate(drafts[other]);
  if (vo.problems.length) {
    showEdAccount(other);
    $('edMsg').className = 'ed-msg';
    $('edMsg').textContent = `Check the ${ACCT_LABEL[other]} list: ` + (vo.problems.find(Boolean) || 'some fields are invalid.');
    return;
  }
  const accounts = { [edAcct]: v.out, [other]: vo.out };
  const theme = document.querySelector('#setTheme button.on')?.dataset.theme || store.theme;
  store = await api.setStore({
    accounts, theme,
    refreshSeconds: +$('setRefresh').value,
    alwaysOnTop: $('setTop').checked,
    locked: $('setLock').checked,
    launchAtLogin: $('setLogin').checked
  });
  const keep = new Set(allSymbols());
  for (const k of Object.keys(quotes)) if (!keep.has(k)) delete quotes[k];
  for (const k of Object.keys(errors)) if (!keep.has(k)) delete errors[k];

  editing = false;
  $('back').hidden = true; $('front').hidden = false;
  if (preEditBounds) api.setBounds({ width: preEditBounds.width, height: preEditBounds.height });
  setTimeout(() => api.setEditing(false), 500);
  applyLayout();
  render();
  refresh();
}

function markTheme(theme) {
  document.querySelectorAll('#setTheme button').forEach(b => b.classList.toggle('on', b.dataset.theme === (theme || 'default')));
}
document.querySelectorAll('#setTheme button').forEach(b => b.onclick = () => {
  markTheme(b.dataset.theme);
  $('widget').classList.toggle('theme-oled', b.dataset.theme === 'oled');
});

function mergeHoldings(a, b) {
  const m = new Map();
  for (const h of [...a, ...b]) {
    const sym = String(h.symbol).toUpperCase();
    const sh = +h.shares || 0;
    const cost = h.cost === '' || h.cost == null ? null : +h.cost;
    const cur = m.get(sym) || { symbol: sym, shares: 0, costTotal: 0, costKnown: true };
    cur.shares += sh;
    if (cost == null) cur.costKnown = false; else cur.costTotal += cost * sh;
    m.set(sym, cur);
  }
  return [...m.values()].map(c => ({
    symbol: c.symbol, shares: +c.shares.toFixed(6),
    cost: c.costKnown && c.shares ? +(c.costTotal / c.shares).toFixed(4) : null
  }));
}

$('importFid').onclick = async () => {
  const msg = $('edMsg');
  msg.className = 'ed-msg'; msg.textContent = '';
  const r = await api.importFidelity();
  if (r.canceled) return;
  if (r.error) { msg.textContent = r.error; return; }
  stashRows();   // keep anything typed in the visible tab

  // Decide which tab each Fidelity account goes to.
  const bucketFor = (name, single) => {
    if (/roth/i.test(name)) return 'roth';
    if (/individual|brokerage|joint/i.test(name)) return 'individual';
    return single ? edAcct : 'individual';   // unnamed single-account file -> the tab you're on
  };
  const incoming = {};
  for (const g of r.groups) {
    const b = bucketFor(g.name, r.groups.length === 1);
    incoming[b] = mergeHoldings(incoming[b] || [], g.holdings);
  }
  // Only replace the account(s) that are in the file; the other keeps its holdings.
  const parts = [];
  for (const b of Object.keys(incoming)) {
    drafts[b] = incoming[b];
    parts.push(`${incoming[b].length} ${ACCT_LABEL[b]}`);
  }
  const kept = Object.keys(ACCT_LABEL).filter(b => !incoming[b]);
  showEdAccount(incoming[edAcct] ? edAcct : Object.keys(incoming)[0]);
  msg.className = 'ed-msg ok';
  msg.textContent = `Imported ${parts.join(' and ')} positions from ${r.file}.` +
    (kept.length ? ` ${kept.map(k => ACCT_LABEL[k]).join(', ')} unchanged.` : '') + ' Press Done to save.';
};

// ---------- events ----------
$('menuBtn').onclick = () => api.openMenu();
document.addEventListener('contextmenu', (e) => { if (!editing) { e.preventDefault(); api.openMenu(); } });
$('emptyAdd').onclick = openEditor;
$('addRow').onclick = () => { const r = edRow(); $('edRows').appendChild(r); r.querySelector('input').focus(); };
$('doneBtn').onclick = closeEditor;
document.addEventListener('keydown', (e) => { if (editing && e.key === 'Enter') closeEditor(); });

async function cycleMode() {
  store = await api.setStore({ displayMode: (store.displayMode + 1) % MODES.length });
  render();
}
$('list').addEventListener('click', (e) => { if (e.target.closest('.badge')) cycleMode(); });
$('modeLbl').onclick = cycleMode;

api.on('ui:edit', () => { if (!editing) openEditor(); });
api.on('ui:refresh', refresh);
api.on('ui:account', switchAccount);
api.on('ui:preset', (b) => { api.setBounds({ ...b, keepOnScreen: true }); showSize(b.width, b.height); });
api.on('ui:toast', (text) => {
  sizeTip.textContent = text; sizeTip.hidden = false;
  clearTimeout(tipTimer); tipTimer = setTimeout(() => sizeTip.hidden = true, 3000);
});
api.on('ui:settings', (s) => { store = s; applyLayout(); render(); });

// refresh right away when the PC wakes / network returns
window.addEventListener('online', refresh);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });

(async function init() {
  store = await api.getStore();
  initResize();
  applyLayout();
  render();
  if (!allSymbols().length) openEditor();
  refresh();
})();
