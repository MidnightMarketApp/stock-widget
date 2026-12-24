// Shared, dependency-free portfolio calculations. No network, storage or DOM access.
const MM = (() => {
  'use strict';
  const dayMs = 86400000;
  const dayFormat = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' });
  const etDay = t => dayFormat.format(t);
  // Resolve a U.S. market date at the given local hour, including daylight saving time.
  const zoneHour = new Intl.DateTimeFormat('en-US', { timeZone:'America/New_York', hour:'2-digit', hourCycle:'h23' });
  const dayOffsets = new Map();
  function marketTime(day, hour = 16, minute = 0) {
    if (!dayOffsets.has(day)) {
      const utc = Date.parse(day + 'T16:00:00Z');
      if (!Number.isFinite(utc)) return NaN;
      dayOffsets.set(day, 16 - Number(zoneHour.format(utc)));
    }
    return Date.parse(day + 'T00:00:00Z') + (hour + dayOffsets.get(day)) * 3600000 + minute * 60000;
  }
  // NYSE equity calendar (2026–2028), https://www.nyse.com/trade/hours-calendars.
  // Alpaca overnight (8 PM–4 AM) belongs to the following trading date:
  // https://docs.alpaca.markets/us/docs/245-trading-for-trading-api
  const marketHolidays = new Set([
    '2026-01-01','2026-01-19','2026-02-16','2026-04-03','2026-05-25','2026-06-19','2026-07-03','2026-09-07','2026-11-26','2026-12-25',
    '2027-01-01','2027-01-18','2027-02-15','2027-03-26','2027-05-31','2027-06-18','2027-07-05','2027-09-06','2027-11-25','2027-12-24',
    '2028-01-17','2028-02-21','2028-04-14','2028-05-29','2028-06-19','2028-07-04','2028-09-04','2028-11-23','2028-12-25'
  ]);
  const earlyCloses = new Set(['2026-11-27','2026-12-24','2027-11-26','2028-07-03','2028-11-24']);
  const sessionClock = new Intl.DateTimeFormat('en-US', { timeZone:'America/New_York', hour:'2-digit', minute:'2-digit', hourCycle:'h23' });
  const shiftMarketDay = (day, days) => new Date(Date.parse(day + 'T12:00:00Z') + days * dayMs).toISOString().slice(0,10);
  function isMarketDay(day) {
    const weekday = new Date(day + 'T12:00:00Z').getUTCDay();
    return weekday !== 0 && weekday !== 6 && !marketHolidays.has(day);
  }
  function marketSession(now = Date.now()) {
    const day = etDay(now);
    const p = Object.fromEntries(sessionClock.formatToParts(now).map(({type,value}) => [type,value]));
    const mins = Number(p.hour) * 60 + Number(p.minute);
    // An evening session can run only if the following date is a trading day.
    if (mins >= 1200) return isMarketDay(shiftMarketDay(day,1)) ? 'overnight' : 'closed';
    if (!isMarketDay(day)) return 'closed';
    if (mins < 240) return 'overnight';
    if (mins < 570) return 'pre';
    const early = earlyCloses.has(day);
    if (mins < (early ? 780 : 960)) return 'open';
    // NYSE late equity sessions end at 5 PM on listed half-days.
    return mins < (early ? 1020 : 1200) ? 'post' : 'closed';
  }
  function nextOvernightMinutes(now = Date.now()) {
    const t = Number(now), day = etDay(t);
    for (let i = 0; i <= 7; i++) {
      const evening = shiftMarketDay(day,i);
      if (!isMarketDay(shiftMarketDay(evening,1))) continue;
      const start = marketTime(evening,20);
      if (start > t) return Math.ceil((start - t) / 60000);
    }
    return null;
  }
  // Keep the target cadence measured from request start, with no overlapping polls.
  function pollDelay(seconds,elapsedMs) {
    const interval=Math.max(2,Number(seconds)||2)*1000;
    return Math.max(250,interval - Math.max(0,elapsedMs || 0));
  }
  function ticker(value) {
    const s = String(value || '').trim().toUpperCase();
    return /^[A-Z][A-Z0-9]{0,9}([.-][A-Z0-9]{1,3})?$/.test(s) ? s : '';
  }
  // Never replace a newer regular trade with an older extended bar.
  function livePrice(q) {
    if (!q) return null;
    if (q.session==='open' || !Number.isFinite(q.extPrice) || q.extPrice<=0 ||
        (q.extTime && q.time && q.extTime<q.time)) return q.price;
    return q.extPrice;
  }
  // During regular trading, the last completed close is the prior one.
  // Outside that session regularMarketPrice is the completed regular price.
  // A fund still publishing yesterday's NAV must not roll back another day.
  function closingValue(items, quotes, errors={}, now=Date.now()) {
    const today=etDay(now);
    let value=0, count=0;
    for (const {symbol,shares} of items) {
      if (!(shares>0)) continue;
      const q=quotes[symbol];
      if (!q || errors[symbol] || (q.currency && q.currency!=='USD')) return null;
      const intraday=q.session==='open' && (!q.time || etDay(q.time)===today);
      const price=intraday ? (q.hasPrevClose===false ? null : q.prevClose) : q.price;
      if (!Number.isFinite(price) || price<=0) return null;
      value+=price*shares;
      count++;
    }
    return count ? value : null;
  }
  // Both ratios use live position values. F1 is already a multiple, not EPS.
  // Separate denominators let a stock qualify for either metric independently.
  function weightedPE(items,quotes,stats,errors={},basis='trailing') {
    const shares=new Map();
    for (const h of items) if (h.shares>0 && Number.isFinite(Number(h.shares))) shares.set(h.symbol,(shares.get(h.symbol)||0)+Number(h.shares));
    let total=0, covered=0, sum=0, cached=false;
    const excluded=[], missing=[];
    for (const [symbol,qty] of shares) {
      const q=quotes[symbol], price=livePrice(q);
      if (!Number.isFinite(price) || price<=0 || (q.currency && q.currency!=='USD')) {
        missing.push(symbol); continue;
      }
      if (errors[symbol]) cached=true;
      const value=qty*price;
      total+=value;
      const {eps,fpe}=stats[symbol] || {};
      const multiple=basis==='forward' ? fpe : Number.isFinite(eps) && eps>0 ? price/eps : null;
      if (!Number.isFinite(multiple) || multiple<=0 || q.instrumentType==='MUTUALFUND' || q.instrumentType==='ETF') {
        excluded.push(symbol); continue;
      }
      covered+=value;
      sum+=value*multiple;
    }
    return {ratio:covered ? sum/covered : null,coverage:total ? covered/total : null,
      excluded,missing,cached,count:shares.size-excluded.length-missing.length};
  }
  function summarize(items, quotes, errors = {}) {
    const positions = new Map();
    for (const h of items) {
      if (!h.symbol || !(h.shares > 0)) continue;
      positions.set(h.symbol, (positions.get(h.symbol) || 0) + Number(h.shares));
    }
    const rows = [], missing = [], cached = [];
    let total = 0, previous = 0, gains = 0, losses = 0;
    for (const [sym, qty] of positions) {
      const q = quotes[sym];
      if (!(q?.price > 0 && q.prevClose > 0) || (q.currency && q.currency !== 'USD')) { missing.push(sym); continue; }
      if (errors[sym]) cached.push(sym);
      const value = qty * q.price, delta = value - qty * q.prevClose;
      total += value;
      previous += qty * q.prevClose;
      if (delta > 0) gains += delta;
      if (delta < 0) losses += delta;
      rows.push({sym, qty, value, delta, move: q.price / q.prevClose - 1});
    }
    for (const r of rows) {
      r.weight = r.value / total;
      r.impact = r.delta / previous;
    }
    return { rows: rows.sort((a,b) => Math.abs(b.delta) - Math.abs(a.delta)), total, previous, gains, losses, missing, cached };
  }
  function shock(summary, symbol, percent) {
    if (summary.missing.length || !summary.total || !Number.isFinite(percent) || percent < -100) return null;
    const value = symbol === '*' ? summary.total : summary.rows.find(r => r.sym === symbol)?.value;
    if (!value) return null;
    const change = value * percent / 100;
    return { change, fraction: change / summary.total, future: summary.total + change, weight: value / summary.total };
  }

  // A month on the forecast is an allocation of the current indicated annual rate,
  // never a claim that a company has declared a payment for that date.
  const monthAt = (day, offset) => {
    const d = new Date(day.slice(0,7) + '-01T12:00:00Z');
    d.setUTCMonth(d.getUTCMonth() + offset);
    return d.toISOString().slice(0,7);
  };
  function income(items, payouts, info, today) {
    const past = Array.from({length:12}, (_,i) => ({ month:monthAt(today, i-11), value:0, payments:[] }));
    const future = Array.from({length:12}, (_,i) => ({ month:monthAt(today, i+1), value:0, payments:[] }));
    const positions = new Map(), up = [], rates = [], uncovered = [];
    let annual = 0, allocated = 0;
    for (const h of items) if (+h.shares > 0) positions.set(h.symbol, (positions.get(h.symbol) || 0) + Number(h.shares));
    for (const d of payouts) {
      if (!(d.amt > 0) || d.d > today) continue;
      const bucket = past.find(m => m.month === d.d.slice(0,7));
      if (bucket) {
        bucket.value += +d.amt;
        bucket.payments.push({ sym:d.sym, value:+d.amt, date:d.d, kind:d.kind || 'Payout' });
      }
    }
    for (const [sym, qty] of positions) {
      const inf = info[sym];
      for (const p of inf?.upcoming || []) {
        const date = p.pay || p.ex;
        if (date && date >= today && p.amt > 0) up.push({ sym, date, pay:p.pay, ex:p.ex, value:p.amt * qty });
      }
      if (!(inf?.annualDiv > 0)) { uncovered.push(sym); continue; }
      const yearly = inf.annualDiv * qty;
      annual += yearly;
      // Require at least two distinct historical payment months. Count months once
      // even if the same ticker was held in both accounts. Exclude known non-dividends.
      const months = new Set(payouts.filter(d => d.sym === sym && d.d <= today && d.amt > 0 &&
        d.d.slice(0,7) >= past[0].month && (!d.kind || d.kind === 'Dividend')).map(d => d.d.slice(5,7)));
      const mapped = months.size >= 2;
      rates.push({sym, yearly, mapped});
      if (!mapped) continue;
      allocated += yearly;
      for (const m of future) if (months.has(m.month.slice(5))) {
        const value = yearly / months.size;
        m.value += value;
        m.payments.push({sym, value, kind:'Estimate'});
      }
    }
    return { past, future, annual, allocated, uncovered, rates:rates.sort((a,b)=>b.yearly-a.yearly), up:up.sort((a,b)=>a.date.localeCompare(b.date)) };
  }

  // Use complete, common close-to-close intervals. Failing a required quote
  // invalidates both adjacent intervals rather than silently assuming $0.
  function riskSeries(series, benchmark, sharesAt, adjust, since, today) {
    const daily = points => {
      const map = new Map();
      for (const p of points || []) {
        if (!Number.isFinite(p.t) || !(p.v > 0)) continue;
        const day = etDay(p.t);
        if (day >= since && day < today) map.set(day, p.v);
      }
      return map;
    };
    const ref = daily(benchmark), lines = series.map(s => ({ sym:s.sym, values:daily(s.points) }));
    const days = [...new Set([...ref.keys(), ...lines.flatMap(l => [...l.values.keys()])])].sort();
    const chunks = [];
    let segment = [], last = 0;
    for (const day of days) {
      const t = marketTime(day);
      let value = 0;
      for (const l of lines) {
        const sh = sharesAt(l.sym,t);
        if (sh > 0) value += sh * l.values.get(day);
      }
      if (!Number.isFinite(value) || value <= 0 || !ref.has(day) || t - last > 5 * dayMs) {
        if (segment.length) chunks.push(segment);
        segment = [];
      }
      if (Number.isFinite(value) && value > 0 && ref.has(day)) segment.push({ t, v:value, b:ref.get(day), day });
      last = t;
    }
    if (segment.length) chunks.push(segment);
    // Use a contiguous window ending on the last paired close for drawdown.
    const pts = chunks.at(-1) || [];
    if (pts.length < 2 || pts.at(-1).day !== days.at(-1)) return { n:0 };
    const a = adjust(pts);
    const pairs = [];
    for (let i=1;i<pts.length;i++) {
      const g = a.line[i-1].v;
      if (!(g > 0 && a.line[i].v > 0)) return {n:0};
      pairs.push([a.line[i].v/g-1, pts[i].b/pts[i-1].b-1]);
    }
    return { ...risk(pairs), from:pts[0].day, to:pts.at(-1).day, possible:days.length-1 };
  }
  function risk(pairs) {
    const n = pairs.length;
    if (n < 20 || pairs.some(([x,y]) => !Number.isFinite(x) || !Number.isFinite(y))) return { n };
    const xAvg = pairs.reduce((s,p)=>s+p[0],0)/n, yAvg = pairs.reduce((s,p)=>s+p[1],0)/n;
    let xx = 0, yy = 0, xy = 0, wealth = 1, peak = 1, worst = 0;
    const draw = [0];
    for (const [x,y] of pairs) {
      xx += (x-xAvg)**2; yy += (y-yAvg)**2; xy += (x-xAvg)*(y-yAvg);
      wealth *= 1+x;
      peak = Math.max(wealth,peak);
      draw.push(wealth/peak-1);
      worst = Math.min(worst,draw.at(-1));
    }
    return { n, beta: yy > 1e-16 ? xy/yy : null, corr: xx > 1e-16 && yy > 1e-16 ? Math.min(1,Math.max(-1,xy/Math.sqrt(xx*yy))) : null,
      vol: Math.sqrt(xx/(n-1)*252), draw, worst };
  }
  function events(trades, payouts, sym, scope='total') {
    const include = t => (!sym || t.sym === sym) && (scope==='total' || scope===t.a) && /^\d{4}-\d{2}-\d{2}$/.test(t.d);
    return [
      ...trades.filter(include).map(t=>({ ...t, type:/reinvest/i.test(t.act || '') ? 'R' : t.qty<0 ? 'S' : 'B' })),
      ...payouts.filter(include).map(t=>({ ...t, type:'D' }))
    ].sort((a,b)=>a.d.localeCompare(b.d));
  }
  // Activity dates have no execution time. Anchor to the day's bar, then cluster
  // markers in screen space so zooming separates nearby actions.
  function clusters(points, events, xAt, width, weekly=false) {
    if (!points.length || !events.length) return [];
    const dates = points.map(p=>etDay(p.t));
    const first = dates[0], end = weekly ? etDay(points.at(-1).t + 6*dayMs) : dates.at(-1);
    let i = 0;
    const groups = [];
    for (const e of events) {
      if (e.d < first || e.d > end) continue;
      while (i+1 < dates.length && dates[i+1] <= e.d) i++;
      if (!weekly && dates[i] !== e.d) continue;
      const x = Math.min(width-11,Math.max(11,xAt(i)));
      if (!groups.length || x-groups.at(-1).x >= 24) groups.push({x, items:[]});
      groups.at(-1).items.push(e);
    }
    return groups;
  }
  return { etDay, marketTime, marketSession, nextOvernightMinutes, pollDelay, ticker, livePrice, closingValue, weightedPE, summarize, shock, income, riskSeries, risk, events, clusters };
})();
if (typeof module !== 'undefined' && module.exports) module.exports = MM;

