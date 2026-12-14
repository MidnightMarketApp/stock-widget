// Midnight Market - renderer (shared by the Windows app and the iPhone app)
const api = window.widget;
const $ = (id) => document.getElementById(id);

const ACCT_LABEL = { individual: 'Individual', roth: 'Roth IRA' };
const TAB_LABEL = { individual: 'Individual', roth: 'Roth IRA', watch: 'Watchlist' };
const MODES = ['Today %', 'Today $', 'All-time $', 'All-time %'];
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
const etDate = (d = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(d);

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
const livePrice = (q) => q.extPrice ?? q.price;

// ---------- math ----------
// Average cost per share worked out from imported buy/sell history (the same average-cost method Fidelity shows),
// used when a holding's cost box is empty. Only used when the history adds up to the shares you hold.
let histCostCache = { src: null, map: null };
function historyCost(sym, shares) {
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
    if (!k.endsWith('|' + sym) || !(p.sh > 0)) continue;
    if (Math.abs(p.sh - shares) <= Math.max(0.001, shares * 0.005)) return p.cost / p.sh;
  }
  return null;
}
const costOf = (h) => h.cost != null && h.cost !== '' ? +h.cost : historyCost(h.symbol, +h.shares || 0);
function positionStats(h) {
  const q = quotes[h.symbol];
  if (!q || q.price == null) return null;
  const shares = +h.shares || 0;
  const cost = costOf(h);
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
    extSession: sessions.has('overnight') ? 'overnight' : sessions.has('pre') ? 'pre' : 'post'
  };
}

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
  return `<svg class="spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
    <line x1="0" y1="${by}" x2="${W}" y2="${by}" stroke="rgba(255,255,255,.25)" stroke-width="1" stroke-dasharray="2 2"/>
    <path d="${d}" fill="none" stroke="${color}" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round"/>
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
function zoomPill(el) {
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
  zoomPill(el);
}

// ---------- Robinhood-style line chart (used by the portfolio chart) ----------
const RH_UP = '#00c805', RH_DOWN = '#ff5000';
// ms for today's hh:mm in New York time
function etToday(h, m) {
  const now = new Date(), ny = new Date(now.toLocaleString('en-US', { timeZone: 'America/New_York' }));
  const off = now.getTime() - ny.getTime();
  const d = new Date(ny); d.setHours(h, m, 0, 0);
  return d.getTime() + off;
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
  const xs = pts.map((p, i) => even ? (i / Math.max(1, n - 1)) * (W - 6) + 1 : ((p.t - t0) / tspan) * (W - 6) + 1);
  const Y = (v) => padT + (1 - (v - min) / span) * (H - padT - padB);
  const isExt = (t) => regular && (t < regular[0] || t > regular[1]);
  const runs = []; let cur = null;
  pts.forEach((p, i) => {
    const ext = isExt(p.t), seg = `${xs[i].toFixed(1)} ${Y(p.v).toFixed(1)}`;
    if (!cur || cur.ext !== ext) { if (cur) cur.d += ` L${seg}`; cur = { ext, d: `M${seg}` }; runs.push(cur); }
    else cur.d += ` L${seg}`;
  });
  const lx = xs[n - 1], ly = Y(pts[n - 1].v), cid = 'rc' + (++chartSeq);
  el.innerHTML = `<svg class="rh-svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">
    <defs><clipPath id="${cid}"><rect class="rh-clip" x="0" y="0" width="${W}" height="${H}"/></clipPath></defs>
    ${base != null ? `<line x1="0" x2="${W}" y1="${Y(base).toFixed(1)}" y2="${Y(base).toFixed(1)}" stroke="rgba(255,255,255,.32)" stroke-width="1.2" stroke-dasharray="1 4" stroke-linecap="round"/>` : ''}
    ${bv ? `<path d="${bv.map((v, i) => v == null ? '' : `${bv.slice(0, i).some(x => x != null) ? 'L' : 'M'}${xs[i].toFixed(1)} ${Y(v).toFixed(1)}`).join(' ')}" fill="none" stroke="rgba(255,255,255,.38)" stroke-width="1.4" stroke-dasharray="3 3" stroke-linejoin="round"/>` : ''}
    <g class="rh-dim" opacity="0">${runs.map(r => `<path d="${r.d}" fill="none" stroke="rgba(255,255,255,.22)" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`).join('')}</g>
    <g clip-path="url(#${cid})">${runs.map(r => `<path d="${r.d}" fill="none" stroke="${color}" stroke-opacity="${r.ext ? .5 : 1}" stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/>`).join('')}</g>
    <g class="rh-live"><circle cx="${lx}" cy="${ly}" r="4" fill="${color}" class="rh-pulse"/><circle cx="${lx}" cy="${ly}" r="3.5" fill="${color}"/></g>
    <rect class="rh-sel" x="0" y="${padT - 2}" width="0" height="${H - padT + 2}" fill="rgba(255,255,255,.07)" visibility="hidden"/>
    <line class="rh-a" x1="0" x2="0" y1="${padT - 2}" y2="${H}" stroke="rgba(255,255,255,.55)" stroke-width="1" visibility="hidden"/>
    <circle class="rh-ad" r="4" fill="#fff" stroke="#000" stroke-width="2" visibility="hidden"/>
    <line class="rh-x" x1="0" x2="0" y1="${padT - 2}" y2="${H}" stroke="rgba(255,255,255,.55)" stroke-width="1" visibility="hidden"/>
    <circle class="rh-d" r="4.5" fill="${color}" stroke="#000" stroke-width="2" visibility="hidden"/>
    <text class="rh-t" x="0" y="9" text-anchor="middle" visibility="hidden"></text>
    ${bracketMarkup('rh-br')}
  </svg>`;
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
  if (!args.noZoom) zoomPill(el);
}

// ---------- live portfolio chart (both accounts) under the view bar ----------
const showPChart = () => store.showPChart !== false;
const PC_RANGES = ['1h', '1d', '1w', '1m', '3m', 'ytd', '1y', '5y'];
const pcRange = () => PC_RANGES.includes(store.pcRange) ? store.pcRange : '1d';
let pcHover = false, pcBusy = false, pcSeqKey = '';
const PC_LBL = { '1h': 'past hour', '1d': 'today', '1w': 'past week', '1m': 'past month', '3m': 'past 3 months', ytd: 'this year', '1y': 'past year', '5y': 'past 5 years' };
// longer ranges: [chart range, bucket size, cache time]
const PC_LONG = { '1w': ['week', 5 * 60e3, 5 * 60e3], '1m': ['pm1', 3600e3, 15 * 60e3], '3m': ['pm3', 3600e3, 15 * 60e3], '1y': ['py1', 864e5, 60 * 60e3], ytd: ['py1', 864e5, 60 * 60e3], '5y': ['py5', 864e5, 60 * 60e3] };
// yesterday's close for both accounts together (so 1D matches the Today number at the top)
function prevCloseTotal() {
  let v = 0;
  for (const h of mergeHoldings(store.accounts.individual || [], store.accounts.roth || [])) {
    const q = quotes[h.symbol]; if (!q || (q.prevClose ?? q.price) == null) return null;
    v += h.shares * (q.prevClose ?? q.price);
  }
  return v || null;
}
// live samples of your total, recorded every refresh (keeps 1H dense after hours / overnight).
// Saved to disk for the whole trading day (8 PM to 8 PM New York time, when overnight trading starts),
// so quitting or restarting the app doesn't reset the hour. The iPhone home screen widget adds samples too.
let pcSamples = [], pcSampleKey = '', pcSavedAt = 0, pcLoad = null, pcDay = '';
const pcHoldKey = () => mergeHoldings(store.accounts.individual || [], store.accounts.roth || []).map(h => h.symbol + ':' + h.shares).join(',');
// trading day id: the New York date four hours from now (so it rolls over at 8 PM, when overnight trading opens)
const tradeDay = (t = Date.now()) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(t + 4 * 3600e3));
const kvGet = async (k) => { if (api.kvGet) return api.kvGet(k); try { return JSON.parse(localStorage.getItem('mm-' + k) || 'null'); } catch { return null; } };
const kvSet = async (k, v) => { if (api.kvSet) return api.kvSet(k, v); try { localStorage.setItem('mm-' + k, JSON.stringify(v)); } catch {} };
function livePortfolioValue() {
  let v = 0;
  for (const h of mergeHoldings(store.accounts.individual || [], store.accounts.roth || [])) {
    if (!(h.shares > 0)) continue;
    const q = quotes[h.symbol]; if (!q || q.price == null) return null;
    v += h.shares * (q.extPrice ?? q.price);
  }
  return v || null;
}
// keep every sample for the last hour, one per minute before that (plenty for the 1H chart, small on disk)
function thinSamples(list, now) {
  const out = [], seen = new Set();
  for (const p of list.sort((a, b) => a.t - b.t)) {
    if (now - p.t < 3600e3) { out.push(p); continue; }
    const m = Math.floor(p.t / 60e3); if (seen.has(m)) { out[out.length - 1] = p; continue; } seen.add(m); out.push(p);
  }
  return out;
}
async function loadSamples(key, day) {
  const j = await kvGet('pc-samples').catch(() => null);
  const saved = j && j.key === key && j.day === day ? (j.s || []) : [];
  const have = new Set(pcSamples.map(p => p.t));
  pcSamples = thinSamples([...saved.filter(p => !have.has(p.t)), ...pcSamples], Date.now());
}
function recordSample() {
  const key = pcHoldKey(), day = tradeDay(), now = Date.now();
  if (key !== pcSampleKey || day !== pcDay) {   // new trading day or different holdings: start fresh, then pick up what's saved
    pcSampleKey = key; pcDay = day; pcSamples = [];
    pcLoad = loadSamples(key, day);
  }
  const v = livePortfolioValue(); if (v == null) return;
  pcSamples.push({ t: now, v });
  if (now - pcSavedAt > 30e3) {
    pcSavedAt = now;
    Promise.resolve(pcLoad).then(async () => {
      // merge with anything the iPhone widget saved meanwhile, then save
      const j = await kvGet('pc-samples').catch(() => null);
      if (j && j.key === key && j.day === day) { const have = new Set(pcSamples.map(p => p.t)); pcSamples.push(...(j.s || []).filter(p => !have.has(p.t))); }
      pcSamples = thinSamples(pcSamples, Date.now());
      kvSet('pc-samples', { key, day, s: pcSamples });
    });
  }
}
// ---------- imported buy/sell history (Fidelity activity CSV) ----------
// Shares held at time t = today's shares, minus what was bought after t, plus what was sold after t.
const tradesFor = (scope) => (store.trades || []).filter(t => scope === 'total' || t.a === scope);
function sharesOverTime(scope, current) {
  const by = new Map();
  for (const t of tradesFor(scope)) {
    if (!by.has(t.sym)) by.set(t.sym, []);
    by.get(t.sym).push({ t: Date.parse(t.d + 'T09:30:00-05:00'), q: +t.qty || 0 });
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
    .map(x => ({ t: Date.parse(x.d + 'T09:30:00-05:00'), amt: x.amt != null ? -x.amt : x.qty * x.price })).sort((a, b) => a.t - b.t);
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

const SPAN_MS = { '1h': 864e5, '1d': 864e5, '1w': 7 * 864e5, '1m': 31 * 864e5, '3m': 92 * 864e5, '1y': 366 * 864e5, '5y': 1830 * 864e5,
  get ytd() { return Date.now() - ytdStart() + 864e5; } };
// midnight Jan 1 (New York time) of this year
function ytdStart() { return Date.parse(new Date().toLocaleString('en-US', { timeZone: 'America/New_York', year: 'numeric' }) + '-01-01T00:00:00-05:00'); }

async function portfolioSeries(range) {
  const cur = {};
  for (const h of mergeHoldings(store.accounts.individual || [], store.accounts.roth || [])) cur[h.symbol] = (cur[h.symbol] || 0) + (+h.shares || 0);
  const held = sharesOverTime('total', cur), syms = held.syms(Date.now() - SPAN_MS[range]);   // includes stocks sold during this range
  if (!syms.length) return null;
  const long = PC_LONG[range];
  const step = long ? long[1] : 60e3;
  const charts = await Promise.all(syms.map(s => getChart(s, long ? long[0] : 'live', long ? long[2] : 50e3).catch(() => null)));
  // overnight (8 PM to 4 AM): minute bars from Alpaca fill the minutes the app wasn't open, so the line has no jumps back to the 8 PM price
  const night = !long ? await overnightBars(syms) : {};
  const lines = syms.map((sym, k) => {
    let pts = ((charts[k] && charts[k].points) || []).map(p => ({ t: (step >= 864e5 ? Math.floor : Math.round)(p.t / step) * step, v: p.v }));
    if (night[sym] && night[sym].length) {
      const nb = night[sym].map(p => ({ t: Math.floor(p.t / step) * step, v: p.v }));
      const have = new Set(nb.map(p => p.t));
      pts = pts.filter(p => !have.has(p.t)).concat(nb).sort((a, b) => a.t - b.t);
    }
    const q = quotes[sym];
    return { sym, pts, i: 0, last: pts.length ? pts[0].v : (q && (q.prevClose ?? q.price)) };
  });
  const all = lines.flatMap(L => L.pts.map(p => p.t));
  if (!all.length) return null;
  const tFirst = Math.min(...all), tLast = Math.max(...all);
  let dataT = 0;   // newest price behind the value just worked out
  const valueAt = (t) => { let v = 0; dataT = 0; for (const L of lines) { while (L.i < L.pts.length && L.pts[L.i].t <= t) { L.last = L.pts[L.i].v; L.lt = L.pts[L.i].t; L.i++; } if (L.lt > dataT) dataT = L.lt; v += held.at(L.sym, t) * (L.last || 0); } return v; };
  const now = Date.now(), liveV = livePortfolioValue();

  if (long) {
    // every bar any stock traded (5-minute, hourly or daily), overnight/weekend gaps removed (drawn evenly like Robinhood)
    let out = [...new Set(all)].sort((a, b) => a - b).map(t => ({ t, v: valueAt(t) }));
    if (range === 'ytd') { const y0 = ytdStart(), k = out.findIndex(p => p.t >= y0); if (k > 0) out = out.slice(k - 1); }   // from last year's final close
    const firstHeld = out.findIndex(p => p.v > 0);   // before your first buy there's nothing to chart
    if (firstHeld > 0) out = out.slice(Math.max(0, firstHeld - 1));
    if (liveV) out.push({ t: Math.max(now, tLast + 1), v: liveV });
    return out;
  }
  // 1D / 1H: one point every minute with no gaps (quiet minutes keep the last price), plus live samples
  const end = Math.floor(Math.max(range === '1h' ? now : tLast, tLast) / step) * step;
  const start = range === '1h' ? end - 59 * step : tFirst;
  const out = [];
  for (let t = Math.min(start, tFirst); t <= end; t += step) { const v = valueAt(t); if (t >= start) out.push({ t, v, d: dataT }); }
  // live samples are more precise than minute bars: use them where we have them
  const samp = pcSamples.filter(p => p.t >= start - 30 * 60e3);
  if (samp.length) {
    const byMin = new Map(); for (const p of samp) byMin.set(Math.floor(p.t / step) * step, true);
    const merged = out.filter(p => !byMin.has(p.t)).concat(samp.map(p => ({ ...p, s: 1 }))).sort((a, b) => a.t - b.t);
    // a minute with no newer price than the last live sample keeps that sample's value (no drop back to an older price)
    let lastS = null;
    for (const p of merged) { if (p.s) lastS = p; else if (lastS && p.d <= lastS.t) p.v = lastS.v; }
    out.length = 0; out.push(...merged.filter(p => p.t >= start));
  }
  if (liveV) out.push({ t: Math.max(now, out.length ? out[out.length - 1].t + 1 : now), v: liveV });
  return out;
}
async function renderPChart() {
  const box = $('pchart');
  // only on the main list of the Individual / Roth IRA tabs (not Allocation, History, Overnight or Watchlist)
  const on = showPChart() && allHoldings().length > 0 && !isWatchTab() && currentView() === 'list';
  box.hidden = !on;
  if (!on || pcHover || pcBusy) return;
  pcBusy = true;
  try {
    const range = pcRange();
    document.querySelectorAll('#pcSeg button').forEach(b => b.classList.toggle('on', b.dataset.r === range));
    const pts = await portfolioSeries(range);
    if (!pts || pts.length < 2) { $('pcChg').textContent = 'Loading chart…'; return; }
    const first = (range === '1d' && prevCloseTotal()) || pts[0].v, last = pts[pts.length - 1].v;
    // with imported buys/sells in this range: Fidelity-style returns (deposits aren't gains), line drawn without the deposit jumps
    const A = flowAdjust('total', pts), adj = A.hasFlow;
    // S&P 500 over the same period, scaled to start where your line starts
    let bench = null, spAt = null;
    if (store.showBench !== false) {
      try {
        const long = PC_LONG[range], spx = await getChart('SPY', long ? long[0] : 'live', long ? long[2] : 50e3);
        const sp = ((spx && spx.points) || []).map(p => ({ t: (long && long[1] >= 864e5 ? Math.floor : Math.round)(p.t / (long ? long[1] : 60e3)) * (long ? long[1] : 60e3), v: p.v }));
        if (sp.length > 1) {
          let k = 0, last = null; const at = pts.map(p => { while (k < sp.length && sp[k].t <= p.t) { last = sp[k].v; k++; } return last; });
          const i0 = at.findIndex(v => v != null), sp0 = i0 >= 0 ? at[i0] : null;
          const line0 = (adj ? A.line : pts)[Math.max(0, i0)].v;
          if (sp0) { bench = new Map(); spAt = new Map(); pts.forEach((p, i) => { if (at[i] != null) { bench.set((adj ? A.line : pts)[i].t, line0 * at[i] / sp0); spAt.set(p.t, at[i] / sp0 - 1); } }); }
        }
      } catch {}
    }
    const spTxt = (t) => { const v = spAt && (spAt.get(t) ?? [...spAt.values()].pop()); return v == null ? '' : ` <span class="muted pc-sp">· S&amp;P <span style="color:${v >= 0 ? RH_UP : RH_DOWN}">${fmtPct(v)}</span></span>`; };
    const idx = new Map(pts.map((p, i) => [p.t, i]));
    const at = (p) => idx.get(p.t) ?? pts.length - 1;
    const gainAt = (i) => adj ? [A.mkt[i], A.ret[i]] : [pts[i].v - first, first ? (pts[i].v - first) / first : 0];
    const chg = gainAt(pts.length - 1)[adj ? 1 : 0];   // with imported history the line color follows the % return, like Fidelity
    const color = chg >= 0 ? RH_UP : RH_DOWN;
    const label = (i) => { const [c, pc] = gainAt(i);
      // with imported history: just the % return, like Fidelity's Returns chart (no $ next to it that could point the other way)
      if (adj) return `<span class="muted">Return</span> <span style="color:${pc >= 0 ? RH_UP : RH_DOWN}">${fmtPct(pc)}</span>`;
      return `<span class="muted">Total</span> <span style="color:${c >= 0 ? RH_UP : RH_DOWN}">${fmtSigned(c)} (${fmtPct(pc)})</span>`; };
    const setLabel = (p) => { $('pcChg').innerHTML = (p ? `<b class="pc-v">${fmtMoney(pts[at(p)].v)}</b> ` + label(at(p)) : label(pts.length - 1)) + spTxt(p ? pts[at(p)].t : pts[pts.length - 1].t); };
    const setRange = (a, b) => { const i = at(a), j = at(b);
      const [c, pc] = adj ? A.between(i, j) : [pts[j].v - pts[i].v, pts[i].v ? (pts[j].v - pts[i].v) / pts[i].v : 0];
      $('pcChg').innerHTML = `<b class="pc-v">${fmtMoney(pts[i].v)} → ${fmtMoney(pts[j].v)}</b> ` + (adj
        ? `<span class="muted">Return</span> <span style="color:${pc >= 0 ? RH_UP : RH_DOWN}">${fmtPct(pc)}</span>`
        : `<span style="color:${c >= 0 ? RH_UP : RH_DOWN}">${fmtSigned(c)} (${fmtPct(pc)})</span>`); };
    setLabel(null);
    $('pcChg').title = `Both accounts combined, ${PC_LBL[range]}` + (adj ? '. Returns are time-weighted like Fidelity\'s rate of return: money you add isn\'t a gain.' : '');
    $('pchart').style.setProperty('--rh', color);
    const fmtT = (t) => new Date(t).toLocaleString('en-US', range === '1w' ? { weekday: 'short', hour: 'numeric', minute: '2-digit' }
      : range === '1m' || range === '3m' ? { month: 'short', day: 'numeric', hour: 'numeric' }
      : range === '1y' || range === '5y' || range === 'ytd' ? { month: 'short', day: 'numeric', year: 'numeric' } : { hour: 'numeric', minute: '2-digit' });
    // 1D spans the whole trading day like Robinhood (line stops partway until the close); extended hours drawn fainter
    const open = etToday(9, 30), close = etToday(16, 0), lastT = pts[pts.length - 1].t;
    const tEnd = range === '1d' && lastT >= pts[0].t ? (lastT < close ? close : etToday(20, 0)) : null;   // 1H already spans exactly 60 minutes
    const minSpan = first * ({ '1h': 0.003, '1d': 0.008, '1w': 0.02, '1m': 0.04, '3m': 0.06, ytd: 0.1, '1y': 0.12, '5y': 0.25 })[range];
    rhChart($('pcPlot'), { zoomKey: range, bench, pts: adj ? A.line : pts, base: range === '1d' && !adj ? first : null, color, height: 80, fmtT, onScrub: setLabel, onRange: setRange, minSpan, even: !!PC_LONG[range],
      tEnd: tEnd && tEnd > lastT && tEnd - lastT < 18 * 3600e3 ? tEnd : null, regular: range === '1d' ? [open, close] : null });
  } catch (e) { $('pcChg').textContent = 'Chart unavailable'; }
  finally { pcBusy = false; }
}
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
async function getChart(sym, range, maxAgeMs) {
  const k = sym + '|' + range, c = chartCache[k];
  if (c && Date.now() - c.at < maxAgeMs) return c.data;
  const data = await api.fetchChart(sym, range);
  chartCache[k] = { at: Date.now(), data };
  return data;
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
let earnMap = {}, infoMap = {}, extraAt = 0;
async function loadExtras(force) {
  if (!force && Date.now() - extraAt < 3 * 3600e3) return;
  extraAt = Date.now();
  try { if (api.earnings) earnMap = await api.earnings() || {}; } catch {}
  try { const syms = allHoldings().map(h => h.symbol); if (api.stockInfo && syms.length) infoMap = { ...infoMap, ...(await api.stockInfo([...new Set(syms)]) || {}) }; } catch {}
  render();
}
function earnBadge(sym) {
  const e = earnMap[sym]; if (!e) return '';
  const days = Math.round((Date.parse(e.d + 'T12:00:00Z') - Date.parse(etDate() + 'T12:00:00Z')) / 864e5);
  if (days < 0 || days > 7) return '';
  const when = days === 0 ? 'Today' : days === 1 ? 'Tmrw' : new Date(e.d + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' });
  const t = e.time === 'before open' ? ' AM' : e.time === 'after close' ? ' PM' : '';
  return ` <span class="earn" title="Earnings ${esc(new Date(e.d + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric', timeZone: 'UTC' }))}${e.time ? ', ' + e.time : ''}">📅 ${when}${t}</span>`;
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
  const share = acctTotal ? (s.value / acctTotal * 100) : null;
  const valLine = showValues()
    ? `<div class="pos-val"><b>${fmtMoney(s.value)}</b> · ${+s.shares.toFixed(4)} sh${share != null ? ` · ${share.toFixed(1)}%` : ''}</div>` : '';
  return `<div class="row tap" data-sym="${esc(h.symbol)}">
    <div class="left"><div class="sym">${esc(h.symbol)}${bell(h.symbol)}${earnBadge(h.symbol)}</div><div class="sub">${esc(q.name)}</div>${valLine}${range52Line(q)}</div>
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
    <div class="left"><div class="sym">${esc(sym)}${bell(sym)}${earnBadge(sym)}</div><div class="sub">${esc(q.name)}</div>${range52Line(q)}</div>
    ${sparkSvg(q)}
    <div class="right">
      <div class="price" data-k="p:${esc(sym)}">${fmtMoney(q.price, q.currency)}</div>
      <button class="badge ${cls(chg)}">${text}</button>
    </div>${extLine(q, sym)}</div>`;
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
function currentView() { return isWatchTab() ? 'list' : (store.view || 'list'); }

function render() {
  recordSample();
  renderPChart();
  const acct = store.activeAccount;
  const list = holdings();
  const everything = allHoldings();
  const t = totals(everything);          // top section = Individual + Roth combined
  const ta = totals(list);               // this tab only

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
    : { open: 'Market Open', pre: 'Pre-Market', post: 'After Hours', overnight: 'Overnight', closed: 'Market Closed' }[sess];

  // caption + view switch
  const view = currentView();
  $('viewSeg').hidden = isWatchTab();
  document.querySelectorAll('#viewSeg button').forEach(b => b.classList.toggle('on', b.dataset.view === view));
  $('modeLbl').hidden = view !== 'list';
  $('modeLbl').textContent = (isWatchTab() ? (store.displayMode === 1 ? 'Today $' : 'Today %') : MODES[store.displayMode]) + ' ⇅';
  if (isWatchTab()) {
    $('holdCount').innerHTML = `<b>Watchlist</b> · ${watchlist().length} stock${watchlist().length === 1 ? '' : 's'}`;
  } else {
    $('holdCount').innerHTML = `<b>${ACCT_LABEL[acct]}</b> · ${list.length} holding${list.length === 1 ? '' : 's'}` +
      (ta.any ? ` · ${fmtMoney(ta.value)} <span class="${cls(ta.dayGain)}">${fmtSigned(ta.dayGain)}</span>` : '');
  }
  const emptyNow = isWatchTab() ? !watchlist().length : view === 'night' ? !allHoldings().length : !list.length;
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
      const syms = watchlist().slice().sort((a, b) => {
        const qa = quotes[a], qb = quotes[b];
        return (qb && qb.prevClose ? (qb.price - qb.prevClose) / qb.prevClose : -9) - (qa && qa.prevClose ? (qa.price - qa.prevClose) / qa.prevClose : -9);
      });
      $('list').innerHTML = syms.map(watchRow).join('');
    } else {
      const rows = list.map(h => ({ h, s: positionStats(h) })).sort((a, b) => (b.s?.value ?? -1) - (a.s?.value ?? -1));
      $('list').innerHTML = rows.map(({ h, s }) => holdingRow(h, s, ta.value)).join('');
    }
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
  let parts = list.map(h => ({ sym: h.symbol, s: positionStats(h) })).filter(p => p.s && p.s.value > 0)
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
  have.sort((a, b) => b.on.gain - a.on.gain);
  const missing = rows.filter(r => !r.on).map(r => r.h.symbol);
  const asOf = Math.max(...have.map(r => r.q.extTime || 0));
  el.innerHTML = `
    <div class="night-sum">
      <div><span class="k">Overnight · Individual + Roth IRA</span>
        <b class="${cls(gain)}">${fmtSigned(gain)}</b> <span class="${cls(gain)}">${fmtArrowPct(base ? gain / base : 0)}</span></div>
      <span class="night-asof">vs 4 PM close${asOf ? ' · ' + new Date(asOf).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) : ''}</span>
    </div>
    <div class="night-head"><span>Stock</span><span>Overnight</span><span>Per share</span><span>Your shares</span></div>
    ${have.map(r => `
      <div class="night-row tap" data-sym="${esc(r.h.symbol)}">
        <span class="n-sym">${esc(r.h.symbol)}</span>
        <span class="n-px">${fmtMoney(r.on.price)}</span>
        <span class="${cls(r.on.chg)}">${fmtSigned(r.on.chg)}<small>${fmtPct(r.on.pct)}</small></span>
        <b class="${cls(r.on.gain)}">${fmtSigned(r.on.gain)}</b>
      </div>`).join('')}
    ${missing.length ? `<p class="alloc-note">No overnight trading for: ${missing.map(esc).join(', ')}.</p>` : ''}`;
}

// ---------- portfolio history ----------
let histBusy = false, histAt = 0, histKey = '';
function histScopeValue(entry, scope) { return scope === 'total' ? entry.t : scope === 'individual' ? entry.i : entry.r; }

function recordHistory() {
  const hs = allHoldings();
  if (!hs.length || !hs.every(h => quotes[h.symbol]?.price != null)) return;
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
  const fetchRange = range === '5y' ? '5y' : '1y';
  const charts = await Promise.all(syms.map(s => getChart(s, fetchRange, 30 * 60 * 1000).catch(() => null)));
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
    if (Object.keys(last).length < syms.length * 0.5) continue;  // skip dates before most stocks have data
    const t = Date.parse(d + 'T16:00:00-05:00');
    out.push({ d, v: syms.reduce((a, s) => a + (last[s] != null ? last[s] * held.at(s, t) : 0), 0) });
  }
  const firstHeld = out.findIndex(p => p.v > 0);
  return firstHeld > 0 ? out.slice(firstHeld - 1) : out;
}

async function renderHist(force) {
  const scope = store.histScope === 'acct' && !isWatchTab() ? store.activeAccount : 'total';
  const range = store.histRange || '3mo';
  const key = scope + '|' + range;
  if (!force && key === histKey && Date.now() - histAt < 60000 && $('hist').innerHTML) return;
  if (histBusy) return;
  histBusy = true; histKey = key; histAt = Date.now();
  const el = $('hist');
  if (!el.querySelector('.hist-chart')) el.innerHTML = '<div class="chart-empty">Loading history…</div>';
  try {
    const est = await estimateHistory(range, scope);
    const rec = (store.history || []).map(e => ({ d: e.d, v: histScopeValue(e, scope) })).filter(e => e.v != null);
    const recMap = new Map(rec.map(e => [e.d, e.v]));
    const merged = new Map(est.map(e => [e.d, e.v]));
    for (const [d, v] of recMap) merged.set(d, v);
    // today's live value
    const liveVal = scope === 'total' ? totals(allHoldings()).value : totals(store.accounts[scope] || []).value;
    if (liveVal) merged.set(etDate(), liveVal);
    const days = { '1mo': 31, '3mo': 92, '1y': 366, '5y': 1830 }[range];
    const sorted = [...merged].sort((a, b) => a[0] < b[0] ? -1 : 1);
    let cutoff = etDate(new Date(Date.now() - (days || 0) * 864e5));
    if (range === 'ytd') { const y0 = etDate().slice(0, 4) + '-01-01', prior = sorted.filter(([d]) => d < y0).pop(); cutoff = prior ? prior[0] : y0; }   // from last year's final close
    const pts = sorted.filter(([d]) => d >= cutoff)
      .map(([d, v]) => ({ t: Date.parse(d + 'T16:00:00-05:00'), v }));
    const firstRec = rec.length ? rec[0].d : null;
    const HA = pts.length > 1 ? flowAdjust(scope, pts) : null;
    const chg = HA ? HA.mkt[pts.length - 1] : null;
    const chgPct = HA ? HA.ret[pts.length - 1] : null;
    const scopeName = scope === 'total' ? 'Total portfolio' : ACCT_LABEL[scope];
    el.innerHTML = `
      <div class="hist-top">
        <div class="seg sm" id="hScope"><button data-s="total">Total</button><button data-s="acct">${esc(ACCT_LABEL[store.activeAccount] || 'Account')}</button></div>
        <div class="rseg sm" id="hRange"><button data-r="1mo">1M</button><button data-r="3mo">3M</button><button data-r="ytd">YTD</button><button data-r="1y">1Y</button><button data-r="5y">5Y</button></div>
      </div>
      <div class="hist-chg">${esc(scopeName)}: ${tradesFor(scope).length ? `return <b class="${cls(chgPct)}">${fmtPct(chgPct)}</b>` : `<b class="${cls(chg)}">${fmtSigned(chg)} (${fmtPct(chgPct)})</b>`} ${{ '1mo': 'over 1 month', '3mo': 'over 3 months', ytd: 'this year', '1y': 'over 1 year', '5y': 'over 5 years' }[range]}</div>
      <div class="hist-chart d-chart"></div>
      <p class="alloc-note">${firstRec ? `Recorded daily since ${new Date(firstRec + 'T12:00:00').toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })}. ` : ''}${tradesFor(scope).length ? `Uses your imported Fidelity buys and sells (${tradesFor(scope).length}). Return is time-weighted like Fidelity's rate of return.` : (!firstRec || firstRec > cutoff ? 'Earlier values are estimated from your current shares. Import your Fidelity history in Settings → Holdings for exact values.' : '')}</p>`;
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
      pts, color: up ? '#30d158' : '#ff453a', height: 150,
      fmtT: (t) => new Date(t).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
    });
  } catch (e) {
    el.innerHTML = `<div class="chart-empty">Couldn't load history: ${esc(e.message || e)}</div>`;
  } finally { histBusy = false; }
}

document.querySelectorAll('#viewSeg button').forEach(b => b.onclick = async () => {
  store = await api.setStore({ view: b.dataset.view });
  histKey = '';
  render();
});

// ---------- "Live · updated 3s ago" ----------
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

function applyLayout() {
  const w = $('widget');
  const W = window.innerWidth, H = window.innerHeight;
  const compact = !overlay && (W < 300 || H < 230);
  const tiny = compact && H < 190;
  w.className = ['widget',
    store.theme === 'oled' ? 'theme-oled' : '',
    store.locked ? 'locked locked-size' : '',
    W < 330 ? 'narrow' : '',
    compact ? 'compact' : '', compact && H < 270 ? 'short' : '', tiny ? 'tiny' : ''].filter(Boolean).join(' ');
}
window.addEventListener('resize', () => {
  if (!store) return;
  applyLayout();
  if (overlay === 'detail') { detailChartAt = 0; loadDetailChart(); }
  else if (currentView() === 'hist') { histKey = ''; render(); }
});

// ---------- price alerts ----------
function checkAlerts() {
  const alerts = store.alerts || [];
  if (!alerts.length) return;
  let changed = false;
  const today = etDate();
  for (const a of alerts) {
    const q = quotes[a.symbol];
    if (!a.active || !q || q.price == null) continue;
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
  setTimeout(() => api.setEditing(false), 500);
  applyLayout();
  render();
}

async function openDetail(sym) {
  if (!sym) return;
  detailSym = sym; detailChartAt = 0; detailRngHtml = '';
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
  $('dName').textContent = q ? q.name : '';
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
        ${stat('All time', life != null ? `<span class="${cls(life)}">${fmtSigned(life)} (${fmtPct(lifePct)})</span>` : 'add avg cost')}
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
    if (range === '1d' && q && q.price != null && pts.length && pts[pts.length - 1].v !== q.price) pts.push({ t: Date.now(), v: q.price });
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
      zoomKey: sym + range, pts, base, refs, color: up ? '#30d158' : '#ff453a', height: 180,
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
    el.innerHTML = `<div class="chart-empty">Couldn't load chart: ${esc(e.message || e)}</div>`;
  }
}

document.querySelectorAll('#dRanges button').forEach(b => b.onclick = () => {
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
  loadExtras().catch(() => {});
  clearTimeout(timer);
  if (fetching) return;
  fetching = true;
  const syms = allSymbols();
  if (detailSym && !syms.includes(detailSym)) syms.push(detailSym);
  try {
    if (syms.length) {
      const res = await api.fetchQuotes(syms);
      let okCount = 0;
      for (const r of res) {
        if (r.ok) { quotes[r.symbol] = r.data; delete errors[r.symbol]; okCount++; }
        else errors[r.symbol] = r.error;
      }
      if (okCount) lastUpdate = Date.now();
      if (store.hasAlpaca && clockSession() === 'overnight') await applyOvernight(syms);
    }
  } catch (e) { console.error(e); }
  fetching = false;
  checkAlerts();
  recordHistory();
  if (!editing) render();
  if (overlay === 'detail' && detailRange === '1d' && Date.now() - detailChartAt > 60000) loadDetailChart();
  const secs = currentSession() !== 'closed' ? (+store.refreshSeconds || 5) : CLOSED_SECS;
  timer = setTimeout(refresh, secs * 1000);
}

// ---------- overnight prices (Alpaca) ----------
let overnightError = null;
async function applyOvernight(syms) {
  try {
    const on = await api.fetchOvernight(syms);
    overnightError = null;
    for (const [sym, o] of Object.entries(on)) {
      const q = quotes[sym];
      if (!q || !o.price) continue;
      q.extPrice = o.price; q.extSession = 'overnight'; q.extTime = o.time; q.session = 'overnight';
      logNight(sym, o.price);
    }
  } catch (e) { overnightError = e.message || String(e); }
}

// ---------- tabs ----------
async function switchAccount(acct) {
  if (!TAB_LABEL[acct] || acct === store.activeAccount) return;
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
       <input class="cost-in" placeholder="${(() => { const c = h.symbol && h.shares ? historyCost(h.symbol, +h.shares) : null; return c != null ? c.toFixed(2) + ' (from history)' : '150.00 (optional)'; })()}" inputmode="decimal" value="${h.cost ?? ''}">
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

async function openEditor(tab, page) {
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
  $('setSpark').checked = showSpark();
  $('setExt').checked = showExt();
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

async function closeEditor() {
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
  const theme = document.querySelector('#setTheme button.on')?.dataset.theme || store.theme;
  store = await api.setStore({
    accounts: { individual: results.individual, roth: results.roth },
    watchlist: results.watch,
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
    showSpark: $('setSpark').checked,
    showExt: $('setExt').checked
  });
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
  if (page === 'holdings') updateTradeStat();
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
    showValues: $('setValues').checked, showExt: $('setExt').checked };
}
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
  const chart = d.showPChart ? '<div class="pv-chart"></div>' : '';
  $('pvLive').innerHTML = `<div class="pv-bar"><b>Individual</b> · 5 holdings</div>${chart}<div class="pv-rows">${pvRow(d)}</div>`;
  if (d.showPChart) { const { pts, base } = pvChartSeries(); rhChart($('pvLive').querySelector('.pv-chart'), { noZoom: true, pts, base, color: RH_UP, height: 56, even: true, fmtT: t => new Date(t).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) }); }
  // each card shows just its own piece, always in the "on" look; cards that are off are dimmed
  const { pts, base } = pvChartSeries();
  rhChart($('pvPChart'), { noZoom: true, pts, base, color: RH_UP, height: 50, even: true, fmtT: t => new Date(t).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) });
  $('pvSpark').innerHTML = `<div class="pv-piece">${withPreview({ showSpark: true }, () => sparkSvg(PV_Q))}</div>`;
  $('pv52').innerHTML = `<div class="pv-piece pv-left">${withPreview({ show52: true }, () => range52Line(PV_Q))}</div>`;
  $('pvValues').innerHTML = `<div class="pv-piece pv-left"><div class="sym">NVDA</div><div class="sub">NVIDIA Corp.</div><div class="pos-val"><b>$2,140.80</b> · 12 sh · 31.0%</div></div>`;
  $('pvExt').innerHTML = `<div class="pv-piece pv-ext">${withPreview({ showExt: true }, () => extLine(PV_Q, PV_Q.symbol))}</div>`;
  document.querySelectorAll('#back .tcard').forEach(c => c.classList.toggle('off', !$(c.dataset.for).checked));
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
  $('clearAct').hidden = !t.length;
  const miss = t.length ? missingHistory() : [];
  $('trWarn').hidden = !miss.length;
  if (miss.length) $('trWarn').textContent = `⚠ Your history shows more shares bought than you own now for ${miss.slice(0, 4).join(', ')}${miss.length > 4 ? ' and more' : ''}. Re-import your positions (above) so they're up to date, or import the history that has the missing sells.`;
}
const afterTrades = () => { updateTradeStat(); histKey = ''; pcHover = false; renderPChart(); if (currentView() === 'hist') render(); };
$('importAct').onclick = async () => {
  const msg = $('trMsg'); msg.className = 'ed-msg'; msg.textContent = '';
  const r = await api.importActivity(edAcct !== 'watch' ? edAcct : store.activeAccount);
  if (!r || r.canceled) return;
  if (r.error) { msg.textContent = r.error; return; }
  store = r.store; msg.className = 'ed-msg ok'; msg.textContent = r.summary + '. Your charts now use it.';
  afterTrades();
};
$('clearAct').onclick = async () => {
  if (!confirm('Remove your imported buy and sell history? Charts go back to estimating from your current shares.')) return;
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
$('discUnlink').onclick = async () => {
  store = await api.discordUnlink();
  $('discMsg').className = 'alp-msg'; $('discMsg').textContent = 'Unlinked';
  renderDiscord();
};

function botStatusHtml(st) {
  if (!st) return '';
  const label = { off: 'Off', 'needs token': 'Paste the bot token to start', starting: 'Starting…', joining: 'Connecting to your server…',
    waiting: 'Online, but not in a server yet', online: 'Online', reconnecting: 'Reconnecting…', error: 'Problem', stopped: 'Stopped' }[st.state] || st.state;
  const color = st.state === 'online' ? 'up' : st.state === 'error' ? 'down' : '';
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
  $('botStatus').innerHTML = botStatusHtml(await api.botStatus());
}
$('botSave').onclick = async () => {
  const msg = $('botMsg'); msg.className = 'alp-msg'; msg.textContent = 'Starting…';
  store = await api.setBot({
    enabled: $('botOn').checked,
    token: $('botToken').value.trim() || undefined,
    xBearer: $('xBearer').value.trim() || undefined,
    xAccounts: $('xAccounts').value.split(/[\s,]+/).filter(Boolean),
    xDailyCap: +$('xCap').value || 200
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
document.addEventListener('keydown', (e) => { if (editing && e.key === 'Enter' && e.target.id !== 'aVal') closeEditor(); });
$('aVal').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('aAdd').click(); });

async function cycleMode() {
  store = await api.setStore({ displayMode: (store.displayMode + 1) % MODES.length });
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
  store = s;
  if (/buys and sells/.test(summary || '')) afterTrades();
  if (overlay === 'edit' && (!/buys and sells/.test(summary || '') || /^Synced/.test(summary || ''))) {   // keep the editor in sync with the new holdings
    drafts.individual = (store.accounts.individual || []).map(h => ({ ...h }));
    drafts.roth = (store.accounts.roth || []).map(h => ({ ...h }));
    showEdAccount(edAcct);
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
  initResize();
  applyLayout();
  render();
  if (!allSymbols().length) openEditor();
  refresh();
})();
