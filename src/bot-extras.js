// Midnight Market Discord extras: clickable tools panel, chart cards, price alerts, live stat channels,
// morning briefing, earnings, weekly leaderboard, weekly pick contest, bull/bear polls and a welcome flow.
// Loaded by bot.js; everything it needs from the bot comes in through ctx.
'use strict';

const P = { view: 1024n, send: 2048n, embed: 16384n, attach: 32768n, history: 65536n, threads: 274877906944n, connect: 1048576n, manageChannels: 16n };
const GREEN = '#00c805', RED = '#ff5000';
const esc = (s) => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const money = (v) => v == null || !isFinite(v) ? '—' : '$' + Math.abs(v).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const signed = (v) => (v >= 0 ? '+' : '−') + money(v);
const pctS = (v) => v == null || !isFinite(v) ? '—' : (v >= 0 ? '+' : '−') + Math.abs(v * 100).toFixed(2) + '%';
// the largest companies: used for market-wide posts so nobody's own holdings are shown to the server
const MEGA = ['AAPL', 'MSFT', 'NVDA', 'AMZN', 'GOOGL', 'META', 'TSLA', 'AVGO', 'AMD', 'NFLX', 'JPM', 'LLY', 'COST', 'PLTR', 'ORCL'];
const RANGES = { '1D': ['1d', 'today'], '1W': ['5d', 'past week'], '1M': ['1mo', 'past month'], '3M': ['3mo', 'past 3 months'], '6M': ['6mo', 'past 6 months'], 'YTD': ['ytd', 'this year'], '1Y': ['1y', 'past year'], '5Y': ['5y', 'past 5 years'] };

// ---------- chart card (HTML → PNG through a hidden window on the PC) ----------
function chartCardHtml({ sym, name, price, chg, pct, label, pts, low52, high52, sub }) {
  const W = 800, H = 420, up = (chg ?? 0) >= 0, col = up ? GREEN : RED;
  const L = 40, R = 760, T = 170, B = 360;
  let line = '', area = '', base = '';
  if (pts && pts.length > 1) {
    const vs = pts.map(p => p.v), mn = Math.min(...vs), mx = Math.max(...vs), span = (mx - mn) || mx * 0.01 || 1;
    const X = (i) => L + (i / (pts.length - 1)) * (R - L), Y = (v) => B - ((v - mn) / span) * (B - T);
    line = pts.map((p, i) => (i ? 'L' : 'M') + X(i).toFixed(1) + ' ' + Y(p.v).toFixed(1)).join(' ');
    area = line + ` L${R} ${B} L${L} ${B} Z`;
    const y0 = Y(pts[0].v).toFixed(1); base = `<line x1="${L}" x2="${R}" y1="${y0}" y2="${y0}" stroke="rgba(255,255,255,.28)" stroke-width="1.5" stroke-dasharray="2 6" stroke-linecap="round"/>`;
  }
  const r52 = low52 != null && high52 != null && high52 > low52 && price != null ? Math.min(1, Math.max(0, (price - low52) / (high52 - low52))) : null;
  return `<!doctype html><html><head><style>
  body{margin:0;width:${W}px;height:${H}px;background:#000;font-family:'Segoe UI',-apple-system,Inter,Arial,sans-serif;color:#fff;overflow:hidden}
  .wrap{position:absolute;inset:0;background:radial-gradient(900px 400px at 0% 0%,rgba(120,60,220,.25),transparent 60%),radial-gradient(700px 400px at 100% 100%,${up ? 'rgba(0,200,5,.12)' : 'rgba(255,80,0,.12)'},transparent 60%)}
  .top{position:absolute;left:40px;top:30px;right:40px;display:flex;justify-content:space-between;align-items:flex-start}
  .sym{font-size:22px;font-weight:700;color:#bf8cff;letter-spacing:.5px}.nm{font-size:15px;color:#9a9aa5;margin-top:2px}
  .px{font-size:46px;font-weight:800;margin-top:6px}.ch{font-size:19px;font-weight:700;color:${col};margin-top:2px}.ch span{color:#9a9aa5;font-weight:500}
  .brand{font-size:14px;color:#77777f;text-align:right}.brand b{color:#bf8cff}
  .r52{position:absolute;left:40px;right:40px;bottom:22px;display:flex;align-items:center;gap:12px;font-size:13px;color:#9a9aa5}
  .bar{flex:1;height:6px;border-radius:3px;background:linear-gradient(90deg,#ff453a,#ffd60a,#30d158);position:relative}
  .dot{position:absolute;top:50%;width:14px;height:14px;border-radius:50%;background:#fff;border:3px solid #000;transform:translate(-50%,-50%)}
  </style></head><body><div class="wrap"></div>
  <div class="top"><div><div class="sym">$${esc(sym)}</div><div class="nm">${esc(name || '')}</div>
  <div class="px">${money(price)}</div><div class="ch">${chg != null ? signed(chg) + ' (' + pctS(pct) + ')' : ''} <span>${esc(label || '')}</span></div></div>
  <div class="brand">🌙 <b>Midnight Market</b>${sub ? '<br>' + esc(sub) : ''}</div></div>
  <svg width="${W}" height="${H}" style="position:absolute;left:0;top:0">
  <defs><linearGradient id="g" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${col}" stop-opacity=".25"/><stop offset="1" stop-color="${col}" stop-opacity="0"/></linearGradient></defs>
  ${base}${area ? `<path d="${area}" fill="url(#g)"/>` : ''}${line ? `<path d="${line}" fill="none" stroke="${col}" stroke-width="3" stroke-linejoin="round" stroke-linecap="round"/>` : ''}
  </svg>
  ${r52 != null ? `<div class="r52"><span>52W ${money(low52)}</span><div class="bar"><div class="dot" style="left:${(r52 * 100).toFixed(1)}%"></div></div><span>${money(high52)}</span></div>` : ''}
  </body></html>`;
}

// leaderboard / contest card
function boardHtml({ title, subtitle, rows }) {
  const W = 800, H = 140 + rows.length * 58;
  const medal = (i) => ['🥇', '🥈', '🥉'][i] || `<span style="color:#77777f">${i + 1}</span>`;
  return `<!doctype html><html><head><style>
  body{margin:0;width:${W}px;height:${H}px;background:#000;font-family:'Segoe UI',-apple-system,Inter,Arial,sans-serif;color:#fff}
  .wrap{position:absolute;inset:0;background:radial-gradient(900px 400px at 0% 0%,rgba(120,60,220,.28),transparent 60%)}
  h1{position:absolute;left:40px;top:28px;margin:0;font-size:30px}.sub{position:absolute;left:40px;top:72px;color:#9a9aa5;font-size:15px}
  .brand{position:absolute;right:40px;top:34px;color:#77777f;font-size:14px}.brand b{color:#bf8cff}
  .row{position:absolute;left:40px;right:40px;height:48px;border-radius:12px;background:rgba(255,255,255,.06);display:flex;align-items:center;padding:0 18px;font-size:19px}
  .m{width:44px;font-size:22px}.n{flex:1;font-weight:600}.x{color:#9a9aa5;font-size:15px;margin-right:18px}.v{font-weight:800}
  </style></head><body><div class="wrap"></div><h1>${esc(title)}</h1><div class="sub">${esc(subtitle || '')}</div><div class="brand">🌙 <b>Midnight Market</b></div>
  ${rows.map((r, i) => `<div class="row" style="top:${118 + i * 58}px"><div class="m">${medal(i)}</div><div class="n">${esc(r.name)}</div><div class="x">${esc(r.extra || '')}</div><div class="v" style="color:${r.v >= 0 ? GREEN : RED}">${pctS(r.v)}</div></div>`).join('')}
  </body></html>`;
}

function createExtras(ctx) {
  const { api, st, opts, log, followed, mentionFor, ensureRole, cleanList, sleep, COLORS, etParts } = ctx;
  st.extras = st.extras || {};
  const X = st.extras;
  X.alerts = X.alerts || [];            // [{ id, uid, sym, op: '>'|'<', price, at }]
  X.board = X.board || {};             // uid -> { name, wk, at }
  X.picks = X.picks || { week: '', entries: {} };   // entries: uid -> { name, sym, price, at }
  X.done = X.done || {};               // job -> last run day
  X.ch = X.ch || {};                    // our channel ids
  const save = () => opts.save();
  const guild = () => ctx.getGuild(), bot = () => ctx.getBot(), app = () => ctx.getApp();
  const day = () => etParts().day;
  const nameOf = (i) => (i.member && (i.member.nick || (i.member.user && (i.member.user.global_name || i.member.user.username)))) || 'someone';

  // ---------- sending files ----------
  async function sendFiles(method, url, payload, files) {
    const form = new FormData();
    form.append('payload_json', JSON.stringify({ ...payload, attachments: files.map((f, k) => ({ id: k, filename: f.name })) }));
    files.forEach((f, k) => form.append(`files[${k}]`, new Blob([f.buf], { type: 'image/png' }), f.name));
    const r = await fetch('https://discord.com/api/v10' + url, { method, headers: { Authorization: 'Bot ' + opts.token }, body: form });
    if (!r.ok) throw new Error('Discord ' + r.status + ' ' + (await r.text()).slice(0, 160));
    return r.json().catch(() => null);
  }
  const png = (html, w, h) => opts.renderPng ? opts.renderPng(html, w, h) : Promise.resolve(null);
  async function chartCard(sym, rangeKey = '1M') {
    const [range, label] = RANGES[rangeKey] || RANGES['1M'];
    const q = await opts.getQuote(sym);
    if (!q || q.price == null) throw new Error(`I couldn't find ${sym}.`);
    let pts = [];
    try { const c = opts.getChart && await opts.getChart(sym, range); pts = (c && c.points) || []; } catch {}
    const first = rangeKey === '1D' ? (q.prevClose ?? (pts[0] && pts[0].v)) : (pts[0] && pts[0].v);
    const chg = first != null ? q.price - first : null, pct = first ? chg / first : null;
    const html = chartCardHtml({ sym, name: q.name, price: q.price, chg, pct, label, pts, low52: q.wkLow, high52: q.wkHigh });
    return { buf: await png(html, 800, 420), q, chg, pct, label };
  }

  // ---------- setup: tools panel, welcome, live stats ----------
  async function setup(chans, everyone, newsCat) {
    const g = guild(), b = bot();
    const find = (n, type = 0) => chans.find(c => String(c.name).replace(/^.*┃/, '') === n && c.type === type);
    const readOnly = [{ id: everyone, type: 0, deny: String(P.send | P.threads), allow: String(P.view | P.history) },
      { id: b.id, type: 1, allow: String(P.view | P.send | P.embed | P.attach | P.history), deny: '0' }];
    const mk = async (name, topic, parent, extra = {}) => chans.find(c => c.id === X.ch[name === 'stock-tools' ? 'tools' : 'start']) || find(name, extra.type ?? 0) || api('POST', `/guilds/${g.id}/channels`, { name, type: 0, topic, parent_id: parent, permission_overwrites: readOnly, ...extra });
    // tools panel
    const tools = await mk('stock-tools', 'Click a button to chart a stock, set a price alert, pick your stocks or join the weekly contest. No typing needed.', newsCat && newsCat.id);
    X.ch.tools = tools.id;
    // welcome
    const near = chans.find(c => /announcements/.test(c.name));
    const start = await mk('start-here', 'New here? Start with the buttons below.', near ? near.parent_id : undefined);
    X.ch.start = start.id;
    // live stats: locked voice channels at the very top
    let cat = find('📊 LIVE MARKET', 4);
    if (!cat) cat = await api('POST', `/guilds/${g.id}/channels`, { name: '📊 LIVE MARKET', type: 4, position: 0,
      permission_overwrites: [{ id: everyone, type: 0, deny: String(P.connect), allow: String(P.view) }, { id: b.id, type: 1, allow: String(P.view | P.manageChannels | P.connect) }] });
    X.ch.statCat = cat.id;
    for (const key of ['spx', 'ndx', 'mkt', 'mem']) {
      if (X.ch[key] && chans.some(c => c.id === X.ch[key])) continue;
      const c = await api('POST', `/guilds/${g.id}/channels`, { name: { spx: '📈 S&P 500', ndx: '💻 Nasdaq', mkt: '🌙 Market', mem: '👥 Members' }[key], type: 2, parent_id: cat.id,
        permission_overwrites: [{ id: everyone, type: 0, deny: String(P.connect), allow: String(P.view) }, { id: b.id, type: 1, allow: String(P.view | P.manageChannels | P.connect) }] });
      X.ch[key] = c.id;
    }
    X.panels = X.panels || {};
    await panel('tools', tools.id, toolsPanel());
    await panel('start', start.id, startPanel());
    // server emoji: the moon logo, used in welcomes and winner posts
    if (!X.emoji) {
      try {
        const file = require('path').join(__dirname, '..', 'assets', 'bot-emoji.png');
        const e = await api('POST', `/guilds/${g.id}/emojis`, { name: 'midnight', image: 'data:image/png;base64,' + require('fs').readFileSync(file).toString('base64') });
        X.emoji = `<:midnight:${e.id}>`;
      } catch (e) { log('emoji', e.message); }
    }
    // the weekly winner role
    X.winnerRole = (await ensureRole('🏆 Stock Picker of the Week', { color: 0xffd60a, hoist: true, mentionable: false })).id;
    save();
    status('ready');
  }
  async function panel(key, chId, body) {
    const saved = X.panels[key];
    if (saved && saved.ch === chId && saved.v === PANEL_V) return;
    if (saved && saved.ch === chId) { try { await api('PATCH', `/channels/${chId}/messages/${saved.msg}`, body); X.panels[key].v = PANEL_V; return; } catch {} }
    const m = await api('POST', `/channels/${chId}/messages`, body);
    await api('PUT', `/channels/${chId}/pins/${m.id}`).catch(() => {});
    X.panels[key] = { ch: chId, msg: m.id, v: PANEL_V };
  }
  const PANEL_V = 3;
  const btn = (label, style, id, emoji) => ({ type: 2, label, style, custom_id: id, ...(emoji ? { emoji: { name: emoji } } : {}) });
  const toolsPanel = () => ({ embeds: [{ title: '🎛  Stock tools', color: COLORS.purple,
    description: 'Click a button. Everything you open here is only visible to you.',
    fields: [
      { name: '📈 Chart', value: 'A chart card for any stock, any range.', inline: true },
      { name: '🔔 Price alert', value: 'I DM you when a stock hits a price or moves a % in a day.', inline: true },
      { name: '⭐ My stocks', value: 'Pick your stocks. News goes to your private feed.', inline: true },
      { name: '🎯 Weekly pick', value: 'Pick one stock. Best performer by Friday wins.', inline: true },
      { name: '🏆 Leaderboard', value: 'This week\'s returns from linked widgets (% only).', inline: true },
      { name: '📰 News', value: 'Latest headlines for any stock.', inline: true }
    ], footer: { text: 'Slash commands like /chart still work too' } }],
    components: [
      { type: 1, components: [btn('Chart', 1, 'mm:chart', '📈'), btn('Price alert', 1, 'mm:alert', '🔔'), btn('My stocks', 2, 'mm:stocks', '⭐')] },
      { type: 1, components: [btn('Weekly pick', 3, 'mm:pick', '🎯'), btn('Leaderboard', 2, 'mm:board', '🏆'), btn('News', 2, 'mm:news', '📰'), btn('My alerts', 2, 'mm:myalerts', '📋')] }
    ] });
  const startPanel = () => ({ embeds: [{ title: '🌙  Welcome to Midnight Market', color: COLORS.purple,
    description: 'A live stock portfolio widget for Windows, Mac and iPhone, plus a server that keeps you on top of your stocks.\n\n**Get set up in 30 seconds:**',
    fields: [
      { name: '1. Pick your stocks', value: 'You get your own private news channel under **📰 YOUR NEWS**. Only you can see it, and only your stocks show up there.' },
      { name: '2. Get the widget', value: 'Free for Windows, Mac and iPhone. Updates itself. Link it with `/link` and your news follows your holdings automatically.' },
      { name: '3. Explore', value: 'The whole market in **🌎 market-pulse**, charts, alerts and the weekly pick contest in **🎛️ stock-tools**, and what\'s coming next in **🗺️ roadmap**.' }
    ], footer: { text: 'Nobody can see which stocks you follow' } }],
    components: [{ type: 1, components: [btn('Pick my stocks', 1, 'mm:stocks', '⭐'), btn('Get the widget', 2, 'mm:widget', '⬇️'), btn('Need help?', 2, 'mm:help', '🎫')] }] });

  // ---------- buttons and forms ----------
  const modal = (i, id, title, inputs) => api('POST', `/interactions/${i.id}/${i.token}/callback`, { type: 9, data: { custom_id: id, title,
    components: inputs.map(([cid, label, ph, req = true, max = 20, val]) => ({ type: 1, components: [{ type: 4, custom_id: cid, label, style: 1, placeholder: ph, required: req, max_length: max, ...(val ? { value: val } : {}) }] })) } });
  const val = (i, id) => { for (const row of i.data.components || []) for (const c of row.components || []) if (c.custom_id === id) return String(c.value || '').trim(); return ''; };
  const eph = (i, data) => api('POST', `/interactions/${i.id}/${i.token}/callback`, { type: 4, data: { flags: 64, ...data } });
  const defer = (i) => api('POST', `/interactions/${i.id}/${i.token}/callback`, { type: 5, data: { flags: 64 } });
  const edit = (i, data) => api('PATCH', `/webhooks/${app()}/${i.token}/messages/@original`, data);
  const editFiles = (i, data, files) => sendFiles('PATCH', `/webhooks/${app()}/${i.token}/messages/@original`, data, files);

  async function onInteraction(i, uid) {
    const id = i.data.custom_id || '';
    if (i.type === 3) {
      if (id === 'mm:chart') return modal(i, 'mm:f:chart', 'Chart a stock', [['sym', 'Ticker', 'NVDA', true, 10], ['range', 'Range: 1D, 1W, 1M, 3M, 6M, YTD, 1Y or 5Y', '1M', false, 3]]);
      if (id === 'mm:alert') return modal(i, 'mm:f:alert', 'Price alert', [['sym', 'Ticker', 'NVDA', true, 10], ['price', 'A price (150), or a move today (5% · +5% · -5%)', '150 or 5%', true, 12]]);
      if (id === 'mm:news') return modal(i, 'mm:f:news', 'Latest news', [['sym', 'Ticker', 'NVDA', true, 10]]);
      if (id === 'mm:pick') {
        const mine = X.picks.week === weekId() && X.picks.entries[uid];
        if (mine) return eph(i, { content: `🎯 Your pick this week is **$${mine.sym}** at ${money(mine.price)}. Results come out Friday after the close.` });
        if (!pickOpen()) return eph(i, { content: '🎯 Picks are open Monday through Wednesday. Results Friday after the close. Come back Monday!' });
        return modal(i, 'mm:f:pick', 'Weekly pick', [['sym', 'Your stock for this week', 'TSLA', true, 10]]);
      }
      if (id === 'mm:stocks') return ctx.stocksPicker(i, uid);
      if (id === 'mm:board') { await defer(i); return boardReply(i); }
      if (id === 'mm:myalerts') return myAlerts(i, uid);
      if (id.startsWith('mm:del:')) { X.alerts = X.alerts.filter(a => !(a.id === id.slice(7) && a.uid === uid)); save(); return myAlerts(i, uid, true); }
      if (id === 'mm:widget') return eph(i, { content: '⬇️ **Get Midnight Market**\n' + ['windows', 'mac', 'iphone'].map(n => ctx.downloadChannel(n) ? `• <#${ctx.downloadChannel(n)}>` : '').filter(Boolean).join('\n') + '\nEach channel has a step-by-step guide.' });
      if (id === 'mm:help') return eph(i, { content: ctx.helpChannel() ? `🎫 Press **Open a ticket** in <#${ctx.helpChannel()}> and Nick or a moderator will help you privately.` : 'Ask in the server and someone will help.' });
    }
    if (i.type === 5) {
      if (id === 'mm:f:chart') {
        const sym = cleanList(val(i, 'sym'))[0], r = (val(i, 'range') || '1M').toUpperCase();
        if (!sym) return eph(i, { content: 'That doesn\'t look like a ticker.' });
        await defer(i);
        try { const c = await chartCard(sym, RANGES[r] ? r : '1M');
          if (!c.buf) return edit(i, { content: `**$${sym}** ${money(c.q.price)} ${c.chg != null ? signed(c.chg) + ' (' + pctS(c.pct) + ') ' + c.label : ''}` });
          return editFiles(i, { content: '' }, [{ name: `${sym}.png`, buf: c.buf }]);
        } catch (e) { return edit(i, { content: '⚠ ' + e.message }); }
      }
      if (id === 'mm:f:alert') {
        const raw = val(i, 'price').replace(/[$,\s]/g, ''), sym = cleanList(val(i, 'sym'))[0];
        const pm = raw.match(/^([+-]?)(\d+(?:\.\d+)?)%$/);
        if (sym && pm && +pm[2] > 0 && +pm[2] <= 100) {   // a % move today
          if (X.alerts.filter(a => a.uid === uid).length >= 20) return eph(i, { content: 'You have 20 alerts already. Delete one under 📋 My alerts first.' });
          const dir = pm[1] === '+' ? 'up' : pm[1] === '-' ? 'down' : 'either';
          X.alerts.push({ id: Math.random().toString(36).slice(2, 9), uid, sym, op: '%', pct: +pm[2] / 100, dir, at: Date.now() }); save();
          return eph(i, { content: `🔔 Got it. I'll DM you the first time **$${sym}** moves **${dir === 'up' ? 'up ' : dir === 'down' ? 'down ' : ''}${+pm[2]}%** or more in a day (from the previous close).` });
        }
        const price = parseFloat(raw);
        if (!sym || !(price > 0)) return eph(i, { content: 'I need a ticker and a price (like 150) or a move (like 5%).' });
        if (X.alerts.filter(a => a.uid === uid).length >= 20) return eph(i, { content: 'You have 20 alerts already. Delete one under 📋 My alerts first.' });
        await defer(i);
        const q = await opts.getQuote(sym).catch(() => null);
        if (!q || q.price == null) return edit(i, { content: `I couldn't find ${sym}.` });
        const op = price >= q.price ? '>' : '<';
        X.alerts.push({ id: Math.random().toString(36).slice(2, 9), uid, sym, op, price, at: Date.now() }); save();
        return edit(i, { content: `🔔 Got it. I'll DM you when **$${sym}** goes ${op === '>' ? 'above' : 'below'} **${money(price)}** (now ${money(q.price)}). Make sure DMs from server members are on.` });
      }
      if (id === 'mm:f:news') {
        const sym = cleanList(val(i, 'sym'))[0];
        if (!sym) return eph(i, { content: 'That doesn\'t look like a ticker.' });
        await defer(i);
        const items = ctx.latestNews ? await ctx.latestNews(sym).catch(() => []) : [];
        return edit(i, { content: items.length ? `📰 **Latest on $${sym}**\n` + items.slice(0, 5).map(n => `• [${n.headline}](${n.url})`).join('\n') : `No recent news found for $${sym}.` });
      }
      if (id === 'mm:f:pick') {
        const sym = cleanList(val(i, 'sym'))[0];
        if (!sym) return eph(i, { content: 'That doesn\'t look like a ticker.' });
        await defer(i);
        const q = await opts.getQuote(sym).catch(() => null);
        if (!q || q.price == null) return edit(i, { content: `I couldn't find ${sym}.` });
        if (X.picks.week !== weekId()) X.picks = { week: weekId(), entries: {} };
        X.picks.entries[uid] = { name: nameOf(i), sym, price: q.price, at: Date.now() }; save();
        return edit(i, { content: `🎯 Locked in: **$${sym}** at ${money(q.price)}. Results Friday after the close. Good luck!` });
      }
    }
  }
  async function myAlerts(i, uid, update) {
    const mine = X.alerts.filter(a => a.uid === uid);
    const data = { flags: 64, content: mine.length ? '📋 **Your price alerts** (press one to delete it)' : 'You have no price alerts. Press 🔔 Price alert to add one.',
      components: mine.length ? [{ type: 1, components: mine.slice(0, 5).map(a => ({ type: 2, style: 2, custom_id: 'mm:del:' + a.id, label: a.op === '%' ? `$${a.sym} ${a.dir === 'up' ? '+' : a.dir === 'down' ? '−' : '±'}${(a.pct * 100).toFixed(1).replace(/\.0$/, '')}% day` : `$${a.sym} ${a.op === '>' ? '≥' : '≤'} ${money(a.price)}`, emoji: { name: '🗑️' } })) }] : [] };
    return api('POST', `/interactions/${i.id}/${i.token}/callback`, { type: update ? 7 : 4, data });
  }

  // ---------- leaderboard ----------
  function boardRows() {
    const fresh = Object.entries(X.board).filter(([, r]) => Date.now() - r.at < 3 * 864e5 && isFinite(r.wk));
    return fresh.map(([uid, r]) => ({ uid, name: r.name || 'member', v: r.wk })).sort((a, b) => b.v - a.v).slice(0, 10);
  }
  async function boardReply(i) {
    const rows = boardRows();
    if (!rows.length) return edit(i, { content: '🏆 No one is on the leaderboard yet. Link your widget (🔗 /link) and turn on **Share my weekly %** in the widget\'s Discord settings. Only your % shows, never dollars.' });
    const buf = await png(boardHtml({ title: '🏆 Weekly leaderboard', subtitle: 'Portfolio % this week · linked widgets · % only', rows }), 800, 140 + rows.length * 58);
    if (!buf) return edit(i, { content: rows.map((r, k) => `${k + 1}. ${r.name} ${pctS(r.v)}`).join('\n') });
    return editFiles(i, { content: '' }, [{ name: 'leaderboard.png', buf }]);
  }
  // called by bot.js when a linked widget syncs (wk = this week's % as a fraction, or null)
  async function onWidgetSync(uid, wk) {
    if (wk == null || !isFinite(wk)) { if (X.board[uid]) { delete X.board[uid]; save(); } return; }
    let name = X.board[uid] && X.board[uid].name;
    if (!name || Date.now() - (X.board[uid].at || 0) > 864e5) {
      try { const m = await api('GET', `/guilds/${guild().id}/members/${uid}`); name = m.nick || (m.user && (m.user.global_name || m.user.username)) || name; } catch {}
    }
    X.board[uid] = { name: name || 'member', wk: Math.max(-1, Math.min(10, wk)), at: Date.now() }; save();
  }

  // ---------- weekly pick ----------
  function weekId() { const d = new Date(etParts().day + 'T12:00:00Z'); const dow = (d.getUTCDay() + 6) % 7; d.setUTCDate(d.getUTCDate() - dow); return d.toISOString().slice(0, 10); }
  function pickOpen() { const d = new Date(etParts().day + 'T12:00:00Z').getUTCDay(); return d >= 1 && d <= 3; }

  // ---------- scheduled jobs (checked every minute) ----------
  let tickBusy = false;
  async function tick() {
    if (tickBusy || !guild() || !ctx.channel('moves')) return;
    tickBusy = true;
    try {
      const n = etParts(), wd = new Date(n.day + 'T12:00:00Z').getUTCDay();
      const once = async (job, fn) => { if (X.done[job] === n.day) return; X.done[job] = n.day; save(); try { await fn(); } catch (e) { log('job ' + job, e.message); } };
      if (!n.weekend) {
        if (n.mins >= 8 * 60 && n.mins < 8 * 60 + 30 && wd === 1) await once('earnweek', earningsWeek);
        if (n.mins >= 8 * 60 + 30 && n.mins < 9 * 60 + 20) await once('brief', briefing);
        if (n.mins >= 9 * 60 + 45 && n.mins < 11 * 60) await once('poll', dailyPoll);
        if (wd === 5 && n.mins >= 16 * 60 + 5 && n.mins < 18 * 60) { await once('board', postBoard); await once('picks', postPicks); }
        if (wd === 5 && n.mins >= 16 * 60 + 20 && n.mins < 19 * 60) await once('weekly', weeklyRecap);
      }
      if (Date.now() - (X.statsAt || 0) > 10 * 60e3) { X.statsAt = Date.now(); await liveStats().catch(e => log('stats', e.message)); }
      if (Date.now() - (X.alertsAt || 0) > 2 * 60e3) { X.alertsAt = Date.now(); await checkAlerts().catch(e => log('alerts', e.message)); }
    } finally { tickBusy = false; }
  }
  const quoteSafe = (s) => opts.getQuote(s).then(q => q && q.price != null ? q : null).catch(() => null);
  const dayPct = (q) => q && q.prevClose ? (q.price - q.prevClose) / q.prevClose : null;

  async function liveStats() {
    const n = etParts(), m = n.mins;
    const sess = n.weekend ? 'Closed' : m < 4 * 60 ? 'Overnight' : m < 9 * 60 + 30 ? 'Pre-Market' : m < 16 * 60 ? 'Open' : m < 20 * 60 ? 'After Hours' : 'Overnight';
    const [spx, ndx] = await Promise.all([quoteSafe('^GSPC'), quoteSafe('^IXIC')]);
    const name = (lbl, q) => `${q && dayPct(q) >= 0 ? '📈' : '📉'} ${lbl} ${q ? pctS(dayPct(q)) : ''}`.trim();
    const want = { spx: name('S&P', spx), ndx: name('Nasdaq', ndx), mkt: `${sess === 'Open' ? '🟢' : sess === 'Closed' ? '⚫' : '🌙'} Market ${sess}` };
    try { const g = await api('GET', `/guilds/${guild().id}?with_counts=true`); if (g.approximate_member_count) want.mem = `👥 Members: ${g.approximate_member_count}`; } catch {}
    X.statNames = X.statNames || {};
    for (const k of Object.keys(want)) {
      if (!X.ch[k] || X.statNames[k] === want[k]) continue;
      await api('PATCH', `/channels/${X.ch[k]}`, { name: want[k] }).then(() => { X.statNames[k] = want[k]; }).catch(e => log('stat rename', e.message));
    }
    save();
  }
  async function checkAlerts() {
    if (!X.alerts.length) return;
    const syms = [...new Set(X.alerts.map(a => a.sym))];
    for (const s of syms) {
      const q = await quoteSafe(s); if (!q) continue;
      const px = q.extPrice ?? q.price, dp = dayPct(q);
      for (const a of X.alerts.filter(a => a.sym === s)) {
        const hit = a.op === '%' ? dp != null && (a.dir === 'up' ? dp >= a.pct : a.dir === 'down' ? dp <= -a.pct : Math.abs(dp) >= a.pct) : (a.op === '>' ? px >= a.price : px <= a.price);
        if (!hit) continue;
        X.alerts = X.alerts.filter(x => x !== a); save();
        try {
          const dm = await api('POST', '/users/@me/channels', { recipient_id: a.uid });
          const c = await chartCard(s, '1D').catch(() => null);
          const payload = { content: a.op === '%' ? `🔔 **$${s}** is ${dp >= 0 ? 'up' : 'down'} **${Math.abs(dp * 100).toFixed(1)}%** today (your alert was ${(a.pct * 100).toFixed(1).replace(/\.0$/, '')}%). It's at **${money(q.price)}** now.`
            : `🔔 **$${s}** is ${a.op === '>' ? 'above' : 'below'} your alert price of **${money(a.price)}**. It's at **${money(px)}** now.` };
          if (c && c.buf) await sendFiles('POST', `/channels/${dm.id}/messages`, payload, [{ name: `${s}.png`, buf: c.buf }]);
          else await api('POST', `/channels/${dm.id}/messages`, payload);
        } catch (e) { log('alert dm', e.message); }
      }
      await sleep(150);
    }
  }
  async function briefing() {
    const f = [['ES=F', 'S&P futures'], ['NQ=F', 'Nasdaq futures'], ['YM=F', 'Dow futures']];
    const fut = (await Promise.all(f.map(([s]) => quoteSafe(s)))).map((q, k) => q ? `${dayPct(q) >= 0 ? '🟢' : '🔴'} ${f[k][1]} **${pctS(dayPct(q))}**` : null).filter(Boolean);
    const pre = async (list) => { const out = []; for (const s of list) { const q = await quoteSafe(s); if (q && q.extPrice != null && q.price) out.push({ s, p: (q.extPrice - q.price) / q.price }); await sleep(80); } return out.sort((a, b) => Math.abs(b.p) - Math.abs(a.p)); };
    const mv = (m) => `${m.p >= 0 ? '🚀' : '📉'} **$${m.s}** ${pctS(m.p)}`;
    // market-wide, in #market-pulse
    const big = await pre(MEGA);
    await api('POST', `/channels/${ctx.channel('moves')}/messages`, { allowed_mentions: { parse: [] }, embeds: [{ title: '☀️ Good morning: market briefing', color: COLORS.gold, timestamp: new Date().toISOString(),
      fields: [{ name: 'Futures', value: fut.join('\n') || 'Not available' },
        { name: 'Pre-market movers (largest companies)', value: big.slice(0, 6).map(mv).join('\n') || 'Quiet so far' }],
      footer: { text: 'Market opens 9:30 AM ET · your own stocks are in your private feed' } }] });
    // personal, in each private feed: their pre-market movers and earnings today
    const all = await pre([...followed()]);
    const today = (X.earnings || {})[etParts().day] || [];
    for (const [uid, mine] of ctx.holders([...followed()])) {
      const moves = all.filter(m => mine.includes(m.s)).slice(0, 8), earn = today.filter(e => mine.includes(e.sym));
      if (!moves.length && !earn.length) continue;
      await ctx.feedSend(uid, { embeds: [{ title: '☀️ Your stocks before the open', color: COLORS.gold, timestamp: new Date().toISOString(),
        fields: [...(moves.length ? [{ name: 'Pre-market', value: moves.map(mv).join('\n') }] : []),
          ...(earn.length ? [{ name: '📅 Reporting earnings today', value: earn.map(e => `**$${e.sym}** ${e.time}`).join('\n') }] : [])],
        footer: { text: 'Only you can see this' } }] }, { ping: earn.length > 0 }).catch(e => log('brief', e.message));
      await sleep(300);
    }
  }
  // earnings for the followed stocks on 5 weekdays starting at `start` (a Date at noon UTC)
  async function earningsFrom(start, f) {
    const out = {};
    for (let k = 0; k < 5; k++) {
      const d = new Date(start); d.setUTCDate(d.getUTCDate() + k); const ds = d.toISOString().slice(0, 10);
      try {
        const r = await (opts.httpFetch || fetch)(`https://api.nasdaq.com/api/calendar/earnings?date=${ds}`, { headers: { 'User-Agent': 'Mozilla/5.0 MidnightMarket', Accept: 'application/json' } });
        const rows = ((await r.json()).data || {}).rows || [];
        for (const row of rows) {
          const s = String(row.symbol || '').toUpperCase(); if (!f.has(s)) continue;
          const time = /pre/i.test(row.time || '') ? 'before the open' : /after/i.test(row.time || '') ? 'after the close' : 'time not set';
          (out[ds] = out[ds] || []).push({ sym: s, time });
        }
      } catch (e) { log('earnings', e.message); }
      await sleep(400);
    }
    return out;
  }
  async function earningsWeek() {
    const f = followed(); if (!f.size) return;
    const out = await earningsFrom(new Date(etParts().day + 'T12:00:00Z'), f);
    X.earnings = out; save();
    // each person gets the week's earnings for their own stocks, privately
    for (const [uid, mine] of ctx.holders([...f])) {
      const days = Object.entries(out).map(([ds, list]) => [ds, list.filter(e => mine.includes(e.sym))]).filter(([, l]) => l.length);
      if (!days.length) continue;
      await ctx.feedSend(uid, { embeds: [{ title: '📅 Your stocks reporting earnings this week', color: COLORS.blue,
        description: days.map(([ds, l]) => `**${new Date(ds + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric' })}**\n` + l.map(e => `• $${e.sym} ${e.time}`).join('\n')).join('\n\n'),
        footer: { text: 'Only you can see this' } }] }).catch(e => log('earnings feed', e.message));
      await sleep(300);
    }
  }
  async function dailyPoll() {
    let best = null;
    for (const s of MEGA) { const q = await quoteSafe(s); const p = dayPct(q); if (p != null && (!best || Math.abs(p) > Math.abs(best.p))) best = { s, p }; await sleep(80); }
    if (!best || Math.abs(best.p) < 0.02) return;   // only when something is really moving
    await api('POST', `/channels/${ctx.channel('moves')}/messages`, { poll: {
      question: { text: `$${best.s} is ${best.p >= 0 ? 'up' : 'down'} ${Math.abs(best.p * 100).toFixed(1)}% this morning. Where does it close?` },
      answers: [{ poll_media: { text: 'Higher', emoji: { name: '🐂' } } }, { poll_media: { text: 'Lower', emoji: { name: '🐻' } } }],
      duration: 6, allow_multiselect: false } });
  }
  async function postBoard() {
    const rows = boardRows(); if (rows.length < 2) return;
    const buf = await png(boardHtml({ title: '🏆 This week\'s leaderboard', subtitle: 'Portfolio % this week from linked widgets · % only, never dollars', rows }), 800, 140 + rows.length * 58);
    if (buf) await sendFiles('POST', `/channels/${X.ch.tools}/messages`, { content: `🏆 **Weekly leaderboard:** congrats <@${rows[0].uid}>!`, allowed_mentions: { users: [rows[0].uid] } }, [{ name: 'leaderboard.png', buf }]);
  }
  async function postPicks() {
    if (X.picks.week !== weekId()) return;
    const entries = Object.entries(X.picks.entries); if (!entries.length) return;
    const rows = [];
    for (const [uid, e] of entries) { const q = await quoteSafe(e.sym); if (q) rows.push({ uid, name: e.name, extra: `$${e.sym}`, v: (q.price - e.price) / e.price }); await sleep(100); }
    rows.sort((a, b) => b.v - a.v);
    if (!rows.length) return;
    // XP: winner +100, 2nd and 3rd +50, everyone who played +10
    for (const [k, r] of rows.entries()) if (ctx.award) await Promise.resolve(ctx.award(r.uid, k === 0 ? 100 : k < 3 ? 50 : 10, k === 0 ? 'weekly pick winner' : 'weekly pick')).catch(() => {});
    const buf = await png(boardHtml({ title: '🎯 Weekly pick results', subtitle: `Week of ${new Date(X.picks.week + 'T12:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric' })} · from pick price to Friday close`, rows: rows.slice(0, 10) }), 800, 140 + Math.min(10, rows.length) * 58);
    // winner role moves to this week's winner
    const g = guild();
    if (X.winnerRole) {
      if (X.lastWinner && X.lastWinner !== rows[0].uid) await api('DELETE', `/guilds/${g.id}/members/${X.lastWinner}/roles/${X.winnerRole}`).catch(() => {});
      await api('PUT', `/guilds/${g.id}/members/${rows[0].uid}/roles/${X.winnerRole}`).catch(e => log('winner role', e.message));
      X.lastWinner = rows[0].uid; save();
    }
    const payload = { content: `${X.emoji || '🎯'} **Weekly pick winner:** <@${rows[0].uid}> with $${rows[0].extra.slice(1)} (${pctS(rows[0].v)}). New picks open Monday!`, allowed_mentions: { users: [rows[0].uid] } };
    if (buf) await sendFiles('POST', `/channels/${X.ch.tools}/messages`, payload, [{ name: 'picks.png', buf }]);
    else await api('POST', `/channels/${X.ch.tools}/messages`, payload);
  }

  // ---------- Friday: each person's week, in their private feed ----------
  async function weeklyRecap() {
    const f = followed(); if (!f.size) return;
    const today = new Date(etParts().day + 'T12:00:00Z');
    const monday = new Date(today); monday.setUTCDate(today.getUTCDate() - ((today.getUTCDay() + 6) % 7));
    const weekStart = Date.parse(monday.toISOString().slice(0, 10) + 'T04:00:00Z');   // Monday 0:00 ET (close enough either side of DST)
    const moves = {};
    for (const s of f) {
      try {
        const q = await quoteSafe(s); const c = opts.getChart && await opts.getChart(s, 'pm1');
        const before = ((c && c.points) || []).filter(p => p.t < weekStart).pop();
        if (q && before && before.v) moves[s] = { p: (q.price - before.v) / before.v, price: q.price };
      } catch {}
      await sleep(150);
    }
    const nextMon = new Date(monday); nextMon.setUTCDate(monday.getUTCDate() + 7);
    const next = await earningsFrom(nextMon, f).catch(() => ({}));
    for (const [uid, mine] of ctx.holders([...f])) {
      const rows = mine.filter(t => moves[t]).map(t => ({ t, ...moves[t] })).sort((a, b) => b.p - a.p);
      if (!rows.length) continue;
      const avg = rows.reduce((a, r) => a + r.p, 0) / rows.length, up = rows.filter(r => r.p >= 0).length;
      const line = (r) => `${r.p >= 0 ? '🟢' : '🔴'} \`${('$' + r.t).padEnd(7)}${money(r.price).padStart(11)}  ${pctS(r.p).padStart(8)}\``;
      const earn = Object.entries(next).map(([ds, l]) => [ds, l.filter(e => mine.includes(e.sym))]).filter(([, l]) => l.length);
      const fields = [];
      if (rows.length > 1) fields.push({ name: '🏆 Best', value: `**$${rows[0].t}** ${pctS(rows[0].p)}`, inline: true }, { name: '🥶 Worst', value: `**$${rows[rows.length - 1].t}** ${pctS(rows[rows.length - 1].p)}`, inline: true });
      fields.push({ name: 'All your stocks this week', value: rows.map(line).join('\n').slice(0, 1024) });
      if (earn.length) fields.push({ name: '📅 Earnings next week', value: earn.map(([ds, l]) => `**${new Date(ds + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })}** ` + l.map(e => `$${e.sym} (${e.time})`).join(', ')).join('\n') });
      await ctx.feedSend(uid, { embeds: [{ title: '📊 Your week', color: avg >= 0 ? COLORS.green : COLORS.red,
        description: `Your stocks averaged **${pctS(avg)}** this week · ${up} up, ${rows.length - up} down.`, fields,
        footer: { text: 'From last Friday\'s close · equal weight, not your dollar amounts · only you can see this' }, timestamp: new Date().toISOString() }] }, { ping: true })
        .catch(e => log('weekly', e.message));
      await sleep(300);
    }
  }

  // big-move alerts and recaps get a chart card
  async function bigMoveCard(sym) { const c = await chartCard(sym, '1D').catch(() => null); return c && c.buf ? { name: `${sym}.png`, buf: c.buf } : null; }
  // welcome message for new members (auto-cleaned after a day by the feed cleanup)
  async function welcome(m) {
    if (!X.ch.start || !m.user || m.user.bot) return;
    await api('POST', `/channels/${X.ch.start}/messages`, { content: `${X.emoji || '👋'} Welcome <@${m.user.id}>! Start with the buttons in the pinned message above.`, allowed_mentions: { users: [m.user.id] } }).catch(e => log('welcome', e.message));
  }
  function status(s) { ctx.setSource && ctx.setSource('extras', s); }

  return { weeklyRecap, setup, onInteraction, tick, onWidgetSync, bigMoveCard, sendFiles, welcome, chartCard, channels: () => X.ch };
}

module.exports = { createExtras, chartCardHtml, boardHtml };
