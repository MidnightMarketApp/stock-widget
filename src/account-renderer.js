// Midnight Market - renderer (shared by the Windows app and the iPhone app)
const api = window.widget;
const $ = (id) => document.getElementById(id);

const ACCT_LABEL = { individual: 'Individual', roth: 'Roth IRA' };
const TAB_LABEL = { individual: 'Individual', roth: 'Roth IRA', watch: 'Watchlist' };
const MODES = ['Today %', 'Today $', 'Open P&L $', 'Open P&L %'];
const MIN_W = 180, MIN_H = 180;
const CLOSED_SECS = 15;   // overnight / weekends
const PALETTE = ['#0a84ff', '#30d158', '#ff9f0a', '#bf5af2', '#ff375f', '#64d2ff', '#ffd60a', '#ac8e68', '#5e5ce6', '#8e8e93'];

let store = null;
let quotes = {};       // SYMBOL -> quote
let errors = {};       // SYMBOL -> message
let lastPrices = {};   // key -> last price (for flash)
let lastUpdate = null;
let timer = null;
let editing = false;
let fetching = false;
let drafts = null;     // editor working copy { individual, roth, watch }
let edAcct = 'individual';
let overlay = null;    // null | 'edit' | 'detail'
let preOverlayBounds = null;
let detailSym = null, detailRange = '1d', detailChartAt = 0, detailRngHtml = '';
const chartCache = {}; // `${sym}|${range}` -> { at, data }

// ---------- store helpers ----------
const isWatchTab = () => store.activeAccount === 'watch';
const holdings = () => isWatchTab() ? [] : (store.accounts[store.activeAccount] || []);
const allHoldings = () => [...(store.accounts.individual || []), ...(store.accounts.roth || [])];
const watchlist = () => store.watchlist || [];
const allSymbols = () => [...new Set([...allHoldings().map(h => h.symbol), ...watchlist()])];
const positionsFor = (sym) => Object.keys(ACCT_LABEL).flatMap(a => (store.accounts[a] || []).filter(h => h.symbol === sym).map(h => ({ acct: a, h })));
const activeAlerts = (sym) => (store.alerts || []).filter(a => a.symbol === sym && a.active);
const etDate = (d = new Date()) => MM.etDay(d);

// ---------- formatting ----------
const fmtMoney = (v, cur = 'USD') => {
  if (v == null || !isFinite(v)) return '—';
  try { return new Intl.NumberFormat('en-US', { style: 'currency', currency: cur, minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(v); }
  catch { return '$' + v.toFixed(2); }
};
const fmtSigned = (v) => (v == null || !isFinite(v)) ? '—' : (v >= 0 ? '+' : '−') + fmtMoney(Math.abs(v));
const fmtPct = (v) => (v == null || !isFinite(v)) ? '—' : (v >= 0 ? '+' : '−') + Math.abs(v * 100).toFixed(2) + '%';
const fmtArrowPct = (v) => (v == null || !isFinite(v)) ? '' : (v > 0 ? '▲ ' : v < 0 ? '▼ ' : '') + Math.abs(v * 100).toFixed(2) + '%';
const fmtBig = (v) => (v == null || !isFinite(v)) ? '—' : v >= 1e9 ? (v / 1e9).toFixed(2) + 'B' : v >= 1e6 ? (v / 1e6).toFixed(2) + 'M' : v >= 1e3 ? (v / 1e3).toFixed(1) + 'K' : String(v);
const cls = (v) => (v == null || !isFinite(v) || Math.abs(v) < 1e-9) ? '' : (v > 0 ? 'up' : 'down');
const esc = (s) => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const extLabel = (s) => s === 'pre' ? 'Pre-Market' : s === 'overnight' ? 'Overnight' : 'After Hours';
const livePrice = MM.livePrice;

// ---------- math ----------
// Average cost per share worked out from imported buy/sell history (the same average-cost method Fidelity shows),
// used when a holding's cost box is empty. Only used when the history adds up to the shares you hold.
let histCostCache = { src: null, map: null };
function historyCost(sym, shares, account) {
  if (histCostCache.src !== store.trades) {
    const map = {};   // 'acct|SYM' -> { sh, cost }
    for (const t of [...(store.trades || [])].sort((a, b) => a.d < b.d ? -1 : a.d > b.d ? 1 : 0)) {
      const k = t.a + '|' + t.sym, p = map[k] || (map[k] = { sh: 0, cost: 0 }), q = +t.qty || 0;
      if (q > 0) { if (!/reinvest/i.test(t.act || '')) p.cost += t.amt != null ? -t.amt : q * (+t.price || 0); p.sh += q; }   // like Fidelity, reinvested dividends add shares but not cost
      else if (q < 0 && p.sh > 0) { const f = Math.min(1, -q / p.sh); p.cost -= p.cost * f; p.sh += q; }
    }
    histCostCache = { src: store.trades, map };
  }
  for (const [k, p] of Object.entries(histCostCache.map)) {
    if (!account || k !== account+'|'+sym || !(p.sh > 0)) continue;
    if (Math.abs(p.sh - shares) <= Math.max(0.001, shares * 0.005)) return p.cost / p.sh;
  }
  return null;
}
const costOf = (h) => h.cost != null && h.cost !== '' ? +h.cost : historyCost(h.symbol, +h.shares || 0, Object.keys(ACCT_LABEL).find(k=>store.accounts[k]?.includes(h)));
function positionStats(h) {
  const q = quotes[h.symbol];
  if (!q || q.price == null) return null;
  const shares = +h.shares || 0;
  const cost = costOf(h);
  const prev = q.prevClose ?? q.price;
  const hasExt = q.extPrice != null && livePrice(q)===q.extPrice;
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
    if (!s || (s.q.currency && s.q.currency!=='USD')) continue;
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
    extSession: sessions.has('overnight') ? 'overnight' : sessions.has('pre') ? 'pre' : 'post'
  };
}

// A static, local night sky. Only the price charts encode financial data.
function drawSky() {
  let seed=4217;
  const rand=()=>((seed=Math.imul(seed,1664525)+1013904223|0)>>>0)/4294967296;
  $('stars').innerHTML+=Array.from({length:101},()=>`<circle cx="${Math.floor(rand()*800)}" cy="${Math.floor(rand()*96)}" r="${(.38+rand()*.68).toFixed(1)}" opacity="${(.24+rand()*.68).toFixed(2)}"/>`).join('');
  $('treeLine').innerHTML=Array.from({length:135},(_,i)=>{
    const x=222+rand()*582, y=x>659?95-(x-659)*.12:109+6*Math.cos(x/30), size=.14+rand()*(x>695?.77:.39);
    return `<use href="#pine" transform="translate(${x.toFixed()} ${(y-20*size).toFixed()}) scale(${size.toFixed(2)})"/>`;
  }).join('');
  $('ribbons').innerHTML=Array.from({length:40},(_,j)=>{
    const i=j-19;
    return `<path d="M30 ${85-i} C172 ${35+i*3} 225 ${128+i} 341 ${64+i*.75} S444 ${119-i*2.4} 589 ${25+i} Q656 ${-11+i*1.75} 828 ${i-5}" opacity="${(.23*(1-Math.abs(i)/21)).toFixed(3)}" stroke-width="1"/>`;
  }).join('');
}
drawSky();

// ---------- sparkline ----------
function sparkSvg(q) {
  if (!showSpark()) return '<svg class="spark"></svg>';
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
  const shade='spark'+(++chartSeq);
  return `<svg class="spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
    <defs><linearGradient id="${shade}" x1="0" y1="0" x2="0" y2="1">
      <stop stop-color="${color}" stop-opacity=".24"/><stop offset="1" stop-color="${color}" stop-opacity=".01"/>
    </linearGradient></defs>
    <path d="${d} L${W} ${H} H0Z" fill="url(#${shade})"/>
    <line x1="0" y1="${by}" x2="${W}" y2="${by}" stroke="rgba(255,255,255,.25)" stroke-width="1" stroke-dasharray="2 2"/>
    <path d="${d}" fill="none" stroke="${color}" stroke-width="1.7" vector-effect="non-scaling-stroke" stroke-linejoin="round" stroke-linecap="round"/>
  </svg>`;
}

// ---------- big interactive chart (detail + history) ----------
let chartSeq = 0;
// ---------- chart zoom (mouse wheel / trackpad pinch to zoom, sideways scroll or shift+wheel to pan, double-click to reset) ----------
// Zoom is kept per chart and survives live refreshes; when you're looking at the latest part it stays pinned to the newest data.
function zoomPts(el, pts, args, fn) {
  el._zFn = fn; el._zArgs = args;
  if (args.zoomKey !== el._zKey) { el._zKey = args.zoomKey; el._z = null; }
  if (!el._zBound) {
    el._zBound = true;
    el.addEventListener('wheel', (e) => {
      if (!el._zArgs) return;
      const z = el._z || { a: 0, b: 1 }, r = el.getBoundingClientRect(), f = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
      const n = (el._zN || 2) - 1, minW = Math.min(1, 8 / Math.max(1, n));
      let { a, b } = z, w = b - a;
      if (Math.abs(e.deltaX) > Math.abs(e.deltaY) || e.shiftKey) {          // pan
        if (w >= 1) return;
        const d = ((e.shiftKey ? e.deltaY : e.deltaX) / r.width) * w;
        a += d; b += d; if (a < 0) { b -= a; a = 0; } if (b > 1) { a -= b - 1; b = 1; }
      } else {                                                               // zoom around the cursor
        if (!el._z && e.deltaY > 0 && !e.ctrlKey) return;                    // not zoomed: scrolling down still scrolls the page
        const nw = Math.min(1, Math.max(minW, w * Math.exp(e.deltaY * (e.ctrlKey ? 0.01 : 0.0025))));
        const at = a + f * w; a = at - f * nw; b = a + nw;
        if (a < 0) { b -= a; a = 0; } if (b > 1) { a -= b - 1; b = 1; }
        if (b > 0.995) { a = Math.max(0, 1 - nw); b = 1; }
      }
      e.preventDefault();
      el._z = b - a >= 0.999 ? null : { a, b };
      el._zFn(el, el._zArgs);
    }, { passive: false });
    el.addEventListener('dblclick', () => { if (el._z) { el._z = null; el._zFn(el, el._zArgs); } });
  }
  el._zN = pts.length;
  const z = el._z; if (!z || pts.length < 10) return null;
  const n = pts.length - 1, i0 = Math.max(0, Math.floor(z.a * n)), i1 = Math.min(n, Math.ceil(z.b * n));
  return { pts: pts.slice(i0, i1 + 1), frac: z.b - z.a };
}
// zoom buttons (shown on the phone, where there's no scroll wheel): + zooms in on the latest part, ‹ › slide back and forth
function zoomStep(el, factor) {
  if (!el._zArgs) return;
  const z = el._z || { a: 0, b: 1 }, n = (el._zN || 2) - 1, minW = Math.min(1, 8 / Math.max(1, n));
  const nw = Math.min(1, Math.max(minW, (z.b - z.a) * factor));
  let b = z.b, a = b - nw; if (a < 0) { a = 0; b = nw; }
  el._z = nw >= 0.999 ? null : { a, b };
  el._zFn(el, el._zArgs);
}
function zoomPan(el, dir) {
  const z = el._z; if (!z || !el._zArgs) return;
  const w = z.b - z.a; let a = z.a + dir * w * 0.5;
  a = Math.min(1 - w, Math.max(0, a));
  el._z = { a, b: a + w };
  el._zFn(el, el._zArgs);
}
function zoomButtons(el) {
  if ((el._zN || 0) < 10) return;
  const z = el._z, n = (el._zN || 2) - 1, minW = Math.min(1, 8 / Math.max(1, n));
  const box = document.createElement('div');
  box.className = 'zoom-btns mobile-only';
  const btn = (label, title, on, fn, cls = '') => {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = label; b.title = title; b.disabled = !on; if (cls) b.className = cls;
    b.onclick = (e) => { e.stopPropagation(); fn(); };
    b.onpointerdown = (e) => e.stopPropagation();
    box.appendChild(b);
  };
  if (z) btn('‹', 'Earlier', z.a > 0.001, () => zoomPan(el, -1), 'zb-pan');
  if (z) btn('›', 'Later', z.b < 0.999, () => zoomPan(el, 1), 'zb-pan');
  btn('−', 'Zoom out', !!z, () => zoomStep(el, 2));
  btn('+', 'Zoom in', !z || (z.b - z.a) > minW + 1e-6, () => zoomStep(el, 0.5));
  el.appendChild(box);
}
function zoomPill(el) {
  zoomButtons(el);
  if (!el._z) return;
  const b = document.createElement('button');
  b.className = 'zoom-pill'; b.title = 'Back to the full chart (or double-click the chart)';
  b.textContent = `${(1 / (el._z.b - el._z.a)).toFixed(1)}× · Reset`;
  b.onclick = (e) => { e.stopPropagation(); el._z = null; el._zFn(el, el._zArgs); };
  b.onpointerdown = (e) => e.stopPropagation();
  el.appendChild(b);
}

function drawChart(el, args) {
  let { pts, color, base, refs = [], height = 170, fmtT, fmtV = fmtMoney } = args;
  el.innerHTML = '';
  if (!pts || pts.length < 2) { el.innerHTML = '<div class="chart-empty">No chart data</div>'; return; }
  const zm = zoomPts(el, pts, args, drawChart); if (zm) { pts = zm.pts; base = null; }
  const W = Math.max(200, el.clientWidth || 340), H = height, padT = 8, padB = 8;
  const vals = pts.map(p => p.v);
  let min = Math.min(...vals), max = Math.max(...vals);
  if (base != null) { min = Math.min(min, base); max = Math.max(max, base); }
  const span0 = (max - min) || Math.abs(max) * 0.01 || 1;
  const shownRefs = refs.filter(r => r.v != null && r.v >= min - span0 * 0.25 && r.v <= max + span0 * 0.25);
  for (const r of shownRefs) { min = Math.min(min, r.v); max = Math.max(max, r.v); }
  const span = (max - min) || 1;
  const t0 = pts[0].t, t1 = pts[pts.length - 1].t, tspan = (t1 - t0) || 1;
  const X = (t) => ((t - t0) / tspan) * W;
  const Y = (v) => padT + (1 - (v - min) / span) * (H - padT - padB);
  const d = pts.map((p, i) => (i ? 'L' : 'M') + X(p.t).toFixed(1) + ' ' + Y(p.v).toFixed(1)).join(' ');
  const gid = 'g' + (++chartSeq);
  const refSvg = [
    base != null ? `<line x1="0" x2="${W}" y1="${Y(base)}" y2="${Y(base)}" stroke="rgba(255,255,255,.28)" stroke-dasharray="3 3"/>` : '',
    ...(() => { const used = [];   // two lines close together: put the second label on the left so they don't overlap
      return shownRefs.map(r => { const y = Y(r.v), left = used.some(u => Math.abs(u - y) < 14); if (!left) used.push(y);
        return `<line x1="0" x2="${W}" y1="${y}" y2="${y}" stroke="${r.color}" stroke-dasharray="5 4" stroke-width="1.2"/>
      <text x="${left ? 4 : W - 4}" y="${y - 4}" text-anchor="${left ? 'start' : 'end'}" class="ref-lbl" fill="${r.color}">${esc(r.label)}</text>`; }); })()
  ].join('');
  el.innerHTML = `<svg class="chart-svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">
      <defs><linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="${color}" stop-opacity=".28"/><stop offset="1" stop-color="${color}" stop-opacity="0"/></linearGradient></defs>
      <path d="${d} L${W} ${H} L0 ${H} Z" fill="url(#${gid})"/>
      ${refSvg}
      <path d="${d}" fill="none" stroke="${color}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>
      <rect class="xs" x="0" y="0" width="0" height="${H}" fill="rgba(255,255,255,.07)" visibility="hidden"/>
      <line class="xa" x1="0" x2="0" y1="0" y2="${H}" stroke="rgba(255,255,255,.45)" visibility="hidden"/>
      <circle class="xad" r="4" fill="#fff" stroke="#000" stroke-width="1.5" visibility="hidden"/>
      <line class="xh" x1="0" x2="0" y1="0" y2="${H}" stroke="rgba(255,255,255,.45)" visibility="hidden"/>
      ${bracketMarkup('x-br')}
      <circle class="xd" r="4" fill="${color}" stroke="#000" stroke-width="1.5" visibility="hidden"/>
    </svg><div class="xtip" hidden></div>`;
  const svg = el.querySelector('svg'), xh = svg.querySelector('.xh'), xd = svg.querySelector('.xd'), tip = el.querySelector('.xtip'),
    xsel = svg.querySelector('.xs'), xa = svg.querySelector('.xa'), xad = svg.querySelector('.xad'), xbr = svg.querySelector('.x-br');
  const nearest = (clientX) => {
    const r = svg.getBoundingClientRect();
    const t = t0 + ((clientX - r.left) / r.width) * tspan;
    let lo = 0, hi = pts.length - 1;
    while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (pts[mid].t < t) lo = mid; else hi = mid; }
    return Math.abs(pts[lo].t - t) < Math.abs(pts[hi].t - t) ? pts[lo] : pts[hi];
  };
  // click and drag to compare two points
  let anchor = null, downX = 0, dragging = false;
  const show = (clientX) => {
    const r = svg.getBoundingClientRect(), p = nearest(clientX);
    const px = X(p.t), py = Y(p.v);
    xh.setAttribute('x1', px); xh.setAttribute('x2', px); xh.setAttribute('visibility', 'visible');
    xd.setAttribute('cx', px); xd.setAttribute('cy', py); xd.setAttribute('visibility', 'visible');
    tip.hidden = false;
    let mid = px;
    if (dragging && anchor) {
      const ax = X(anchor.t), [a, b] = anchor.t <= p.t ? [anchor, p] : [p, anchor], c = b.v - a.v, pc = a.v ? c / a.v : 0;
      xsel.setAttribute('x', Math.min(ax, px)); xsel.setAttribute('width', Math.abs(px - ax)); xsel.setAttribute('visibility', 'visible');
      xa.setAttribute('x1', ax); xa.setAttribute('x2', ax); xa.setAttribute('visibility', 'visible');
      xad.setAttribute('cx', ax); xad.setAttribute('cy', Y(anchor.v)); xad.setAttribute('visibility', 'visible');
      tip.innerHTML = `<b class="${c >= 0 ? 'up' : 'down'}">${fmtV === fmtMoney ? fmtSigned(c) : (c >= 0 ? '+' : '') + fmtV(c)} (${fmtPct(pc)})</b>`;
      placeBracket(xbr, Math.min(ax, px), Math.max(ax, px), H - 9, gapText(p.t - anchor.t), W);
      mid = (ax + px) / 2;
    } else {
      [xsel, xa, xad, xbr].forEach(e => e.setAttribute('visibility', 'hidden'));
      tip.innerHTML = `<b>${fmtV(p.v)}</b><span>${fmtT(p.t)}</span>`;
    }
    const tw = tip.offsetWidth;
    tip.style.left = Math.min(Math.max(0, (mid / W) * r.width - tw / 2), r.width - tw) + 'px';
  };
  const hide = () => { anchor = null; dragging = false; [xh, xd, xsel, xa, xad, xbr].forEach(e => e.setAttribute('visibility', 'hidden')); tip.hidden = true; };
  svg.addEventListener('pointermove', (e) => { if (anchor && Math.abs(e.clientX - downX) > 4) dragging = true; show(e.clientX); });
  svg.addEventListener('pointerdown', (e) => { try { svg.setPointerCapture(e.pointerId); } catch {} anchor = nearest(e.clientX); downX = e.clientX; dragging = false; show(e.clientX); });
  svg.addEventListener('pointerleave', hide);
  svg.addEventListener('pointerup', (e) => { anchor = null; dragging = false; if (e.pointerType !== 'mouse') setTimeout(hide, 1500); else show(e.clientX); });
  Insights.addMarkers(el,pts,i=>X(pts[i].t),W,args.events,args.weekly);
  zoomPill(el);
}

// ---------- Robinhood-style line chart (used by the portfolio chart) ----------
let RH_UP = '#33edb1', RH_DOWN = '#ff7468';
// ms for today's hh:mm in New York time
function etToday(h, m) {
  return MM.marketTime(etDate(), h, m);
}
// ---------- A–B bracket for click-and-drag (shows the two points and how far apart they are) ----------
function gapText(ms) {
  const m = Math.round(Math.abs(ms) / 60e3);
  if (m < 60) return m + 'm';
  if (m < 1440) return Math.floor(m / 60) + 'h' + (m % 60 ? ' ' + (m % 60) + 'm' : '');
  const d = Math.round(m / 1440);
  if (d < 60) return d + (d === 1 ? ' day' : ' days');
  if (d < 730) return Math.round(d / 30.4) + ' months';
  return (d / 365).toFixed(1).replace(/\.0$/, '') + ' years';
}
const bracketMarkup = (cls) => `<g class="${cls}" visibility="hidden">
  <line class="b-l" stroke="rgba(255,255,255,.6)" stroke-width="1.2"/>
  <line class="b-a" stroke="rgba(255,255,255,.6)" stroke-width="1.2"/><line class="b-b" stroke="rgba(255,255,255,.6)" stroke-width="1.2"/>
  <rect class="b-bg" rx="6" fill="#2c2c2e"/><text class="b-t" text-anchor="middle"></text></g>`;
// ax = the earlier point (left), bx = the later point (right)
function placeBracket(g, ax, bx, y, label, W) {
  const q = (c) => g.querySelector(c), set = (el, o) => { for (const k in o) el.setAttribute(k, o[k]); };
  const lo = Math.min(ax, bx), hi = Math.max(ax, bx);
  set(q('.b-l'), { x1: lo, x2: hi, y1: y, y2: y });
  set(q('.b-a'), { x1: ax, x2: ax, y1: y - 4, y2: y + 4 }); set(q('.b-b'), { x1: bx, x2: bx, y1: y - 4, y2: y + 4 });
  const tw = label.length * 5.6 + 12, room = hi - lo - 6;
  const cx = room >= tw ? (lo + hi) / 2 : Math.min(Math.max((lo + hi) / 2, tw / 2 + 2), W - tw / 2 - 2);
  const ty = room >= tw ? y : y + 14;   // too narrow: put the gap just under the bracket
  set(q('.b-t'), { x: cx, y: ty + 3.3 }); q('.b-t').textContent = label;
  set(q('.b-bg'), { x: cx - tw / 2, y: ty - 7, width: tw, height: 14 });
  g.setAttribute('visibility', 'visible');
}

function rhChart(el, args) {
  let { pts, base, color, height = 80, tEnd, regular, even, minSpan = 0, fmtT, onScrub, onRange, bench } = args;
  if (!args.noZoom) { const zm = zoomPts(el, pts, args, rhChart); if (zm) { pts = zm.pts; base = null; tEnd = null; minSpan *= Math.sqrt(zm.frac); } }
  const W = Math.max(200, el.clientWidth || 340), H = height, padT = 14, padB = 6, n = pts.length;
  const vals = pts.map(p => p.v);
  const bv = bench ? pts.map(p => bench.get(p.t)) : null;   // S&P 500 comparison, in the same units as the line
  const bvals = bv ? bv.filter(v => v != null) : [];
  let min = Math.min(...vals, ...bvals, base ?? Infinity), max = Math.max(...vals, ...bvals, base ?? -Infinity);
  // not too zoomed in: leave room around the line, and never squeeze tiny moves into the full height
  const want = Math.max((max - min) * 1.35, minSpan, Math.abs(max) * 0.0005);
  const mid = (max + min) / 2; min = mid - want / 2; max = mid + want / 2;
  const span = max - min || 1;
  const t0 = pts[0].t, t1 = Math.max(tEnd || 0, pts[n - 1].t), tspan = (t1 - t0) || 1;
  // Label actual positions, including after zoom and on evenly spaced market days.
  let axis='';
  if (args.axis && t1-t0>60e3) {
    const intraday=tspan<864e5, count=Math.min(n,W<350?3:W<670?4:6);
    const tf=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',...(intraday?
      {hour:'numeric',minute:'2-digit'}:tspan>420*864e5?{month:'short',year:'2-digit'}:{month:'short',day:'numeric'})});
    const labels=Array.from({length:count},(_,i)=>{
      const j=i/(count-1);
      return tf.format(even ? pts[Math.round((n-1)*j)].t : t0+j*tspan);
    });
    if (new Set(labels).size===labels.length)
      axis=`<div class="chart-times" aria-hidden="true" title="New York time">${labels.map((v,i)=>`<span style="left:${100*i/(count-1)}%">${v}${intraday && i===count-1?' ET':''}</span>`).join('')}</div>`;
  }
  const xs = pts.map((p, i) => even ? (i / Math.max(1, n - 1)) * (W - 6) + 1 : ((p.t - t0) / tspan) * (W - 6) + 1);
  const Y = (v) => padT + (1 - (v - min) / span) * (H - padT - padB);
  const isExt = (t) => regular && (t < regular[0] || t > regular[1]);
  const runs = []; let cur = null;
  pts.forEach((p, i) => {
    const ext = isExt(p.t), seg = `${xs[i].toFixed(1)} ${Y(p.v).toFixed(1)}`;
    if (!cur || cur.ext !== ext) { if (cur) cur.d += ` L${seg}`; cur = { ext, d: `M${seg}` }; runs.push(cur); }
    else cur.d += ` L${seg}`;
  });
  let started = false;
  const benchPath = bv && bv.map((v,i) => {
    if (v == null) { started = false; return ''; }
    const cmd = started ? 'L' : 'M';
    started = true;
    return `${cmd}${xs[i].toFixed(1)} ${Y(v).toFixed(1)}`;
  }).join(' ');
  const lx = xs[n - 1], ly = Y(pts[n - 1].v), cid = 'rc' + (++chartSeq);
  el.innerHTML = `<svg class="rh-svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">
    <defs><clipPath id="${cid}"><rect class="rh-clip" x="0" y="0" width="${W}" height="${H}"/></clipPath>
      <linearGradient id="shade${cid}" x1="0" y1="0" x2="0" y2="1"><stop stop-color="${color}" stop-opacity=".31"/><stop offset=".68" stop-color="${color}" stop-opacity=".075"/><stop offset="1" stop-color="${color}" stop-opacity="0"/></linearGradient>
    </defs>
    ${[.25,.5,.75].map(y=>`<path d="M0 ${(H*y).toFixed(1)} H${W}" stroke="var(--line)" stroke-dasharray="2 5"/>`).join('')}
    <path d="${runs.map((r,i)=>i?'L'+r.d.slice(1):r.d).join(' ')} L${lx} ${H} L${xs[0]} ${H} Z" fill="url(#shade${cid})"/>
    ${base != null ? `<line x1="0" x2="${W}" y1="${Y(base).toFixed(1)}" y2="${Y(base).toFixed(1)}" stroke="rgba(255,255,255,.32)" stroke-width="1.2" stroke-dasharray="1 4" stroke-linecap="round"/>` : ''}
    ${bv ? `<path d="${benchPath}" fill="none" stroke="var(--violet)" stroke-opacity=".87" stroke-width="1.45" stroke-dasharray="4 4" stroke-linejoin="round"/>` : ''}
    <g class="rh-dim" opacity="0">${runs.map(r => `<path d="${r.d}" fill="none" stroke="rgba(255,255,255,.22)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`).join('')}</g>
    <g clip-path="url(#${cid})">${runs.map(r => `<path d="${r.d}" fill="none" stroke="${color}" stroke-opacity="${r.ext ? .8 : 1}" stroke-width="2.15" stroke-linejoin="round" stroke-linecap="round"/>`).join('')}</g>
    <g class="rh-live"><circle cx="${lx}" cy="${ly}" r="7" fill="${color}" opacity=".20"/><circle cx="${lx}" cy="${ly}" r="4" fill="${color}" class="rh-pulse"/><circle cx="${lx}" cy="${ly}" r="3.5" fill="${color}"/></g>
    <rect class="rh-sel" x="0" y="${padT - 2}" width="0" height="${H - padT + 2}" fill="rgba(255,255,255,.07)" visibility="hidden"/>
    <line class="rh-a" x1="0" x2="0" y1="${padT - 2}" y2="${H}" stroke="rgba(255,255,255,.55)" stroke-width="1" visibility="hidden"/>
    <circle class="rh-ad" r="4" fill="#fff" stroke="#000" stroke-width="2" visibility="hidden"/>
    <line class="rh-x" x1="0" x2="0" y1="${padT - 2}" y2="${H}" stroke="rgba(255,255,255,.55)" stroke-width="1" visibility="hidden"/>
    <circle class="rh-d" r="4.5" fill="${color}" stroke="#000" stroke-width="2" visibility="hidden"/>
    <text class="rh-t" x="0" y="9" text-anchor="middle" visibility="hidden"></text>
    ${bracketMarkup('rh-br')}
  </svg>${axis}`;
  const svg = el.querySelector('svg'), xl = svg.querySelector('.rh-x'), dot = svg.querySelector('.rh-d'), tt = svg.querySelector('.rh-t'),
    clip = svg.querySelector('.rh-clip'), dim = svg.querySelector('.rh-dim'), live = svg.querySelector('.rh-live'),
    sel = svg.querySelector('.rh-sel'), al = svg.querySelector('.rh-a'), ad = svg.querySelector('.rh-ad'), br = svg.querySelector('.rh-br');
  const nearest = (clientX) => {
    const r = svg.getBoundingClientRect(), x = ((clientX - r.left) / r.width) * W;
    let lo = 0, hi = n - 1;
    if (x >= xs[hi]) lo = hi; else while (hi - lo > 1) { const m = (lo + hi) >> 1; if (xs[m] < x) lo = m; else hi = m; }
    return Math.abs(xs[lo] - x) <= Math.abs(xs[hi] - x) ? lo : hi;
  };
  // click and drag: compare two points (the % change from where you pressed to where the pointer is)
  let anchor = null, downX = 0, dragging = false;
  const show = (clientX) => {
    const i = nearest(clientX), p = pts[i], px = xs[i];
    xl.setAttribute('x1', px); xl.setAttribute('x2', px); xl.setAttribute('visibility', 'visible');
    dot.setAttribute('cx', px); dot.setAttribute('cy', Y(p.v)); dot.setAttribute('visibility', 'visible');
    live.setAttribute('visibility', 'hidden');
    if (dragging && anchor != null) {
      const a = pts[anchor], axp = xs[anchor], lo = Math.min(axp, px);
      sel.setAttribute('x', lo); sel.setAttribute('width', Math.abs(px - axp)); sel.setAttribute('visibility', 'visible');
      al.setAttribute('x1', axp); al.setAttribute('x2', axp); al.setAttribute('visibility', 'visible');
      ad.setAttribute('cx', axp); ad.setAttribute('cy', Y(a.v)); ad.setAttribute('visibility', 'visible');
      const [from, to] = anchor <= i ? [a, p] : [p, a];
      tt.setAttribute('visibility', 'hidden');
      placeBracket(br, Math.min(axp, px), Math.max(axp, px), 7, gapText(p.t - a.t), W);
      clip.setAttribute('width', W); dim.setAttribute('opacity', '0');
      onRange ? onRange(from, to) : onScrub && onScrub(p);
      return;
    }
    [sel, al, ad, br].forEach(e => e.setAttribute('visibility', 'hidden'));
    tt.textContent = fmtT(p.t); tt.setAttribute('x', Math.min(Math.max(px, 30), W - 30)); tt.setAttribute('visibility', 'visible');
    clip.setAttribute('width', px); dim.setAttribute('opacity', '1');
    onScrub && onScrub(p);
  };
  const hide = () => {
    anchor = null; dragging = false;
    [xl, dot, tt, sel, al, ad, br].forEach(e => e.setAttribute('visibility', 'hidden'));
    clip.setAttribute('width', W); dim.setAttribute('opacity', '0'); live.setAttribute('visibility', 'visible');
    onScrub && onScrub(null);
  };
  svg.addEventListener('pointermove', (e) => { if (anchor != null && Math.abs(e.clientX - downX) > 4) dragging = true; show(e.clientX); });
  svg.addEventListener('pointerdown', (e) => { try { svg.setPointerCapture(e.pointerId); } catch {} anchor = nearest(e.clientX); downX = e.clientX; dragging = false; show(e.clientX); });
  svg.addEventListener('pointerleave', hide);
  svg.addEventListener('pointerup', (e) => { anchor = null; dragging = false; if (e.pointerType !== 'mouse') hide(); else show(e.clientX); });
  svg.addEventListener('pointercancel', hide);
  if (!args.noZoom) {
    Insights.addMarkers(el,pts,i=>xs[i],W,args.events);
    zoomPill(el);
  }
}

// ---------- chart scope is independent of the header and holdings tabs ----------
const CHART_SCOPES=['total','individual','roth'];
const chartScope=()=>CHART_SCOPES.includes(store.chartScope) ? store.chartScope : 'total';
const chartHoldings=scope=>scope==='total' ? mergeHoldings(store.accounts.individual || [],store.accounts.roth || []) : mergeHoldings(store.accounts[scope] || [],[]);
const scopeLabel=scope=>ACCT_LABEL[scope] || 'Combined';
const showPChart = () => store.showPChart !== false;
const PC_RANGES = ['1h', '1d', '1w', '1m', '3m', 'ytd', '1y', '5y'];
const pcRange = () => PC_RANGES.includes(store.pcRange) ? store.pcRange : '1d';
let pcHover = false, pcSequence = 0, pcSeqKey = '', pcPending = '';
const PC_LBL = { '1h': 'past hour', '1d': 'today', '1w': 'past week', '1m': 'past month', '3m': 'past 3 months', ytd: 'this year', '1y': 'past year', '5y': 'past 5 years' };
// longer ranges: [chart range, bucket size, cache time]
const PC_LONG = { '1w': ['week', 5 * 60e3, 5 * 60e3], '1m': ['pm1', 3600e3, 15 * 60e3], '3m': ['pm3', 3600e3, 15 * 60e3], '1y': ['py1', 864e5, 60 * 60e3], ytd: ['py1', 864e5, 60 * 60e3], '5y': ['py5', 864e5, 60 * 60e3] };
// The 1D reference uses the selected positions only.
function prevCloseTotal(scope) {
  let v = 0;
  for (const h of chartHoldings(scope)) {
    const q = quotes[h.symbol]; if (!q || (q.prevClose ?? q.price) == null) return null;
    v += h.shares * (q.prevClose ?? q.price);
  }
  return v || null;
}
// Rolling samples belong to one local profile, chart scope and exact set of shares.
const recordings = new Map();
const canonicalSampleKey = key => typeof key==='string' ? key.split(',').sort((a,b)=>{
  const x=a.split(':')[0],y=b.split(':')[0];
  return x<y?-1:x>y?1:0;
}).join(',') : '';
const pcHoldKey = (scope='total') => canonicalSampleKey(chartHoldings(scope).map(h=>h.symbol+':'+h.shares).join(','));
// The label still rolls over at 8 PM New York time. Timestamps determine retention.
const tradeDay = (t=Date.now()) => MM.etDay(t+4*3600e3);
const scopedCache=k=>/^[a-f0-9]{12}$/.test(store?.localCacheScope||'')?store.localCacheScope+'-'+k:k;
const kvGet = async (k) => { k=scopedCache(k);if (api.kvGet) return api.kvGet(k); try { return JSON.parse(localStorage.getItem('mm-' + k) || 'null'); } catch { return null; } };
const kvSet = async (k, v) => { k=scopedCache(k);if (api.kvSet) return api.kvSet(k,v); try { localStorage.setItem('mm-' + k, JSON.stringify(v)); } catch {} };
function portfolioObservation(scope,now) {
  const day=tradeDay(now),overnight=now<MM.marketTime(day,4);
  const nightStart=overnight?MM.marketTime(day,20)-864e5:0;
  let v=0,t=0;
  for(const h of chartHoldings(scope)){
    if(!(h.shares>0))continue;
    const q=quotes[h.symbol];
    if(!q||q.price==null||(q.currency&&q.currency!=='USD'))return null;
    const price=livePrice(q),extended=price===q.extPrice&&q.session!=='open'&&q.extTime;
    const time=extended?q.extTime:q.time;
    if(!Number.isFinite(price)||price<=0)return null;
    v+=h.shares*price;
    // Quiet holdings keep their last known value. One held symbol must have
    // a real current print. Polling a stale close never advances the graph.
    if(!errors[h.symbol]&&Number.isFinite(time)&&time<=now&&time>now-3600e3&&
       (!overnight||(extended&&q.extSession==='overnight'&&time>=nightStart)))t=Math.max(t,time);
  }
  return Number.isFinite(v)&&v>0?{v,t}:null;
}
function thinSamples(list,now){
  const bins=new Map();
  for(const p of list){
    if(!Number.isFinite(p?.t)||p.t<now-864e5||p.t>now||!Number.isFinite(p.v)||p.v<=0)continue;
    const id=now-p.t<3600e3?'s'+Math.floor(p.t/2000):'m'+Math.floor(p.t/60000);
    const prev=bins.get(id);
    if(!prev||p.t>prev.t||(p.t===prev.t&&p.v>prev.v))bins.set(id,{t:p.t,v:p.v});
  }
  return [...bins.values()].sort((a,b)=>a.t-b.t);
}
function currentSamples(track){
  return !!track&&!!store&&recordings.get(track.scope)===track&&track.location===scopedCache(track.file)
    &&track.key===pcHoldKey(track.scope);
}
async function mergeSamples(track){
  if(!currentSamples(track))return;
  const saved=await kvGet(track.file).catch(()=>null);
  if(!currentSamples(track))return;
  // Read the latest local array after IPC resolves. Polls may have added points.
  const older=Array.isArray(saved?.s)&&canonicalSampleKey(saved.key)===track.key?saved.s:[];
  track.points=thinSamples(track.points.concat(older),Date.now());
}
function sampleTrack(scope,refresh=false){
  const key=pcHoldKey(scope);
  if(!key){recordings.delete(scope);return null}
  const file=scope==='total'?'pc-samples':'pc-samples-'+scope,location=scopedCache(file);
  let track=recordings.get(scope);
  if(!track||track.key!==key||track.location!==location){
    track={scope,key,file,location,points:[],savedAt:0};
    recordings.set(scope,track);
    refresh=true;
  }
  if(refresh)track.loaded=mergeSamples(track);
  return track;
}
function recordSample(){
  const now=Date.now(),saveEvery=api.checkUpdates&&api.kvSet?10000:30000;
  for(const scope of CHART_SCOPES){
    const track=sampleTrack(scope);
    if(!track)continue;
    const observation=portfolioObservation(scope,now);
    if(!observation?.t)continue;
    const {t,v}=observation;
    const last=track.points.at(-1);
    if(last&&Math.floor(last.t/2000)===Math.floor(t/2000)){
      if(t>last.t||(t===last.t&&v>last.v))track.points[track.points.length-1]={t,v};
    }else if(!last||t>last.t)track.points.push({t,v});
    if(now-track.savedAt<saveEvery)continue;
    const first=!track.savedAt;
    track.savedAt=now;
    track.loaded.then(async()=>{
      // Older clients may add combined samples independently.
      if(!first&&scope==='total')await mergeSamples(track);
      if(!currentSamples(track))return;
      track.points=thinSamples(track.points,Date.now());
      const ok=await kvSet(track.file,{key:track.key,day:tradeDay(),s:track.points});
      if(ok===false)track.savedAt=0;
    }).catch(()=>{track.savedAt=0});
  }
}
let sampleRead=0;
api.on('ui:chart-history',async prefs=>{
  if(!store)return;
  const request=++sampleRead,owner=scopedCache('pc-samples');
  if(PC_RANGES.includes(prefs?.pcRange))store.pcRange=prefs.pcRange;
  if(CHART_SCOPES.includes(prefs?.chartScope))store.chartScope=prefs.chartScope;
  // Reload from the main process without generating a second sample or echoing settings.
  await Promise.all(CHART_SCOPES.map(scope=>sampleTrack(scope,true)?.loaded));
  if(request!==sampleRead||!store||owner!==scopedCache('pc-samples'))return;
  pcSequence++;
  pcPending='';
  await renderPChart(true);
});
// ---------- imported buy/sell history (Fidelity activity CSV) ----------
// Shares held at time t = today's shares, minus what was bought after t, plus what was sold after t.
const tradesFor = (scope) => (store.trades || []).filter(t => scope === 'total' || t.a === scope);
function sharesOverTime(scope, current) {
  const by = new Map();
  for (const t of tradesFor(scope)) {
    if (!by.has(t.sym)) by.set(t.sym, []);
    by.get(t.sym).push({ t: MM.marketTime(t.d, 9, 30), q: +t.qty || 0 });
  }
  return {
    syms: (since = 0) => [...new Set([...Object.keys(current).filter(s => current[s] > 0), ...[...by].filter(([, l]) => l.some(x => x.t > since)).map(([s]) => s)])],
    at: (sym, t) => { let n = current[sym] || 0; for (const x of by.get(sym) || []) if (x.t > t) n -= x.q; return n > 1e-9 ? n : 0; }
  };
}
// Returns the way Fidelity's Performance page counts them: a daily time-weighted rate of return.
// Checked against a real Fidelity account (1M and 3M within about half a point; the rest comes from rounding share counts).
// Money you add by buying isn't a gain, and the % shows how your investments did no matter when you added money.
// For each point: mkt = dollars gained since the start, ret = % return since the start,
// line = the start value grown by that return (so buys don't make the line jump).
function flowAdjust(scope, pts) {
  // reinvested dividends aren't new money (they're part of your return); Fidelity's Amount includes fees
  const tr = tradesFor(scope).filter(x => !/reinvest/i.test(x.act || '') && (x.amt != null || x.price != null))
    .map(x => ({ t: MM.marketTime(x.d, 9, 30), amt: x.amt != null ? -x.amt : x.qty * x.price })).sort((a, b) => a.t - b.t);
  const n = pts.length, mkt = new Array(n), ret = new Array(n), line = new Array(n), g = new Array(n);
  let k = 0; while (k < tr.length && tr[k].t <= pts[0].t) k++;
  let flows = 0, G = 1, base = null, hasFlow = false;
  for (let i = 0; i < n; i++) {
    let f = 0;
    if (i) while (k < tr.length && tr[k].t <= pts[i].t) { f += tr[k].amt; k++; }
    if (f) hasFlow = true;
    flows += f;
    // new money arrives at the start of the period, so it shares that period's move
    if (i && pts[i - 1].v + f > 0) G *= pts[i].v / (pts[i - 1].v + f);
    if (base == null && pts[i].v > 0) base = pts[i].v / G;
    g[i] = G; mkt[i] = pts[i].v - pts[0].v - flows; ret[i] = G - 1; line[i] = { t: pts[i].t, v: (base || pts[i].v) * G };
  }
  // return between any two points (for click and drag)
  const between = (a, b) => [mkt[b] - mkt[a], g[a] ? g[b] / g[a] - 1 : 0];
  return { mkt, ret, line, hasFlow, between };
}

const SPAN_MS = { '1h': 3600e3, '1d': 864e5, '1w': 7 * 864e5, '1m': 31 * 864e5, '3m': 92 * 864e5, '1y': 366 * 864e5, '5y': 1830 * 864e5,
  get ytd() { return Date.now() - ytdStart() + 864e5; } };
// midnight Jan 1 (New York time) of this year
function ytdStart() { return Date.parse(new Date().toLocaleString('en-US', { timeZone: 'America/New_York', year: 'numeric' }) + '-01-01T00:00:00-05:00'); }

// Daily bars are market closes. Midnight UTC would move a buy to the wrong bar.
function chartTime(t,step) {
  return step >= 864e5 ? MM.marketTime(MM.etDay(t)) : Math.floor(t / step) * step;
}
// Mutual funds can have a perfectly good quote but no minute bars. Use each
// closing NAV from its market close forward. Never copy a later NAV backwards.
async function holdingSeries(sym,range,long) {
  const short=!long || long[1]<864e5;
  let q=quotes[sym], data=null;
  if (!short || q?.instrumentType!=='MUTUALFUND') {
    data=await getChart(sym,long?long[0]:'live',long?long[2]:50e3).catch(()=>null);
  }
  q=quotes[sym];
  if (!short || !(q?.instrumentType==='MUTUALFUND' || data?.instrumentType==='MUTUALFUND' ||
      (!data && /^[A-Z]{4}X$/.test(sym)))) return data;
  const daily=await getChart(sym,range==='3m'?'6mo':'3mo',15*60e3).catch(()=>null);
  if (!daily?.points?.length) return null;
  const now=Date.now(), cutoff=now-SPAN_MS[range];
  const prices=(daily?.points || []).map(p=>({t:MM.marketTime(MM.etDay(p.t)),v:p.v})).filter(p=>p.t<=now);
  const start=prices.findLastIndex(p=>p.t<cutoff);
  const points=prices.slice(Math.max(0,start));
  if (q?.price>0 && q.time<=now && (!points.length || q.time>points.at(-1).t)) points.push({t:q.time,v:q.price});
  return {daily:true,currency:daily?.currency || q?.currency,points};
}

function savedPortfolio(range,scope) {
  const track=recordings.get(scope);
  if (chartHoldings(scope).some(h=>quotes[h.symbol]?.currency && quotes[h.symbol].currency!=='USD')) return [];
  if (PC_LONG[range] || !currentSamples(track)) return [];
  const now=Date.now(), start=range==='1h'?now-3600e3:now-864e5;
  return track.points.filter(p=>p.t>=start && p.t<=now && Number.isFinite(p.v) && p.v>0);
}

async function portfolioSeries(range,scope=chartScope()) {
  const expected=pcHoldKey(scope),owner=scopedCache('pc-samples');
  const cur = {};
  for (const h of chartHoldings(scope)) cur[h.symbol] = (cur[h.symbol] || 0) + (+h.shares || 0);
  const held = sharesOverTime(scope, cur), syms = held.syms(Date.now() - SPAN_MS[range]);   // includes stocks sold during this range
  if (!syms.length || syms.some(s=>quotes[s]?.currency && quotes[s].currency!=='USD')) return null;
  const long = PC_LONG[range];
  const step = long ? long[1] : 60e3;
  const charts = await Promise.all(syms.map(s => holdingSeries(s,range,long)));
  // overnight (8 PM to 4 AM): minute bars from Alpaca fill the minutes the app wasn't open, so the line has no jumps back to the 8 PM price
  const night = !long ? await overnightBars(syms) : {};
  if(expected!==pcHoldKey(scope)||owner!==scopedCache('pc-samples'))return null;
  const lines = syms.map((sym, k) => {
    let pts = ((charts[k] && charts[k].points) || []).map(p => ({ t: chartTime(p.t,step), v: p.v }));
    const quote=quotes[sym];
    if(range==='1h'&&!pts.length&&quote?.price>0&&quote.time>0&&quote.time<=Date.now()-3600e3)
      pts.push({t:quote.time,v:quote.price});
    if (!charts[k]?.daily && Array.isArray(night[sym]) && night[sym].length) {
      const nb = night[sym].map(p => ({ t: Math.floor(p.t / step) * step, v: p.v }));
      const have = new Set(nb.map(p => p.t));
      pts = pts.filter(p => !have.has(p.t)).concat(nb).sort((a, b) => a.t - b.t);
    }
    return { sym, pts, i: 0, last: null, daily:charts[k]?.daily };
  });
  if (lines.some(l=>!l.pts.length)) throw new Error('Missing history');
  if (charts.some(c=>c?.currency && c.currency!=='USD')) throw new Error('USD prices required');
  const active=lines.filter(l=>!l.daily);
  const grid=active.length?active:lines;
  const all = grid.flatMap(L => L.pts.map(p => p.t));
  if (!all.length) return null;
  const tFirst = Math.min(...grid.map(l=>l.pts[0].t)), tLast = Math.max(...grid.map(l=>l.pts.at(-1).t));
  let dataT = 0;   // newest price behind the value just worked out
  const valueAt = (t) => {
    let v = 0;
    dataT = 0;
    for (const line of lines) {
      while (line.i < line.pts.length && line.pts[line.i].t <= t) {
        const pt=line.pts[line.i++];
        line.last=pt.v;
        line.lt=pt.t;
      }
      const qty=held.at(line.sym,t);
      if(qty>0&&line.lt>dataT)dataT=line.lt;
      // Never use the first available price to value a holding before its first bar.
      if (qty>0) v += qty * (line.last ?? NaN);
    }
    return v;
  };
  const now=Date.now(),observation=portfolioObservation(scope,now);
  const liveAt=range==='1h'?observation?.t:now;
  const liveV=liveAt?observation?.v:null;

  if (long) {
    // every bar any stock traded (5-minute, hourly or daily), overnight/weekend gaps removed (drawn evenly like Robinhood)
    let out = [...new Set(all)].sort((a, b) => a - b).map(t => ({ t, v: valueAt(t) })).filter(p=>Number.isFinite(p.v));
    if (!out.length) return null;
    if (out.at(-1)?.t > now) out.at(-1).t=now;
    if (out.length>1 && out.at(-1).t<=out.at(-2).t) out.pop();
    if (range === 'ytd') { const y0 = ytdStart(), k = out.findIndex(p => p.t >= y0); if (k > 0) out = out.slice(k - 1); }   // from last year's final close
    const firstHeld = out.findIndex(p => p.v > 0);   // before your first buy there's nothing to chart
    if (firstHeld > 0) out = out.slice(Math.max(0, firstHeld - 1));
    if (liveV) {
      if (out.at(-1)?.t===now) out.at(-1).v=liveV;
      else out.push({ t: now, v: liveV });
    }
    if (lines.some(l=>l.daily)) out.hasDaily=true;
    return out;
  }
  // 1H uses actual minute bars and observed samples only. A stale
  // close must not become sixty invented prices and a jump at the end.
  const end=Math.floor((range==='1h'?now:tLast)/step)*step;
  const start=range==='1h'?end-60*step:Math.max(tFirst,end-864e5);
  const out=[];
  for(let t=start;t<=end;t+=step){
    const v=valueAt(t);
    if(t<start||!Number.isFinite(v))continue;
    if(range==='1h'&&(t<now-3600e3||dataT!==t))continue;
    out.push({t,v,d:dataT});
  }
  if(range==='1h'&&!out.length)return null;
  const samp=savedPortfolio(range,scope).filter(p=>p.t>=start-30*60e3);
  if (samp.length) {
    const byMin = new Map(); for (const p of samp) byMin.set(Math.floor(p.t / step) * step, true);
    const merged = out.filter(p => !byMin.has(p.t)).concat(samp.map(p => ({ ...p, s: 1 }))).sort((a, b) => a.t - b.t);
    // a minute with no newer price than the last live sample keeps that sample's value (no drop back to an older price)
    let lastS = null;
    for (const p of merged) { if (p.s) lastS = p; else if (lastS && p.d <= lastS.t) p.v = lastS.v; }
    out.length = 0; out.push(...merged.filter(p => p.t >= start && (range!=='1h' || p.t>=now-3600e3)));
  }
  if(liveV&&out.at(-1)?.t===liveAt)out.at(-1).v=liveV;
  else if(liveV&&(!out.length||liveAt>out.at(-1).t))out.push({t:liveAt,v:liveV});
  if (lines.some(l=>l.daily)) out.hasDaily=true;
  return out;
}
async function renderPChart(freshSamples=false) {
  const box = $('pchart');
  // only on the main list of the Individual / Roth IRA tabs (not Allocation, History, Overnight or Watchlist)
  const on = showPChart() && allHoldings().length > 0 && !isWatchTab() && currentView() === 'list';
  box.hidden = !on;
  if (!on || overlay) { pcSequence++; pcPending=''; pcHover=false; return; }
  const scope=chartScope();
  for (const b of document.querySelectorAll('#chartAccounts button')) b.setAttribute('aria-pressed',String(b.dataset.scope===scope));
  const range = pcRange(), ref = Insights.benchSymbol(), plot = $('pcPlot');
  const key = [scope,range,ref,store.showBench!==false,store.showMarkers!==false,pcHoldKey(scope),scopedCache('pc-samples'),range==='1h'?'':tradeDay(),chartHoldings(scope).some(h=>quotes[h.symbol]?.currency && quotes[h.symbol].currency!=='USD'),(store.trades||[]).length,(store.dividends||[]).length].join('|');
  if ((pcHover && key===pcSeqKey && plot.querySelector('svg')) || pcPending===key) return;
  const serial = ++pcSequence;
  pcPending=key;
  const compare = $('compareBtn');
  const formatBench = value => {
    compare.textContent = store.showBench===false ? '+ Compare' : `${ref} ${value==null?'—':fmtPct(value)} ▾`;
    compare.title = store.showBench===false ? 'Choose a benchmark' :
      `${ref} price return · ${value==null?'No matching prices':'Tap to change benchmark'}`;
    compare.classList.toggle('off',store.showBench===false);
  };
  const note=$('pcNote');
  function status(source,count,benchmark,reason='') {
    plot.dataset.source=source;
    note.textContent=({saved:'Recorded',previous:'Cached',nav:'NAV'})[source] || '';
    note.title=({saved:'Using recorded portfolio totals while price history is incomplete.',
      previous:'Showing the last successful chart for this range. Retrying automatically.',
      nav:'Mutual funds use the last published daily net asset value between closes.'})[source] || '';
    note.hidden=!note.textContent;
  }
  const clear = (message) => {
    note.hidden=true;
    plot.dataset.source='';
    formatBench(null);
    $('pcChg').textContent=message;
    plot.innerHTML='';
    plot._zArgs=null;
    plot._z=null;
  };
  if (pcSeqKey!==key) {
    clear('Loading chart…');pcSeqKey=key;
    plot._zKey=null;
  }
  document.querySelectorAll('#pcSeg button').forEach(b => b.classList.toggle('on', b.dataset.r === range));
  if (!chartHoldings(scope).length && !tradesFor(scope).length) {
    clear('No '+scopeLabel(scope)+' holdings'); pcPending=''; return;
  }
  const long=PC_LONG[range], step=long?long[1]:60e3;
  function paint(pts,reference,source,reason='') {
    const first = (range === '1d' && prevCloseTotal(scope)) || pts[0].v, last = pts[pts.length - 1].v;
    // with imported buys/sells in this range: Fidelity-style returns (deposits aren't gains), line drawn without the deposit jumps
    const A = flowAdjust(scope, pts), adj = A.hasFlow;
    // Hold the most recent benchmark bar only after its timestamp. Never
    // backfill earlier prices using a future price or show the last return on hover.
    const chartLine = adj ? A.line : pts;
    const sp = (reference?.points || []).filter(p=>p.v>0 && p.t<=Date.now()).map(p=>({t:Math.min(Date.now(),chartTime(p.t,step)),v:p.v}));
    let bench=null, sp0=null;
    const aligned = new Map();
    if (sp.length>1) {
      let k=0, lastBar=null;
      for (const p of pts) {
        while(k<sp.length && sp[k].t<=p.t) lastBar=sp[k++];
        if (lastBar) aligned.set(p.t,lastBar.v);
      }
      const startIdx=pts.findIndex(p=>aligned.has(p.t) && p.v>0);
      const i= Math.max(0,startIdx);
      const prev = range==='1d' && !adj && reference.prevClose>0;
      // Reject a short listing history instead of comparing unequal periods.
      if (startIdx>=0 && (prev || pts[i].t-pts[0].t<=Math.max(step*2,range==='1w'?3600e3:0))) {
        sp0 = prev ? reference.prevClose : aligned.get(pts[i].t);
        const base = prev ? first : chartLine[i].v;
        if (sp0>0 && base>0) bench=new Map([...aligned].map(([t,v])=>[t,base*v/sp0]));
      }
    }
    const benchAt = (t,start) => {
      const v = aligned.get(t), base = start==null?sp0:aligned.get(start);
      formatBench(bench && base>0 && v>0 ? v/base-1 : null);
    };
    const idx = new Map(pts.map((p, i) => [p.t, i]));
    const at = (p) => idx.get(p.t) ?? pts.length - 1;
    const gainAt = (i) => adj ? [A.mkt[i], A.ret[i]] : [pts[i].v - first, first ? (pts[i].v - first) / first : 0];
    const chg = gainAt(pts.length - 1)[adj ? 1 : 0];   // with imported history the line color follows the % return, like Fidelity
    const color = chg >= 0 ? RH_UP : RH_DOWN;
    const label = (i) => { const [c, pc] = gainAt(i);
      // with imported history: just the % return, like Fidelity's Returns chart (no $ next to it that could point the other way)
      if (adj) return `<span class="muted">Return</span> <span style="color:${pc >= 0 ? RH_UP : RH_DOWN}">${fmtPct(pc)}</span>`;
      return `<span class="muted">Portfolio</span> <span style="color:${c >= 0 ? RH_UP : RH_DOWN}">${fmtSigned(c)} (${fmtPct(pc)})</span>`; };
    const setLabel = p => {
      const i = p ? at(p) : pts.length-1;
      $('pcChg').innerHTML = p ? `<b class="pc-v">${fmtMoney(pts[i].v)}</b> <span class="${cls(gainAt(i)[1])}">${fmtPct(gainAt(i)[1])}</span>` : label(i);
      benchAt(pts[i].t);
    };
    const setRange = (a,b) => {
      const i=at(a), j=at(b);
      const [c,pc] = adj ? A.between(i,j) : [pts[j].v-pts[i].v,pts[i].v?pts[j].v/pts[i].v-1:0];
      $('pcChg').innerHTML = `<span class="${cls(pc)}">${adj?'Return':fmtSigned(c)} · ${fmtPct(pc)}</span>`;
      benchAt(pts[j].t,pts[i].t);
    };
    setLabel(null);
    $('pcChg').title = `${scopeLabel(scope)}, ${PC_LBL[range]}` + (adj ? '. Returns are time-weighted like Fidelity\'s rate of return: money you add isn\'t a gain.' : '');
    $('pchart').style.setProperty('--rh', color);
    const fmtT = (t) => new Date(t).toLocaleString('en-US', {timeZone:'America/New_York',...(range === '1w' ? { weekday: 'short', hour: 'numeric', minute: '2-digit' }
      : range === '1m' || range === '3m' ? { month: 'short', day: 'numeric', hour: 'numeric' }
      : range === '1y' || range === '5y' || range === 'ytd' ? { month: 'short', day: 'numeric', year: 'numeric' } : { hour: 'numeric', minute: '2-digit' })});
    // 1D spans the whole trading day like Robinhood (line stops partway until the close); extended hours drawn fainter
    const open = etToday(9, 30), close = etToday(16, 0), lastT = pts[pts.length - 1].t;
    const tEnd = range === '1d' && lastT >= pts[0].t ? (lastT < close ? close : etToday(20, 0)) : null;   // 1H uses the most recent hour
    const minSpan = first * ({ '1h': 0.0014, '1d': 0.006, '1w': 0.02, '1m': 0.04, '3m': 0.06, ytd: 0.1, '1y': 0.12, '5y': 0.25 })[range];
    const events = long && store.showMarkers!==false ? MM.events(store.trades||[],store.dividends||[],null,scope) : [];
    const height = Math.round(window.innerHeight<=520 ? Math.max(54,window.innerHeight*.16-15) : Math.min(167,window.innerHeight*.202-23));
    rhChart(plot, { axis:window.innerHeight>550, zoomKey:scope+range, events, bench, pts: chartLine, base: range === '1d' && !adj ? first : null, color, height, fmtT, onScrub: setLabel, onRange: setRange, minSpan, even: !!PC_LONG[range],
      tEnd: tEnd && tEnd > lastT && tEnd - lastT < 18 * 3600e3 ? tEnd : null, regular: range === '1d' ? [open, close] : null });
    status(source,pts.length,!!bench,reason);
  }
  const renderBest=(history,reference,reason)=>{
    if (serial!==pcSequence) return;
    const saved=savedPortfolio(range,scope);
    let pts=history,source=history?.hasDaily?'nav':'market';
    if (!pts || pts.length<2) { pts=saved; source='saved'; }
    if (pts.length>=2) {
      try { paint(pts,reference,source,reason); return; }
      catch (err) {
        // A broken or malformed comparison must never take down the main line.
        try { paint(pts,null,source,'comparison'); return; } catch {}
        if (source!=='saved' && saved.length>=2) {
          try { paint(saved,null,'saved','history'); return; } catch {}
        }
        reason='draw';
      }
    }
    if (plot.querySelector('svg')) { status('previous',plot._zArgs?.pts?.length || 0,false,reason); return; }
    const foreign=chartHoldings(scope).some(h=>quotes[h.symbol]?.currency && quotes[h.symbol].currency!=='USD');
    clear(foreign?'USD holdings required':long?'No history yet · retrying…':saved.length?'Collecting live prices…':'Waiting for prices…');
    status('waiting',0,false,reason);
  };
  try {
    if (!long) await recordings.get(scope)?.loaded;
    if (serial!==pcSequence) return;
    if ((!plot.querySelector('svg')||freshSamples&&plot.dataset.source==='saved') &&
        savedPortfolio(range,scope).length>=2)renderBest(null,null,'loading');
    let reference=null;
    const request=store.showBench===false?Promise.resolve(null):
      getChart(ref,long?long[0]:'live',long?long[2]:50e3).catch(()=>null);
    request.then(result=>{reference=result;});
    let reason='';
    const pts=await portfolioSeries(range,scope).catch(e=>{
      reason=e?.message==='Missing history'?'missing':e?.message==='USD prices required'?'currency':'history';
      return null;
    });
    if (serial!==pcSequence) return;
    renderBest(pts,reference,reason);
    if (!reference && await request && serial===pcSequence && !pcHover) renderBest(pts,reference,reason);
  } catch {
    if (serial===pcSequence) renderBest(null,null,'load');
  } finally { if (serial===pcSequence) pcPending=''; }
}
document.querySelectorAll('#chartAccounts button').forEach(b=>b.onclick=async()=>{
  if (!store) return;
  const selected=b.dataset.scope;
  pcHover=false;
  store.chartScope=selected;
  renderPChart();
  try { await api.setStore({chartScope:selected}); }
  catch { toast('Could not save the chart account.'); }
});
document.querySelectorAll('#pcSeg button').forEach(b => b.onclick = async () => {
  store = await api.setStore({ pcRange: b.dataset.r });
  pcHover = false; renderPChart();
});
$('pcPlot').addEventListener('pointerenter', () => { pcHover = true; });
$('pcPlot').addEventListener('pointerleave', () => { pcHover = false; });

let nightCache = { at: 0, key: '', data: {} };
async function overnightBars(syms) {
  if (!store.hasAlpaca || !api.overnightBars) return {};
  const key = syms.join(',');
  if (nightCache.key === key && Date.now() - nightCache.at < 60e3) return nightCache.data;
  // since the latest 8 PM New York time
  const ny = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/New_York' })), off = Date.now() - ny.getTime();
  const eight = new Date(ny); eight.setHours(20, 0, 0, 0); if (eight > ny) eight.setDate(eight.getDate() - 1);
  const since = eight.getTime() + off;
  if (Date.now() - since > 8 * 3600e3 + 60 * 60e3) return {};   // overnight session (plus an hour after it) only
  try { nightCache = { at: Date.now(), key, data: (await api.overnightBars(syms, since)) || {} }; } catch {}
  return nightCache.data;
}
// every overnight price the app sees is kept (one per 2 minutes, 8 days), so overnight charts fill in even where Alpaca has no history
let nightLog = null, nightSaveAt = 0;
async function loadNightLog() { if (!nightLog) nightLog = (await kvGet('night-log').catch(() => null)) || {}; return nightLog; }
async function logNight(sym, v) {
  const L = await loadNightLog(), now = Date.now(), a = L[sym] = L[sym] || [];
  if (a.length && now - a[a.length - 1].t < 120e3) a[a.length - 1].v = v; else a.push({ t: now, v });
  if (now - nightSaveAt > 60e3) {
    nightSaveAt = now;
    for (const k of Object.keys(L)) { L[k] = L[k].filter(p => now - p.t < 8 * 864e5); if (!L[k].length) delete L[k]; }
    kvSet('night-log', L);
  }
}
const detNight = {};
async function withOvernight(sym, range, pts) {
  if (!store.hasAlpaca) return pts;
  const k = sym + '|' + range, c = detNight[k];
  let bars = c && Date.now() - c.at < (range === '1d' ? 60e3 : 300e3) ? c.bars : null;
  if (!bars) {
    const since = pts[0].t - (range === '1d' ? 8 * 3600e3 : 0);
    try { bars = api.overnightBars ? ((await api.overnightBars([sym], since, range === '1d' ? '5Min' : '15Min')) || {})[sym] || [] : []; } catch { bars = []; }
    detNight[k] = { at: Date.now(), bars };
  }
  const own = ((await loadNightLog())[sym] || []);
  if (own.length) { const lastBar = bars.length ? bars[bars.length - 1].t : 0; bars = bars.concat(own.filter(p => p.t > lastBar)); }
  if (!bars.length) return pts;
  // keep Yahoo's 4 AM to 8 PM prices; add the overnight ones that fall in the gaps between them
  const ny = (t) => { const d = new Date(new Date(t).toLocaleString('en-US', { timeZone: 'America/New_York' })); return d.getHours() * 60 + d.getMinutes(); };
  const from = pts[0].t - (range === '1d' ? 8 * 3600e3 : 0);
  const night = bars.filter(b => { if (b.t < from) return false; const m = ny(b.t); return m >= 20 * 60 || m < 4 * 60; });
  return pts.concat(night).sort((a, b) => a.t - b.t);
}
// valuation (P/E, forward P/E, PEG, market cap) and the Zacks average price target, under the stock chart
const zacksMap = {}, zacksAsked = {};
async function loadZacks(sym) {
  if (!api.zacks) return;
  zacksAsked[sym] = Date.now();
  const z = (store.zacksCache || {})[sym];
  if (z) zacksMap[sym] = z;
  try { const r = await api.zacks(sym); if (r) zacksMap[sym] = r; } catch {}
  if (overlay === 'detail' && detailSym === sym) updateDetail();
}
const fmtCap = (v) => v == null ? '—' : v >= 1e12 ? '$' + (v / 1e12).toFixed(2) + 'T' : v >= 1e9 ? '$' + (v / 1e9).toFixed(2) + 'B' : v >= 1e6 ? '$' + (v / 1e6).toFixed(1) + 'M' : '$' + Math.round(v).toLocaleString();
const fmtRatio = (v) => v == null || !isFinite(v) ? '—' : v <= 0 ? 'n/a' : v >= 1000 ? Math.round(v).toLocaleString() : v.toFixed(2);
function valuationHtml(sym, q) {
  const z = zacksMap[sym] || (store.zacksCache || {})[sym];
  if (!z) return '';
  const price = (q && (q.price || q.prevClose)) || null;
  const pe = z.eps && price ? price / z.eps : null;
  const cap = z.mcap;   // as of the last close
  const stat = (k, v) => `<div><span class="k">${k}</span><b>${v}</b></div>`;
  const parts = [];
  if (pe != null || z.fpe != null || z.peg != null || cap != null) {
    parts.push(stat('P/E', fmtRatio(pe)), stat('Forward P/E', fmtRatio(z.fpe)), stat('PEG ratio', fmtRatio(z.peg)), stat('Market cap', fmtCap(cap)));
  }
  const t = z.target;
  if (t && t.avg) {
    const up = price ? (t.avg - price) / price : null;
    parts.push(`<div class="d-target"><span class="k">Avg price target · Zacks</span><b>${fmtMoney(t.avg)}${up != null ? ` <span class="${cls(up)}">${fmtPct(up)} ${up >= 0 ? 'upside' : 'downside'}</span>` : ''}</b>
      <span class="d-target-sub">${t.n ? t.n + ' analyst' + (t.n === 1 ? '' : 's') + ' · ' : ''}range ${fmtMoney(t.low)} – ${fmtMoney(t.high)}</span></div>`);
  }
  return parts.join('');
}
const pendingCharts = new Map(), chartFailures = new Map();
async function getChart(sym, range, maxAgeMs) {
  const k = sym+'|'+range, c = chartCache[k];
  if (c && Date.now()-c.at<maxAgeMs) return c.data;
  if ((chartFailures.get(k)||0)>Date.now()) throw new Error('Retry pending');
  if (!pendingCharts.has(k)) {
    const request = Promise.resolve().then(()=>api.fetchChart(sym,range)).then(data=>{
      const points=Array.isArray(data?.points) ? data.points.filter(p=>Number.isFinite(p?.t) && p.t>0 && Number.isFinite(p.v) && p.v>0) : [];
      if (!points.length && !(range==='live' && data?.instrumentType==='MUTUALFUND')) throw new Error('No prices available');
      data={...data,points};
      chartCache[k]={at:Date.now(),data};
      if (Object.keys(chartCache).length>300) delete chartCache[Object.keys(chartCache)[0]];
      return data;
    }).catch(e=>{
      chartFailures.set(k,Date.now()+15000);
      if (chartFailures.size>300) chartFailures.delete(chartFailures.keys().next().value);
      throw e;
    }).finally(()=>pendingCharts.delete(k));
    pendingCharts.set(k,request);
  }
  return pendingCharts.get(k);
}

// ---------- list rows ----------
function badgeFor(s) {
  switch (store.displayMode) {
    case 1: return { text: fmtSigned(s.dayGain), c: cls(s.dayGain) };
    case 2: return s.lifeGain == null ? { text: 'add cost', c: '' } : { text: fmtSigned(s.lifeGain), c: cls(s.lifeGain) };
    case 3: return s.lifePct == null ? { text: 'add cost', c: '' } : { text: fmtPct(s.lifePct), c: cls(s.lifePct) };
    default: return { text: fmtPct(s.dayPct), c: cls(s.dayPct) };
  }
}
const bell = (sym) => activeAlerts(sym).length ? '<span class="bell" title="Price alert set">🔔</span>' : '';

function extLine(q, sym) {
  if (q.extPrice == null || !showExt()) return '';
  const chg = q.extPrice - q.price, pct = q.price ? chg / q.price : null;
  return `<div class="ext">
      <span class="ext-lbl">${extLabel(q.extSession)}</span>
      <span class="ext-px" data-k="x:${esc(sym)}">${fmtMoney(q.extPrice, q.currency)}</span>
      <span class="${cls(chg)}">${fmtSigned(chg)} (${fmtPct(pct)})</span>
    </div>`;
}

const showValues = () => store.showValues !== false;   // on unless turned off in settings
const showSpark = () => store.showSpark !== false;     // today's mini chart in each row
const showExt = () => store.showExt !== false;         // after-hours / pre-market / overnight line under each row
const show52 = () => store.show52 !== false;   // 52-week line under each stock's value (on unless turned off in settings)

// where today's price sits between the 52-week low and high
function range52(q) {
  if (!q || q.price == null || q.wkLow == null || q.wkHigh == null || !(q.wkHigh > q.wkLow)) return null;
  const lo = Math.min(q.wkLow, q.price), hi = Math.max(q.wkHigh, q.price);   // a fresh high/low today can sit outside yesterday's range
  return { lo, hi, pos: (q.price - lo) / (hi - lo), upFromLow: lo ? q.price / lo - 1 : 0, belowHigh: hi ? 1 - q.price / hi : 0 };
}
function range52Text(r) {
  if (r.belowHigh <= 0.005) return 'At its 52-week high';
  if (r.upFromLow <= 0.005) return 'At its 52-week low';
  return `${(r.upFromLow * 100).toFixed(1)}% above low · ${(r.belowHigh * 100).toFixed(1)}% below high`;
}
const fmtShort = (v) => v >= 100 ? '$' + Math.round(v).toLocaleString('en-US') : '$' + v.toFixed(2);
// 52-week line under the position value: low price, line with a dot at today's price, high price
function range52Line(q) {
  if (!show52()) return '';
  const r = range52(q); if (!r) return '';
  return `<div class="r52-inline" title="52-week range ${fmtMoney(r.lo)} to ${fmtMoney(r.hi)}. ${range52Text(r)}">
    <span>${fmtShort(r.lo)}</span><div class="r52-line"><i style="left:${(r.pos * 100).toFixed(1)}%"></i></div><span>${fmtShort(r.hi)}</span></div>`;
}
function range52Bar(q) {
  const r = range52(q); if (!r) return '';
  const p = (r.pos * 100).toFixed(1);
  return `<div class="r52">
    <div class="r52-h"><span class="k">52-week range</span><span class="r52-pos">${range52Text(r)}</span></div>
    <div class="r52-track"><div class="r52-fill" style="width:${p}%"></div><div class="r52-dot" style="left:${p}%"></div></div>
    <div class="r52-ends"><span>Low <b>${fmtMoney(r.lo)}</b></span><span class="r52-now">Now <b>${fmtMoney(q.price, q.currency)}</b></span><span>High <b>${fmtMoney(r.hi)}</b></span></div>
  </div>`;
}
// ---------- earnings badges and stock info (sector, dividends) from Nasdaq, refreshed every few hours ----------
let earnMap = {}, infoMap = {}, extraAt = 0, extrasKey = '';
async function loadExtras(force) {
  const syms = [...new Set(allHoldings().map(h=>h.symbol))].sort();
  const key = syms.join(',');
  if (!force && key===extrasKey && Date.now()-extraAt<3*3600e3) return;
  extraAt=Date.now(); extrasKey=key;
  await Promise.allSettled([
    (async()=>{ if (api.earnings) { earnMap = await api.earnings() || {}; if (!editing) render(); } })(),
    (async()=>{ if (api.stockInfo && syms.length) {
      infoMap = {...infoMap,...(await api.stockInfo(syms) || {})};
      if (!editing) render();
    } })()
  ]);
}
function earnBadge(sym) {
  const e = earnMap[sym]; if (!e) return '';
  const days = Math.round((Date.parse(e.d + 'T12:00:00Z') - Date.parse(etDate() + 'T12:00:00Z')) / 864e5);
  if (days < 0 || days > 7) return '';
  const when = days === 0 ? 'Today' : days === 1 ? 'Tmrw' : new Date(e.d + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' });
  const t = e.time === 'before open' ? ' AM' : e.time === 'after close' ? ' PM' : '';
  return ` <span class="earn" title="Earnings ${esc(new Date(e.d + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric', timeZone: 'UTC' }))}${e.time ? ', ' + e.time : ''}">📅 ${when}${t}</span>`;
}
// Small locally drawn marks keep the watchlist private and work offline.
const marks = {
  SOFI:['#00afce',Array.from({length:9},(_,i)=>`<circle cx="${6+6*(i%3)}" cy="${6+6*Math.floor(i/3)}" r="2.35" ${i===1||i===5||i===6?'stroke="white" stroke-width="1.3" fill="none"':''}/>`).join('')],
  META:['#176aff','<path d="M12 12c-2-3-3.2-5.8-5.5-5.8C3 6.2.7 16 3.6 17.6 9 20.4 12.2 6.1 17 6.1c3.8 0 7.1 11.8 2 11.8-3.4 0-5.3-3.9-7-5.9Z" fill="none" stroke="white" stroke-width="2.4"/>'],
  AMD:['#e94137','<path d="M3 3h18v18l-5-5V8H8Zm0 8v10h10l3-3H7V7Z"/>'],
  AMZN:['#27364a','<text x="11.7" y="15.1" font-family="Georgia" font-size="19" font-weight="bold" text-anchor="middle">a</text><path d="M3 16Q11 21 19 17Q12 24 3 16M16 16Q20 15 21 16Q21 19 19 20L20 17Z" fill="#ffad28"/>'],
  VST:['#15575d','<path d="M1 4h6l5 10 5-10h6L12 22Z" fill="#72ffd7"/><path d="M1 4h6l5 10-2 5Z" fill="white"/>'],
  CEG:['#174581','<g fill="#c1eefa"><circle cx="5" cy="6" r="2.4"/><circle cx="19" cy="5" r="2.1"/><circle cx="6" cy="19" r="2.3"/><circle cx="18" cy="17" r="2.8"/></g><path d="M12 4l2 6 6 2-6 2-2 6-2-6-6-2 6-2Z"/>'],
  MSFT:['#f4f7fc','<path fill="#f04720" d="M3 3h8.5v8.5H3Z"/><path fill="#77bc08" d="M12.5 3H21v8.5h-8.5Z"/><path fill="#039eea" d="M3 12.5h8.5V21H3Z"/><path fill="#ffb900" d="M12.5 12.5H21V21h-8.5Z"/>'],
  NVDA:['#6bab00','<path d="M2 12q10-11 20 0-10 11-20 0Zm4 0q6 7 12 0-6-7-12 0Z" fill-rule="evenodd"/><circle cx="12" cy="12" r="3"/>'],
  AAPL:['#383c4a','<path d="M12 7C12 4 14 2 17 1c0 3-2 5-5 6m0 1c2 0 5-3 8 1-4 2-3 7 0 8-3 7-4 4-8 4s-5 3-8-4C1 10 6 5 10 7Z"/>'],
  TSLA:['#d71c38','<path d="M2 6q10-4 20 0l-2 3q-2-1-5-1l-3 14-3-14q-3 0-5 1Zm0-1-1-2q11-4 22 0l-1 2Q12 1 2 5"/>'],
  VOO:['#a7234a'],SPY:['#225842'],SCHD:['#008cb5'],QQQ:['#5145b2'],JNJ:['#d9284e']
};
function tickerMark(sym) {
  const [bg,shape]=Object.hasOwn(marks,sym)?marks[sym]:[`hsl(${[...sym].reduce((a,v)=>a*7+v.charCodeAt(0),0)%360} 46% 34%)`];
  return `<span class="ticker-mark" style="--tile:${bg}" aria-hidden="true">${shape?`<svg viewBox="0 0 24 24">${shape}</svg>`:esc(sym.slice(0,2))}</span>`;
}
function columnLabels(watch,rows) {
  const ext=showExt() && rows.find(q=>q?.extPrice!=null);
  const list=$('list');
  list.classList.toggle('no-ext',!ext);
  list.classList.toggle('no-value',watch || !showValues());
  list.classList.toggle('no-spark',!showSpark());
  list.classList.toggle('no-range',!show52());
  const mode=watch?(store.displayMode===1?'Today $':'Today %'):MODES[store.displayMode];
  return `<div class="columns" aria-hidden="true"><span>Security</span><span class="c-value">Position</span><span class="c-range">52-week range</span><span class="c-trend">Today</span><span>Price · ${mode.replace(' $','')}</span><span class="c-ext">${ext ? extLabel(ext.extSession) : ''}</span></div>`;
}
function holdingRow(h, s, acctTotal) {
  if (!s) {
    const err = errors[h.symbol];
    return `<div class="row ${err ? 'err' : ''}" data-sym="${esc(h.symbol)}">
      <div class="left"><div class="sym">${esc(h.symbol)}</div><div class="sub">${esc(+h.shares || 0)} shares</div></div>
      <svg class="spark"></svg>
      <div class="right"><div class="price">${err ? esc(err) : '…'}</div></div></div>`;
  }
  const b = badgeFor(s), q = s.q;
  const share = acctTotal && (!q.currency || q.currency==='USD') ? (s.value / acctTotal * 100) : null;
  const valLine = showValues()
    ? `<div class="pos-val"><b>${fmtMoney(s.value,q.currency)}</b><span><i> · </i>${+s.shares.toFixed(4)} sh${share != null ? ` · ${share.toFixed(1)}%` : ''}</span></div>` : '';
  return `<div class="row tap" data-sym="${esc(h.symbol)}">
    <div class="left"><div class="identity">${tickerMark(h.symbol)}<div class="company"><div class="sym">${esc(h.symbol)}${bell(h.symbol)}${earnBadge(h.symbol)}</div><div class="sub">${esc(q.name)}</div></div></div>${valLine}${range52Line(q)}</div>
    ${sparkSvg(q)}
    <div class="right">
      <div class="price" data-k="p:${esc(h.symbol)}">${fmtMoney(q.price, q.currency)}</div>
      <button class="badge ${b.c}">${b.text}</button>
    </div>${extLine(q, h.symbol)}</div>`;
}

function watchRow(sym) {
  const q = quotes[sym];
  if (!q || q.price == null) {
    const err = errors[sym];
    return `<div class="row ${err ? 'err' : ''}" data-sym="${esc(sym)}">
      <div class="left"><div class="sym">${esc(sym)}</div><div class="sub">Watching</div></div>
      <svg class="spark"></svg><div class="right"><div class="price">${err ? esc(err) : '…'}</div></div></div>`;
  }
  const prev = q.prevClose ?? q.price, chg = q.price - prev, pct = prev ? chg / prev : 0;
  const text = store.displayMode === 1 ? fmtSigned(chg) : fmtPct(pct);
  return `<div class="row tap" data-sym="${esc(sym)}">
    <div class="left"><div class="identity">${tickerMark(sym)}<div class="company"><div class="sym">${esc(sym)}${bell(sym)}${earnBadge(sym)}</div><div class="sub">${esc(q.name)}</div></div></div>${range52Line(q)}</div>
    ${sparkSvg(q)}
    <div class="right">
      <div class="price" data-k="p:${esc(sym)}">${fmtMoney(q.price, q.currency)}</div>
      <button class="badge ${cls(chg)}">${text}</button>
    </div>${extLine(q, sym)}</div>`;
}

function setStat(id, amt, pct, hint) {
  const el = $(id);
  el.dataset.direction=hint?'':cls(amt);
  const a = el.querySelector('.amt'), p = el.querySelector('.pct');
  if (hint) { a.textContent = '—'; a.className = 'amt'; p.textContent = hint; p.className = 'pct hint'; return; }
  a.textContent = fmtSigned(amt); a.className = 'amt ' + cls(amt);
  p.textContent = fmtArrowPct(pct); p.className = 'pct ' + cls(pct);
}

function flash(el, key, val) {
  if (!look().flash) return;
  const old = lastPrices[key];
  if (old != null && val != null && val !== old) {
    el.classList.add(val > old ? 'flash-up' : 'flash-down');
    setTimeout(() => el.classList.remove('flash-up', 'flash-down'), 700);
  }
  if (val != null) lastPrices[key] = val;
}

// ---------- render ----------
const VIEW_TAB = { insights: 'tabInsights', alloc: 'tabAlloc', hist: 'tabHist', night: 'tabNight' };
function currentView() { const v = isWatchTab() ? 'list' : (store.view || 'list'); return VIEW_TAB[v] && !look()[VIEW_TAB[v]] ? 'list' : v; }

function render() {
  recordSample();
  renderPChart();
  const acct = store.activeAccount;
  const list = holdings();
  const everything = allHoldings();
  const t = totals(everything);          // top section = Individual + Roth combined
  const ta = totals(list);               // this tab only

  document.querySelectorAll('#tabs button').forEach(b => b.classList.toggle('on', b.dataset.acct === acct));

  const heading=portfolioTitle(store.portfolioName);
  $('portfolioLabel').textContent=heading;
  $('acctTitle').title=heading+' · Edit portfolio name';
  $('acctTitle').setAttribute('aria-label','Edit portfolio name, '+heading);
  const otherCurrency = everything.some(h=>quotes[h.symbol]?.currency && quotes[h.symbol].currency!=='USD');
  const incomplete = otherCurrency || everything.some(h=>!quotes[h.symbol]?.price);
  const partialCost = everything.some(h=>costOf(h)==null);
  $('totalScope').textContent=otherCurrency?'USD only':incomplete && t.any?'Partial total':'Both accounts';
  $('totalScope').classList.toggle('warn',incomplete);
  $('statLife').querySelector('.lbl').textContent=t.lifeGain!=null && partialCost?'Known P&L':'Open P&L';
  // Today and open P&L remain regular-session figures. The headline follows
  // the freshest usable quote for each position, even when the chart is split.
  const marked=t.any ? t.value+(t.extGain ?? 0) : null;
  const lastClose=MM.closingValue(everything,quotes,errors);
  $('closingLine').hidden=!everything.length;
  // what both accounts were worth at the 9:30 open and at the 4 PM close of the latest session
  const regular=everything.some(h=>quotes[h.symbol]?.session==='open');
  let openValue=0, openDay=null;
  for (const h of everything) {
    const q=quotes[h.symbol], sh=+h.shares||0;
    if (!(sh>0)) continue;
    const fund=q?.instrumentType==='MUTUALFUND';
    const px=fund ? q?.prevClose : q?.dayOpen;
    if (!q || errors[h.symbol] || !(px>0) || (q.currency && q.currency!=='USD')) { openValue=null; break; }
    if (!fund && q.dayOpenTime) { const d=MM.etDay(q.dayOpenTime); if (openDay && d!==openDay) { openValue=null; break; } openDay=d; }
    openValue+=px*sh;
  }
  if (!openDay) openValue=null;
  // one figure that follows the day: the 9:30 AM open while the market is open, then the 4 PM close
  const showOpen=regular && openValue!=null && openDay===MM.etDay(Date.now());
  $('closeLabel').textContent=showOpen?'Day open':regular?'Prev close':'Day close';
  $('closingValue').textContent=fmtMoney(showOpen?openValue:lastClose);
  $('closingLine').title=showOpen?'Both accounts at today\'s 9:30 AM opening prices. Changes to the 4 PM close after the market closes. Funds count at the prior day\'s price.':
    lastClose==null?'Waiting for complete regular closing prices.':
    'Both accounts at the last 4 PM closing prices, using the shares in this widget. Excludes untracked cash. Changes to the 9:30 AM open when the market opens.';
  const holdingStale=everything.some(h=>errors[h.symbol]);
  const night=clockSession()==='overnight';
  const indicative=everything.some(h=>quotes[h.symbol]?.extSession==='overnight');
  const notice=incomplete && t.any?(otherCurrency?'USD only':'Partial total'):holdingStale?'Cached prices':
    night && store.hasAlpaca && overnightError?(/accept the key|401|403/i.test(overnightError)?'Overnight: check Alpaca keys':/rate limit|429/i.test(overnightError)?'Overnight: rate limited':'Overnight offline'):
    night && !indicative?'No overnight quotes':indicative?'Indicative quotes':'';
  $('quoteNote').textContent=notice;
  $('quoteNote').title=night && overnightError ? 'Overnight prices: '+overnightError : '';
  $('quoteNote').classList.toggle('warn',!!notice && notice!=='Indicative quotes');
  $('total').title='Both accounts including available extended prices. Overnight prices use bid/ask midpoints.';
  if (!incomplete && !holdingStale && marked!=null) flash($('total'),'headline',Math.round(marked*100));
  $('total').textContent = t.any ? fmtMoney(marked) : (everything.length ? (otherCurrency || everything.every(h=>errors[h.symbol]) ? '—' : '…') : '$0.00');
  if (t.any) setStat('statDay', t.dayGain, t.dayPct); else setStat('statDay', null, null, everything.length ? (otherCurrency || everything.every(h=>errors[h.symbol]) ? 'unavailable':'loading') : ' ');
  if (t.lifeGain != null) setStat('statLife', t.lifeGain, t.lifePct);
  else setStat('statLife', null, null, t.any ? 'add avg cost' : ' ');
  const se = $('statExt');
  se.hidden = t.extGain == null;
  if (t.extGain != null) { se.querySelector('.lbl').textContent = extLabel(t.extSession); setStat('statExt', t.extGain, t.extPct); }

  const stale = allSymbols().filter(s=>errors[s]);
  // status pill
  const qs = allSymbols().map(s=>quotes[s]).filter(Boolean);
  const sess = currentSession();
  const allFailed = stale.length && stale.length===allSymbols().length;
  $('status').className = 'status no-drag ' + (stale.length?'err':qs.length?sess:'');
  $('status').title=stale.length ? 'Tap to retry · unavailable or cached prices for '+stale.join(', ') : 'Refresh prices';
  $('statusText').textContent = allFailed ? 'Offline' : stale.length ? `${stale.length} stale`
    : !qs.length ? (allSymbols().length ? 'Loading…' : 'Refresh')
    : {open:'Market open',pre:'Pre-market',post:'After hours',overnight:'Overnight',closed:'Market closed'}[sess];

  // caption + view switch
  const view = currentView();
  $('viewSeg').hidden = isWatchTab();
  document.querySelectorAll('#viewSeg button').forEach(b => b.classList.toggle('on', b.dataset.view === view));
  $('listCap').hidden=view!=='list';
  $('sortList').value=store.listOrder || 'default';
  $('sortList').parentElement.classList.toggle('sorted', !!store.listOrder && store.listOrder!=='default');
  $('sortList').querySelector('[value="impact"]').textContent=isWatchTab()?'Largest price moves':'Largest dollar moves';
  $('modeLbl').hidden = view !== 'list';
  $('modeLbl').textContent = (isWatchTab() ? (store.displayMode === 1 ? 'Today $' : 'Today %') : MODES[store.displayMode]) + ' ⇅';
  if (isWatchTab()) {
    $('holdCount').innerHTML = `<b>Watchlist</b> · ${watchlist().length} stock${watchlist().length===1?'':'s'}`;
  } else {
    $('holdCount').innerHTML = `<b>${ACCT_LABEL[acct]}</b> · ${list.length}` +
      (ta.any ? ` &nbsp; <span class="money">${fmtMoney(ta.value)}</span> <span class="money ${cls(ta.dayGain)}">${fmtSigned(ta.dayGain)}</span>` : '');
  }
  const emptyNow = isWatchTab() ? !watchlist().length :
    view==='insights' ? !(everything.length || store.dividends?.length) :
    view==='night' || (view==='hist' && store.histScope!=='acct') ? !everything.length : !list.length;
  $('insights').hidden = view!=='insights' || emptyNow;
  if (!$('insights').hidden) Insights.render();
  else Insights.reset();
  $('empty').hidden = !emptyNow;
  $('emptyText').textContent = isWatchTab()
    ? 'Add stocks you want to keep an eye on. They show live prices but don\'t count toward your totals.'
    : `Add the stocks in your ${ACCT_LABEL[acct]} account to see live prices and your gains.`;
  $('emptyAdd').textContent = isWatchTab() ? 'Add to Watchlist' : 'Add Stocks';

  $('list').hidden = view !== 'list';
  $('alloc').hidden = view !== 'alloc' || emptyNow;
  $('hist').hidden = view !== 'hist' || emptyNow;
  $('night').hidden = view !== 'night' || emptyNow;

  if (view === 'list') {
    if (isWatchTab()) {
      const syms = watchlist().map(symbol=>({h:{symbol},s:positionStats({symbol,shares:1,cost:0})}))
        .sort(Insights.order).map(r=>r.h.symbol);
      $('list').innerHTML = (syms.length?columnLabels(true,syms.map(x=>quotes[x])):'')+syms.map(watchRow).join('');
    } else {
      const rows = list.map(h => ({ h, s: positionStats(h) })).sort(Insights.order);
      $('list').innerHTML = (rows.length?columnLabels(false,rows.map(r=>r.s?.q)):'')+rows.map(({ h, s }) => holdingRow(h, s, ta.value)).join('');
    }
    document.querySelectorAll('#list .tap').forEach(row=>{
      row.tabIndex=0; row.setAttribute('role','button');
      row.setAttribute('aria-label','View '+row.dataset.sym+' details');
      if (errors[row.dataset.sym]) {
        const tag=document.createElement('span');
        tag.className='cached'; tag.textContent='Cached';
        row.querySelector('.sym').appendChild(tag);
      }
    });
    document.querySelectorAll('#list [data-k]').forEach(el => {
      const [kind, sym] = el.dataset.k.split(':');
      const q = quotes[sym];
      flash(el, el.dataset.k, kind === 'p' ? q?.price : q?.extPrice);
    });
  } else if (view === 'alloc' && !emptyNow) {
    renderAlloc(list, ta);
  } else if (view === 'hist' && !emptyNow) {
    renderHist(false);
  } else if (view === 'night' && !emptyNow) {
    renderNight(mergeHoldings(allHoldings(), []));   // overnight view: both accounts combined
  }

  if (overlay === 'detail') updateDetail();
  tickUpdated();
}

// ---------- allocation donut ----------
function renderAlloc(list, ta) {
  let parts = list.map(h => ({ sym: h.symbol, s: positionStats(h) })).filter(p => p.s && p.s.value > 0 && (!p.s.q.currency || p.s.q.currency==='USD'))
    .sort((a, b) => b.s.value - a.s.value);
  if (!parts.length || !ta.value) { $('alloc').innerHTML = '<div class="chart-empty">Waiting for prices…</div>'; return; }
  const bySector = store.allocBy === 'sector';
  if (bySector) {   // group positions by sector (funds and ETFs together)
    const g = new Map();
    const SHORT = { 'Technology': 'Tech', 'Consumer Discretionary': 'Consumer', 'Consumer Staples': 'Staples', 'Health Care': 'Health', 'Telecommunications': 'Telecom',
      'Basic Materials': 'Materials', 'Real Estate': 'Real Estate', 'Funds & ETFs': 'Funds', 'Industrials': 'Industrial', 'Utilities': 'Utilities', 'Energy': 'Energy', 'Finance': 'Finance' };
    for (const p of parts) { const raw = (infoMap[p.sym] && infoMap[p.sym].sector) || 'Loading…', k = SHORT[raw] || raw.split(' ')[0]; const c = g.get(k) || { sym: k, s: { value: 0, dayGain: 0 }, members: [] }; c.s.value += p.s.value; c.s.dayGain += p.s.dayGain; c.members.push(p.sym); g.set(k, c); }
    parts = [...g.values()].sort((a, b) => b.s.value - a.s.value);
  }
  let slices = parts.slice(0, 9).map((p, i) => ({ label: p.sym, value: p.s.value, day: p.s.dayGain, color: PALETTE[i], members: p.members }));
  if (parts.length > 9) {
    const rest = parts.slice(9);
    slices.push({ label: 'Other', value: rest.reduce((a, p) => a + p.s.value, 0), day: rest.reduce((a, p) => a + p.s.dayGain, 0), color: PALETTE[9] });
  }
  const R = 54, C = 2 * Math.PI * R;
  let off = 0;
  const arcs = slices.map(s => {
    const len = (s.value / ta.value) * C;
    const a = `<circle r="${R}" cx="70" cy="70" fill="none" stroke="${s.color}" stroke-width="20"
      stroke-dasharray="${Math.max(0, len - 1.5)} ${C}" stroke-dashoffset="${-off}" transform="rotate(-90 70 70)"/>`;
    off += len;
    return a;
  }).join('');
  const top = slices[0];
  $('alloc').innerHTML = `
    <div class="alloc-wrap">
      <svg class="donut" viewBox="0 0 140 140" width="140" height="140">${arcs}
        <text x="70" y="66" text-anchor="middle" class="donut-v">${esc(fmtMoney(ta.value).replace(/\.\d\d$/, ''))}</text>
        <text x="70" y="82" text-anchor="middle" class="donut-l">${esc(ACCT_LABEL[store.activeAccount])}</text>
      </svg>
      <div class="legend">${slices.map(s => `
        <div class="lg-row ${bySector ? '' : 'tap'}" data-sym="${s.label === 'Other' || bySector ? '' : esc(s.label)}" title="${bySector && s.members ? esc(s.members.join(', ')) : ''}">
          <i style="background:${s.color}"></i><span class="lg-sym">${esc(s.label)}</span>
          <span class="lg-pct">${(s.value / ta.value * 100).toFixed(1)}%</span>
          <span class="lg-val">${fmtMoney(s.value).replace(/\.\d\d$/, '')}</span>
        </div>`).join('')}
      </div>
    </div>
    <p class="alloc-note">${top.value / ta.value > (bySector ? 0.5 : 0.3) ? `⚠ ${esc(top.label)} is ${(top.value / ta.value * 100).toFixed(0)}% of this account.` : `Largest ${bySector ? 'sector' : 'position'}: ${esc(top.label)} at ${(top.value / ta.value * 100).toFixed(0)}%.`}</p>
    ${dividendCard(list)}`;
  $('alloc').insertAdjacentHTML('afterbegin', `<div class="seg sm alloc-by"><button data-by="stock" class="${bySector ? '' : 'on'}">By stock</button><button data-by="sector" class="${bySector ? 'on' : ''}">By sector</button></div>`);
  $('alloc').querySelectorAll('.alloc-by button').forEach(b => b.onclick = async () => { store = await api.setStore({ allocBy: b.dataset.by }); render(); });
}
// dividends: received (from imported Fidelity history), estimated yearly income and upcoming payouts
function dividendCard(list) {
  const acct = store.activeAccount, yr = etDate().slice(0, 4), yearAgo = etDate(new Date(Date.now() - 365 * 864e5));
  const recv = (store.dividends || []).filter(d => d.a === acct);
  const ytd = recv.filter(d => d.d.startsWith(yr)).reduce((a, d) => a + d.amt, 0);
  const ttm = recv.filter(d => d.d >= yearAgo).reduce((a, d) => a + d.amt, 0);
  let income = 0, payers = 0; const up = [];
  for (const h of list) {
    const inf = infoMap[h.symbol], sh = +h.shares || 0; if (!inf || !sh) continue;
    if (inf.annualDiv) { income += inf.annualDiv * sh; payers++; }
    for (const u of inf.upcoming || []) up.push({ sym: h.symbol, ...u, est: u.amt * sh });
  }
  up.sort((a, b) => (a.pay || a.ex) < (b.pay || b.ex) ? -1 : 1);
  const d = (x) => x ? new Date(x + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }) : '';
  if (!recv.length && !payers && !up.length) return '';
  return `<div class="div-card">
    <div class="div-h">💵 Dividends</div>
    <div class="div-stats">
      <div><span class="k">This year</span><b>${recv.length ? fmtMoney(ytd) : '—'}</b></div>
      <div><span class="k">Last 12 months</span><b>${recv.length ? fmtMoney(ttm) : '—'}</b></div>
      <div><span class="k">Est. per year</span><b>${payers ? fmtMoney(income) : '—'}</b></div>
    </div>
    ${up.length ? `<div class="div-up">${up.slice(0, 4).map(u => `<div class="div-row"><span class="lg-sym">${esc(u.sym)}</span><span class="k">ex ${d(u.ex)}${u.pay ? ' · paid ' + d(u.pay) : ''}</span><b>~${fmtMoney(u.est)}</b></div>`).join('')}</div>` : ''}
    ${!recv.length ? '<p class="alloc-note">Import your Fidelity history to see dividends you\'ve received.</p>' : ''}
  </div>`;
}

// ---------- overnight moves view (moon button) ----------
function untilOvernight() {
  // minutes until the next overnight session opens (8 PM ET, Sun-Thu)
  for (let m = 1; m <= 7 * 1440; m += 1) {
    const d = new Date(Date.now() + m * 60000);
    const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', minute: 'numeric', hour12: false }).formatToParts(d);
    const get = (t) => (parts.find(x => x.type === t) || {}).value;
    const mins = (+get('hour') % 24) * 60 + +get('minute'), wd = get('weekday');
    if (mins === 1200 && !['Fri', 'Sat'].includes(wd)) return m;
  }
  return null;
}
function renderNight(list) {
  const el = $('night');
  const rows = list.map(h => {
    const q = quotes[h.symbol];
    if (!q || q.price == null || q.extSession !== 'overnight' || q.extPrice == null) return { h, q, on: null };
    const sh = +h.shares || 0, chg = q.extPrice - q.price;
    return { h, q, on: { price: q.extPrice, chg, pct: q.price ? chg / q.price : 0, gain: sh * chg, base: sh * q.price } };
  });
  const have = rows.filter(r => r.on);
  if (!have.length) {
    let why;
    if (!store.hasAlpaca) why = 'To see overnight moves, add your free Alpaca keys in <b>Settings → Overnight Prices</b>.';
    else if (clockSession() !== 'overnight') {
      const m = untilOvernight();
      why = `Overnight trading runs Sunday 8 PM to Friday 4 AM ET.${m ? ` Next session opens in <b>${m >= 1440 ? Math.floor(m / 1440) + 'd ' : ''}${Math.floor(m % 1440 / 60)}h ${m % 60}m</b>.` : ''}`;
    } else why = overnightError ? '⚠ ' + esc(overnightError) : 'Waiting for overnight prices…';
    el.innerHTML = `<div class="night-empty">🌙<p>${why}</p></div>`;
    return;
  }
  const gain = have.reduce((a, r) => a + r.on.gain, 0), base = have.reduce((a, r) => a + r.on.base, 0);
  // biggest dollar effect on your portfolio first, whether up or down
  have.sort((a, b) => Math.abs(b.on.gain) - Math.abs(a.on.gain) || a.h.symbol.localeCompare(b.h.symbol));
  const worth = rows.reduce((a, r) => a + (+r.h.shares || 0) * (r.q?.price || 0), 0);
  const missing = rows.filter(r => !r.on).sort((a, b) => (+b.h.shares || 0) * (b.q?.price || 0) - (+a.h.shares || 0) * (a.q?.price || 0));
  const asOf = Math.max(...have.map(r => r.q.extTime || 0));
  el.innerHTML = `
    <div class="night-sum">
      <div><span class="k">Overnight · Individual + Roth IRA</span>
        <b class="${cls(gain)}">${fmtSigned(gain)}</b> <span class="${cls(gain)}">${fmtArrowPct(base ? gain / base : 0)}</span></div>
      <span class="night-asof">vs 4 PM close${asOf ? ' · ' + new Date(asOf).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : ''}</span>
    </div>
    ${nightBars(have)}
    ${missing.map(r => `
      <div class="nb-na tap" data-sym="${esc(r.h.symbol)}">
        <span class="n-sym">${esc(r.h.symbol)}</span>
        <i>${/^[A-Z]{4}X$/.test(r.h.symbol) ? 'Fund, no overnight trading' : 'No overnight quote'}</i>
        <span>—</span>
      </div>`).join('')}`;
}
// one bar per stock: how many dollars it added to (right) or took from (left) your portfolio overnight
function nightBars(have) {
  const pos = Math.max(0, ...have.map(r => r.on.gain)), neg = Math.max(0, ...have.map(r => -r.on.gain));
  const raw = Math.max(pos, neg) / 3 || 1, mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map(m => m * mag).find(v => v >= raw);
  const hi = Math.max(step, Math.ceil(pos / step) * step), lo = Math.max(neg ? Math.ceil(neg / step) * step : 0, pos ? step * (hi / step > 4 ? 1 : 0.5) : step);
  const span = hi + lo, x = (v) => ((v + lo) / span) * 100, zero = x(0);
  const ticks = []; for (let v = -Math.floor(lo / step) * step; v <= hi + 1e-9; v += step) ticks.push(v);
  const money = (v) => (v < 0 ? '−$' : v > 0 ? '+$' : '$') + Math.abs(v).toFixed(step < 1 ? 2 : 0);
  return `
    <div class="nb-head"><span>Stock</span><span>Contribution (USD)</span><span>Overnight</span></div>
    ${have.map(r => {
      const g = r.on.gain, w = Math.abs(x(g) - zero), left = Math.min(x(g), zero), inside = w > 22;
      const lbl = `<em class="${inside ? 'in' : 'out'}">${fmtSigned(g)}</em>`;
      return `<div class="nb-row tap" data-sym="${esc(r.h.symbol)}">
        <span class="n-sym">${esc(r.h.symbol)}</span>
        <div class="nb-track"><i class="nb-zero" style="left:${zero}%"></i>
          <div class="nb-bar ${g < 0 ? 'neg' : 'pos'}" style="left:${left}%;width:${Math.max(w, .6)}%">${inside ? lbl : ''}</div>
          ${inside ? '' : `<span class="nb-out ${g < 0 ? 'neg' : 'pos'}" style="${g < 0 ? `right:${100 - left}%` : `left:${left + w}%`}">${lbl}</span>`}
        </div>
        <span class="${cls(r.on.pct)}">${fmtPct(r.on.pct)}</span>
      </div>`;
    }).join('')}
    <div class="nb-axis"><span></span><div class="nb-ticks">${ticks.map(v => `<span style="left:${x(v)}%">${money(v)}</span>`).join('')}</div><span></span></div>`;
}

// ---------- portfolio history ----------
let histRequest = 0, histAt = 0, histKey = '';
function histScopeValue(entry, scope) { return scope === 'total' ? entry.t : scope === 'individual' ? entry.i : entry.r; }

function recordHistory() {
  const hs = allHoldings();
  if (!hs.length || !hs.every(h => !errors[h.symbol] && quotes[h.symbol]?.price != null && (!quotes[h.symbol].currency || quotes[h.symbol].currency==='USD'))) return;
  const lastTrade = Math.max(...hs.map(h => quotes[h.symbol].time || 0));
  if (!lastTrade) return;
  const d = etDate(new Date(lastTrade));
  const ind = totals(store.accounts.individual || []).value, roth = totals(store.accounts.roth || []).value;
  const entry = { d, t: +(ind + roth).toFixed(2), i: +ind.toFixed(2), r: +roth.toFixed(2) };
  const hist = (store.history || []).slice();
  const idx = hist.findIndex(e => e.d === d);
  const prev = idx >= 0 ? hist[idx] : null;
  if (prev && Math.abs(prev.t - entry.t) < 0.01 && prev.i === entry.i) return;
  if (idx >= 0) hist[idx] = entry; else { hist.push(entry); hist.sort((a, b) => a.d < b.d ? -1 : 1); }
  store.history = hist.slice(-2500);
  if (!prev || Date.now() - (recordHistory.savedAt || 0) > 120000) {
    recordHistory.savedAt = Date.now();
    api.setStore({ history: store.history }).then(s => { store = s; });
  }
}

async function estimateHistory(range, scope) {
  // value of your *current* shares over time, from each stock's price history
  // (with imported Fidelity history: the shares you actually held each day, including stocks you've since sold)
  const sets = scope === 'total' ? allHoldings() : (store.accounts[scope] || []);
  const shares = {};
  for (const h of sets) shares[h.symbol] = (shares[h.symbol] || 0) + (+h.shares || 0);
  const held = sharesOverTime(scope, shares);
  const syms = held.syms(Date.now() - ({ '1mo': 31, '3mo': 92, '1y': 366, '5y': 1830, ytd: (Date.now() - ytdStart()) / 864e5 + 1 }[range] || 366) * 864e5);
  const fetchRange = range === '5y' ? 'py5' : 'py1';
  const charts = await Promise.all(syms.map(s => getChart(s, fetchRange, 30 * 60 * 1000).catch(() => null)));
  if (charts.some(c=>c?.currency && c.currency!=='USD')) return [];
  const byDate = new Map();   // date -> {sym: close}
  charts.forEach((c, i) => {
    if (!c) return;
    for (const p of c.points) {
      const d = etDate(new Date(p.t));
      if (!byDate.has(d)) byDate.set(d, {});
      byDate.get(d)[syms[i]] = p.v;
    }
  });
  const dates = [...byDate.keys()].sort();
  const last = {};
  const out = [];
  for (const d of dates) {
    Object.assign(last, byDate.get(d));
    const t = MM.marketTime(d);
    const v = syms.reduce((a,s)=>{
      const qty = held.at(s,t);
      return qty ? a + qty * (last[s] ?? NaN) : a;
    },0);
    if (Number.isFinite(v)) out.push({d,v});
  }
  const firstHeld = out.findIndex(p => p.v > 0);
  return firstHeld > 0 ? out.slice(firstHeld - 1) : out;
}

async function renderHist(force) {
  const scope = store.histScope === 'acct' && !isWatchTab() ? store.activeAccount : 'total';
  const range = store.histRange || '3mo';
  const key = [scope,range,pcHoldKey(),(store.trades||[]).length,(store.dividends||[]).length,store.showMarkers].join('|');
  if (!force && key === histKey && Date.now() - histAt < 60000 && $('hist').innerHTML) return;
  const request = ++histRequest;
  histKey = key; histAt = Date.now();
  const el = $('hist');
  if (!el.querySelector('.hist-chart')) el.innerHTML = '<div class="chart-empty">Loading history…</div>';
  try {
    const rows = scope==='total' ? allHoldings() : (store.accounts[scope] || []);
    const usd = !rows.some(h=>quotes[h.symbol]?.currency && quotes[h.symbol].currency!=='USD');
    const est = usd ? await estimateHistory(range, scope) : [];
    if (request!==histRequest || key!==histKey) return;
    const rec = (store.history || []).map(e => ({ d: e.d, v: histScopeValue(e, scope) })).filter(e => e.v != null);
    const recMap = new Map(rec.map(e => [e.d, e.v]));
    const merged = new Map(est.map(e => [e.d, e.v]));
    for (const [d, v] of recMap) merged.set(d, v);
    // today's live value
    const liveVal = scope === 'total' ? totals(allHoldings()).value : totals(store.accounts[scope] || []).value;
    if (usd && liveVal && rows.every(h=>quotes[h.symbol]?.price && !errors[h.symbol])) merged.set(etDate(), liveVal);
    const days = { '1mo': 31, '3mo': 92, '1y': 366, '5y': 1830 }[range];
    const sorted = [...merged].sort((a, b) => a[0] < b[0] ? -1 : 1);
    let cutoff = etDate(new Date(Date.now() - (days || 0) * 864e5));
    if (range === 'ytd') { const y0 = etDate().slice(0, 4) + '-01-01', prior = sorted.filter(([d]) => d < y0).pop(); cutoff = prior ? prior[0] : y0; }   // from last year's final close
    const pts = sorted.filter(([d]) => d >= cutoff)
      .map(([d, v]) => ({ t: MM.marketTime(d), v }));
    const firstRec = rec.length ? rec[0].d : null;
    const HA = pts.length > 1 ? flowAdjust(scope, pts) : null;
    const chg = HA ? HA.mkt[pts.length - 1] : null;
    const chgPct = HA ? HA.ret[pts.length - 1] : null;
    const scopeName = scope === 'total' ? 'Total portfolio' : ACCT_LABEL[scope];
    const historyEvents=MM.events(store.trades||[],store.dividends||[],null,scope);
    el.innerHTML = `
      <div class="hist-top">
        <div class="seg sm" id="hScope"><button data-s="total">Total</button><button data-s="acct">${esc(ACCT_LABEL[store.activeAccount] || 'Account')}</button></div>
        <div class="rseg sm" id="hRange"><button data-r="1mo">1M</button><button data-r="3mo">3M</button><button data-r="ytd">YTD</button><button data-r="1y">1Y</button><button data-r="5y">5Y</button></div>
      </div>
      <div class="hist-chg">${esc(scopeName)}: ${tradesFor(scope).length ? `return <b class="${cls(chgPct)}">${fmtPct(chgPct)}</b>` : `<b class="${cls(chg)}">${fmtSigned(chg)} (${fmtPct(chgPct)})</b>`} ${{ '1mo': 'over 1 month', '3mo': 'over 3 months', ytd: 'this year', '1y': 'over 1 year', '5y': 'over 5 years' }[range]}</div>
      <div class="hist-chart d-chart"></div>
      <p class="alloc-note">${firstRec ? `Recorded daily since ${new Date(firstRec + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}. ` : ''}${tradesFor(scope).length ? `Uses your imported Fidelity buys and sells (${tradesFor(scope).length}). Returns are time-weighted. Incomplete imports can affect the result.` : (!firstRec || firstRec > cutoff ? 'Earlier values are estimated from your current shares. Import your Fidelity history in Settings → Holdings to improve these estimates.' : '')}</p>`;
    el.querySelectorAll('#hScope button').forEach(b => {
      b.classList.toggle('on', (b.dataset.s === 'total') === (scope === 'total'));
      b.onclick = async () => { store = await api.setStore({ histScope: b.dataset.s }); renderHist(true); };
    });
    el.querySelectorAll('#hRange button').forEach(b => {
      b.classList.toggle('on', b.dataset.r === range);
      b.onclick = async () => { store = await api.setStore({ histRange: b.dataset.r }); renderHist(true); };
    });
    const up = chgPct == null || chgPct >= 0;
    drawChart(el.querySelector('.hist-chart'), {
      pts, events:historyEvents, color: up ? RH_UP : RH_DOWN, height: 150,
      fmtT: (t) => new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
    });
  } catch (e) {
    if (request!==histRequest || key!==histKey) return;
    el.innerHTML = `<div class="chart-empty">Couldn't load history: ${esc(e.message || e)}</div>`;
  }
}

document.querySelectorAll('#viewSeg button').forEach(b => b.onclick = async () => {
  $('listWrap').scrollTop=0;
  store = await api.setStore({ view: b.dataset.view });
  histKey = '';
  render();
});

// ---------- "Live · updated 3s ago" ----------
function tickUpdated() {
  const el = $('updated');
  const invalid = allSymbols().filter(s=>errors[s]);
  if (invalid.length) {
    el.textContent = invalid.length===allSymbols().length ? (lastUpdate?'Cached':'Offline') : 'Partial';
    el.style.color = 'var(--red)';
    el.title='Retry in the header · '+invalid.join(', ');
    return;
  }
  el.title='Last successful refresh';
  if (!lastUpdate) { el.textContent = allSymbols().length ? 'Connecting…' : ''; el.style.color = ''; return; }
  const secs = Math.round((Date.now() - lastUpdate) / 1000);
  const fast = currentSession() !== 'closed';
  const expected = fast ? (+store.refreshSeconds || 2) : CLOSED_SECS;
  const stale = secs > expected * 3 + 10;
  const ago = secs < 60 ? `${secs}s ago` : `${Math.floor(secs / 60)}m ago`;
  el.textContent = (stale?'Stale · ':'↻ ') + ago;
  el.style.color = stale ? 'var(--red)' : '';
}
setInterval(() => { if (store && !editing) tickUpdated(); }, 1000);

// US market hours by the clock (Eastern Time), used alongside what Yahoo reports
function clockSession() {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', weekday: 'short', hour: 'numeric', minute: 'numeric', hour12: false }).formatToParts(new Date());
  const get = (t) => (parts.find(x => x.type === t) || {}).value;
  const wd = get('weekday');
  const mins = (+get('hour') % 24) * 60 + +get('minute');
  if (wd === 'Sat') return 'closed';
  if (wd === 'Sun') return mins >= 1200 ? 'overnight' : 'closed';   // overnight opens Sunday 8 PM
  if (mins < 240) return 'overnight';                               // 12 - 4 AM, Mon-Fri
  if (mins < 570) return 'pre';                                     // 4:00 - 9:30 AM
  if (mins < 960) return 'open';                                    // 9:30 AM - 4:00 PM
  if (mins < 1200) return 'post';                                   // 4:00 - 8:00 PM
  return wd === 'Fri' ? 'closed' : 'overnight';                     // 8 PM - midnight, Mon-Thu
}
function currentSession() {
  const qs = Object.values(quotes);
  if (store.hasAlpaca && clockSession() === 'overnight') return 'overnight';
  for (const s of ['open', 'pre', 'post']) if (qs.some(q => q.session === s)) return s;
  const c = clockSession();
  if (c === 'overnight' && !store.hasAlpaca) return 'closed';   // no overnight data source set up
  return c;
}

// ---------- appearance choices (Settings → Appearance) ----------
const LOOK_DEFAULTS = { accent: 'violet', gain: 'classic', art: true, text: 'm', density: 'comfy',
  dayLine: true, statDay: true, statLife: true, statExt: true, flash: true,
  tabInsights: true, tabAlloc: true, tabHist: true, tabNight: true, logos: true, names: true };
const look = () => ({ ...LOOK_DEFAULTS, ...((store && store.look) || {}) });
const GAIN_COLORS = { classic: ['#33edb1', '#ff7468'], cb: ['#5aa9ff', '#ffa24c'] };
function lookClasses(L) {
  return ['acc-' + L.accent, 'gain-' + L.gain, L.art ? '' : 'no-art', 'txt-' + L.text, L.density === 'dense' ? 'dense' : '',
    L.dayLine ? '' : 'no-dayline', L.statDay ? '' : 'no-stat-day', L.statLife ? '' : 'no-stat-life',
    L.statExt ? '' : 'no-stat-ext', L.flash ? '' : 'no-flash', L.logos ? '' : 'no-logos', L.names ? '' : 'no-names',
    ...Object.entries(VIEW_TAB).filter(([, k]) => !L[k]).map(([v]) => 'no-tab-' + v)].filter(Boolean);
}
function applyLayout() {
  const w = $('widget');
  const W = window.innerWidth, H = window.innerHeight;
  const compact = !overlay && (W < 300 || H < 230);
  const tiny = compact && H < 190;
  w.className = ['widget',
    store.theme === 'oled' ? 'theme-oled' : '',
    store.locked ? 'locked locked-size' : '',
    W < 330 ? 'narrow' : '',
    compact ? 'compact' : '', compact && H < 270 ? 'short' : '', tiny ? 'tiny' : '', ...lookClasses(look())].filter(Boolean).join(' ');
  [RH_UP, RH_DOWN] = GAIN_COLORS[look().gain] || GAIN_COLORS.classic;
}
window.addEventListener('resize', () => {
  if (!store) return;
  applyLayout();
  if (overlay === 'detail') { detailChartAt = 0; loadDetailChart(); }
  else if (currentView() === 'hist') { histKey = ''; render(); }
  else if (!overlay && currentView()==='list') { pcHover=false; renderPChart(); }
});

// ---------- price alerts ----------
function checkAlerts() {
  const alerts = store.alerts || [];
  if (!alerts.length) return;
  let changed = false;
  const today = etDate();
  for (const a of alerts) {
    const q = quotes[a.symbol];
    if (!a.active || !q || errors[a.symbol] || q.price == null) continue;
    const p = livePrice(q);
    const prev = q.prevClose ?? q.price;
    const pct = prev ? (p - prev) / prev : 0;
    let msg = null;
    if (a.type === 'above' && p >= a.value) msg = `${a.symbol} rose above ${fmtMoney(a.value)} — now ${fmtMoney(p)}`;
    else if (a.type === 'below' && p <= a.value) msg = `${a.symbol} fell below ${fmtMoney(a.value)} — now ${fmtMoney(p)}`;
    else if (a.type === 'move' && Math.abs(pct * 100) >= a.value && a.firedDay !== today)
      msg = `${a.symbol} is ${pct >= 0 ? 'up' : 'down'} ${Math.abs(pct * 100).toFixed(2)}% today — ${fmtMoney(p)}`;
    if (!msg) continue;
    changed = true;
    if (a.type === 'move') a.firedDay = today; else { a.active = false; a.firedAt = Date.now(); }
    api.notify('Stock Alert: ' + a.symbol, msg);
    toast('🔔 ' + msg);
  }
  if (changed) api.setStore({ alerts }).then(s => { store = s; render(); });
}

function alertText(a) {
  if (a.type === 'above') return `Rises above ${fmtMoney(a.value)}`;
  if (a.type === 'below') return `Falls below ${fmtMoney(a.value)}`;
  return `Moves ±${a.value}% in a day`;
}
async function removeAlert(id) {
  store = await api.setStore({ alerts: (store.alerts || []).filter(a => a.id !== id) });
  renderAlertLists();
  render();
}
async function rearmAlert(id) {
  store = await api.setStore({ alerts: (store.alerts || []).map(a => a.id === id ? { ...a, active: true, firedAt: null } : a) });
  renderAlertLists();
}
function alertItems(list) {
  if (!list.length) return '<div class="muted-note">No alerts yet.</div>';
  return list.map(a => `<div class="al-row ${a.active ? '' : 'done'}">
      <span class="al-sym">${esc(a.symbol)}</span><span class="al-txt">${esc(alertText(a))}</span>
      ${a.active ? '' : `<button class="link-btn sm" data-rearm="${a.id}">Re-arm</button>`}
      <button class="del" data-del="${a.id}" title="Delete">✕</button></div>`).join('');
}
function wireAlertButtons(root) {
  root.querySelectorAll('[data-del]').forEach(b => b.onclick = () => removeAlert(b.dataset.del));
  root.querySelectorAll('[data-rearm]').forEach(b => b.onclick = () => rearmAlert(b.dataset.rearm));
}
function renderAlertLists() {
  if (overlay === 'detail' && detailSym) {
    $('dAlerts').innerHTML = alertItems((store.alerts || []).filter(a => a.symbol === detailSym));
    wireAlertButtons($('dAlerts'));
  }
  if (overlay === 'edit') {
    $('edAlerts').innerHTML = alertItems(store.alerts || []) + '<div class="muted-note">Add alerts by tapping a stock.</div>';
    wireAlertButtons($('edAlerts'));
  }
}

$('aType').onchange = () => { $('aVal').placeholder = $('aType').value === 'move' ? '%' : '$'; };
$('aAdd').onclick = async () => {
  const type = $('aType').value;
  const value = parseFloat($('aVal').value.replace(/[$,%\s]/g, ''));
  const msg = $('aMsg'); msg.className = 'ed-msg'; msg.textContent = '';
  if (!(value > 0)) { msg.textContent = type === 'move' ? 'Enter a percent, like 5.' : 'Enter a price, like 150.'; return; }
  const q = quotes[detailSym];
  if (q && type === 'above' && livePrice(q) >= value) { msg.textContent = `It's already above ${fmtMoney(value)}.`; return; }
  if (q && type === 'below' && livePrice(q) <= value) { msg.textContent = `It's already below ${fmtMoney(value)}.`; return; }
  const a = { id: Date.now().toString(36) + Math.random().toString(36).slice(2, 6), symbol: detailSym, type, value, active: true };
  store = await api.setStore({ alerts: [...(store.alerts || []), a] });
  $('aVal').value = '';
  msg.className = 'ed-msg ok'; msg.textContent = 'Alert added. You\'ll get a notification when it hits.';
  renderAlertLists();
};

// ---------- detail view (tap a stock) ----------
async function enterOverlay(kind, minW, minH) {
  overlay = kind;
  editing = kind === 'edit';
  api.setEditing(true);
  preOverlayBounds = await api.getBounds();
  $('front').hidden = true;
  $('back').hidden = kind !== 'edit';
  $('detail').hidden = kind !== 'detail';
  applyLayout();
  if (preOverlayBounds) api.setBounds({ width: Math.max(minW, preOverlayBounds.width), height: Math.max(minH, preOverlayBounds.height), keepOnScreen: true });
}
function exitOverlay() {
  overlay = null; editing = false;
  $('back').hidden = true; $('detail').hidden = true; $('front').hidden = false;
  if (preOverlayBounds) api.setBounds({ width: preOverlayBounds.width, height: preOverlayBounds.height });
  setTimeout(() => { if(!overlay)api.setEditing(false); }, 500);
  applyLayout();
  render();
}

async function openDetail(sym) {
  if (!sym) return;
  detailSym = sym; detailChartAt = 0; detailRngHtml = '';
  for (const id of ['dChart','dStats','dVal','dPos','dActivity']) $(id).innerHTML='';
  $('aMsg').textContent = ''; $('aVal').value = '';
  await enterOverlay('detail', 380, 660);
  $('detail').querySelector('.d-body').scrollTop = 0;
  updateDetail();
  renderAlertLists();
  loadDetailChart();
}

function updateDetail() {
  const sym = detailSym, q = quotes[sym];
  $('dSym').textContent = sym;
  $('dName').textContent = (errors[sym] && q ? 'Cached · ' : '') + (q ? q.name : '');
  const onWatch = watchlist().includes(sym);
  $('dWatch').textContent = onWatch ? '★' : '☆';
  $('dWatch').title = onWatch ? 'Remove from Watchlist' : 'Add to Watchlist';
  $('dWatch').classList.toggle('on', onWatch);
  if (!q || q.price == null) { $('dRange52').innerHTML = ''; $('dPrice').textContent = errors[sym] || '…'; $('dChg').textContent = ''; $('dExt').textContent = ''; return; }
  const prev = q.prevClose ?? q.price, chg = q.price - prev, pct = prev ? chg / prev : 0;
  $('dPrice').textContent = fmtMoney(q.price, q.currency);
  $('dChg').innerHTML = `<span class="${cls(chg)}">${fmtSigned(chg)} (${fmtPct(pct)})</span> <span class="muted">today</span>` + detailRngHtml;
  $('dExt').innerHTML = q.extPrice != null
    ? `<span class="ext-lbl">${extLabel(q.extSession)}</span> ${fmtMoney(q.extPrice)} <span class="${cls(q.extPrice - q.price)}">${fmtSigned(q.extPrice - q.price)} (${fmtPct((q.extPrice - q.price) / q.price)})</span>` : '';
  const stat = (k, v) => `<div><span class="k">${k}</span><b>${v}</b></div>`;
  $('dRange52').innerHTML = range52Bar(q);
  $('dStats').innerHTML = [
    stat('Prev close', fmtMoney(prev)),
    stat('Volume', fmtBig(q.volume)),
    stat('Day range', q.dayLow != null ? `${fmtMoney(q.dayLow)} – ${fmtMoney(q.dayHigh)}` : '—'),
    range52(q) ? '' : stat('52-wk range', q.wkLow != null ? `${fmtMoney(q.wkLow)} – ${fmtMoney(q.wkHigh)}` : '—')
  ].join('');
  $('dVal').innerHTML = valuationHtml(sym, q);
  if (!zacksMap[sym] && !zacksAsked[sym]) loadZacks(sym);

  const pos = positionsFor(sym);
  if (!pos.length) { $('dPos').innerHTML = ''; return; }
  const all = pos.map(p => ({ ...p, s: positionStats(p.h) }));
  const block = (title, sh, value, avg, day, life, lifePct) => `
    <div class="pos-card">
      <div class="pos-h">${esc(title)}</div>
      <div class="d-grid">
        ${stat('Shares', +sh.toFixed(4))}${stat('Market value', fmtMoney(value))}
        ${stat('Avg cost', avg != null ? fmtMoney(avg) : '—')}
        ${stat('Today', `<span class="${cls(day)}">${fmtSigned(day)}</span>`)}
        ${stat('Open P&L', life != null ? `<span class="${cls(life)}">${fmtSigned(life)} (${fmtPct(lifePct)})</span>` : 'add avg cost')}
      </div></div>`;
  let html = '<div class="d-sec-h">Your Position</div>';
  for (const p of all) {
    if (!p.s) continue;
    html += block(ACCT_LABEL[p.acct], p.s.shares, p.s.value, costOf(p.h), p.s.dayGain, p.s.lifeGain, p.s.lifePct);
  }
  if (all.length > 1 && all.every(p => p.s)) {
    const t = totals(all.map(p => p.h));
    const sh = all.reduce((a, p) => a + p.s.shares, 0);
    const known = all.every(p => p.s.costBasis != null);
    html += block('Both accounts', sh, t.value, known ? all.reduce((a, p) => a + p.s.costBasis, 0) / sh : null, t.dayGain, t.lifeGain, t.lifePct);
  }
  $('dPos').innerHTML = html;
}

function avgCostFor(sym) {
  const pos = positionsFor(sym).filter(p => costOf(p.h) != null);
  const sh = pos.reduce((a, p) => a + (+p.h.shares || 0), 0);
  return sh ? pos.reduce((a, p) => a + (+p.h.shares || 0) * costOf(p.h), 0) / sh : null;
}

async function loadDetailChart() {
  if (overlay !== 'detail') return;
  const sym = detailSym, range = detailRange;
  document.querySelectorAll('#dRanges button').forEach(b => b.classList.toggle('on', b.dataset.r === range));
  const el = $('dChart');
  if (!el.querySelector('svg')) el.innerHTML = '<div class="chart-empty">Loading chart…</div>';
  try {
    const data = await getChart(sym, range, range === '1d' ? 30000 : range === '5d' ? 120000 : 600000);
    if (overlay !== 'detail' || sym !== detailSym || range !== detailRange) return;
    detailChartAt = Date.now();
    let pts = data.points.slice();
    // 8 PM to 4 AM: overnight prices from Alpaca, so the line follows the price all night instead of jumping straight across
    if ((range === '1d' || range === '5d') && pts.length) pts = await withOvernight(sym, range, pts);
    if (overlay !== 'detail' || sym !== detailSym || range !== detailRange) return;
    const q = quotes[sym];
    if (range==='1d' && q && !errors[sym] && livePrice(q)>0 && pts.length && pts.at(-1).v!==livePrice(q)) {
      const time = q.extPrice!=null ? q.extTime : q.time;
      if (time && time>=pts.at(-1).t) pts.push({t:Math.max(pts.at(-1).t+1,time),v:livePrice(q)});
    }
    const base = range === '1d' ? (data.prevClose ?? q?.prevClose) : range === 'ytd' ? (data.prevClose ?? null) : null;   // YTD: from last year's final close
    const first = base ?? (pts[0] && pts[0].v);
    const up = pts.length ? pts[pts.length - 1].v >= first : true;
    // one cost line per account (Roth and Individual keep their own cost)
    const refs = [];
    const costs = positionsFor(sym).filter(p => costOf(p.h) != null && +p.h.shares > 0);
    const COST_COLOR = { individual: '#ffd60a', roth: '#64d2ff' };
    for (const p of costs) refs.push({ v: costOf(p.h), label: (costs.length > 1 ? ACCT_LABEL[p.acct] + ' cost ' : 'Your cost ') + fmtMoney(costOf(p.h)), color: COST_COLOR[p.acct] || '#ffd60a' });
    for (const a of activeAlerts(sym)) if (a.type !== 'move') refs.push({ v: a.value, label: '🔔 ' + fmtMoney(a.value), color: '#bf8cff' });
    const intraday = range === '1d' || range === '5d';
    drawChart(el, {
      events: Insights.detailActivity(sym,pts,range==='5y'), weekly:range==='5y',
      zoomKey: sym + range, pts, base, refs, color: up ? RH_UP : RH_DOWN, height: 180,
      fmtT: (t) => intraday
        ? new Date(t).toLocaleString('en-US', { weekday: range === '5d' ? 'short' : undefined, hour: 'numeric', minute: '2-digit' })
        : new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
    });
    // range change in %
    detailRngHtml = '';
    if (!intraday && pts.length > 1) {
      const from = range === 'ytd' && base ? base : pts[0].v, c = pts[pts.length - 1].v - from;
      detailRngHtml = ` <span class="rng-chg ${cls(c)}">${fmtPct(c / from)} ${range === 'ytd' ? 'this year' : 'past ' + $('dRanges').querySelector('.on').textContent}</span>`;
    }
    updateDetail();
  } catch (e) {
    if (sym!==detailSym || range!==detailRange) return;
    $('dActivity').innerHTML='';
    if (overlay!=='detail' || sym!==detailSym || range!==detailRange) return;
    $('dActivity').innerHTML='';
    el.innerHTML = `<div class="chart-empty">Couldn't load chart: ${esc(e.message || e)}</div>`;
  }
}

document.querySelectorAll('#dRanges button').forEach(b => b.onclick = () => {
  $('dChart').innerHTML=''; $('dActivity').innerHTML='';
  detailRange = b.dataset.r; detailChartAt = 0; detailRngHtml = ''; updateDetail(); loadDetailChart();
});
$('dBack').onclick = () => { detailSym = null; exitOverlay(); };
$('dWatch').onclick = async () => {
  const w = watchlist();
  store = await api.setStore({ watchlist: w.includes(detailSym) ? w.filter(s => s !== detailSym) : [...w, detailSym] });
  updateDetail();
};

// ---------- polling ----------
async function refresh() {
  const started=performance.now();
  loadExtras().catch(() => {});
  clearTimeout(timer);
  if (fetching) return;
  fetching = true;
  const syms = allSymbols();
  if (detailSym && !syms.includes(detailSym)) syms.push(detailSym);
  try {
    if (syms.length) {
      // Start the two live feeds together instead of adding their latencies.
      const overnight=store.hasAlpaca && clockSession()==='overnight' && api.fetchOvernight
        ? api.fetchOvernight(syms).then(data=>({data}),error=>({error})) : null;
      const res = await api.fetchQuotes(syms).catch(()=>[]);
      const results = new Map((res || []).map(r=>[r.symbol,r]));
      let okCount = 0;
      for (const sym of syms) {
        const r=results.get(sym);
        if (r?.ok && Number.isFinite(r.data?.price) && r.data.price>0) {
          const next=r.data, old=quotes[sym];
          // A missing bar on a subsequent poll must not undo a more recent
          // quote. A new regular session always displaces overnight prices.
          if (next.session!=='open' && old?.extTime>Math.max(next.time||0,next.extTime||0)
              && old.extPrice>0 && Date.now()-old.extTime<12*3600e3) {
            next.extTime=old.extTime; next.extSession=old.extSession; next.extPrice=old.extPrice;
          }
          if (next.session==='open' || livePrice(next)!==next.extPrice) {
            next.extTime=null; next.extSession=null; next.extPrice=null;
          }
          quotes[sym] = next; delete errors[sym]; okCount++;
        } else errors[sym] = r?.error || 'No quote';
      }
      if (okCount===syms.length) lastUpdate=Date.now();
      if (overnight) {
        const result=await overnight;
        if (clockSession()==='overnight') applyOvernight(result);
      }
    }
  } catch { for (const sym of syms) errors[sym]='Offline'; }
  fetching = false;
  checkAlerts();
  recordHistory();
  if (!editing) render();
  if (overlay === 'detail' && detailRange === '1d' && Date.now() - detailChartAt > 60000) loadDetailChart();
  const secs = currentSession() !== 'closed' ? (+store.refreshSeconds || 2) : CLOSED_SECS;
  timer = setTimeout(refresh, MM.pollDelay(secs,performance.now()-started));
}

// ---------- overnight prices (Alpaca) ----------
let overnightError = null;
function applyOvernight({data:on,error}) {
  try {
    if (error) throw error;
    const now=Date.now();
    const start=MM.marketTime(tradeDay(now),20)-864e5;
    overnightError = null;
    for (const [sym, o] of Object.entries(on)) {
      const q = quotes[sym];
      if (!q || !Number.isFinite(o?.price) || o.price<=0 || !Number.isFinite(o.time) ||
          o.time<Math.max(start,q.time||0,q.extTime||0) || o.time>now+60000) continue;
      q.extPrice = o.price; q.extSession = 'overnight'; q.extTime = o.time; q.session = 'overnight';
      logNight(sym, o.price);
    }
  } catch (e) { overnightError = e?.message || String(e); }
}

// ---------- tabs ----------
async function switchAccount(acct) {
  if (!TAB_LABEL[acct] || acct === store.activeAccount) return;
  $('listWrap').scrollTop=0;
  store = await api.setStore({ activeAccount: acct });
  histKey = '';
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
function toast(text) {
  sizeTip.textContent = text; sizeTip.hidden = false;
  clearTimeout(tipTimer); tipTimer = setTimeout(() => sizeTip.hidden = true, 3500);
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
        if (d.includes('w')) x = st.bx + st.bw - w;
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

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && overlay === 'detail') { detailSym = null; exitOverlay(); return; }
  if (overlay || store.locked || !e.ctrlKey) return;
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
function edRow(h = {}, watch = false) {
  const div = document.createElement('div');
  div.className = 'ed-row' + (watch ? ' watch' : '');
  div.innerHTML = watch
    ? `<input class="sym-in" placeholder="AAPL" maxlength="12" value="${esc(h.symbol || '')}"><span></span><span></span>
       <button class="del" title="Remove">✕</button>`
    : `<input class="sym-in" placeholder="AAPL" maxlength="12" value="${esc(h.symbol || '')}">
       <input class="sh-in" placeholder="10" inputmode="decimal" value="${h.shares ?? ''}">
       <input class="cost-in" placeholder="${(() => { const c = h.symbol && h.shares ? historyCost(h.symbol, +h.shares, edAcct) : null; return c != null ? c.toFixed(2) + ' (from history)' : '150.00 (optional)'; })()}" inputmode="decimal" value="${h.cost ?? ''}">
       <button class="del" title="Remove">✕</button>`;
  div.querySelector('.del').onclick = () => div.remove();
  return div;
}

function readRows() {
  return [...$('edRows').querySelectorAll('.ed-row')].map(r => ({
    el: r,
    symbol: r.querySelector('.sym-in').value.trim().toUpperCase(),
    shares: r.querySelector('.sh-in')?.value.trim() ?? '',
    cost: r.querySelector('.cost-in')?.value.trim() ?? ''
  }));
}
function stashRows() {
  const rows = readRows().filter(r => r.symbol || r.shares || r.cost);
  drafts[edAcct] = edAcct === 'watch' ? rows.map(r => ({ symbol: r.symbol })) : rows.map(({ symbol, shares, cost }) => ({ symbol, shares, cost }));
}
function showEdAccount(acct) {
  edAcct = acct;
  const watch = acct === 'watch';
  document.querySelectorAll('#edTabs button').forEach(b => b.classList.toggle('on', b.dataset.acct === acct));
  $('edHead').innerHTML = watch ? '<span>Ticker</span><span></span><span></span><span></span>' : '<span>Ticker</span><span>Shares</span><span>Avg cost / share</span><span></span>';
  $('importFid').hidden = watch;
  $('addRow').textContent = watch ? '+ Add to watchlist' : '+ Add stock';
  const rows = $('edRows'); rows.innerHTML = '';
  (drafts[acct].length ? drafts[acct] : [{}]).forEach(h => rows.appendChild(edRow(h, watch)));
}
document.querySelectorAll('#edTabs button').forEach(b => b.onclick = () => {
  if (b.dataset.acct === edAcct) return;
  stashRows(); $('edMsg').textContent = ''; showEdAccount(b.dataset.acct);
});

// A title is plain text in the local settings. It never changes account IDs,
 // Discord identity, the app's storage directory or the device's default name.
function cleanPortfolioName(value) {
  if (typeof value!=='string') return '';
  return value.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/g,' ')
    .trim().replace(/\s+/g,' ').slice(0,40).replace(/[\ud800-\udbff]$/,'').trim();
}
function portfolioTitle(value) {
  return cleanPortfolioName(value) || cleanPortfolioName(store?.displayName) || 'Midnight Market';
}
function previewPortfolioName() {
  const value=$('setPortfolioName').value;
  const title=portfolioTitle(value);
  $('namePreview').textContent=title;
  $('namePreview').title=title;
  $('nameCount').textContent=value.length+' / 40';
  $('resetPortfolioName').disabled=!value.length;
}
$('setPortfolioName').oninput=previewPortfolioName;
$('resetPortfolioName').onclick=()=>{
  $('setPortfolioName').value='';
  previewPortfolioName();
  $('setPortfolioName').focus();
};
$('acctTitle').onclick=async()=>{
  if (!store || overlay) return;
  await openEditor(undefined,'appearance');
  $('setPortfolioName').focus({preventScroll:true});
  $('setPortfolioName').select();
};
let openedHoldings=false;
async function openEditor(tab, page) {
  openedHoldings=false;
  $('setPortfolioName').value=cleanPortfolioName(store.portfolioName);
  $('setPortfolioName').placeholder=portfolioTitle('');
  previewPortfolioName();
  drafts = {
    individual: (store.accounts.individual || []).map(h => ({ ...h })),
    roth: (store.accounts.roth || []).map(h => ({ ...h })),
    watch: watchlist().map(symbol => ({ symbol }))
  };
  await enterOverlay('edit', 380, 640);
  showEdAccount(tab || store.activeAccount);
  showSetPage(page || (tab || !allSymbols().length ? 'holdings' : 'home'));
  $('edMsg').textContent = ''; $('edMsg').className = 'ed-msg';
  $('setRefresh').value = String(store.refreshSeconds);
  $('setTop').checked = !!store.alwaysOnTop;
  $('setLock').checked = !!store.locked;
  $('setLogin').checked = !!store.launchAtLogin;
  if (/Mac/.test(navigator.platform) && $('setLoginLabel')) $('setLoginLabel').textContent = 'Open at login';
  $('setAuto').checked = store.autoImport !== false;
  $('setValues').checked = showValues();
  $('set52').checked = show52();
  $('setPChart').checked = showPChart();
  $('setBench').checked = store.showBench !== false;
  $('setMarkers').checked = store.showMarkers !== false;
  $('setSpark').checked = showSpark();
  $('setExt').checked = showExt();
  setLookControls(look()); showLookGroup('style');
  if (setPage === 'appearance') renderLookPreviews();
  if (api.version) api.version().then(v => { const t = /^v/.test(String(v)) ? v : 'v' + v; $('appVer').textContent = t; $('suVer').textContent = 'You have ' + t + ' · updates install by themselves'; }).catch(() => {});
  updateSetSummary();
  $('alpId').value = store.alpacaKeyId || '';
  $('alpSecret').value = '';
  $('alpSecret').placeholder = store.hasAlpaca ? 'Secret Key (saved)' : 'Secret Key';
  $('alpMsg').className = 'alp-msg' + (store.hasAlpaca ? ' ok' : '');
  $('alpMsg').textContent = store.hasAlpaca ? (overnightError ? '⚠ ' + overnightError : 'Connected') : 'Not set up';
  markTheme(store.theme);
  renderAlertLists();
  $('discCode').value = ''; $('discMsg').textContent = ''; $('botMsg').textContent = '';
  renderDiscord();
  renderBot();
}

function validate(list, watch) {
  const out = [], seen = new Set(), problems = [];
  for (const r of list) {
    if (!r.symbol && !String(r.shares ?? '').trim()) continue;
    const symbol = String(r.symbol).trim().toUpperCase();
    if (watch) {
      const bad = { sym: !/^[A-Z0-9.\-^=]{1,12}$/.test(symbol) || seen.has(symbol) };
      if (seen.has(symbol)) problems.push(`${symbol} is listed twice.`);
      if (bad.sym) { problems.push(''); r.bad = bad; continue; }
      seen.add(symbol); out.push(symbol); continue;
    }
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

function settingsPatch() {
  const theme = document.querySelector('#setTheme button.on')?.dataset.theme || store.theme;
  return {
    portfolioName: cleanPortfolioName($('setPortfolioName').value),
    theme,
    refreshSeconds: +$('setRefresh').value,
    alwaysOnTop: $('setTop').checked,
    locked: $('setLock').checked,
    launchAtLogin: $('setLogin').checked,
    autoImport: $('setAuto').checked,
    showValues: $('setValues').checked,
    show52: $('set52').checked,
    showPChart: $('setPChart').checked,
    showBench: $('setBench').checked,
    showMarkers: $('setMarkers').checked,
    showSpark: $('setSpark').checked,
    showExt: $('setExt').checked,
    look: readLook()
  };
}
async function closeEditor() {
  // Don't reserialize positions or change import dates just to edit the header.
  if (!openedHoldings) {
    store=await api.setStore(settingsPatch());
    exitOverlay();
    refresh();
    return;
  }
  const visible = readRows();
  visible.forEach(r => r.el.querySelectorAll('input').forEach(i => i.classList.remove('bad')));
  const v = validate(visible, edAcct === 'watch');
  if (v.problems.length) {
    visible.forEach(r => {
      if (!r.bad) return;
      if (r.bad.sym) r.el.querySelector('.sym-in').classList.add('bad');
      if (r.bad.sh) r.el.querySelector('.sh-in').classList.add('bad');
      if (r.bad.cost) r.el.querySelector('.cost-in').classList.add('bad');
    });
    $('edMsg').className = 'ed-msg';
    $('edMsg').textContent = v.problems.find(Boolean) || 'Fix the highlighted fields.';
    showSetPage('holdings');
    return;
  }
  stashRows();
  const results = {};
  for (const tab of Object.keys(TAB_LABEL)) {
    const r = validate(drafts[tab], tab === 'watch');
    if (r.problems.length) {
      showEdAccount(tab); showSetPage('holdings');
      $('edMsg').className = 'ed-msg';
      $('edMsg').textContent = `Check the ${TAB_LABEL[tab]} list: ` + (r.problems.find(Boolean) || 'some fields are invalid.');
      return;
    }
    results[tab] = r.out;
  }
  store=await api.setStore({...settingsPatch(),
    accounts:{individual:results.individual,roth:results.roth},watchlist:results.watch});
  const keep = new Set(allSymbols());
  for (const k of Object.keys(quotes)) if (!keep.has(k)) delete quotes[k];
  for (const k of Object.keys(errors)) if (!keep.has(k)) delete errors[k];
  histKey = '';
  exitOverlay();
  refresh();
}

// ---------- settings pages ----------
const SET_TITLES = { home: 'Settings', holdings: 'Holdings', alerts: 'Price Alerts', appearance: 'Appearance', discord: 'Discord', overnight: 'Overnight Prices', general: 'General' };
let setPage = 'home';
function showSetPage(page) {
  if (!SET_TITLES[page]) page = 'home';
  setPage = page;
  document.querySelectorAll('#back .spage').forEach(p => { p.hidden = p.dataset.page !== page; });
  $('setTitle').textContent = SET_TITLES[page];
  $('setBack').hidden = page === 'home';
  $('edTabs').hidden = page !== 'holdings';
  $('setScroll').scrollTop = 0;
  if (page === 'home') updateSetSummary();
  if (page === 'appearance') renderLookPreviews();
  if (page === 'holdings') { openedHoldings=true; updateTradeStat(); }
}
document.querySelectorAll('#back .snav').forEach(b => b.onclick = () => showSetPage(b.dataset.go));
$('setBack').onclick = () => { if (setPage === 'holdings') stashRows(); showSetPage('home'); };
function updateSetSummary() {
  if (setPage === 'holdings') stashRows();
  const n = drafts ? (drafts.individual.filter(h => h.symbol).length + drafts.roth.filter(h => h.symbol).length) : allHoldings().length;
  const on = (store.alerts || []).filter(a => a.active).length;
  const theme = document.querySelector('#setTheme button.on')?.dataset.theme || store.theme;
  $('svHold').textContent = n ? `${n} stock${n === 1 ? '' : 's'}` : 'Add stocks';
  $('svAlerts').textContent = on ? `${on} on` : 'None';
  $('svLook').textContent = theme === 'oled' ? 'OLED Black' : 'Default';
  $('svDisc').textContent = store.discordLinked ? 'Linked' : 'Not linked';
  $('svNight').textContent = store.hasAlpaca ? 'On' : 'Off';
  $('svGen').textContent = `Every ${$('setRefresh').value || store.refreshSeconds}s`;
}
const checkNow = () => { if (api.checkUpdates) { api.checkUpdates(); toast('Checking for updates…'); $('suVer').textContent = 'Checking GitHub for a newer version…'; } };
if ($('chkUpd')) $('chkUpd').onclick = checkNow;
if ($('suBtn')) $('suBtn').onclick = checkNow;

// live previews on the Appearance page (sample stock, your current switches)
const PV_Q = (() => {
  const c = 174.9, p = 178.4, spark = Array.from({ length: 60 }, (_, i) => c + (p - c) * (i / 59) + Math.sin(i / 4) * 1.1);
  return { symbol: 'NVDA', name: 'NVIDIA Corp.', price: p, prevClose: c, extPrice: 179.12, extSession: 'post', extTime: Date.now(),
    currency: 'USD', spark, session: 'open', marketOpen: true, time: Date.now(), wkLow: 98.4, wkHigh: 212.2, dayHigh: 179, dayLow: 174, volume: 2e8 };
})();
function lookDraft() {
  return { showPChart: $('setPChart').checked, showSpark: $('setSpark').checked, show52: $('set52').checked,
    showValues: $('setValues').checked, showExt: $('setExt').checked, look: readLook() };
}
function readLook() {
  const L = {};
  document.querySelectorAll('#back [data-look]').forEach(i => { L[i.dataset.look] = i.checked; });
  document.querySelectorAll('#back [data-lookseg]').forEach(g => { const on = g.querySelector('button.on'); if (on) L[g.dataset.lookseg] = on.dataset.v; });
  return { ...LOOK_DEFAULTS, ...L };
}
function setLookControls(L) {
  document.querySelectorAll('#back [data-look]').forEach(i => { i.checked = !!L[i.dataset.look]; });
  document.querySelectorAll('#back [data-lookseg]').forEach(g => g.querySelectorAll('button').forEach(b => b.classList.toggle('on', b.dataset.v === L[g.dataset.lookseg])));
}
function showLookGroup(g) {
  document.querySelectorAll('#lkTabs button').forEach(b => b.classList.toggle('on', b.dataset.g === g));
  document.querySelectorAll('#back .lk-group').forEach(x => { x.hidden = x.dataset.g !== g; });
}
document.querySelectorAll('#lkTabs button').forEach(b => b.onclick = () => showLookGroup(b.dataset.g));
document.querySelectorAll('#back [data-lookseg] button').forEach(b => b.onclick = () => {
  b.parentElement.querySelectorAll('button').forEach(x => x.classList.toggle('on', x === b));
  renderLookPreviews();
});
document.querySelectorAll('#back [data-look]').forEach(i => i.addEventListener('change', renderLookPreviews));
if ($('lkReset')) $('lkReset').onclick = () => {
  setLookControls(LOOK_DEFAULTS);
  ['setPChart', 'setBench', 'setMarkers', 'setSpark', 'set52', 'setValues', 'setExt'].forEach(id => { $(id).checked = true; });
  markTheme('default'); $('widget').classList.remove('theme-oled');
  renderLookPreviews(); toast('Appearance reset. Select Done to keep it.');
};
function withPreview(patch, fn) {
  const oldStore = store, had = Object.prototype.hasOwnProperty.call(quotes, PV_Q.symbol), oldQ = quotes[PV_Q.symbol];
  store = { ...store, ...patch }; quotes[PV_Q.symbol] = PV_Q;
  try { return fn(); } finally { store = oldStore; if (had) quotes[PV_Q.symbol] = oldQ; else delete quotes[PV_Q.symbol]; }
}
function pvRow(patch) {
  const h = { symbol: PV_Q.symbol, shares: 12, cost: 120 };
  return withPreview(patch, () => holdingRow(h, positionStats(h), 6900));
}
function pvChartSeries() {
  const base = 34335, out = [];
  for (let i = 0; i < 90; i++) out.push({ t: Date.now() - (90 - i) * 60e3, v: base + i * 2.9 + Math.sin(i / 5) * 38 + Math.sin(i / 1.7) * 9 });
  return { pts: out, base };
}
function renderLookPreviews() {
  const d = lookDraft();
  // live preview: the main screen pieces with every switch as it is right now
  const L = d.look, theme = document.querySelector('#setTheme button.on')?.dataset.theme || store.theme;
  const [up] = GAIN_COLORS[L.gain] || GAIN_COLORS.classic;
  const chart = d.showPChart ? '<div class="pv-chart"></div>' : '';
  const tab = (v, t) => `<span class="pvx-tab${v === 'list' ? ' on' : ''}${v !== 'list' && !L[VIEW_TAB[v]] ? ' gone' : ''}">${t}</span>`;
  const stat = (cls, k, amt, pct) => `<div class="pvx-stat ${cls}"><span>${k}</span><b class="up money">${amt}</b><i class="up">${pct}</i></div>`;
  $('pvLive').innerHTML = `<div class="pvx ${theme === 'oled' ? 'theme-oled' : ''} ${lookClasses(L).join(' ')}">
    <div class="pvx-hdr"><div class="pvx-top"><span class="pvx-moon">☾</span><b>${esc(portfolioTitle(cleanPortfolioName($('setPortfolioName').value)))}</b><span class="pvx-pill">● Open</span></div>
      <div class="pvx-bal money">$34,598.20</div>
      <div class="pvx-day">Day open <b class="money">$34,210.44</b></div>
      <div class="pvx-stats">${stat('s-day', 'Today', '+$387.76', '▲ 1.13%')}${stat('s-life', 'Open P&amp;L', '+$4,120.55', '▲ 13.5%')}${stat('s-ext', 'After hours', '+$41.90', '▲ 0.12%')}</div>
    </div>
    <div class="pvx-tabs">${tab('list', 'Holdings')}${tab('insights', 'Insights')}${tab('alloc', 'Allocation')}${tab('hist', 'History')}${tab('night', 'Overnight')}</div>
    ${chart}<div class="pv-rows">${pvRow(d)}</div></div>`;
  if (d.showPChart) { const { pts, base } = pvChartSeries(); rhChart($('pvLive').querySelector('.pv-chart'), { noZoom: true, pts, base, color: up, height: 56, even: true, fmtT: t => new Date(t).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) }); }
  // each card shows just its own piece, always in the "on" look; cards that are off are dimmed
  const { pts, base } = pvChartSeries();
  rhChart($('pvPChart'), { noZoom: true, pts, base, color: RH_UP, height: 50, even: true, fmtT: t => new Date(t).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) });
  $('pvSpark').innerHTML = `<div class="pv-piece">${withPreview({ showSpark: true }, () => sparkSvg(PV_Q))}</div>`;
  $('pv52').innerHTML = `<div class="pv-piece pv-left">${withPreview({ show52: true }, () => range52Line(PV_Q))}</div>`;
  $('pvValues').innerHTML = `<div class="pv-piece pv-left"><div class="sym">NVDA</div><div class="sub">NVIDIA Corp.</div><div class="pos-val"><b>$2,140.80</b> · 12 sh · 31.0%</div></div>`;
  $('pvExt').innerHTML = `<div class="pv-piece pv-ext">${withPreview({ showExt: true }, () => extLine(PV_Q, PV_Q.symbol))}</div>`;
  document.querySelectorAll('#back .tcard').forEach(c => c.classList.toggle('off', !$(c.dataset.for)?.checked));
}
['setPChart', 'setSpark', 'set52', 'setValues', 'setExt'].forEach(id => $(id).addEventListener('change', renderLookPreviews));
$('setRefresh').addEventListener('change', updateSetSummary);

function markTheme(theme) {
  document.querySelectorAll('#setTheme button').forEach(b => b.classList.toggle('on', b.dataset.theme === (theme || 'default')));
}
document.querySelectorAll('#setTheme button').forEach(b => b.onclick = () => {
  markTheme(b.dataset.theme);
  $('widget').classList.toggle('theme-oled', b.dataset.theme === 'oled');
  if (setPage === 'appearance') renderLookPreviews();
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
  if (!r || r.canceled) return;
  if (r.error) { msg.textContent = r.error; return; }
  stashRows();
  const bucketFor = (name, single) => {
    if (/roth/i.test(name)) return 'roth';
    if (/individual|brokerage|joint/i.test(name)) return 'individual';
    return single && edAcct !== 'watch' ? edAcct : 'individual';
  };
  const incoming = {};
  for (const g of r.groups) {
    const b = bucketFor(g.name, r.groups.length === 1);
    incoming[b] = mergeHoldings(incoming[b] || [], g.holdings);
  }
  const parts = [];
  for (const b of Object.keys(incoming)) { drafts[b] = incoming[b]; parts.push(`${incoming[b].length} ${ACCT_LABEL[b]}`); }
  const kept = Object.keys(ACCT_LABEL).filter(b => !incoming[b]);
  showEdAccount(incoming[edAcct] ? edAcct : Object.keys(incoming)[0]);
  msg.className = 'ed-msg ok';
  msg.textContent = `Imported ${parts.join(' and ')} positions from ${r.file}.` +
    (kept.length ? ` ${kept.map(k => ACCT_LABEL[k]).join(', ')} unchanged.` : '') + ' Press Done to save.';
};

// ---------- buy/sell history import ----------
const monthYear = (d) => new Date(d + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', year: 'numeric' });
// stocks where the imported buys add up to more than you own now (holdings out of date, or sells/transfers missing)
function missingHistory() {
  const out = [];
  for (const a of ['individual', 'roth']) {
    const cur = {}; for (const h of store.accounts[a] || []) cur[h.symbol] = (cur[h.symbol] || 0) + (+h.shares || 0);
    const net = {}; for (const t of tradesFor(a)) net[t.sym] = (net[t.sym] || 0) + (+t.qty || 0);
    for (const sym in net) if ((cur[sym] || 0) - net[sym] < -0.01) out.push(sym);
  }
  return [...new Set(out)];
}
function updateTradeStat() {
  const t = store.trades || [];
  $('trStat').textContent = t.length ? `${t.length} buys and sells · ${monthYear(t[0].d)} to ${monthYear(t[t.length - 1].d)}` : 'Not imported';
  const count=(store.dividends||[]).length;
  if (count) $('trStat').textContent=(t.length?`${t.length} trades · `:'')+`${count} payouts`;
  $('clearAct').hidden = !t.length && !count;
  const miss = t.length ? missingHistory() : [];
  $('trWarn').hidden = !miss.length;
  if (miss.length) $('trWarn').textContent = `⚠ Your history shows more shares bought than you own now for ${miss.slice(0, 4).join(', ')}${miss.length > 4 ? ' and more' : ''}. Re-import your positions (above) so they're up to date, or import the history that has the missing sells.`;
}
// If an activity file rolled the saved holdings forward while the editor is open, Done must not
// put the old quantities back. Keep explicit edits and fresh CSV drafts, take the new shares for the rest.
function rollDrafts(before) {
  for (const a of Object.keys(ACCT_LABEL)) {
    const previous=(before||{})[a] || [], next=store.accounts[a] || [];
    if (!drafts[a] || JSON.stringify(previous)===JSON.stringify(next)) continue;
    const saved = new Map(previous.map(h=>[h.symbol,h]));
    const unused = new Map(next.map(h=>[h.symbol,h]));
    drafts[a]=drafts[a].flatMap(h=>{
      const old=saved.get(h.symbol), changed=unused.get(h.symbol);
      unused.delete(h.symbol);
      if (!old || +old.shares!==+h.shares || +(old.cost||0)!==+(h.cost||0)) return [h];
      return changed ? [{...changed}] : [];
    });
    for (const h of unused.values()) if (!saved.has(h.symbol)) drafts[a].push({...h});
  }
}
const afterTrades = () => { pcSeqKey=''; updateTradeStat(); histKey = ''; pcHover = false; renderPChart(); if (currentView() === 'hist') render(); };
$('importAct').onclick = async () => {
  const msg = $('trMsg'); msg.className = 'ed-msg'; msg.textContent = '';
  stashRows();
  const before=store.accounts;
  const r = await api.importActivity(edAcct !== 'watch' ? edAcct : store.activeAccount);
  if (!r || r.canceled) return;
  if (r.error) { msg.textContent = r.error; return; }
  store = r.store;
  rollDrafts(before);
  showEdAccount(edAcct);
  msg.className = 'ed-msg ok'; msg.textContent = r.summary + '. Your charts now use it.';
  afterTrades();
};
$('clearAct').onclick = async () => {
  if (!confirm('Remove all imported trades and payouts? Charts go back to estimating from your current shares.')) return;
  store = await api.clearTrades(); $('trMsg').className = 'ed-msg'; $('trMsg').textContent = 'Cleared.'; afterTrades();
};

$('alpSave').onclick = async () => {
  const id = $('alpId').value.trim(), secret = $('alpSecret').value.trim();
  const msg = $('alpMsg');
  msg.className = 'alp-msg';
  if (!id || (!secret && !store.hasAlpaca)) { msg.textContent = 'Paste both the Key ID and the Secret Key.'; return; }
  msg.textContent = 'Testing…';
  store = await api.setAlpaca(id, secret);
  $('alpSecret').value = '';
  $('alpSecret').placeholder = 'Secret Key (saved)';
  try {
    const r = await api.fetchOvernight(['SPY']);
    msg.className = 'alp-msg ok';
    msg.textContent = r.SPY ? `Connected ✓ SPY overnight ${fmtMoney(r.SPY.price)}` : 'Connected ✓ (overnight prices appear Sun 8 PM to Fri 4 AM ET)';
  } catch (e) {
    msg.textContent = '⚠ ' + (e.message || e);
  }
};
// ---------- Discord: link this widget, and host the bot (desktop) ----------
function renderDiscord() {
  $('discState').innerHTML = store.discordLinked
    ? '<span class="up">● Linked.</span> Your stock list is shared with the Midnight Market Discord.'
    : 'Not linked.';
  $('discUnlink').hidden = !store.discordLinked;
  $('discShareWk').checked = store.discordShareReturns === true;
  $('discShareWk').disabled = !store.discordLinked;
}
$('discShareWk').onchange = async (e) => { store = await api.setStore({ discordShareReturns: e.target.checked }); renderDiscord(); };
$('discLink').onclick = async () => {
  const msg = $('discMsg'); msg.className = 'alp-msg';
  const code = $('discCode').value.trim();
  if (/^[\w-]{20,}\.[\w-]{4,}\.[\w-]{20,}$/.test(code)) {   // looks like a Discord bot token, not a link code
    $('discCode').value = '';
    msg.textContent = '⚠ That\'s a bot token, not a link code. Paste it in "Bot token" under Discord bot below.';
    return;
  }
  msg.textContent = 'Linking…';
  const r = await api.discordLink(code);
  if (!r || !r.ok) { msg.textContent = '⚠ ' + ((r && r.error) || 'Couldn\'t link'); return; }
  store = r.store; $('discCode').value = '';
  msg.className = 'alp-msg ok'; msg.textContent = `Linked ✓ ${r.count} stocks shared`;
  renderDiscord();
};
if (api.logError) {   // screen errors go into the log that "Report a problem" sends
  window.addEventListener('error', e => !document.getElementById('mmPortal')?.open && api.logError(`${e.message} (${String(e.filename || '').split('/').pop()}:${e.lineno})`));
  window.addEventListener('unhandledrejection', e => !document.getElementById('mmPortal')?.open && api.logError('promise: ' + ((e.reason && e.reason.message) || e.reason)));
}
if ($('reportBox') && api.reportProblem) {
  $('reportBox').hidden = false;
  $('reportSend').onclick = async () => {
    const msg = $('reportMsg'), text = $('reportText').value.trim();
    msg.className = 'alp-msg';
    if (!store.discordLinked) { msg.textContent = '⚠ Link Discord above first, so the ticket opens for you.'; return; }
    if (text.length < 5) { msg.textContent = '⚠ Say a few words about what went wrong.'; return; }
    msg.textContent = 'Sending…';
    const r = await api.reportProblem(text).catch(e => ({ ok: false, error: e.message }));
    if (!r || !r.ok) { msg.textContent = '⚠ ' + ((r && r.error) || 'Couldn\'t send'); return; }
    $('reportText').value = ''; msg.className = 'alp-msg ok'; msg.textContent = 'Sent ✓ Check Discord for your ticket';
  };
}
$('discUnlink').onclick = async () => {
  store = await api.discordUnlink();
  $('discMsg').className = 'alp-msg'; $('discMsg').textContent = 'Unlinked';
  renderDiscord();
};

function botStatusHtml(st) {
  if (!st) return '';
  const label = { off: 'Off', 'needs token': 'Paste the bot token to start', starting: 'Starting…', joining: 'Connecting to your server…',
    waiting: 'Online, but not in a server yet', online: 'Online', reconnecting: 'Reconnecting…', error: 'Problem', stopped: 'Stopped' }[st.state] || st.state;
  const color = /^online/.test(st.state) ? 'up' : st.state === 'error' || st.state === 'cloud not responding' ? 'down' : '';
  let h = `<span class="${color}">● ${esc(label)}</span>` + (st.user ? ` as <b>${esc(st.user)}</b>` : '') + (st.guild ? ` in <b>${esc(st.guild)}</b>` : '');
  if (st.error) h += `<br>⚠ ${esc(st.error)}`;
  if (st.roleHint) h += `<br>ℹ ${esc(st.roleHint)}`;
  if (st.invite && st.state !== 'online') h += `<br><a class="invite-btn" href="${esc(st.invite)}" target="_blank">➕ Add the bot to your server</a>`;
  const src = st.sources || {};
  if (Object.keys(src).length) h += `<br>Benzinga: ${esc(src.news || '…')} · SEC: ${esc(src.sec || '…')} · Yahoo: ${esc(src.yahoo || '…')} · Reddit: ${esc(src.reddit || '…')} · X: ${esc(src.x || 'off')}`;
  if (st.lastPost) h += `<br>Last post ${new Date(st.lastPost).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
  return h;
}
async function renderBot() {
  if (!api.botStatus) return;
  $('botOn').checked = !!store.botEnabled;
  $('botToken').placeholder = store.botHasToken ? 'Bot token (saved)' : 'Bot token';
  $('xBearer').placeholder = store.botHasX ? 'X API bearer token (saved)' : 'X API bearer token (optional)';
  $('xClear').hidden = !store.botHasX;
  $('xAccounts').value = (store.xAccounts || []).join(', ');
  $('xCap').value = store.xDailyCap || 200;
  $('botCloud').value = store.botCloudUrl || '';
  $('botStatus').innerHTML = botStatusHtml(await api.botStatus());
}
$('botSave').onclick = async () => {
  const msg = $('botMsg'); msg.className = 'alp-msg'; msg.textContent = 'Starting…';
  store = await api.setBot({
    enabled: $('botOn').checked,
    token: $('botToken').value.trim() || undefined,
    xBearer: $('xBearer').value.trim() || undefined,
    xAccounts: $('xAccounts').value.split(/[\s,]+/).filter(Boolean),
    xDailyCap: +$('xCap').value || 200,
    cloudUrl: $('botCloud').value
  });
  $('botToken').value = ''; $('xBearer').value = '';
  msg.className = 'alp-msg ok'; msg.textContent = store.botEnabled ? 'Saved' : 'Saved (bot off)';
  renderBot();
};
$('xClear').onclick = async () => { store = await api.setBot({ enabled: store.botEnabled, clearX: true }); renderBot(); };
api.on('ui:bot', (st) => { if (overlay === 'edit') $('botStatus').innerHTML = botStatusHtml(st); });

$('alpRemove').onclick = async () => {
  store = await api.setAlpaca('', '');
  $('alpId').value = ''; $('alpSecret').value = ''; $('alpSecret').placeholder = 'Secret Key';
  $('alpMsg').className = 'alp-msg'; $('alpMsg').textContent = 'Removed';
};

// ---------- events ----------
$('menuBtn').onclick = () => api.openMenu();
document.addEventListener('contextmenu', (e) => { if (!overlay) { e.preventDefault(); api.openMenu(); } });
$('emptyAdd').onclick = () => openEditor(isWatchTab() ? 'watch' : store.activeAccount, 'holdings');
$('addRow').onclick = () => { const r = edRow({}, edAcct === 'watch'); $('edRows').appendChild(r); r.querySelector('input').focus(); };
$('doneBtn').onclick = closeEditor;
document.addEventListener('keydown', (e) => { if (editing && !e.isComposing && e.key === 'Enter' && !['aVal','resetPortfolioName'].includes(e.target.id) && e.target.tagName!=='BUTTON') { e.preventDefault(); closeEditor(); } });
$('aVal').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('aAdd').click(); });

async function cycleMode() {
  store = await api.setStore({ displayMode: ((store.displayMode || 0) + 1) % (isWatchTab()?2:MODES.length) });
  render();
}
$('listWrap').addEventListener('click', (e) => {
  if (e.target.closest('.badge')) { cycleMode(); return; }
  const row = e.target.closest('.tap[data-sym]');
  if (row && row.dataset.sym) openDetail(row.dataset.sym);
});
$('modeLbl').onclick = cycleMode;

api.on('ui:edit', (p) => { if (!overlay) openEditor(undefined, typeof p === 'string' ? p : undefined); });
api.on('ui:refresh', refresh);
api.on('ui:account', switchAccount);
api.on('ui:preset', (b) => { api.setBounds({ ...b, keepOnScreen: true }); showSize(b.width, b.height); });
api.on('ui:toast', (t) => { toast(t); if ($('suVer') && /^(Up to date|Update check failed|Updated)/.test(String(t))) $('suVer').textContent = String(t); });
api.on('ui:settings', (s) => { store = s; applyLayout(); render(); });
api.on('ui:imported', ({ store: s, summary }) => {
  if(summary==='Portfolio synced' && s.localCacheScope!==store?.localCacheScope){
    recordings.clear(); nightCache={at:0,key:'',data:{}}; nightLog=null; nightSaveAt=0;
    quotes={};errors={};lastPrices={};histCostCache={src:null,map:null};pcSequence++;
  }
  const before = store && store.accounts;
  store = s;
  if(summary==='Portfolio synced'){applyLayout();Insights.reset();histKey='';pcSeqKey='';}
  if (/buys and sells|payout/.test(summary || '')) afterTrades();
  if (overlay === 'edit' && (!/buys and sells/.test(summary || '') || /^Synced/.test(summary || ''))) {   // keep the editor in sync with the new holdings
    drafts.individual = (store.accounts.individual || []).map(h => ({ ...h }));
    drafts.roth = (store.accounts.roth || []).map(h => ({ ...h }));
    showEdAccount(edAcct);
  } else if (overlay === 'edit' && /buys and sells/.test(summary || '')) {   // a history file from Downloads moved your shares: Done keeps the new ones
    stashRows(); rollDrafts(before); showEdAccount(edAcct);
  }
  histKey = '';
  toast('⤓ ' + summary);
  render();
  refresh();
});

window.addEventListener('online', refresh);
document.addEventListener('visibilitychange', () => { if (!document.hidden) refresh(); });

(async function init() {
  store = await api.getStore();
  store.watchlist = store.watchlist || [];
  store.alerts = store.alerts || [];
  Insights.init();
  $('list').addEventListener('keydown', e=>{
    if ((e.key==='Enter'||e.key===' ') && e.target.matches('.tap[data-sym]')) {
      e.preventDefault(); openDetail(e.target.dataset.sym);
    }
  });
  initResize();
  applyLayout();
  render();
  if (store.showSetup) $('mmEntry').click();
  else if (!allSymbols().length) openEditor();
  refresh();
})();

;(()=>{
'use strict';
function mountAccountPortal(dialog,live,demoFactory,{previewOnly=false}={}){
  const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const brand='<svg viewBox="0 0 30 30" width="26" height="26"><path fill="#a9b7ff" d="M14 2a13 13 0 1 0 14 16A12 12 0 0 1 14 2Z"/><path fill="#75f5dc" d="m21 1 1.4 5.3L28 8l-5.6 1.6L21 15l-1.5-5.4L14 8l5.5-1.7Z"/></svg>';
  const icon=(path,size=20)=>'<svg aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.7" viewBox="0 0 24 24" width="'+size+'" height="'+size+'" stroke-linecap="round" stroke-linejoin="round">'+path+'</svg>';
  const icons={
    cloud:icon('<path d="M7 18a5 5 0 1 1 0-10 6 6 0 0 1 11.5 2 4 4 0 1 1 0 8H17M9 14l3-3 3 3m-3-3v10"/>'),
    device:icon('<rect x="2" y="4" width="16" height="12" rx="2"/><path d="M5 20h7m-3-4v4"/><rect x="14" y="9" width="8" height="12" rx="1.5" fill="#131b33"/>'),
    shield:icon('<path d="M12 2l8 3v6q0 7-8 11-8-4-8-11V5Z"/><path d="m8 11 3 3 5-5"/>',17),
    sync:icon('<path d="M20 9a8 8 0 0 0-14-3L3 9m0-5v5h5m-4 6a8 8 0 0 0 14 3l3-3m0 5v-5h-5"/>',17),
    clock:icon('<circle cx="12" cy="12" r="9"/><path d="M12 6v6l4 2"/>'),
    key:icon('<circle cx="8" cy="9" r="5"/><path d="m12 13 8 8m-5-5 3-3m0 6 3-3"/>')
  };
  const art=`<svg class="mm-art" viewBox="0 0 400 148" role="img" aria-label="Moonlight over a mountain lake">
    <defs><radialGradient id="mmGlow" cx=".6" cy=".85" r=".68"><stop stop-color="#758cf5"/><stop offset=".43" stop-color="#313d8a"/><stop offset="1" stop-color="#080d1c"/></radialGradient>
    <linearGradient id="mmRibbon"><stop stop-color="#b775fa" stop-opacity="0"/><stop offset=".44" stop-color="#9785ff"/><stop offset=".75" stop-color="#59e4cc"/><stop offset="1" stop-color="#7be5ff" stop-opacity="0"/></linearGradient>
    <linearGradient id="mmWater" x2="0" y2="1"><stop stop-color="#354367"/><stop offset="1" stop-color="#080d1c"/></linearGradient>
    <filter id="mmBlur" x="-.5" y="-.5" width="2" height="2"><feGaussianBlur stdDeviation="9"/></filter>
    <filter id="mmLight" x="-.5" y="-.5" width="2" height="2"><feGaussianBlur stdDeviation="2"/></filter></defs>
    <path fill="url(#mmGlow)" d="M0 0h400v120H0z"/>
    <path d="M0 114C86 76 102 106 155 72S248 73 293 45 325 21 400 13" fill="none" stroke="url(#mmRibbon)" stroke-width="21" opacity=".64" filter="url(#mmBlur)"/>
    <path d="M0 110C91 64 104 105 153 72S245 83 304 35Q339 5 400 8" fill="none" stroke="url(#mmRibbon)" stroke-width="5" opacity=".55" filter="url(#mmLight)"/>
    ${Array.from({length:58},(_,n)=>'<circle cx="'+(n*113%396)+'" cy="'+(5+n*n*17%91)+'" r="'+(.3+n%4*.2)+'" opacity="'+(.22+n%7*.1)+'" fill="#e1f4ff"/>').join('')}
    <g fill="#c5d8ff"><path d="M183 15a32 32 0 1 0 37 47 29 29 0 0 1-37-47Z"/><path fill="#87f9e5" d="m210 15 2.5 10.5L223 28l-10.5 2.5L210 41l-2.5-10.5L197 28l10.5-2.5Z"/><path d="m230 40 1.3 5 5 1.3-5 1.2-1.3 5-1.3-5-5-1.2 5-1.3Z"/></g>
    <path fill="#364486" d="m0 75 39-13 58 28 31-10 45 21 59-18 25 11 47-33 96 35v28H0Z"/>
    <path fill="#1b2850" d="M0 70 38 54 76 91 110 70 158 101 196 113 238 103 258 88 278 91 323 51 383 91 400 77V124H0Z"/>
    <path fill="#6378b4" opacity=".63" d="m38 54 22 21-13-8 3 10-14-14-12 4Zm72 16 31 20-22-9-7 5-4-11-18 8Zm213-19-36 40 24-19-2 14 19-20 15 11Z"/>
    <path fill="#141e38" d="M0 101 55 81 143 110 201 117 298 93 326 96 377 66 400 84V130H0Z"/>
    <path d="M0 116h400v32H0z" fill="url(#mmWater)"/>
    <g stroke="#9ebeff" opacity=".56"><path d="M170 117h39m-26 3h23m-12 3h24m-44 0h12m-26 4h43m-20 4h33m-26 4h12"/></g>
    <path d="M0 88 36 101 63 99 111 119 171 127 0 148Zm400-15-45 21-37 6-50 19-49 7 181 22Z" fill="#080d1c"/>
    ${Array.from({length:35},(_,i)=>{const x=i*4.5,y=97+x*.205,h=6+(i*29%18)*(1-x/174);return [x,400-x].map(k=>'<path d="M'+k+' '+(y-h)+'l-'+h*.24+' '+h*.58+'h'+h*.08+'l-'+h*.19+' '+h*.58+'h'+h*.7+'l-'+h*.19+' -'+h*.58+'h'+h*.08+'Z" fill="#080d1c"/>').join('')}).join('')}
    </svg>`;
  const messages={denied:'That code expired or this device was signed out. Sign in again to continue.',
    discord_failed:'Discord couldn’t verify this sign-in. Check your account and membership in Midnight Market, then try again.',
    discord_port:'Close any other sign-in window and try again. The local sign-in port is busy.',
    discord_cancelled:'Discord sign-in canceled.',
    discord_expired:'The request expired or was already used. Start again.',
    discord_unavailable:'Discord sign-in is unavailable. Try again or use a private sign-in code.',
    discord_recovery:'Discord couldn’t unlock this backup. Use your saved recovery key or set up Discord unlock again on a connected device.',
    no_license:'This Discord account has no active license. Check which account you used or ask the server owner.',
    empty_restore:'An empty device can’t replace a saved portfolio during setup.',
    bad_code:'Paste the MM-D- code from /mystocks → Account & sync → Get sign-in code.',license_required:'Use Activate a license with the MM-L- key issued to your Discord account.',
    wrong_key:'This key cannot open the saved portfolio. Check the recovery key on a connected device.',
    key_first:'Create and save your recovery key before starting sync.',
    unsynced_owner:'The previous account has unsaved changes here. Sign in with that Discord account and sync its changes first.',
    wrong_account:'This portfolio belongs to a different Discord account. Sign out and use the account that created it.',
    unavailable:'The account service is unavailable. Check your connection and try again.',
    signed_out:'Run /mystocks in Discord, then tap Account & sync → Get sign-in code to continue.',
    already_signed_in:'Sign out before switching Discord accounts.',
    offline:'Reconnect to verify your license and continue syncing.',too_large:'This backup exceeds the size limit. Nothing was uploaded.',
    review_again:'The portfolio changed during review. Compare the current copies again.',busy:'Sync is already running. Try again in a moment.',
    invalid_data:'Some portfolio entries need review. Your data was left in place.',locked:'Device storage is locked. Reopen the app after unlocking your device.',
    configuration:'Cloud setup is incomplete.',conflict:'A newer version was saved. Sync again to compare the copies.',gone:'That backup is no longer available.',
    damaged:'The backup could not be authenticated. Your local copy is intact.',upgrade:'Update the app to read this backup.'};
  const note=t=>'<p class="mm-note">'+t+'</p>';
  const btn=(op,label,cls='',data='')=>'<button type="button" class="mm-btn '+cls+'" data-mm="'+op+'" '+data+'>'+label+'</button>';
  const row=(op,label,desc,img)=>'<button type="button" class="mm-flat mm-row" data-mm="'+op+'"><span class="mm-icon">'+icons[img]+'</span><span class="mm-info"><b>'+label+'</b><span>'+desc+'</span></span><span style="color:#a9b6dd">›</span></button>';
  const head=(caption,title,desc='')=>'<div class="mm-kicker">'+caption+'</div><h2>'+title+'</h2>'+(desc?'<p>'+desc+'</p>':'');
  const input=(id,label,hint)=>'<label class="mm-label" for="'+id+'">'+label+'</label><input class="mm-box" type="password" id="'+id+'" maxlength="90" autocorrect="off" autocapitalize="none" autocomplete="off" spellcheck="false" placeholder="'+hint+'" aria-describedby="mmError">';
  const stamp=t=>t?new Date(t).toLocaleString([],{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}):'Never';
  const stats=(n,d)=>'<div class="mm-cell"><b>'+esc(n)+'</b><div class="mm-stats">'+['individual','roth','watchlist'].map((k,i)=>'<div><b>'+esc(d[k])+'</b><small>'+['Individual','Roth IRA','Watchlist'][i]+'</small></div>').join('')+'</div></div>';
  const warning=t=>'<div class="mm-warning">'+t+'</div>';
  const switchNotice=warning('<strong>Different Discord account</strong><br>Starting sync replaces the previous portfolio on this device with an empty one. Automatic imports and Discord sharing will turn off. The other account’s cloud backup stays private.');
  const errorMessage=code=>Object.hasOwn(messages,code)?messages[code]:'Sync unavailable. Try again later.';
  let demo,call=live,s=null,screen='',locked=false;
  const draw=()=>{
    let content='',subtitle='',bar='',back=btn('state','Back to account','mm-link');
    const trial=s.demo===true;
    const landing=s.stage==='unconfigured'||s.stage==='signed_out';
    if(trial)bar='<div class="mm-demo mm-row"><span>Sample account</span><select aria-label="Preview device" id="mmDevice">'+['Windows','Mac','iPhone'].map(n=>'<option '+(n===s.platform?'selected':'')+'>'+n+'</option>').join('')+'</select></div>';
    if(s.sessionOnly&&!trial)bar+='<div class="mm-session">'+icons.clock+'<span>Closing the app ends this sign-in. Save your recovery key for the next time you sign in.</span></div>';
    if(landing){
      content=head('Account & sync','License required','Sign in again to reopen the widget.');
    }else if(typeof s.unlockEnabled==='boolean'){
      const enabled=s.unlockEnabled;
      content=head('Account security','Discord unlock', 'Discord account ending in '+esc(s.uid.slice(-4)))+
        '<div class="mm-cell"><b>'+(enabled?'On':'Off')+'</b><small>Sign in on another computer with Discord, even when this device is off.</small></div>'+
        warning('When on, the login service can unlock your encrypted backup. Anyone who takes over your Discord account could access your portfolio.')+
        note('Keep your recovery key in a password manager. Turning this off removes the saved unlock option. Signed-in devices stay connected.')+
        (enabled?btn('disable_unlock','Turn off Discord unlock','mm-red')+btn('enable_unlock','Refresh saved key','mm-sub'):
          btn('enable_unlock','Turn on Discord unlock'))+back;
    }else if(typeof s.unlockChanged==='boolean'){
      content=head('Account security',s.unlockChanged?'Discord unlock is on':'Discord unlock is off',
        s.unlockChanged?'On your Mac or PC, choose Sign in with Discord and use this same account. You can review the backup before restoring it.':
        'New devices need your recovery key. To remove existing access, open Devices and sign out the device.')+back;
    }else if(s.recovery){
      content=head('Device encryption',trial?'Sample recovery key':'Save your recovery key',trial?'This key only opens the sample portfolio. The preview can enter it for you on a second device.':'Save this in your password manager in case Discord unlock is off or unavailable. Never send this key to anyone, including the server owner.')+
       (s.differentAccount?switchNotice:'')+
       '<textarea class="mm-box" rows="3" aria-label="Recovery key" id="mmRecovery" autocomplete="off" spellcheck="false" readonly>'+esc(s.recovery)+'</textarea>'+
       btn('copy','Copy recovery key','mm-sub')+'<div role="status" class="mm-copy-status"></div>'+(s.stage==='create'?'<label class="mm-check"><input type="checkbox" id="mmSaved"><span>'+(trial?'I understand this is a sample key.':s.differentAccount?'I saved my key and want to replace the previous portfolio on this device with an empty one.':'I saved my key and want to sync the portfolio on this device.')+'</span></label>'+btn('start',trial?'Start sample sync':s.differentAccount?'Replace and start empty':'Enable encrypted sync',s.differentAccount?'mm-red':'','disabled')+btn('state','Go back','mm-link'):back);
      subtitle='Keep a private copy. Optional Discord unlock stores an encrypted copy with the login service.';
    }else if(s.stage==='create'){
      content=art+head('License activated','Set up encrypted sync',s.differentAccount?'You’re switching Discord accounts on this device.':'Backups are optional. Close this panel to use this device without sync. An internet connection is required for license checks.')+
       (s.differentAccount?switchNotice:'')+
       (trial?stats('Sample portfolio on '+s.platform,s.sample):'')+
       '<div class="mm-cell"><b>What gets backed up</b><small>Holdings, activity, dividends, daily history, alerts, watchlist, portfolio name and appearance. Enabling sync also shares encrypted chart totals from the last 24 hours and your selected chart view.</small></div>'+
       btn('make_key',trial?'Create sample recovery key':'Create my recovery key')+btn('logout','Sign out','mm-link');
      subtitle='Your encrypted backup starts only when you enable sync.';
    }else if(s.stage==='unlock'){
      content=art+head('License recognized',s.canReview?'Review your portfolio':'Unlock your portfolio',s.canReview?'Your backup is ready to compare. Sync is paused.':'Use your saved key or find it on a connected device under Account & sync → Recovery key.')+
       (s.differentAccount?warning('This device has another account’s portfolio. Only your own encrypted backup can be restored. You’ll confirm before anything changes.'):'')+
       (s.canReview?btn('review','Compare portfolios'):trial?btn('demo_unlock','Use sample recovery key'):input('mmKey','Recovery key','MM-R-…')+btn('unlock',s.differentAccount?'Review backup':'Compare portfolios'))+btn('logout','Sign out','mm-link');
      subtitle='Forgot your key? Check your original device or password manager.';
    }else if(s.review){
      const a=s.review;
      const intro=s.differentAccount
        ?head('Different Discord account','Review your backup','This device has another account’s portfolio. You can replace it with your own backup or cancel to leave it unchanged.')
        :head(a.old?'Backup history':'Compare copies',a.conflict?'Both copies changed':'Choose a portfolio','Compare the positions in each account. Keep one complete copy to avoid counting imported trades twice.')+stats('On this '+s.platform,a.local);
      content=intro+stats('Backup '+a.rev+' · '+stamp(a.saved),a.cloud)+
       btn('ask_pull',a.old?'Restore this backup':'Use saved portfolio')+(!a.old&&!s.differentAccount&&!s.emptyRestore?btn('ask_push','Use this device’s portfolio','mm-sub'):'')+btn('cancel',s.differentAccount?'Cancel':'Cancel and pause sync','mm-link');
    }else if(s.devices){
      content=head('Account security','Signed-in devices','Signing out a device locks its widget at the next license check. Its local portfolio stays on that device.')+'<div class="mm-cell">'+s.devices.map(d=>'<div class="mm-row"><span class="mm-icon">'+icons.device+'</span><div class="mm-info"><b>'+esc(d.label)+'</b><small>'+stamp(d.seen)+'</small></div>'+(d.current?'<span class="mm-tag">This device</span>':'<button class="mm-text" data-mm="disconnect" data-id="'+esc(d.id)+'">Sign out</button>')+'</div>').join('')+'</div>'+back;
    }else if(s.versions){
      content=head('Encrypted storage','Recent backups','The last five versions are kept. Review a backup before restoring it.')+'<div class="mm-cell">'+s.versions.map(v=>'<div class="mm-row"><div class="mm-info"><b>Version '+v.rev+'</b><small>'+stamp(v.saved)+'</small></div><button class="mm-text" data-mm="version" data-id="'+v.rev+'">Review</button></div>').join('')+'</div>'+back;
    }else {
      const paused=s.stage==='paused';
      content=head(paused?'Sync paused':s.error?'Sync needs attention':'Encrypted sync','Account & sync')+
        '<div class="mm-cell"><div class="mm-row"><span class="mm-icon">'+icons.shield+'</span><div class="mm-info"><b>'+(trial?'Sample license':'Discord ····'+esc(s.uid?.slice(-4)))+'</b><span>'+esc(s.expires?'Licensed until '+stamp(s.expires):'Permanent license')+'</span></div><span class="mm-tag">'+esc(s.platform)+'</span></div>'+
        '<div class="mm-row"><span class="mm-icon">'+icons.cloud+'</span><div class="mm-info"><b>Backup '+s.rev+'</b><span>Last sync · '+stamp(s.lastSync)+'</span></div></div></div>'+
        (trial?'<div class="mm-cell"><b>Watchlist</b><small>'+s.watch.map(esc).join(' · ')+'</small><button type="button" class="mm-text" data-mm="add">'+(s.watch.includes('VST')?'Remove VST':'Add VST')+'</button></div>'+note('Try changing the watchlist. Switch devices above to sign in and restore the sample portfolio.'):'')+
        (trial?'':'<div class="mm-cell"><b>Chart sync</b><small>'+(
          paused?'Paused on this device.':s.chartStatus==='synced'?'Updated '+stamp(s.chartSynced)+' · Last 24 hours for matching positions.':
          s.chartStatus==='retry'||s.chartStatus==='denied'?'Local readings saved. Chart sync will retry.':
          s.chartStatus==='inactive'?'Waiting for a synced portfolio.':'Checking for readings on your other devices…')+'</small></div>')+
        btn(paused?'resume':'sync',icons.sync+(paused?'Resume sync':'Sync now'))+
        '<div class="mm-cell">'+(s.discord?row('discord_manage','Discord unlock','Sign in on another computer without typing keys','shield'):'')+row('devices','Devices','View or sign out devices','device')+row('versions','Backup history','Review recent copies','clock')+row('recovery','Recovery key','Keep a private copy','key')+'</div>'+
        (!paused?btn('pause','Pause sync','mm-sub'):'')+btn('logout',trial?'Sign out of sample account':'Sign out','mm-link');
      subtitle=trial?'Sample data stays in memory until this preview closes.':'Signing out locks the widget. Your local portfolio stays on this device.';
    }
    dialog.innerHTML='<div class="mm-top"><div class="mm-brand">'+brand+'Midnight Market</div><button data-mm="close" class="mm-close" aria-label="Close account">×</button></div><div class="mm-body">'+bar+
      '<div role="status" class="mm-warning" id="mmError">'+esc(s.error&&s.error!=='unconfigured'?errorMessage(s.error):'')+'</div>'+content+
      (subtitle?'<div class="mm-pad">'+icons.shield+'<span>'+subtitle+'</span></div>':'')+'</div>';
    dialog.scrollTop=0;
    const check=dialog.querySelector('#mmSaved');
    if(check)check.onchange=()=>dialog.querySelector('[data-mm="start"]').disabled=!check.checked;
    const picker=dialog.querySelector('#mmDevice');
    if(picker)picker.onchange=()=>run('switch',{platform:picker.value});
  };
  async function run(op,args={}){
    if(locked)return;
    locked=true;
    dialog.setAttribute('aria-busy','true');
    const controls=[...dialog.querySelectorAll('button:enabled,select:enabled,input:enabled')];
    controls.forEach(el=>{el.disabled=true});
    if(op==='discord_login'||op==='discord_manage'){
      dialog.querySelector('.mm-body').innerHTML=head('Discord','Continue in your browser','Authorize Midnight Market with your licensed Discord account, then come back here. This request expires in three minutes.')+
        btn('discord_cancel','Cancel','mm-sub');
    }
    try{
      const result=await call(op,args);
      if(!dialog.open)return;
      if(!result?.stage)throw Error(result?.error||'unavailable');
      // A failed sign-in or backup should leave the visible form intact for a retry.
      if(result.error&&result.stage===s?.stage&&['signin','unlock','start'].includes(op))throw Error(result.error);
      s=result;screen=result.error==='license_required'&&s?.discord?'activate':'';draw();
    }catch(e){
      if(!dialog.open)return;
      if(!s){s={stage:'unconfigured',error:'unavailable'};draw()}
      else if(op==='discord_login'||op==='discord_manage')draw();
      const message=dialog.querySelector('#mmError');
      if(message){message.textContent=errorMessage(e.message);dialog.scrollTop=0}
    }finally{
      controls.forEach(el=>{if(el.isConnected)el.disabled=false});
      locked=false;dialog.removeAttribute('aria-busy');
    }
  }
  dialog.onkeydown=e=>{
    if(e.key!=='Enter'||e.isComposing||e.target.tagName!=='INPUT'||e.target.type!=='password')return;
    e.preventDefault();e.stopPropagation();
    if(locked||e.repeat)return;
    dialog.querySelector('[data-mm="signin"],[data-mm="unlock"],[data-mm="discord_login"]')?.click();
  };
  dialog.onclick=async e=>{
    const b=e.target.closest('button[data-mm]');if(!b||b.disabled)return;
    if(locked){
      if(b.dataset.mm==='discord_cancel'){b.disabled=true;await call('discord_cancel').catch(()=>{})}
      return;
    }
    const op=b.dataset.mm,id=b.dataset.id;
    if(op==='close'){dialog.close();return}
    if(op==='demo_signin'&&demoFactory){demo ||= demoFactory();call=demo;return run(op)}
    const value=id=>dialog.querySelector('#'+id)?.value;
    if(op==='activate'||op==='manual'){screen=op;s.error='';draw();return}
    if(op==='discord_login')return run(op,{key:value('mmKey')});
    if(op==='enable_unlock'||op==='disable_unlock')return run('discord_change',{enabled:op==='enable_unlock',confirmed:true});
    if(op==='signin')return run(op,{code:value('mmCode'),key:value('mmKey')});
    if(op==='unlock')return run(op,{key:value('mmKey')});
    if(op==='start'){
      if(!dialog.querySelector('#mmSaved')?.checked)return;
      return run(op,{saved:true,empty:s.differentAccount===true});
    }
    if(op==='copy'){
      const key=dialog.querySelector('#mmRecovery'),status=dialog.querySelector('.mm-copy-status');
      try{
        await navigator.clipboard.writeText(key.value);
        status.textContent='Copied. Save the key in your password manager.';
      }catch{
        if(!key.isConnected)return;
        key.focus({preventScroll:true});key.select();key.setSelectionRange(0,key.value.length);
        status.textContent='The key is selected. Use Copy to save it.';
      }
      return;
    }
    if(op==='ask_pull'||op==='ask_push'){
      if(!s.review||op==='ask_push'&&(s.differentAccount||s.review.old))return;
      screen=op.slice(4);
      const detail=s.differentAccount?'Your backup will replace the previous account’s portfolio on this device. Automatic imports and Discord sharing will turn off. The other account’s cloud backup stays private.':
        screen==='push'?'Other signed-in devices will see this copy. Your previous version stays in backup history.':
        s.review.old?'This backup will replace your current portfolio on this device and become the latest version on your other devices.':
        'Current holdings, history, preferences and alerts on this device will be replaced with the selected backup.';
      dialog.querySelector('.mm-body').innerHTML=head('Confirm your choice',screen==='pull'?'Replace this device’s portfolio?':'Replace your cloud portfolio?',detail)+
        '<div role="status" class="mm-warning" id="mmError"></div>'+btn(screen,'Confirm replacement','mm-red','disabled')+btn('redraw','Go back','mm-sub');
      dialog.scrollTop=0;
      const confirm=dialog.querySelector('.mm-red');
      // Ignore an accidental second tap on the previous screen.
      setTimeout(()=>{if(confirm.isConnected)confirm.disabled=false},420);
      return;
    }
    if(op==='redraw'){screen='';draw();return}
    if(['pull','push'].includes(op)&&(screen!==op||op==='push'&&s.differentAccount))return;
    if(op==='disconnect')return run(op,{device:id});
    if(op==='version')return run(op,{rev:Number(id)});
    return run(op);
  };
  dialog.onclose=()=>{dialog.innerHTML='';demo=null;call=live;s=null;screen=''};
  dialog.oncancel=e=>{if(locked)e.preventDefault()};
  return async()=>{
    if(dialog.open||locked)return;
    call=live;
    dialog.innerHTML='<div class="mm-body"><p role="status">Opening account…</p></div>';
    dialog.showModal();
    await run('state');
  };
}

// Save edits before opening the account panel so
// a restore can never be overwritten by a stale draft in Settings.
(()=>{
  const dialog=document.getElementById('mmPortal');
  const account=mountAccountPortal(dialog,(op,p)=>api.account(op,p),
    null);
  const entry=document.getElementById('mmEntry');
  entry.onclick=async()=>{
    if(entry.disabled||dialog.open)return;
    entry.disabled=true;
    try{
      if(overlay==='edit')await closeEditor();
      if(overlay)return;
      await enterOverlay('account',380,655);
      await account();
    }catch{
      if(dialog.open)dialog.close();
      else if(overlay==='account'){exitOverlay();refresh()}
      toast(overlay==='edit'?'Could not save your edits. Try again.':'Could not open Account & sync. Try again.');
    }finally{entry.disabled=false}
  };
  dialog.addEventListener('close',()=>{
    if(overlay==='account'){exitOverlay();refresh()}
  });
})();

})();
