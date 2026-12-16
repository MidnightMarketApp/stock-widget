// Midnight Market Discord: levels and badges, earnings-night coverage, the economic calendar and market holidays,
// dividend and split reminders, daily memory backups, and GitHub issues for approved suggestions.
// Loaded by bot.js; everything it needs comes in through ctx.
'use strict';
const zlib = require('zlib');

// NYSE holidays and 1 PM early closes (from nyse.com/trade/hours-calendars)
const HOLIDAYS = {
  '2026-01-01': "New Year's Day", '2026-01-19': 'Martin Luther King Jr. Day', '2026-02-16': "Washington's Birthday", '2026-04-03': 'Good Friday',
  '2026-05-25': 'Memorial Day', '2026-06-19': 'Juneteenth', '2026-07-03': 'Independence Day (observed)', '2026-09-07': 'Labor Day',
  '2026-11-26': 'Thanksgiving', '2026-12-25': 'Christmas',
  '2027-01-01': "New Year's Day", '2027-01-18': 'Martin Luther King Jr. Day', '2027-02-15': "Washington's Birthday", '2027-03-26': 'Good Friday',
  '2027-05-31': 'Memorial Day', '2027-06-18': 'Juneteenth (observed)', '2027-07-05': 'Independence Day (observed)', '2027-09-06': 'Labor Day',
  '2027-11-25': 'Thanksgiving', '2027-12-24': 'Christmas (observed)',
  '2028-01-17': 'Martin Luther King Jr. Day', '2028-02-21': "Washington's Birthday", '2028-04-14': 'Good Friday', '2028-05-29': 'Memorial Day',
  '2028-06-19': 'Juneteenth', '2028-07-04': 'Independence Day', '2028-09-04': 'Labor Day', '2028-11-23': 'Thanksgiving', '2028-12-25': 'Christmas'
};
const EARLY_CLOSE = { '2026-11-27': 'the day after Thanksgiving', '2026-12-24': 'Christmas Eve', '2027-11-26': 'the day after Thanksgiving',
  '2028-07-03': 'the day before Independence Day', '2028-11-24': 'the day after Thanksgiving' };

// levels: total XP needed to reach level L (same curve most Discord level bots use)
const xpFor = (L) => { let t = 0; for (let k = 0; k < L; k++) t += 5 * k * k + 50 * k + 100; return t; };
const levelOf = (xp) => { let L = 0; while (xp >= xpFor(L + 1)) L++; return L; };
const LEVEL_ROLES = [[1, '🌱 Rookie', 0x8bc34a], [5, '📈 Trader', 0x30d158], [10, '🐂 Bull', 0xff9f0a], [20, '💎 Diamond Hands', 0x64d2ff], [30, '🧠 Analyst', 0xbf8cff], [50, '🐋 Whale', 0x0a84ff]];
const IDEA_BADGE = ['💡 Idea Maker', 0xffd60a];

// economic releases worth a heads-up
const BIG_ECON = /\b(CPI|Consumer Price Index|PPI|Producer Price|Nonfarm Payrolls|Non-Farm|Unemployment Rate|Fed Interest Rate Decision|Interest Rate Decision|FOMC|Fed Chair|Powell|GDP|PCE|Retail Sales|Initial Jobless Claims|ISM Manufacturing PMI|JOLTS|Michigan Consumer Sentiment)\b/i;
const NASDAQ_HEAD = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36', Accept: 'application/json, text/plain, */*', Origin: 'https://www.nasdaq.com', Referer: 'https://www.nasdaq.com/' };

function createPlus(ctx) {
  const { api, st, opts, log, sleep, COLORS } = ctx;
  const P = st.plus = st.plus || {};
  P.xp = P.xp || {};              // uid -> { xp, lvl, last }
  P.done = P.done || {};          // job -> day
  P.econPosted = P.econPosted || {};
  P.divSeen = P.divSeen || {};    // 'SYM|date' -> 1
  P.splitSeen = P.splitSeen || {};
  P.earnSeen = P.earnSeen || {};  // 'SYM|day' -> 1
  P.backups = P.backups || [];
  const save = () => opts.save();
  const guild = () => ctx.getGuild(), bot = () => ctx.getBot();
  const http = (u, i) => (opts.httpFetch || fetch)(u, i);
  const src = (k, v) => ctx.setSource && ctx.setSource(k, v);
  const tidy = (x, n) => { x = String(x || '').replace(/\s+/g, ' ').trim(); return x.length > n ? x.slice(0, n - 1) + '…' : x; };
  const nasdaq = async (path) => {
    const r = await http('https://api.nasdaq.com/api/' + path, { headers: NASDAQ_HEAD });
    if (!r.ok) throw new Error('Nasdaq ' + r.status);
    return (await r.json()).data || {};
  };
  const dayOf = (d) => d.toISOString().slice(0, 10);
  const addDays = (ds, k) => { const d = new Date(ds + 'T12:00:00Z'); d.setUTCDate(d.getUTCDate() + k); return dayOf(d); };
  const isTradingDay = (ds) => { const wd = new Date(ds + 'T12:00:00Z').getUTCDay(); return wd !== 0 && wd !== 6 && !HOLIDAYS[ds]; };
  const nextTradingDay = (ds) => { let d = addDays(ds, 1); while (!isTradingDay(d)) d = addDays(d, 1); return d; };
  const niceDay = (ds) => new Date(ds + 'T12:00:00Z').toLocaleDateString('en-US', { weekday: 'long', month: 'short', day: 'numeric', timeZone: 'UTC' });

  // ======================= levels and badges =======================
  async function ensureRoles() {
    P.roles = P.roles || {};
    for (const [, name, color] of [...LEVEL_ROLES, [0, ...IDEA_BADGE]]) {
      if (P.roles[name]) continue;
      try { P.roles[name] = (await ctx.ensureRole(name, { color, hoist: false, mentionable: false })).id; } catch (e) { log('level role', e.message); }
    }
    save();
  }
  async function setLevelRole(uid, lvl) {
    if (!guild()) return;
    const want = [...LEVEL_ROLES].reverse().find(([L]) => lvl >= L);
    for (const [, name] of LEVEL_ROLES) {
      const id = P.roles && P.roles[name]; if (!id) continue;
      if (want && want[1] === name) await api('PUT', `/guilds/${guild().id}/members/${uid}/roles/${id}`).catch(() => {});
      else await api('DELETE', `/guilds/${guild().id}/members/${uid}/roles/${id}`).catch(() => {});
    }
  }
  // add XP; returns the new level if they went up
  async function award(uid, amount, why, where) {
    if (!uid || !(amount > 0)) return null;
    const u = P.xp[uid] = P.xp[uid] || { xp: 0, lvl: 0 };
    u.xp += Math.round(amount); const before = u.lvl; u.lvl = levelOf(u.xp); save();
    if (u.lvl <= before) return null;
    await setLevelRole(uid, u.lvl).catch(() => {});
    const role = [...LEVEL_ROLES].reverse().find(([L]) => u.lvl >= L);
    const unlocked = role && role[0] === u.lvl ? ` and unlocked **${role[1]}**` : '';
    const text = `${ctx.em ? ctx.em('rocket', '🎉') : '🎉'} <@${uid}> reached **level ${u.lvl}**${unlocked}!${why ? ` (${why})` : ''}`;
    // every level-up goes to the one 🏆 level-ups channel, never the channel they were chatting in or their private feed
    if (P.levelCh) await api('POST', `/channels/${P.levelCh}/messages`, { content: text, allowed_mentions: { users: [uid] } }).catch(e => log('level post', e.message));
    return u.lvl;
  }
  async function badge(uid, name) {
    if (!guild() || !P.roles || !P.roles[name]) return;
    await api('PUT', `/guilds/${guild().id}/members/${uid}/roles/${P.roles[name]}`).catch(e => log('badge', e.message));
  }
  // chatting: 15 to 25 XP, at most once a minute, anywhere except the bot's own feeds and tickets
  function onMessage(m) {
    if (!m.guild_id || !m.author || m.author.bot || m.webhook_id) return;
    if (ctx.isQuietChannel && ctx.isQuietChannel(m.channel_id)) return;
    const u = P.xp[m.author.id] = P.xp[m.author.id] || { xp: 0, lvl: 0 };
    if (Date.now() - (u.last || 0) < 60e3 || String(m.content || '').trim().length < 3) return;
    u.last = Date.now();
    award(m.author.id, 15 + Math.floor(Math.random() * 11), null, m.channel_id).catch(e => log('xp', e.message));
  }
  const bar = (p) => '▰'.repeat(Math.round(p * 12)) + '▱'.repeat(12 - Math.round(p * 12));
  function rankEmbed(uid, name) {
    const u = P.xp[uid] || { xp: 0, lvl: 0 };
    const lo = xpFor(u.lvl), hi = xpFor(u.lvl + 1), p = Math.min(1, (u.xp - lo) / (hi - lo));
    const order = Object.entries(P.xp).sort((a, b) => b[1].xp - a[1].xp).map(([k]) => k);
    const role = [...LEVEL_ROLES].reverse().find(([L]) => u.lvl >= L), next = LEVEL_ROLES.find(([L]) => L > u.lvl);
    return { title: `🏅 ${name}`, color: COLORS.purple, description: `**Level ${u.lvl}**${role ? ' · ' + role[1] : ''} · #${order.indexOf(uid) + 1 || '–'} in the server\n${bar(p)}  ${u.xp - lo}/${hi - lo} XP`,
      fields: [{ name: 'How to earn XP', value: 'Chat in the server (once a minute) · weekly pick contest (+10, top 3 +50, winner +100) · a suggestion of yours ships (+150 and the 💡 Idea Maker badge)' },
        ...(next ? [{ name: 'Next role', value: `${next[1]} at level ${next[0]}` }] : [])] };
  }
  async function levelsEmbed() {
    const top = Object.entries(P.xp).sort((a, b) => b[1].xp - a[1].xp).slice(0, 10);
    const medal = (k) => ['🥇', '🥈', '🥉'][k] || `\`${k + 1}.\``;
    return { title: '🏆 Top levels', color: COLORS.gold, description: top.map(([uid, u], k) => `${medal(k)} <@${uid}> · level **${u.lvl}** · ${u.xp.toLocaleString('en-US')} XP`).join('\n') || 'No one has XP yet. Start chatting!' };
  }
  async function onCommand(i, name, uid, display) {
    if (name === 'rank') return api('POST', `/interactions/${i.id}/${i.token}/callback`, { type: 4, data: { flags: 64, embeds: [rankEmbed(uid, display)] } });
    if (name === 'levels') return api('POST', `/interactions/${i.id}/${i.token}/callback`, { type: 4, data: { flags: 64, embeds: [await levelsEmbed()], allowed_mentions: { parse: [] } } });
  }

  // ======================= earnings night =======================
  // Benzinga headlines look like "Apple Q4 Adj EPS $1.85 Beats $1.78 Estimate, Sales $102.47B Beat $101.65B Estimate"
  const VERB = '(Beats?|Miss(?:es)?|Misses|In-?Line(?: With)?|Tops|Lags)';
  const num = '\\$?\\(?(-?[\\d,.]+)\\)?\\s?([BMK])?';
  const EPS_RE = new RegExp(`EPS ${num} ${VERB} ${num}`, 'i'), SALES_RE = new RegExp(`(?:Sales|Revenue) ${num} ${VERB} ${num}`, 'i');
  const verdict = (v) => /beat|top/i.test(v) ? 'beat' : /miss|lag/i.test(v) ? 'miss' : 'inline';
  const ICON = { beat: '✅ Beat', miss: '❌ Missed', inline: '➖ In line' };
  async function earningsFromNews(tickers, n) {
    const h = n.headline || '';
    const e = h.match(EPS_RE); if (!e) return false;
    const s = h.match(SALES_RE), day = ctx.etParts().day;
    const hit = tickers.filter(t => !P.earnSeen[t + '|' + day]);
    if (!hit.length) return true;
    hit.forEach(t => P.earnSeen[t + '|' + day] = 1);
    for (const k of Object.keys(P.earnSeen)) if (k.split('|')[1] < addDays(day, -10)) delete P.earnSeen[k];
    save();
    const eps = verdict(e[3]), sales = s ? verdict(s[3]) : null;
    for (const t of hit) {
      let move = '';
      try {
        const q = await opts.getQuote(t);
        const now = q.extPrice ?? q.price, base = q.extPrice != null ? q.price : q.prevClose;
        if (now && base) move = `${now >= base ? '🟢' : '🔴'} **${now >= base ? '+' : ''}${((now / base - 1) * 100).toFixed(2)}%** ${q.extPrice != null ? 'after hours' : 'today'} · $${now.toFixed(2)}`;
      } catch {}
      const good = eps === 'beat' && sales !== 'miss', bad = eps === 'miss' && sales !== 'beat';
      const embed = { author: { name: '📊 Earnings are out' }, title: `$${t}: ${good ? 'beat' : bad ? 'missed' : 'mixed'} expectations`, url: n.url || undefined,
        color: good ? COLORS.green : bad ? COLORS.red : COLORS.gold,
        fields: [{ name: 'Earnings per share', value: `${ICON[eps]} · $${e[1]}${e[2] || ''} vs $${e[4]}${e[5] || ''} expected`, inline: true },
          ...(s ? [{ name: 'Revenue', value: `${ICON[sales]} · $${s[1]}${s[2] || ''} vs $${s[4]}${s[5] || ''} expected`, inline: true }] : []),
          ...(move ? [{ name: 'The stock', value: move }] : [])],
        footer: { text: `${tidy(h, 150)} · Benzinga · only you can see this` }, timestamp: n.created_at || new Date().toISOString() };
      for (const uid of ctx.holders([t]).keys()) { await ctx.feedSend(uid, { embeds: [embed] }, { ping: true }).catch(err => log('earnings', err.message)); await sleep(300); }
    }
    return true;
  }

  // ======================= economic calendar and holidays (#market-pulse) =======================
  const etTime = (ds, gmt) => {   // "13:30" GMT on day ds -> "8:30 AM"
    const m = String(gmt || '').match(/(\d{1,2}):(\d{2})/); if (!m) return '';
    return new Date(`${ds}T${m[1].padStart(2, '0')}:${m[2]}:00Z`).toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' });
  };
  async function econFor(ds) {
    const d = await nasdaq(`calendar/economicevents?date=${ds}`);
    const rows = (d.rows || []).filter(r => /United States|^US$|USA/i.test(r.country || '') && BIG_ECON.test(r.eventName || ''));
    src('econ', 'live');
    return rows.map(r => ({ name: tidy(r.eventName, 70), at: etTime(ds, r.gmt), actual: (r.actual || '').replace(/&nbsp;/g, '').trim(), consensus: (r.consensus || '').replace(/&nbsp;/g, '').trim(), previous: (r.previous || '').replace(/&nbsp;/g, '').trim() }));
  }
  async function pulse(embed) { const ch = ctx.channel('moves'); if (ch) await api('POST', `/channels/${ch}/messages`, { allowed_mentions: { parse: [] }, embeds: [embed] }); }
  // 5 PM the evening before: what's coming tomorrow (and whether the market is even open)
  async function econTomorrow() {
    const today = ctx.etParts().day, tomorrow = addDays(today, 1);
    const wd = new Date(tomorrow + 'T12:00:00Z').getUTCDay();
    if (wd === 0 || wd === 6) return;   // Friday evening: nothing for Saturday
    const fields = [];
    if (HOLIDAYS[tomorrow]) fields.push({ name: '🏖️ Market closed tomorrow', value: `US stock markets are closed for **${HOLIDAYS[tomorrow]}**. They reopen ${niceDay(nextTradingDay(tomorrow))}.` });
    else if (EARLY_CLOSE[tomorrow]) fields.push({ name: '⏰ Early close tomorrow', value: `Markets close at **1:00 PM ET** for ${EARLY_CLOSE[tomorrow]}.` });
    let ev = [];
    try { ev = await econFor(tomorrow); } catch (e) { src('econ', 'error: ' + e.message); }
    if (ev.length) fields.push({ name: '📅 Economic reports', value: ev.map(x => `• **${x.at || 'Time TBA'}** ${x.name}${x.consensus ? ` · expected ${x.consensus}` : ''}`).join('\n').slice(0, 1024) });
    if (!fields.length) return;
    await pulse({ title: `🗓️ Tomorrow, ${niceDay(tomorrow)}`, color: COLORS.blue, fields, footer: { text: 'Times are Eastern · big reports can move the whole market' }, timestamp: new Date().toISOString() });
  }
  // during the day: post the numbers as soon as they're out
  async function econResults() {
    const day = ctx.etParts().day;
    let ev; try { ev = await econFor(day); } catch (e) { src('econ', 'error: ' + e.message); return; }
    for (const x of ev) {
      const key = day + '|' + x.name;
      if (!x.actual || P.econPosted[key]) continue;
      P.econPosted[key] = 1; save();
      const vs = x.consensus ? ` (expected ${x.consensus}${x.previous ? `, last time ${x.previous}` : ''})` : x.previous ? ` (last time ${x.previous})` : '';
      await pulse({ author: { name: '📢 Just released' }, title: `${x.name}: ${x.actual}`, description: `Came in at **${x.actual}**${vs}.`, color: COLORS.blue, timestamp: new Date().toISOString() }).catch(e => log('econ post', e.message));
    }
    for (const k of Object.keys(P.econPosted)) if (k.slice(0, 10) < addDays(day, -7)) delete P.econPosted[k];
  }

  // ======================= dividends and splits (private feeds) =======================
  const parseUS = (s) => { const m = String(s || '').match(/(\d{1,2})\/(\d{1,2})\/(\d{4})/); return m ? `${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')}` : null; };
  async function dividendsAndSplits() {
    const today = ctx.etParts().day, soon = addDays(today, 3);
    const f = [...ctx.followed()];
    let errs = 0;
    for (const t of f) {
      try {
        const d = await nasdaq(`quote/${encodeURIComponent(t)}/dividends?assetclass=stocks`);
        const rows = ((d.dividends || {}).rows) || [];
        for (const r of rows.slice(0, 3)) {
          const ex = parseUS(r.exOrEffDate); if (!ex || ex <= today || ex > soon) continue;
          const key = t + '|' + ex; if (P.divSeen[key]) continue;
          P.divSeen[key] = 1; save();
          const pay = parseUS(r.paymentDate);
          const embed = { author: { name: '💵 Dividend coming up' }, title: `$${t} goes ex-dividend ${ex === addDays(today, 1) ? 'tomorrow' : niceDay(ex)}`, color: COLORS.green,
            description: `**${r.amount || 'A dividend'}** a share${pay ? `, paid ${niceDay(pay)}` : ''}. To get it, you need to own the stock **before the market opens** on the ex-dividend date (${niceDay(ex)}).`,
            footer: { text: 'Nasdaq dividend history · only you can see this' }, timestamp: new Date().toISOString() };
          for (const uid of ctx.holders([t]).keys()) { await ctx.feedSend(uid, { embeds: [embed] }).catch(e => log('div', e.message)); await sleep(250); }
        }
      } catch (e) { errs++; }
      await sleep(400);
    }
    // splits: the upcoming-splits calendar
    try {
      const d = await nasdaq('calendar/splits');
      const rows = d.rows || (d.calendar && d.calendar.rows) || [];
      for (const r of rows) {
        const t = String(r.symbol || '').toUpperCase(); if (!f.includes(t)) continue;
        const when = parseUS(r.executionDate || r.exDate || r.payableDate); if (!when || when < today || when > addDays(today, 7)) continue;
        const key = t + '|' + when; if (P.splitSeen[key]) continue;
        P.splitSeen[key] = 1; save();
        const embed = { author: { name: '✂️ Stock split coming up' }, title: `$${t} splits ${tidy(r.ratio || '', 20)} on ${niceDay(when)}`, color: COLORS.purple,
          description: 'Your share count goes up and the price per share goes down by the same amount, so what you own is worth the same. The widget adjusts by itself once your broker shows the new shares.',
          footer: { text: 'Nasdaq splits calendar · only you can see this' }, timestamp: new Date().toISOString() };
        for (const uid of ctx.holders([t]).keys()) { await ctx.feedSend(uid, { embeds: [embed] }).catch(e => log('split', e.message)); await sleep(250); }
      }
    } catch (e) { errs++; }
    src('dividends', errs > f.length / 2 ? `error: Nasdaq refused ${errs} lookups` : 'live');
  }

  // ======================= daily memory backups (owner-only channel) =======================
  async function setup(chans, everyone) {
    await ensureRoles();
    const b = bot(), g = guild();
    let ch = chans.find(c => c.id === P.backupCh);
    if (!ch) {
      ch = await api('POST', `/guilds/${g.id}/channels`, { name: '🔒┃bot-backups', type: 0, parent_id: st.channels.supportCat || undefined,
        topic: 'A copy of the bot\'s memory every night (only Nick can see this). The last 7 are kept.',
        permission_overwrites: [{ id: everyone, type: 0, deny: String(1024n) }, { id: g.owner, type: 1, allow: String(1024n | 65536n), deny: String(2048n) },
          { id: b.id, type: 1, allow: String(1024n | 2048n | 32768n | 65536n | 8192n) }] }).catch(e => { log('backup channel', e.message); return null; });
      if (ch) { P.backupCh = ch.id; save(); }
    }
    // 💬 COMMUNITY → 🏆┃level-ups: everyone can read, only the bot posts
    let lv = chans.find(c => c.id === P.levelCh);
    if (!lv) {
      let cat = chans.find(c => c.type === 4 && c.id === P.communityCat) || chans.find(c => c.type === 4 && /community/i.test(c.name));
      if (!cat) cat = await api('POST', `/guilds/${g.id}/channels`, { name: '💬 COMMUNITY', type: 4 }).catch(() => null);
      if (cat) P.communityCat = cat.id;
      lv = await api('POST', `/guilds/${g.id}/channels`, { name: '🏆┃level-ups', type: 0, parent_id: cat ? cat.id : undefined,
        topic: 'Level-ups for everyone in the server. Earn XP by chatting, the weekly pick contest and suggestions that ship. Type /rank to see yours.',
        permission_overwrites: [{ id: everyone, type: 0, deny: String(2048n | 274877906944n), allow: String(1024n | 65536n | 64n) },
          { id: b.id, type: 1, allow: String(1024n | 2048n | 16384n | 65536n) }] }).catch(e => { log('level channel', e.message); return null; });
      if (lv) { P.levelCh = lv.id; save(); }
    }
    src('levels', 'ready');
    if (!opts.githubToken) src('github', 'off (add GITHUB_TOKEN on Railway to turn on)');
  }
  async function backup() {
    if (!P.backupCh) return;
    const buf = zlib.gzipSync(Buffer.from(JSON.stringify(st)));
    const day = ctx.etParts().day;
    const form = new FormData();
    form.append('payload_json', JSON.stringify({ content: `🗄️ Bot memory for ${day} (${(buf.length / 1024).toFixed(0)} KB). To restore, give this file to Claude.`, attachments: [{ id: 0, filename: `bot-memory-${day}.json.gz` }] }));
    form.append('files[0]', new Blob([buf], { type: 'application/gzip' }), `bot-memory-${day}.json.gz`);
    const r = await fetch(`https://discord.com/api/v10/channels/${P.backupCh}/messages`, { method: 'POST', headers: { Authorization: 'Bot ' + opts.token }, body: form });
    if (!r.ok) throw new Error('backup ' + r.status);
    P.backups.push((await r.json()).id);
    while (P.backups.length > 7) await api('DELETE', `/channels/${P.backupCh}/messages/${P.backups.shift()}`).catch(() => {});
    save(); src('backups', 'ok (' + day + ')');
  }

  // ======================= approved suggestions -> GitHub issues =======================
  const REPO = 'MidnightMarketApp/stock-widget';
  async function gh(method, path, body) {
    const r = await fetch('https://api.github.com/repos/' + REPO + path, { method, headers: { Authorization: 'Bearer ' + opts.githubToken, Accept: 'application/vnd.github+json', 'User-Agent': 'midnight-market-bot', 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined });
    if (!r.ok) throw new Error('GitHub ' + r.status + ' ' + (await r.text()).slice(0, 120));
    return r.json();
  }
  let ghBusy = false;
  async function syncIssues(requests, titleOf) {
    if (!opts.githubToken || ghBusy) return;
    ghBusy = true;
    try {
      for (const r of Object.values(requests)) {
        if (['approved', 'building', 'preview', 'publish'].includes(r.status) && !r.issue) {
          const issue = await gh('POST', '/issues', { title: '💡 ' + titleOf(r), labels: ['suggestion'],
            body: `**Suggested by** ${r.name}${r.num ? ` (Discord ticket #${String(r.num).padStart(4, '0')})` : ''}\n\n> ${String(r.text || '').replace(/\n/g, '\n> ')}\n\n` +
              `When this ships, add \`<version>: ${r.num || r.user}\` to release-tools/credits.txt (or use the main words of the idea in whatsnew.txt) so the bot tags them in the announcement and closes this issue.` });
          r.issue = issue.number; save();
        }
        if (r.status === 'shipped' && r.issue && !r.issueClosed) {
          await gh('POST', `/issues/${r.issue}/comments`, { body: `🎉 Shipped${r.version ? ' in v' + r.version : ''}. ${r.name} was tagged in the Discord announcement.` }).catch(() => {});
          await gh('PATCH', `/issues/${r.issue}`, { state: 'closed', state_reason: 'completed' });
          r.issueClosed = true; save();
        }
        if (r.status === 'declined' && r.issue && !r.issueClosed) { await gh('PATCH', `/issues/${r.issue}`, { state: 'closed', state_reason: 'not_planned' }).catch(() => {}); r.issueClosed = true; save(); }
      }
      src('github', 'live');
    } catch (e) { src('github', 'error: ' + e.message); log('github', e.message); }
    finally { ghBusy = false; }
  }

  // ======================= schedule (called every minute) =======================
  let busy = false;
  async function tick() {
    if (busy || !guild()) return;
    busy = true;
    try {
      const n = ctx.etParts();
      const once = async (job, fn) => { if (P.done[job] === n.day) return; P.done[job] = n.day; save(); try { await fn(); } catch (e) { log('plus ' + job, e.message); } };
      if (n.mins >= 3 * 60 && n.mins < 4 * 60) await once('backup', backup);
      if (n.mins >= 17 * 60 && n.mins < 18 * 60) await once('econ-next', econTomorrow);
      if (n.mins >= 18 * 60 && n.mins < 20 * 60 && !n.weekend) await once('dividends', dividendsAndSplits);
      if (isTradingDay(n.day) && n.mins >= 8 * 60 && n.mins < 16 * 60 + 30 && Date.now() - (P.econAt || 0) > 5 * 60e3) { P.econAt = Date.now(); await econResults().catch(e => log('econ', e.message)); }
    } finally { busy = false; }
  }

  return { setup, tick, onMessage, onCommand, award, badge, earningsFromNews, syncIssues, backup, econTomorrow, econResults, dividendsAndSplits,
    isTradingDay, IDEA_BADGE: IDEA_BADGE[0], holiday: (ds) => HOLIDAYS[ds] || null, earlyClose: (ds) => !!EARLY_CLOSE[ds], _xp: { xpFor, levelOf } };
}

module.exports = { createPlus, HOLIDAYS, EARLY_CLOSE };
