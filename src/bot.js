// Midnight Market Discord bot. Runs inside Midnight Market on the host PC (main process).
// News sources: Alpaca/Benzinga news stream, SEC EDGAR filings, Yahoo Finance, Reddit, X (optional, capped), price recaps and big moves.
const WSLite = require('./ws-lite');
const crypto = require('crypto');

const API = 'https://discord.com/api/v10';
const INTENTS = 1 | 2 | 128 | 512 | 32768;   // GUILDS, GUILD_MEMBERS, GUILD_VOICE_STATES, GUILD_MESSAGES, MESSAGE_CONTENT
const UA = 'Midnight Market Widget MidnightMarketApp@users.noreply.github.com';   // SEC asks for a name and contact email
const sleep = (ms) => new Promise(r => setTimeout(r, ms));
const TICKER = /^[A-Z][A-Z0-9.\-]{0,9}$/;
const POPULAR = ['AAPL', 'MSFT', 'NVDA', 'AMZN', 'GOOGL', 'META', 'TSLA', 'AMD', 'NFLX', 'AVGO', 'PLTR', 'SPY', 'QQQ', 'COIN', 'SOFI', 'HOOD', 'JPM', 'DIS', 'UBER', 'INTC'];
const COLORS = { green: 0x30d158, red: 0xff453a, purple: 0xbf8cff, blue: 0x0a84ff, gold: 0xffd60a, grey: 0x8e8e93 };

function createBot(opts) {
  // opts: { token, getAlpaca(): {id,secret}|null, xBearer, xAccounts:[], xDailyCap, getOwnTickers(): [],
  //         state: persistent object, save(), log(), onStatus(status) }
  const st = opts.state;
  st.subs = st.subs || {};            // userId -> { manual: [], auto: [] }
  st.links = st.links || {};          // userId -> token (for widget link codes)
  st.secSeen = st.secSeen || {};      // cik -> [accession ids]
  st.newsSeen = st.newsSeen || [];
  st.x = st.x || { sinceId: null, day: null, count: 0 };
  st.channels = st.channels || {};

  let ws = null, hbTimer = null, seq = null, sessionId = null, resumeUrl = null, stopped = false;
  let extras = null;
  let appId = null, botUser = null, guild = null, roles = new Map();   // name -> role
  const status = { state: 'starting', user: null, guild: null, error: null, lastPost: null, sources: {} };
  const setStatus = (p) => { Object.assign(status, p); opts.onStatus && opts.onStatus({ ...status }); };
  const log = (...a) => opts.log && opts.log('[bot]', ...a);

  // ---------- REST ----------
  async function api(method, path, body, reason) {
    for (let attempt = 0; attempt < 4; attempt++) {
      const r = await fetch(API + path, {
        method,
        headers: { Authorization: 'Bot ' + opts.token, 'Content-Type': 'application/json', 'User-Agent': 'DiscordBot (midnight-market, 1.0)',
          ...(reason ? { 'X-Audit-Log-Reason': encodeURIComponent(reason) } : {}) },
        body: body === undefined ? undefined : JSON.stringify(body)
      });
      if (r.status === 429) { const j = await r.json().catch(() => ({})); await sleep(((j.retry_after || 1) * 1000) + 100); continue; }
      if (r.status === 204) return null;
      const text = await r.text();
      let j = null; try { j = text ? JSON.parse(text) : null; } catch {}
      if (!r.ok) { const e = new Error(`Discord ${method} ${path} → ${r.status} ${(j && j.message) || text.slice(0, 120)}`); e.status = r.status; throw e; }
      return j;
    }
    throw new Error('Discord rate limit');
  }

  const http = (url, init) => (opts.httpFetch || fetch)(url, init);

  // ---------- subscriptions ----------
  const followed = () => {
    const s = new Set();
    for (const u of Object.values(st.subs)) for (const t of [...(u.manual || []), ...(u.auto || [])]) s.add(t);
    return s;
  };
  const userTickers = (uid) => { const u = st.subs[uid] || {}; return [...new Set([...(u.manual || []), ...(u.auto || [])])].sort(); };
  const cleanList = (s) => [...new Set(String(s || '').toUpperCase().replace(/\$/g, '').split(/[\s,]+/).filter(t => TICKER.test(t)))];

  async function ensureRole(name, extra = {}) {
    if (roles.has(name)) return roles.get(name);
    const r = await api('POST', `/guilds/${guild.id}/roles`, { name, mentionable: true, ...extra }, 'Midnight Market setup');
    roles.set(name, r);
    return r;
  }
  // what someone follows is private: no $TICKER roles. Their own private feed channel is made the first time they follow something.
  async function setUserTickers(uid, before, after) {
    if (after.length && feeds) await feeds.ensure(uid).catch(e => log('feed', e.message));
  }
  async function follow(uid, tickers, kind = 'manual') {
    const before = userTickers(uid);
    const u = st.subs[uid] = st.subs[uid] || { manual: [], auto: [] };
    if (kind === 'auto') u.auto = tickers.slice();
    else u.manual = [...new Set([...(u.manual || []), ...tickers])];
    const after = userTickers(uid);
    opts.save();
    await setUserTickers(uid, before, after);
    return after;
  }
  async function unfollow(uid, tickers) {
    const before = userTickers(uid);
    const u = st.subs[uid] = st.subs[uid] || { manual: [], auto: [] };
    u.manual = (u.manual || []).filter(t => !tickers.includes(t));
    u.auto = (u.auto || []).filter(t => !tickers.includes(t));   // stays off until their widget sends it again
    const after = userTickers(uid);
    opts.save();
    await setUserTickers(uid, before, after);
    return after;
  }
  async function setManual(uid, tickers) {
    const before = userTickers(uid);
    const u = st.subs[uid] = st.subs[uid] || { manual: [], auto: [] };
    u.manual = tickers.slice();
    const after = userTickers(uid);
    opts.save();
    await setUserTickers(uid, before, after);
    return after;
  }
  // who follows each of these stocks (uid -> the ones they follow)
  const holders = (tickers) => {
    const out = new Map();
    for (const uid of Object.keys(st.subs)) { const mine = userTickers(uid).filter(t => tickers.includes(t)); if (mine.length) out.set(uid, mine); }
    return out;
  };
  const mentionFor = () => ({ content: '', allowed_mentions: { parse: [] } });   // no role pings any more (kept for old callers)
  let feeds = null, plus = null, expr = null;

  // ---------- setup (roles, channels) ----------
  const PULSE_TOPIC = 'The whole market at a glance: morning briefing, open and close for the big indexes, the day\'s biggest movers and polls. News for YOUR stocks is in your private channel under 📰 YOUR NEWS.';
  const baseName = (n) => String(n || '').replace(/^.*┃/, '');   // "🌎┃market-pulse" -> "market-pulse"

  // one-time privacy clean-up: the old shared news channels showed everyone's stocks, and the $TICKER roles showed what each person follows
  async function migratePrivacy(chans) {
    if (st.privacyV >= 1) return;
    for (const c of chans) {
      if (c.type === 0 && ['stock-news', 'reddit-buzz', 'pick-your-stocks'].includes(baseName(c.name)) && [st.channels.news, st.channels.buzz, st.channels.cmds].includes(c.id))
        await api('DELETE', `/channels/${c.id}`, undefined, 'Replaced by private personal news feeds').catch(e => log('old feed', e.message));
    }
    const all = await api('GET', `/guilds/${guild.id}/roles`);
    for (const r of all) {
      if (!/^\$[A-Z][A-Z0-9.\-]{0,9}$/.test(r.name) || r.managed) continue;
      await api('DELETE', `/guilds/${guild.id}/roles/${r.id}`, undefined, 'Holdings are private now').catch(e => log('role', e.message));
      roles.delete(r.name); await sleep(300);
    }
    delete st.channels.news; delete st.channels.buzz; delete st.channels.cmds;
    st.privacyV = 1; opts.save();
  }
  async function setup(g) {
    guild = { id: g.id, name: g.name, owner: g.owner_id };
    roles = new Map((g.roles || []).map(r => [r.name, r]));
    const chans = await api('GET', `/guilds/${guild.id}/channels`);
    const byName = (n, type = 0) => chans.find(c => c.name === n && c.type === type);

    const owner = await ensureRole('Owner', { color: COLORS.gold, hoist: true, mentionable: false });
    const friends = await ensureRole('Friends', { color: COLORS.blue, hoist: true, mentionable: false });
    await api('PUT', `/guilds/${guild.id}/members/${guild.owner}/roles/${owner.id}`).catch(e => log(e.message));

    // the bot's own purple role: shown at the top of the member list, with the 🌙 as its badge
    const mine = await ensureRole('🌙 Midnight Market', { color: COLORS.purple, hoist: true, mentionable: false });
    await api('PUT', `/guilds/${guild.id}/members/${botUser.id}/roles/${mine.id}`).catch(e => log(e.message));
    try {
      const all = await api('GET', `/guilds/${guild.id}/roles`);
      const managed = all.find(r => r.tags && r.tags.bot_id === botUser.id);
      if (managed) {
        const order = [mine.id, owner.id, friends.id].map((id, k) => ({ id, position: managed.position - 1 - k })).filter(x => x.position >= 1);
        await api('PATCH', `/guilds/${guild.id}/roles`, order);
        const highest = Math.max(...all.filter(r => r.id !== guild.id).map(r => r.position));
        status.roleHint = managed.position >= highest ? null
          : 'To put the bot at the very top, drag its "Midnight Market" role to the top in Server Settings → Roles.';
      }
    } catch (e) { log('role order', e.message); }
    brand(); serverIcon();

    const everyone = guild.id;   // @everyone role id equals the guild id
    const findCh = (id, names, type = 0) => chans.find(c => c.id === id && c.type === type) || chans.find(c => c.type === type && names.includes(baseName(c.name)));
    const readOnly = [
      { id: everyone, type: 0, deny: String(2048n | 274877906944n) },                       // members read only
      { id: botUser.id, type: 1, allow: String(1024n | 2048n | 16384n | 32768n | 65536n) }  // bot: view, send, embed, attach, history
    ];
    // 📈 MARKET: the market-wide channel (no one's personal stocks) and the tools panel
    let cat = chans.find(c => c.type === 4 && c.id === st.channels.marketCat) || chans.find(c => c.type === 4 && ['📈 STOCK NEWS', '📈 MARKET'].includes(c.name));
    if (!cat) cat = await api('POST', `/guilds/${guild.id}/channels`, { name: '📈 MARKET', type: 4 });
    st.channels.marketCat = cat.id;
    const moves = findCh(st.channels.moves, ['market-moves', 'market-pulse']) || await api('POST', `/guilds/${guild.id}/channels`, { name: '🌎┃market-pulse', type: 0, parent_id: cat.id,
      topic: PULSE_TOPIC, permission_overwrites: readOnly });
    const sync = findCh(st.channels.sync, ['widget-sync']) || await api('POST', `/guilds/${guild.id}/channels`, { name: 'widget-sync', type: 0, parent_id: cat.id,
      topic: 'Used by the bot to receive ticker lists from linked widgets. Hidden.',
      permission_overwrites: [{ id: everyone, type: 0, deny: String(1024n) }, { id: botUser.id, type: 1, allow: String(1024n | 2048n | 8192n | 536870912n | 65536n) }] });
    const ann = chans.find(c => /announcements/.test(c.name) && (c.type === 0 || c.type === 5));
    const reqCh = chans.find(c => c.name === 'feature-requests' && c.type === 0);
    Object.assign(st.channels, { moves: moves.id, sync: sync.id, friends: friends.id, ann: ann ? ann.id : null, req: reqCh ? reqCh.id : null });
    await feeds.setup(chans, everyone).catch(e => log('feeds', e.message));
    // everyone who already follows stocks gets their private feed right away
    (async () => { for (const uid of Object.keys(st.subs)) if (userTickers(uid).length && !(st.feeds || {})[uid]) { await feeds.ensure(uid).catch(e => log('feed', e.message)); await sleep(800); } })();
    await migratePrivacy(chans).catch(e => log('privacy migration', e.message));
    await setupDownloads(chans, everyone).catch(e => log('downloads', e.message));
    await setupHistory(chans, everyone, ann).catch(e => { log('history', e.message); status.sources.history = 'error: ' + e.message; });
    await setupTickets(chans, everyone).catch(e => { log('tickets', e.message); status.sources.tickets = 'error: ' + e.message; });
    await extras.setup(await api('GET', `/guilds/${guild.id}/channels`), everyone, cat).catch(e => { log('extras', e.message); status.sources.extras = 'error: ' + e.message; });
    await organize(everyone).catch(e => { log('organize', e.message); status.sources.layout = 'error: ' + e.message; });
    await serverNote().catch(e => log('server note', e.message));
    await plus.setup(await api('GET', `/guilds/${guild.id}/channels`), everyone).catch(e => log('plus', e.message));
    expr.initVoice(g.voice_states);
    await expr.setup(await api('GET', `/guilds/${guild.id}/channels`), everyone, { ...guild, features: g.features || [] }).catch(e => log('expressions', e.message));
    // ideas that shipped before levels existed still earn their XP and badge (once)
    for (const r of Object.values(st.requests)) if (r.status === 'shipped' && r.user && !r.xpGiven) {
      r.xpGiven = true; await plus.badge(r.user, plus.IDEA_BADGE).catch(() => {}); await plus.award(r.user, 150, 'a suggestion shipped').catch(() => {});
    }
    opts.save();
    plus.syncIssues(st.requests, reqTitle).catch(() => {});
    // credit the newest update post too, in case it went out while the bot was off
    try {
      const msgs = await api('GET', `/channels/${st.channels.ann}/messages?limit=20`);
      const latest = msgs.filter(m => updateVersion(m) != null).sort((a, b) => (BigInt(b.id) > BigInt(a.id) ? 1 : -1))[0];
      if (latest && Date.now() - Date.parse(latest.timestamp) < 3 * 864e5) await creditUpdate(latest);
    } catch (e) { log('credit latest', e.message); }
    archiveUpdates().then(() => cleanAnnouncements()).catch(e => { log('announcements', e.message); status.sources.history = 'archive error: ' + e.message; });
    // give Friends to everyone already here (except bots and the owner)
    try {
      const members = await api('GET', `/guilds/${guild.id}/members?limit=1000`);
      for (const m of members) {
        if (m.user.bot || m.user.id === guild.owner || (m.roles || []).includes(friends.id)) continue;
        await api('PUT', `/guilds/${guild.id}/members/${m.user.id}/roles/${friends.id}`).catch(e => log(e.message));
      }
    } catch (e) { log('members', e.message); }
    if (!st.syncWebhook) {
      const wh = await api('POST', `/channels/${sync.id}/webhooks`, { name: 'Midnight Market widget sync' });
      st.syncWebhook = `https://discord.com/api/webhooks/${wh.id}/${wh.token}`;
    }
    opts.save();

    // slash commands for this server
    const tick = { type: 3, name: 'tickers', description: 'One or more tickers, like NVDA AAPL', required: true };
    await api('PUT', `/applications/${appId}/guilds/${guild.id}/commands`, [
      { name: 'stocks', description: 'Pick the stocks you want news for from a list' },
      { name: 'follow', description: 'Get news for these stocks', options: [tick] },
      { name: 'unfollow', description: 'Stop getting news for these stocks', options: [tick] },
      { name: 'mystocks', description: 'See the stocks you follow' },
      { name: 'news', description: 'Latest headlines for a stock', options: [{ type: 3, name: 'ticker', description: 'Ticker, like NVDA', required: true }] },
      { name: 'link', description: 'Auto-follow the stocks in your Midnight Market widget' },
      { name: 'mynews', description: 'Open your private news feed (only you can see it)' },
      { name: 'rank', description: 'Your level, XP and next role' },
      { name: 'start', description: 'Pick your devices and stocks again (the join questions)' },
      { name: 'levels', description: 'The top levels in the server' },
      { name: 'unlink', description: 'Stop auto-following from your widget' },
      { name: 'chart', description: 'A chart card for any stock', options: [{ type: 3, name: 'ticker', description: 'Ticker, like NVDA', required: true },
        { type: 3, name: 'range', description: 'Time range', required: false, choices: ['1D', '1W', '1M', '3M', '6M', '1Y', '5Y'].map(v => ({ name: v, value: v })) }] },
      { name: 'alert', description: 'DM me when a stock hits a price', options: [{ type: 3, name: 'ticker', description: 'Ticker, like NVDA', required: true },
        { type: 10, name: 'price', description: 'Price, like 150', required: true }] }
    ]);
    setStatus({ state: 'online', guild: guild.name, error: null });
    log('ready in', guild.name);
    syncOwner();
  }

  // ---------- server layout: tidy categories, emoji channel names, a fixed order ----------
  // Runs every start, but only changes what's different, and only touches channels the bot looks after
  // (plus #announcements). Channels you made yourself keep their place below these sections.
  const LAYOUT_V = 1;
  async function organize(everyone) {
    let chans = await api('GET', `/guilds/${guild.id}/channels`);
    const X = extras.channels();
    const byId = (id) => id && chans.find(c => c.id === id);
    const readOnly = [{ id: everyone, type: 0, deny: String(2048n | 274877906944n | 64n), allow: String(1024n | 65536n) },
      { id: botUser.id, type: 1, allow: String(1024n | 2048n | 16384n | 32768n | 65536n) }];
    const category = async (key, name) => {
      let c = byId(st.channels[key]) || chans.find(x => x.type === 4 && x.name === name);
      if (!c) { c = await api('POST', `/guilds/${guild.id}/channels`, { name, type: 4 }); chans.push(c); }
      st.channels[key] = c.id; return c;
    };
    const welcome = await category('welcomeCat', '🌙 WELCOME');
    const support = await category('supportCat', '🛟 SUPPORT');
    // the roadmap board
    if (!byId(st.channels.roadmap)) {
      const c = await api('POST', `/guilds/${guild.id}/channels`, { name: '🗺️┃roadmap', type: 0, parent_id: welcome.id,
        topic: 'Ideas from the community that are being built, and the ones that shipped. Updates by itself.', permission_overwrites: readOnly });
      chans.push(c); st.channels.roadmap = c.id; st.roadmapMsg = null;
    }
    opts.save();
    // [channel id, styled name, category, position in it]
    const want = [
      [X.start, '👋┃start-here', welcome, 0], [st.channels.ann, '📣┃announcements', welcome, 1], [st.channels.hist, '📜┃update-history', welcome, 2], [st.channels.roadmap, '🗺️┃roadmap', welcome, 3],
      [st.guides && st.guides.windows && st.guides.windows.ch, '🪟┃windows', byId(st.channels.dlCat), 0], [st.guides && st.guides.mac && st.guides.mac.ch, '🍎┃mac', byId(st.channels.dlCat), 1],
      [st.guides && st.guides.iphone && st.guides.iphone.ch, '📱┃iphone', byId(st.channels.dlCat), 2],
      [st.channels.moves, '🌎┃market-pulse', byId(st.channels.marketCat), 0], [X.tools, '🎛️┃stock-tools', byId(st.channels.marketCat), 1], [st.channels.sync, 'widget-sync', byId(st.channels.marketCat), 9],
      [st.channels.help, '🎫┃get-help', support, 0], [st.channels.idea, '💡┃suggestions', support, 1]
    ];
    // the bot needs to manage webhooks in #announcements to repost an update with the suggester tagged
    if (st.channels.ann) await api('PUT', `/channels/${st.channels.ann}/permissions/${botUser.id}`, { type: 1, allow: String(1024n | 2048n | 8192n | 16384n | 65536n | 536870912n), deny: '0' }).catch(e => log('ann perms', e.message));
    if (st.layoutV !== LAYOUT_V) {
      for (const [id, name, cat, pos] of want) {
        const c = byId(id); if (!c || !cat) continue;
        const patch = {};
        if (c.name !== name) patch.name = name;
        if (c.parent_id !== cat.id) { patch.parent_id = cat.id; patch.lock_permissions = false; }
        if (Object.keys(patch).length) { await api('PATCH', `/channels/${c.id}`, patch, 'Tidy server layout').catch(e => log('layout', c.name, e.message)); await sleep(500); }
      }
      if (byId(st.channels.marketCat) && byId(st.channels.marketCat).name !== '📈 MARKET') await api('PATCH', `/channels/${st.channels.marketCat}`, { name: '📈 MARKET' }).catch(() => {});
      chans = await api('GET', `/guilds/${guild.id}/channels`);
      // categories in this order, then any of your own after them (in the order they were)
      const mine = [X.statCat, st.channels.welcomeCat, st.channels.dlCat, st.channels.feedCat, st.channels.marketCat, st.channels.supportCat, st.channels.tickets].filter(id => byId(id));
      const others = chans.filter(c => c.type === 4 && !mine.includes(c.id)).sort((a, b) => a.position - b.position).map(c => c.id);
      const order = [...mine, ...others].map((id, k) => ({ id, position: k }));
      // and the channels inside each of the bot's sections
      for (const [id, , cat, pos] of want) if (byId(id) && cat) order.push({ id, position: pos });
      await api('PATCH', `/guilds/${guild.id}/channels`, order, 'Tidy server layout').catch(e => log('order', e.message));
      // drop a category that was left empty by the move (only empty ones, and never one with channels in it)
      for (const c of chans.filter(c => c.type === 4 && !mine.includes(c.id))) {
        if (!chans.some(x => x.parent_id === c.id) && ['📈 STOCK NEWS'].includes(c.name)) await api('DELETE', `/channels/${c.id}`).catch(() => {});
      }
      st.layoutV = LAYOUT_V; opts.save();
    }
    status.sources.layout = 'ready';
    await renderRoadmap().catch(e => log('roadmap', e.message));
  }

  // a one-time post in #announcements explaining the new layout
  async function serverNote() {
    if (st.serverNoteV >= 1 || !st.channels.ann) return;
    await api('POST', `/channels/${st.channels.ann}/messages`, { allowed_mentions: { parse: [] }, embeds: [{
      title: '🌙 The server got a makeover', color: COLORS.purple,
      description: 'Everything is easier to find, and **your stocks are private now**.',
      fields: [
        { name: '📰 Your own news feed', value: 'Everyone gets a private channel under **📰 YOUR NEWS** with news, big moves, the open and close, and earnings for **their** stocks only. Nobody else can see what you follow, and you won\'t see anyone else\'s news. Type `/mynews` to jump to yours.' },
        { name: '🌎 market-pulse', value: 'The whole market at a glance: morning briefing, indexes at the open and close, the biggest movers and the daily poll.' },
        { name: '🗺️ roadmap', value: 'See which ideas are being built and which ones shipped. When your suggestion ships, you get tagged in the update post.' },
        { name: '💡 Got an idea?', value: st.channels.idea ? `Press **Make a suggestion** in <#${st.channels.idea}>.` : 'Open a suggestion ticket.' }
      ], footer: { text: 'Midnight Market' }, timestamp: new Date().toISOString() }] });
    st.serverNoteV = 1; opts.save();
  }

  // the server icon matches the bot's picture. It needs "Manage Server" for the bot's role, so it keeps trying (each start and every hour) until that's on.
  // the server's animated icon and invite banner (Boost level 1). They need "Manage Server" for the bot's role,
  // so the bot keeps trying (each start and every 5 minutes) until each one is set.
  const ICON_V = 2, SPLASH_V = 1;
  async function serverIcon() {
    if (!guild || (st.iconV === ICON_V && st.splashV === SPLASH_V)) return;
    const fs = require('fs'), path = require('path'), file = (f) => fs.readFileSync(path.join(__dirname, '..', 'assets', f)).toString('base64');
    if (st.iconV !== ICON_V) try {
      await api('PATCH', `/guilds/${guild.id}`, { icon: 'data:image/gif;base64,' + file('bot-server-icon.gif') }, 'Animated Midnight Market icon');
      st.iconV = ICON_V; opts.save(); status.sources.icon = 'set'; log('server icon updated');
    } catch (e) {   // without boosts the server can't have an animated icon: use the still one
      if (/animated|ANIMATED|50035/.test(e.message)) try { await api('PATCH', `/guilds/${guild.id}`, { icon: 'data:image/png;base64,' + file('bot-avatar.png') }); st.iconV = ICON_V; opts.save(); } catch {}
      status.sources.icon = e.status === 403 ? 'off (turn on Manage Server for the bot role)' : 'error: ' + e.message; log('server icon', e.message);
    }
    if (st.splashV !== SPLASH_V) try {
      await api('PATCH', `/guilds/${guild.id}`, { splash: 'data:image/png;base64,' + file('bot-invite-banner.png') }, 'Midnight Market invite banner');
      st.splashV = SPLASH_V; opts.save(); log('invite banner updated');
    } catch (e) { log('invite banner', e.message); }
  }

  // profile picture, banner and bio (done once per design version)
  async function brand() {
    const V = 3;
    if (st.brandV === V) return;
    const fs = require('fs'), path = require('path');
    const img = (f) => 'data:image/png;base64,' + fs.readFileSync(path.join(__dirname, '..', 'assets', f)).toString('base64');
    try { await api('PATCH', '/users/@me', { avatar: img('bot-avatar.png'), banner: img('bot-banner.png') }); }
    catch (e) { log('banner', e.message); try { await api('PATCH', '/users/@me', { avatar: img('bot-avatar.png') }); } catch (e2) { log('avatar', e2.message); return; } }
    try {
      await api('PATCH', '/applications/@me', { description:
        '🌙 Live stock news for the Midnight Market crew.\nBenzinga, SEC filings, Yahoo Finance and Reddit, sent to your own private feed for the stocks you follow.\nUse /stocks to pick yours, /mynews to open your feed, or /link your Midnight Market widget.' });
    } catch (e) { log('bio', e.message); }
    st.brandV = V; opts.save();
    serverIcon();
  }

  // the host's own widget: owner auto-follows their holdings, no link code needed
  async function syncOwner() {
    if (!guild) return;
    try {
      const own = opts.getOwnTickers();
      if (own == null) return;   // running in the cloud before the owner's widget has sent its tickers
      const t = cleanList(own.join(' '));
      const cur = (st.subs[guild.owner] || {}).auto || [];
      if (t.join() !== [...cur].sort().join()) await follow(guild.owner, t.sort(), 'auto');
    } catch (e) { log('owner sync', e.message); }
  }

  // ---------- interactions ----------
  const reply = (i, data, type = 4) => api('POST', `/interactions/${i.id}/${i.token}/callback`, { type, data: { flags: 64, ...data } });
  const list = (t) => t.length ? t.map(x => '`' + x + '`').join(' ') : '_none yet_';
  const feedNote = (uid) => st.feeds && st.feeds[uid] ? `\nYour news shows up in <#${st.feeds[uid].ch}>, which only you can see.` : '';

  function stocksPicker(i, uid) {
    const mine = userTickers(uid);
    const own = uid === (guild && guild.owner) ? (opts.getOwnTickers() || []) : [];
    const pool = [...new Set([...mine, ...own, ...POPULAR])].filter(t => TICKER.test(t)).slice(0, 25).sort();
    if (!pool.length) return reply(i, { content: 'No stocks in the list yet. Add any with `/follow NVDA AAPL`.' });
    return reply(i, {
      content: 'Pick the stocks you want news for. Only you can see this list, and the news goes to your own private feed. Stocks from your linked widget stay on, and `/follow` adds any ticker:',
      components: [{ type: 1, components: [{ type: 3, custom_id: 'pick', min_values: 0, max_values: pool.length,
        options: pool.map(t => ({ label: '$' + t, value: t, default: mine.includes(t) })) }] }]
    });
  }
  async function onInteraction(i) {
    const uid = (i.member && i.member.user && i.member.user.id) || (i.user && i.user.id);
    try {
      if (i.type === 2) {
        const name = i.data.name;
        const opt = (n) => ((i.data.options || []).find(o => o.name === n) || {}).value;
        if (name === 'follow') {
          const t = cleanList(opt('tickers'));
          if (!t.length) return reply(i, { content: 'Give me at least one ticker, like `/follow NVDA`.' });
          const now = await follow(uid, t);
          return reply(i, { content: `✅ Following ${list(t)}. You now follow: ${list(now)}` + feedNote(uid) });
        }
        if (name === 'unfollow') {
          const t = cleanList(opt('tickers'));
          const now = await unfollow(uid, t);
          return reply(i, { content: `Stopped ${list(t)}. You now follow: ${list(now)}` });
        }
        if (name === 'mystocks') {
          const u = st.subs[uid] || {};
          return reply(i, { content: `**You follow:** ${list(userTickers(uid))}` + ((u.auto || []).length ? `\nFrom your widget: ${list(u.auto)}` : '') + feedNote(uid) + '\nOnly you can see this list.' });
        }
        if (name === 'stocks') return stocksPicker(i, uid);
        if (name === 'start') return expr.restart(i, uid);
        if (name === 'rank' || name === 'levels') return plus.onCommand(i, name, uid, (i.member && (i.member.nick || (i.member.user && (i.member.user.global_name || i.member.user.username)))) || 'You');
        if (name === 'mynews') {
          if (!userTickers(uid).length) return reply(i, { content: 'Pick some stocks first with `/stocks` or `/follow NVDA`, and your private feed appears under 📰 YOUR NEWS.' });
          const ch = await feeds.ensure(uid);
          return reply(i, { content: ch ? `📰 Your private feed: <#${ch}>. Only you can see it.` : 'I couldn\'t make your feed just now. Try again in a minute.' });
        }
        if (name === 'chart' || name === 'alert') {   // same as the buttons in #stock-tools
          const comps = name === 'chart' ? [['sym', opt('ticker')], ['range', opt('range') || '1M']] : [['sym', opt('ticker')], ['price', String(opt('price') ?? '')]];
          return extras.onInteraction({ ...i, type: 5, data: { custom_id: 'mm:f:' + name, components: comps.map(([custom_id, value]) => ({ components: [{ custom_id, value }] })) } }, uid);
        }
        if (name === 'news') {
          const t = cleanList(opt('ticker'))[0];
          const items = t ? await alpacaNews(t, 5) : [];
          return reply(i, { content: items.length ? `**Latest on $${t}**\n` + items.map(n => `• [${n.headline}](${n.url})`).join('\n') : `No recent news found for ${t || 'that ticker'}.` });
        }
        if (name === 'link') {
          const token = crypto.randomBytes(12).toString('hex');
          st.links[uid] = token; opts.save();
          const code = 'MM1-' + Buffer.from(JSON.stringify({ w: st.syncWebhook, u: uid, t: token })).toString('base64url');
          return reply(i, { content: '**Link your Midnight Market widget**\nIn the widget, open Settings → Discord, paste this code and press Link:\n```' + code + '```\nOnly your tickers are shared, never shares or dollar amounts. Keep this code private. `/unlink` turns it off.' });
        }
        if (name === 'unlink') {
          delete st.links[uid];
          await follow(uid, [], 'auto');
          return reply(i, { content: 'Unlinked. Your widget no longer signs you up automatically. Stocks you picked yourself are still followed.' });
        }
      }
      if (i.type === 3 && i.data.custom_id === 'fd:ping') return feeds.onInteraction(i, uid);
      if (i.type === 3 && /^ob:/.test(i.data.custom_id || '')) return expr.onInteraction(i, uid);
      if ((i.type === 3 || i.type === 5) && /^tk:/.test(i.data.custom_id || '')) return onTicket(i, uid);
      if ((i.type === 3 || i.type === 5) && /^mm:/.test(i.data.custom_id || '')) return extras.onInteraction(i, uid);
      if (i.type === 3 && /^fr:/.test(i.data.custom_id)) return onRequestButton(i, uid);
      if (i.type === 3 && i.data.custom_id === 'pick') {
        const chosen = cleanList((i.data.values || []).join(' '));
        const shown = ((i.message && i.message.components && i.message.components[0].components[0].options) || []).map(o => o.value);
        const u = st.subs[uid] || { manual: [], auto: [] };
        const manual = [...new Set([...(u.manual || []).filter(t => !shown.includes(t)), ...chosen])];
        const now = await setManual(uid, manual);
        return api('POST', `/interactions/${i.id}/${i.token}/callback`, { type: 7, data: { content: `✅ Saved. You follow: ${list(now)}` + feedNote(uid), components: [] } });
      }
    } catch (e) {
      log('interaction', e.message);
      try { await reply(i, { content: '⚠ Something went wrong: ' + e.message.slice(0, 180) }); } catch {}
    }
  }

  // widget link codes post here: {"mm":1,"u":..,"t":..,"tickers":[..]}
  async function onSyncMessage(m) {
    if (m.channel_id !== st.channels.sync || !m.webhook_id) return;
    try {
      const j = JSON.parse(m.content || '{}');
      if (j.mm === 1 && j.u && st.links[j.u] && st.links[j.u] === j.t && j.report) {
        await onWidgetReport(j.u, j.report).catch(e => log('report', e.message));
      } else if (j.mm === 1 && j.u && st.links[j.u] && st.links[j.u] === j.t) {
        const t = cleanList((j.tickers || []).join(' ')).slice(0, 200).sort();
        await follow(j.u, t, 'auto');
        extras.onWidgetSync(j.u, j.wk ?? null).catch(e => log('board', e.message));
        log('synced', t.length, 'tickers for', j.u);
      }
    } catch (e) { log('sync', e.message); }
    api('DELETE', `/channels/${m.channel_id}/messages/${m.id}`).catch(() => {});
  }

  async function onMemberAdd(m) {
    extras.welcome(m);
    expr.welcome(m).catch(e => log('join questions', e.message));
    if (st.channels.friends && m.user && !m.user.bot) api('PUT', `/guilds/${m.guild_id}/members/${m.user.id}/roles/${st.channels.friends}`).catch(e => log(e.message));
  }

  // ---------- download channels: one per device, each with one tidy install guide ----------
  const REPO = 'https://github.com/MidnightMarketApp/stock-widget';
  const LATEST = REPO + '/releases/latest';   // the Windows release is marked latest
  const MAC = REPO + '/releases';
  const LOADER = 'https://raw.githubusercontent.com/MidnightMarketApp/stock-widget/main/mobile/Midnight%20Market%20(loader).js';
  const GUIDES_V = 3;   // bump to rewrite the guides in Discord
  const GUIDES = [
    { name: 'windows', topic: 'Download and install Midnight Market on Windows.', embeds: [{
      title: '🪟  Midnight Market for Windows', url: LATEST, color: COLORS.blue,
      description: 'A live portfolio widget that sits on your desktop.',
      fields: [
        { name: '1. Download', value: `Open the **[latest release](${LATEST})** and download **Midnight-Market-Windows** (.zip).` },
        { name: '2. Unzip', value: 'Right-click the zip → **Extract All**, and put the folder somewhere permanent, like Documents.' },
        { name: '3. Open', value: 'Double-click **Midnight Market.exe**. If Windows shows "Windows protected your PC", click **More info** → **Run anyway** (first time only).' },
        { name: '4. Add your stocks', value: 'Settings opens to Holdings the first time. Type your tickers and shares, or import your Fidelity positions CSV.' },
        { name: 'Updates', value: 'Automatic. New versions install themselves within about 10 minutes.' }
      ], footer: { text: 'Questions? Ask in #help' } }] },
    { name: 'mac', topic: 'Download and install Midnight Market on Mac.', embeds: [{
      title: '🍎  Midnight Market for Mac', url: MAC, color: COLORS.purple,
      description: 'A live portfolio widget for your desktop, with a menu bar icon.',
      fields: [
        { name: '1. Pick your download', value: `Apple menu → **About This Mac**.\n• Chip says **Apple M1, M2, M3, M4…** → download **Mac-Apple-Silicon**\n• Says **Intel** → download **Mac-Intel**\nBoth are on the **[Mac release](${MAC})** (the one titled Midnight Market for Mac).` },
        { name: '2. Install', value: 'Double-click the zip, then drag **Midnight Market** into your **Applications** folder.' },
        { name: '3. Allow it to open', value: 'The app isn\'t from the App Store, so open **Terminal** (Cmd + Space, type Terminal), paste this and press Return:\n```xattr -cr "/Applications/Midnight Market.app"```' },
        { name: '4. Open', value: 'Open **Midnight Market** from Applications. The widget appears at the top right, with a chart icon in the menu bar.' },
        { name: 'Says "damaged" or won\'t open?', value: 'Paste this in Terminal, then open it again:\n```codesign --force --deep -s - "/Applications/Midnight Market.app"```' },
        { name: 'Updates', value: 'Automatic. New versions install themselves within about 10 minutes.' }
      ], footer: { text: 'Questions? Ask in #help' } }] },
    { name: 'iphone', topic: 'Set up Midnight Market on iPhone, with Home Screen and Lock Screen widgets.', embeds: [{
      title: '📱  Midnight Market for iPhone', url: LOADER, color: COLORS.green,
      description: 'Runs in the free **Scriptable** app, with Home Screen and Lock Screen widgets.',
      fields: [
        { name: '1. Get Scriptable', value: 'Install **Scriptable** (free) from the App Store.' },
        { name: '2. Copy the script', value: `Open **[this script](${LOADER})** on your iPhone, press and hold the text → **Select All** → **Copy**.` },
        { name: '3. Add it to Scriptable', value: 'Open Scriptable, tap **+**, paste, then tap the title at the top and name it **Midnight Market**. Tap **Done**.' },
        { name: '4. Run it', value: 'Tap **Midnight Market** in Scriptable and add your stocks (or import your Fidelity CSV).' },
        { name: '5. Home Screen widget', value: 'Press and hold your Home Screen → **Edit** → **Add Widget** → **Scriptable** → pick a size → **Add Widget**. Tap the new widget → **Script** → **Midnight Market**.' },
        { name: '6. Lock Screen widget (optional)', value: 'Press and hold your Lock Screen → **Customize** → **Lock Screen** → tap the widget area → **Scriptable** → pick one. Tap it → **Script** → **Midnight Market**.' },
        { name: 'Updates', value: 'Automatic. The script downloads the newest version every time it runs.' }
      ], footer: { text: 'Questions? Ask in #help' } }] }
  ];
  async function setupDownloads(chans, everyone) {
    st.guides = st.guides || {};
    let cat = chans.find(c => c.type === 4 && c.id === st.channels.dlCat) || chans.find(c => c.name === '📥 DOWNLOADS' && c.type === 4);
    if (!cat) cat = await api('POST', `/guilds/${guild.id}/channels`, { name: '📥 DOWNLOADS', type: 4, position: 1 });
    st.channels.dlCat = cat.id;
    for (const g of GUIDES) {
      let ch = chans.find(c => c.type === 0 && c.id === (st.guides[g.name] || {}).ch) || chans.find(c => baseName(c.name) === g.name && c.type === 0 && c.parent_id === cat.id);
      if (!ch) ch = await api('POST', `/guilds/${guild.id}/channels`, { name: g.name, type: 0, parent_id: cat.id, topic: g.topic,
        permission_overwrites: [
          { id: everyone, type: 0, deny: String(2048n | 274877906944n | 64n) },                       // read only, no reactions
          { id: botUser.id, type: 1, allow: String(1024n | 2048n | 16384n | 65536n | 8192n) }
        ] });
      const saved = st.guides[g.name];
      if (saved && saved.ch === ch.id && saved.v === GUIDES_V) continue;
      if (saved && saved.ch === ch.id && saved.msg) {
        try { await api('PATCH', `/channels/${ch.id}/messages/${saved.msg}`, { content: '', embeds: g.embeds }); st.guides[g.name].v = GUIDES_V; opts.save(); continue; } catch {}
      }
      const m = await api('POST', `/channels/${ch.id}/messages`, { embeds: g.embeds });
      await api('PUT', `/channels/${ch.id}/pins/${m.id}`).catch(() => {});
      st.guides[g.name] = { ch: ch.id, msg: m.id, v: GUIDES_V }; opts.save();
    }
  }

  // ---------- #feature-requests: owner approves on their phone, Claude builds, owner OKs before it ships ----------
  // Requests are saved to feature-requests.json next to the app. Claude's build runs write feature-builds.json
  // (status building / preview / shipped / failed, plus screenshots in feature-previews/<id>/), which the bot relays.
  const fs = require('fs'), path = require('path');
  const dataDir = opts.dataDir || null;
  st.requests = st.requests || {};
  const REQ_COLOR = { pending: COLORS.gold, approved: COLORS.blue, declined: COLORS.grey, building: COLORS.blue, preview: COLORS.purple,
    publish: COLORS.purple, skip: COLORS.grey, shipped: COLORS.green, failed: COLORS.red };
  const REQ_LINE = { pending: '⏳ Waiting for Nick to approve', approved: '✅ Approved. Being built', declined: '🚫 Not planned right now',
    building: '🔧 Being built', preview: '🔍 Built. Nick is reviewing it', publish: '🚀 Approved to ship. Going out soon',
    skip: '🗂 Built, but held back for now', shipped: '🎉 Live now', failed: '⚠️ Hit a snag. Nick will take a look' };
  function saveRequests() {
    scheduleRoadmap();
    if (!dataDir) return;
    const out = Object.values(st.requests).map(r => ({ id: r.id, from: r.name, discordId: r.user, ticket: r.num || null, title: reqTitle(r), text: r.text, status: r.status, version: r.version || null, at: new Date(r.at).toISOString(),
      decidedAt: r.decidedAt ? new Date(r.decidedAt).toISOString() : null }));
    try { fs.writeFileSync(path.join(dataDir, 'feature-requests.json'), JSON.stringify({ updated: new Date().toISOString(), requests: out }, null, 2)); } catch (e) { log('requests file', e.message); }
  }
  const reqCard = (r) => ({ author: { name: '💡 Feature request from ' + r.name }, description: tidy(r.text, 1500), color: REQ_COLOR[r.status] || COLORS.grey,
    footer: { text: (REQ_LINE[r.status] || r.status) + (r.version ? `  ·  v${r.version}` : '') }, timestamp: new Date(r.at).toISOString() });
  async function dmOwner(body) {
    if (!st.ownerDm) st.ownerDm = (await api('POST', '/users/@me/channels', { recipient_id: guild.owner })).id;
    return api('POST', `/channels/${st.ownerDm}/messages`, body);
  }
  const btn = (label, style, id) => ({ type: 2, label, style, custom_id: id });
  async function onRequestMessage(m) {
    if (!m.author || m.author.bot || m.webhook_id) return;
    const text = String(m.content || '').trim();
    if (text.length < 4) return;
    const r = st.requests[m.id] = { id: m.id, user: m.author.id, name: (m.member && m.member.nick) || m.author.global_name || m.author.username,
      text: text.slice(0, 1500), status: 'pending', at: Date.now() };
    opts.save(); saveRequests();
    try {
      const rep = await api('POST', `/channels/${m.channel_id}/messages`, { embeds: [reqCard(r)], message_reference: { message_id: m.id }, allowed_mentions: { parse: [] } });
      r.replyId = rep.id;
      if (m.author.id === guild.owner) {   // the owner's own idea counts as approved
        r.status = 'approved'; r.decidedAt = Date.now();
        await api('PATCH', `/channels/${m.channel_id}/messages/${r.replyId}`, { embeds: [reqCard(r)] });
      } else {
        const dm = await dmOwner({ content: `💡 **New feature request** from ${r.name} in <#${m.channel_id}>`, embeds: [reqCard(r)],
          components: [{ type: 1, components: [btn('Approve and build it', 3, 'fr:ok:' + r.id), btn('Decline', 4, 'fr:no:' + r.id)] }] });
        r.dmId = dm.id;
      }
      opts.save(); saveRequests();
    } catch (e) { log('request', e.message); }
  }
  async function refreshRequestCard(r) {
    if (st.channels.req && r.replyId) await api('PATCH', `/channels/${st.channels.req}/messages/${r.replyId}`, { embeds: [reqCard(r)] }).catch(e => log('card', e.message));
  }
  async function onRequestButton(i, uid) {
    const [, action, id] = i.data.custom_id.split(':');
    const r = st.requests[id];
    if (uid !== guild.owner) return reply(i, { content: 'Only Nick can approve requests.' });
    if (!r) return reply(i, { content: 'I can\'t find that request any more.' });
    const next = { ok: 'approved', no: 'declined', pub: 'publish', skip: 'skip' }[action];
    if (!next) return;
    r.status = next; r.decidedAt = Date.now(); opts.save(); saveRequests();
    const note = { approved: '✅ Approved. To build it, open the Claude app and say "build my approved feature requests". You get screenshots before anything goes out to everyone.',
      declined: '🚫 Declined.', publish: '🚀 Approved to ship. Claude will publish it to everyone on its next check (within the hour), or right away if you reply "publish" in Claude.',
      skip: '🗂 Held back. Nothing was published.' }[next];
    await api('POST', `/interactions/${i.id}/${i.token}/callback`, { type: 7, data: { content: note, embeds: [reqCard(r)], components: [] } });
    await refreshRequestCard(r);
  }
  // relay Claude's build progress (feature-builds.json) to Discord
  let buildsMtime = 0;
  async function pollBuilds() {
    if (stopped || !dataDir) return;
    try {
      const f = path.join(dataDir, 'feature-builds.json');
      const mt = fs.existsSync(f) ? fs.statSync(f).mtimeMs : 0;
      if (mt && mt !== buildsMtime) {
        buildsMtime = mt;
        const builds = JSON.parse(fs.readFileSync(f, 'utf8')).builds || {};
        for (const [id, b] of Object.entries(builds)) {
          const r = st.requests[id]; if (!r || !b || !b.status) continue;
          const key = b.status + '|' + (b.version || '') + '|' + (b.updated || '');
          if (r.buildKey === key) continue;
          r.buildKey = key;
          // the owner's own decisions (publish / skip) win over a stale "preview"
          if (!(b.status === 'preview' && (r.status === 'publish' || r.status === 'skip'))) r.status = b.status;
          if (b.version) r.version = b.version;
          opts.save(); saveRequests();
          await refreshRequestCard(r);
          if (b.status === 'preview') {
            const shots = (b.screenshots || []).map(p => path.join(dataDir, p)).filter(p => fs.existsSync(p)).slice(0, 8);
            const form = new FormData();
            form.append('payload_json', JSON.stringify({ content: `🔍 **Ready for your OK:** ${tidy(b.summary || r.text, 300)}\n${tidy(b.details || '', 1200)}`.trim(),
              embeds: [reqCard(r)], components: [{ type: 1, components: [btn('Publish to everyone', 3, 'fr:pub:' + r.id), btn('Don\'t publish', 2, 'fr:skip:' + r.id)] }] }));
            shots.forEach((p, k) => form.append(`files[${k}]`, new Blob([fs.readFileSync(p)], { type: 'image/png' }), path.basename(p)));
            if (!st.ownerDm) st.ownerDm = (await api('POST', '/users/@me/channels', { recipient_id: guild.owner })).id;
            const res = await fetch(`${API}/channels/${st.ownerDm}/messages`, { method: 'POST', headers: { Authorization: 'Bot ' + opts.token }, body: form });
            if (!res.ok) log('preview dm', res.status, (await res.text()).slice(0, 200));
          }
          if (b.status === 'shipped' && plus && !r.xpGiven) { r.xpGiven = true; plus.badge(r.user, plus.IDEA_BADGE).catch(() => {}); plus.award(r.user, 150, 'a suggestion shipped').catch(() => {}); }
          if (b.status === 'preview') { /* sent above */ } else if (b.status === 'shipped' && r.ticket && st.tickets[r.ticket]) {
            await api('POST', `/channels/${r.ticket}/messages`, { content: `🎉 <@${r.user}> your idea is live in **v${b.version || ''}**. Your widget updates itself within about 10 minutes.`, allowed_mentions: { users: [r.user] } }).catch(e => log('shipped', e.message));
          } else if (b.status === 'shipped' && st.channels.req) {
            await api('POST', `/channels/${st.channels.req}/messages`, { content: `🎉 <@${r.user}> your request is live in **v${b.version || ''}**. Your widget updates itself within about 10 minutes.`,
              message_reference: { message_id: r.id, fail_if_not_exists: false }, allowed_mentions: { users: [r.user] } }).catch(e => log('shipped', e.message));
          } else if (b.status === 'failed') {
            await dmOwner({ content: `⚠️ Couldn't build **${tidy(r.text, 120)}**: ${tidy(b.note || 'no details', 800)}` }).catch(() => {});
          }
        }
      }
    } catch (e) { log('builds', e.message); }
    if (!stopped) setTimeout(pollBuilds, 30000);
  }

  // ---------- tickets: private help and suggestion channels (the member, Nick and Moderators only) ----------
  // #get-help and #suggestions each have a pinned button. It opens a short form, then the bot makes a private channel in 🎫 TICKETS.
  // Suggestions can be approved there (approved ones go into the same build list as feature requests); either kind can be closed,
  // which locks the channel and deletes it a day later.
  st.tickets = st.tickets || {};      // channelId -> { kind, user, name, num, title, status, open, closedAt, req }
  st.ticketSeq = st.ticketSeq || 0;
  const TK = {
    help: { label: 'Get help', emoji: '🎫', color: COLORS.blue, prefix: 'help',
      panel: { title: '🎫 Need help with Midnight Market?', description: 'Press **Open a ticket** and tell us what\'s going on. You get a private channel that only you, Nick and the moderators can see, so you can talk it through there.' },
      form: [['subject', 'What do you need help with?', 1, 'e.g. The widget won\'t open on my Mac', 100], ['details', 'Tell us more', 2, 'What happened, what you expected, and Windows, Mac or iPhone', 1500]] },
    idea: { label: 'Suggestion', emoji: '💡', color: COLORS.gold, prefix: 'idea',
      panel: { title: '💡 Got an idea for Midnight Market?', description: 'Press **Make a suggestion** and describe it. It opens a private channel with Nick and the moderators, where they can ask questions and approve it. Approved ideas get built into the widget.' },
      form: [['subject', 'Your idea in a few words', 1, 'e.g. Dark purple theme', 100], ['details', 'Describe it', 2, 'What should it do, and where in the widget?', 1500]] }
  };
  let modRole = null;
  const isStaff = (i, uid) => uid === guild.owner || !!(modRole && i.member && (i.member.roles || []).includes(modRole.id));
  const P = { view: 1024n, send: 2048n, embed: 16384n, attach: 32768n, history: 65536n, threads: 274877906944n };
  const memberPerms = String(P.view | P.send | P.embed | P.attach | P.history);
  async function setupTickets(chans, everyone) {
    modRole = await ensureRole('Moderator', { color: 0x30d158, hoist: true, mentionable: false });
    const find = (n, type = 0) => chans.find(c => baseName(c.name) === n && c.type === type);
    let cat = chans.find(c => c.type === 4 && c.id === st.channels.tickets) || find('🎫 TICKETS', 4) || find('🎫 tickets', 4);
    if (!cat) cat = await api('POST', `/guilds/${guild.id}/channels`, { name: '🎫 TICKETS', type: 4, permission_overwrites: [
      { id: everyone, type: 0, deny: String(P.view) },
      { id: modRole.id, type: 0, allow: memberPerms },
      { id: botUser.id, type: 1, allow: String(P.view | P.send | P.embed | P.attach | P.history | 16n) } ] });
    st.channels.tickets = cat.id;
    const panelPerms = [{ id: everyone, type: 0, deny: String(P.send | P.threads), allow: String(P.view | P.history) },
      { id: botUser.id, type: 1, allow: String(P.view | P.send | P.embed | P.history), deny: '0' }];
    const byId = (id) => id && chans.find(c => c.id === id && c.type === 0);
    const near = byId(st.channels.idea) || find('suggestions') || find('feature-requests');
    const help = byId(st.channels.help) || find('get-help') || await api('POST', `/guilds/${guild.id}/channels`, { name: 'get-help', type: 0, parent_id: near ? near.parent_id : undefined,
      topic: 'Stuck? Press the button to open a private help ticket.', permission_overwrites: panelPerms });
    // suggestions: an existing #suggestions channel, or the old #feature-requests channel
    const idea = byId(st.channels.idea) || find('suggestions') || find('feature-requests') || await api('POST', `/guilds/${guild.id}/channels`, { name: 'suggestions', type: 0,
      topic: 'Press the button to suggest a feature. It opens a private ticket with Nick.', permission_overwrites: panelPerms });
    for (const ch of [help, idea]) for (const o of panelPerms)   // members can't type here any more, they use the button
      await api('PUT', `/channels/${ch.id}/permissions/${o.id}`, { type: o.type, allow: o.allow || '0', deny: o.deny }).catch(e => log('ticket perms', e.message));
    if (['feature-requests', 'suggestions'].includes(baseName(idea.name)))
      await api('PATCH', `/channels/${idea.id}`, { topic: 'Press the button to suggest a feature. It opens a private ticket with Nick.' }).catch(() => {});
    st.channels.help = help.id; st.channels.idea = idea.id;
    st.tkPanels = st.tkPanels || {};
    for (const [kind, ch] of [['help', help], ['idea', idea]]) {
      const t = TK[kind], body = { embeds: [{ ...t.panel, color: t.color }],
        components: [{ type: 1, components: [{ type: 2, style: kind === 'help' ? 1 : 3, label: kind === 'help' ? 'Open a ticket' : 'Make a suggestion', emoji: { name: t.emoji }, custom_id: 'tk:new:' + kind }] }] };
      const saved = st.tkPanels[kind];
      if (saved && saved.ch === ch.id) { try { await api('PATCH', `/channels/${ch.id}/messages/${saved.msg}`, body); continue; } catch {} }
      const m = await api('POST', `/channels/${ch.id}/messages`, body);
      await api('PUT', `/channels/${ch.id}/pins/${m.id}`).catch(() => {});
      st.tkPanels[kind] = { ch: ch.id, msg: m.id };
    }
    opts.save();
    status.sources.tickets = 'ready';
  }
  const tkCard = (t) => {
    const k = TK[t.kind];
    const line = t.kind === 'idea'
      ? { open: '⏳ Waiting for Nick or a moderator', approved: '✅ Approved. It\'s on the build list', declined: '🚫 Not planned right now' }[t.status] || t.status
      : { open: '🟢 Open', solved: '✅ Solved' }[t.status] || t.status;
    return { author: { name: `${k.emoji} ${k.label} #${String(t.num).padStart(4, '0')} from ${t.name}` }, title: tidy(t.title, 200),
      description: tidy(t.details, 1500) || undefined, color: t.status === 'declined' ? COLORS.grey : t.status === 'approved' || t.status === 'solved' ? COLORS.green : k.color,
      footer: { text: line + (t.open ? '' : '  ·  Closed') }, timestamp: new Date(t.at).toISOString() };
  };
  const tkButtons = (t) => !t.open ? [] : [{ type: 1, components: [
    ...(t.kind === 'idea' && t.status === 'open' ? [btn('Approve', 3, 'tk:ok'), btn('Decline', 4, 'tk:no')] : []),
    ...(t.kind === 'help' && t.status === 'open' ? [btn('Mark solved', 3, 'tk:solved')] : []),
    btn('Close ticket', 2, 'tk:close')] }];
  // make a private ticket channel (from the button form, or from "Report a problem" in a widget)
  async function openTicket(kind, uid, name, title, details, extra) {
    const k = TK[kind];
    const num = ++st.ticketSeq;
    const slug = String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 20) || 'member';
    const ch = await api('POST', `/guilds/${guild.id}/channels`, { name: `${k.prefix}-${String(num).padStart(4, '0')}-${slug}`, type: 0, parent_id: st.channels.tickets,
      topic: `${k.label} ticket from ${name}. Only they, Nick and moderators can see this.`,
      permission_overwrites: [
        { id: guild.id, type: 0, deny: String(P.view) },
        { id: uid, type: 1, allow: memberPerms },
        ...(modRole ? [{ id: modRole.id, type: 0, allow: memberPerms }] : []),
        { id: botUser.id, type: 1, allow: String(P.view | P.send | P.embed | P.attach | P.history | 16n) } ] });
    const t = st.tickets[ch.id] = { kind, user: uid, name, num, title, details, status: 'open', open: true, at: Date.now() };
    opts.save();
    const pings = [`<@${uid}>`, `<@${guild.owner}>`];
    const m = await api('POST', `/channels/${ch.id}/messages`, { content: pings.join(' ') + (kind === 'help' ? ' Thanks! Someone will reply here soon. Add screenshots if you have them.' : ' Thanks for the idea! Nick or a moderator will look at it here.'),
      embeds: [tkCard(t), ...(extra ? [extra] : [])], components: tkButtons(t), allowed_mentions: { users: [uid, guild.owner] } });
    t.card = m.id; opts.save();
    await api('PUT', `/channels/${ch.id}/pins/${m.id}`).catch(() => {});
    return ch.id;
  }
  // "Report a problem" in a linked widget: a help ticket with the widget's details already filled in
  async function onWidgetReport(uid, rep) {
    const mine = Object.entries(st.tickets).find(([, t]) => t.open && t.user === uid && t.kind === 'help');
    const info = { title: '🧾 Sent from the widget', color: COLORS.grey, fields: [
      { name: 'Version', value: tidy(rep.version || '?', 60), inline: true }, { name: 'Device', value: tidy(rep.device || '?', 80), inline: true },
      ...(rep.errors && rep.errors.length ? [{ name: 'Recent errors', value: '```\n' + rep.errors.slice(-8).map(e => tidy(e, 180)).join('\n').slice(0, 980) + '\n```' }] : [{ name: 'Recent errors', value: 'None logged' }])] };
    const what = tidy(rep.text || 'No description given', 1400);
    if (mine) {   // already has a help ticket open: add to it
      await api('POST', `/channels/${mine[0]}/messages`, { content: `🧾 <@${uid}> sent another report from their widget:\n> ${what}`, embeds: [info], allowed_mentions: { users: [] } });
      return;
    }
    let name = 'member';
    try { const mm = await api('GET', `/guilds/${guild.id}/members/${uid}`); name = mm.nick || (mm.user && (mm.user.global_name || mm.user.username)) || name; } catch {}
    await openTicket('help', uid, name, 'Problem report from the widget', what, info);
  }
  async function onTicket(i, uid) {
    const [, action, kind] = i.data.custom_id.split(':');
    const name = (i.member && i.member.nick) || (i.member && i.member.user && (i.member.user.global_name || i.member.user.username)) || 'someone';
    if (action === 'new') {
      const k = TK[kind]; if (!k) return;
      const mine = Object.entries(st.tickets).find(([, t]) => t.open && t.user === uid && t.kind === kind);
      if (mine) return reply(i, { content: `You already have one open: <#${mine[0]}>. Carry on there.` });
      return api('POST', `/interactions/${i.id}/${i.token}/callback`, { type: 9, data: { custom_id: 'tk:form:' + kind, title: kind === 'help' ? 'Open a help ticket' : 'Make a suggestion',
        components: k.form.map(([id, label, style, ph, max]) => ({ type: 1, components: [{ type: 4, custom_id: id, label, style, placeholder: ph, max_length: max, required: true }] })) } });
    }
    if (action === 'form') {
      const k = TK[kind]; if (!k) return;
      const val = (id) => { for (const row of i.data.components || []) for (const c of row.components || []) if (c.custom_id === id) return String(c.value || '').trim(); return ''; };
      await api('POST', `/interactions/${i.id}/${i.token}/callback`, { type: 5, data: { flags: 64 } });   // "thinking…" while the channel is made
      try {
        const ch = await openTicket(kind, uid, name, val('subject'), val('details'));
        return api('PATCH', `/webhooks/${appId}/${i.token}/messages/@original`, { content: `✅ Your ticket is open: <#${ch}>` });
      } catch (e) {
        log('ticket', e.message);
        return api('PATCH', `/webhooks/${appId}/${i.token}/messages/@original`, { content: '⚠ Couldn\'t open the ticket: ' + e.message.slice(0, 150) }).catch(() => {});
      }
    }
    // buttons inside a ticket
    const t = st.tickets[i.channel_id];
    if (!t) return reply(i, { content: 'This ticket isn\'t in my list any more.' });
    const staff = isStaff(i, uid);
    if (action === 'close' ? !(staff || uid === t.user) : !staff) return reply(i, { content: 'Only Nick or a moderator can do that.' });
    if (action === 'ok' || action === 'no') {
      t.status = action === 'ok' ? 'approved' : 'declined';
      if (action === 'ok') {   // goes on the same build list as feature requests ("build my approved feature requests" in Claude)
        const r = st.requests['tk' + i.channel_id] = { id: 'tk' + i.channel_id, user: t.user, name: t.name, text: (t.title + '. ' + t.details).slice(0, 1500),
          title: t.title, num: t.num, status: 'approved', at: t.at, decidedAt: Date.now(), ticket: i.channel_id };
        t.req = r.id; saveRequests();
      }
    }
    if (action === 'solved') { t.status = 'solved'; t.solvedAt = Date.now(); }
    if (action === 'close') { t.open = false; t.closedAt = Date.now(); }
    opts.save();
    await api('POST', `/interactions/${i.id}/${i.token}/callback`, { type: 7, data: { embeds: [tkCard(t)], components: tkButtons(t) } });
    const who = uid === guild.owner ? 'Nick' : name;
    const note = { ok: `✅ **${who} approved this idea.** It's on the build list, and you'll hear here when it ships.`, no: `🚫 **${who} passed on this one for now.** Thanks for suggesting it!`,
      solved: `✅ **Marked solved by ${who}.** Press Close ticket when you're done.`, close: `🔒 **Ticket closed by ${who}.** This channel is deleted in a day.` }[action];
    if (note) await api('POST', `/channels/${i.channel_id}/messages`, { content: note, allowed_mentions: { parse: [] } }).catch(() => {});
    if (action === 'close') await api('PUT', `/channels/${i.channel_id}/permissions/${t.user}`, { type: 1, allow: String(P.view | P.history), deny: String(P.send) }).catch(e => log('close', e.message));
  }
  // ---------- ticket follow-ups ----------
  // every message in an open ticket is noted (who and when), so the bot knows whose turn it is
  function onTicketMessage(m) {
    const t = st.tickets[m.channel_id];
    if (!t || !t.open || !m.author || m.author.bot) return;
    const staff = m.author.id === guild.owner || !!(modRole && m.member && (m.member.roles || []).includes(modRole.id));
    t.last = { by: staff && m.author.id !== t.user ? 'staff' : 'member', at: Date.now() };
    delete t.waitPinged; delete t.nudged;
    opts.save();
  }
  async function closeTicket(id, t, why) {
    t.open = false; t.closedAt = Date.now(); opts.save();
    await api('POST', `/channels/${id}/messages`, { content: why, allowed_mentions: { parse: [] } }).catch(() => {});
    if (t.card) await api('PATCH', `/channels/${id}/messages/${t.card}`, { embeds: [tkCard(t)], components: [] }).catch(() => {});
    await api('PUT', `/channels/${id}/permissions/${t.user}`, { type: 1, allow: String(P.view | P.history), deny: String(P.send) }).catch(e => log('close', e.message));
  }
  async function ticketFollowups() {
    const H = 3600e3;
    for (const [id, t] of Object.entries(st.tickets)) {
      if (!t.open) continue;
      const last = t.last || { by: 'member', at: t.at };
      // solved help tickets close themselves after 2 days
      if (t.status === 'solved' && Date.now() - (t.solvedAt || last.at) > 48 * H) { await closeTicket(id, t, '🔒 **Closed automatically** two days after it was marked solved. Open a new ticket any time.'); continue; }
      // waiting on Nick or a moderator for a day: DM Nick once
      if (last.by === 'member' && t.status === 'open' && Date.now() - last.at > 24 * H && !t.waitPinged) {
        t.waitPinged = Date.now(); opts.save();
        await dmOwner({ content: `⏰ **${TK[t.kind].label} #${String(t.num).padStart(4, '0')}** from ${t.name} has been waiting over a day for a reply: <#${id}>\n> ${tidy(t.title, 150)}` }).catch(e => log('wait dm', e.message));
      }
      // waiting on the member for two days: nudge them once
      if (last.by === 'staff' && Date.now() - last.at > 48 * H && !t.nudged) {
        t.nudged = Date.now(); opts.save();
        await api('POST', `/channels/${id}/messages`, { content: `👋 <@${t.user}> just checking in. Anything else on this? If it's sorted, press **Close ticket** on the pinned message.`, allowed_mentions: { users: [t.user] } }).catch(e => log('nudge', e.message));
      }
    }
  }
  // closed tickets: delete the channel a day after closing
  async function cleanTickets() {
    for (const [id, t] of Object.entries(st.tickets)) {
      if (t.open || Date.now() - t.closedAt < 24 * 3600e3) continue;
      try { await api('DELETE', `/channels/${id}`, undefined, 'Closed ticket'); } catch (e) { if (!/404|Unknown Channel/.test(e.message)) { log('ticket delete', e.message); continue; } }
      delete st.tickets[id]; opts.save();
    }
  }

  // ---------- update credits: tag whoever suggested what's in a new update ----------
  // When an update post appears in #announcements, the bot looks for suggestions that are in it:
  //   1. release-tools/credits.txt on GitHub, lines like "1.13.0: 12, 15" (ticket numbers or Discord user ids), or
  //   2. "#0012" / "ticket 12" in the update notes, or
  //   3. an approved suggestion whose main words clearly appear in the update notes.
  // Then it reposts the announcement through the same webhook with "💡 Suggested by @them" on top (so they get pinged),
  // marks the suggestion shipped, and tells them in their ticket.
  const reqTitle = (r) => {
    let t = String(r.title || String(r.text || '').split(/(?<=[.!?])\s/)[0]).trim().replace(/[.!?\s]+$/, '').slice(0, 120);
    const letters = t.replace(/[^A-Za-z]/g, '');
    if (letters.length > 3 && letters.replace(/[^A-Z]/g, '').length / letters.length > 0.5) t = t.toLowerCase().replace(/p\/e/g, 'P/E');   // TYPED IN CAPS
    return t.charAt(0).toUpperCase() + t.slice(1);
  };
  const OPEN_REQ = ['approved', 'building', 'preview', 'publish'];
  const STOP = new Set('the and for with that this from your you are can into onto add make show when what have has will would should could just also like want need able page tab tabs button option options feature widget app please its it\'s about more than then them there their our under over right left new get set use using see all any each only very much'.split(' '));
  const words = (x) => new Set(String(x || '').toLowerCase().replace(/p\/e/g, 'pe').replace(/['’]s\b/g, '').split(/[^a-z0-9]+/)
    .map(w => w.length > 4 && w.endsWith('s') ? w.slice(0, -1) : w).filter(w => w.length >= 2 && !STOP.has(w) && !/^\d+$/.test(w)));
  function matchScore(r, notes) {
    const a = words(reqTitle(r)), b = words(notes);
    if (!a.size) return 0;
    const hits = [...a].filter(w => b.has(w));
    return hits.length >= 2 && hits.length / a.size >= 0.5 ? hits.length / a.size : 0;
  }
  async function creditsFile(version) {
    try {
      const r = await fetch('https://raw.githubusercontent.com/MidnightMarketApp/stock-widget/main/release-tools/credits.txt', { cache: 'no-store' });
      if (!r.ok) return [];
      const out = [];
      for (const l of (await r.text()).split(/\r?\n/)) {
        const m = l.replace(/#.*$/, '').match(/^\s*v?([\d.]+)\s*:\s*(.+)$/);
        if (m && m[1] === version) out.push(...m[2].split(/[\s,]+/).filter(Boolean));
      }
      return out;
    } catch { return []; }
  }
  const embedText = (m) => (m.embeds || []).map(e => [e.title, e.description, ...(e.fields || []).map(f => f.name + ' ' + f.value)].join('\n')).join('\n');
  async function creditUpdate(m) {
    const title = updateVersion(m);
    st.credited = st.credited || [];
    if (!title || st.credited.includes(title)) return;
    st.credited.push(title); if (st.credited.length > 100) st.credited.splice(0, 20); opts.save();
    const version = (title.match(/Midnight Market v?([\d.]+)/) || [])[1] || '';
    const notes = embedText(m);
    const open = Object.values(st.requests).filter(r => OPEN_REQ.includes(r.status));
    const listed = await creditsFile(version);
    const refs = new Set([...notes.matchAll(/(?:#|ticket\s*#?)0*(\d{1,5})\b/gi)].map(x => +x[1]));
    const hit = new Set();
    for (const r of open) {
      if (listed.includes(String(r.user)) || (r.num && (listed.includes(String(r.num)) || listed.includes('#' + r.num) || refs.has(r.num)))) hit.add(r);
      else if (matchScore(r, notes)) hit.add(r);
    }
    if (!hit.size) return;
    const users = [...new Set([...hit].map(r => r.user))];
    const content = [...hit].map(r => `💡 **Suggested by <@${r.user}>:** ${tidy(reqTitle(r), 90)}`).join('\n') + '\nThank you for the idea' + (hit.size > 1 ? 's' : '') + '! 🙌';
    // repost through the same webhook so it looks identical, now with the tag on top (and they get pinged)
    let reposted = false;
    try {
      const hooks = await api('GET', `/channels/${m.channel_id}/webhooks`);
      const wh = hooks.find(h => h.id === m.webhook_id && h.token);
      if (wh) {
        const icon = (m.embeds[0] && m.embeds[0].author && m.embeds[0].author.icon_url) || undefined;
        await api('POST', `/webhooks/${wh.id}/${wh.token}?wait=true`, { username: m.author.username, avatar_url: icon, content,
          embeds: m.embeds.slice(0, 10).map(cleanEmbed), allowed_mentions: { users } });
        await api('DELETE', `/channels/${m.channel_id}/messages/${m.id}`, undefined, 'Reposted with suggestion credits');
        reposted = true;
      }
    } catch (e) { log('credit repost', e.message); }
    if (!reposted) await api('POST', `/channels/${m.channel_id}/messages`, { content, message_reference: { message_id: m.id, fail_if_not_exists: false }, allowed_mentions: { users } }).catch(e => log('credit', e.message));
    for (const r of hit) {
      r.status = 'shipped'; r.version = version; r.shippedAt = Date.now();
      await plus.badge(r.user, plus.IDEA_BADGE).catch(() => {}); await plus.award(r.user, 150, 'a suggestion shipped').catch(() => {});
      await refreshRequestCard(r);
      const msg = `🎉 <@${r.user}> your idea **${tidy(reqTitle(r), 90)}** is live in **v${version}**. Your widget updates itself within about 10 minutes.`;
      if (r.ticket && st.tickets[r.ticket]) await api('POST', `/channels/${r.ticket}/messages`, { content: msg, allowed_mentions: { users: [r.user] } }).catch(e => log('credit ticket', e.message));
      else await api('POST', '/users/@me/channels', { recipient_id: r.user }).then(dm => api('POST', `/channels/${dm.id}/messages`, { content: msg.replace(/^🎉 <@\d+> your/, '🎉 Your') })).catch(e => log('credit dm', e.message));
    }
    opts.save(); saveRequests();
  }

  // ---------- 🗺️ roadmap: a live board of suggestions being built and recently shipped ----------
  let roadmapTimer = null;
  function scheduleRoadmap() { clearTimeout(roadmapTimer); roadmapTimer = setTimeout(() => { renderRoadmap().catch(e => log('roadmap', e.message)); if (plus) plus.syncIssues(st.requests, reqTitle).catch(() => {}); }, 4000); }
  function roadmapBody() {
    const all = Object.values(st.requests);
    const who = (r) => r.user ? `<@${r.user}>` : (r.name || 'someone');
    const wip = all.filter(r => OPEN_REQ.includes(r.status)).sort((a, b) => (a.decidedAt || a.at) - (b.decidedAt || b.at));
    const done = all.filter(r => r.status === 'shipped').sort((a, b) => (b.shippedAt || b.decidedAt || b.at) - (a.shippedAt || a.decidedAt || a.at)).slice(0, 8);
    const stage = { approved: '📝 Planned', building: '🔨 Being built', preview: '🔍 In review', publish: '🚀 Shipping soon' };
    return { embeds: [{ title: '🗺️  Midnight Market roadmap', color: COLORS.purple,
      description: 'Ideas from people here that are on the way, and the ones that already shipped. ' + (st.channels.idea ? `Got one? Press **Make a suggestion** in <#${st.channels.idea}>.` : ''),
      fields: [
        { name: '🔨 On the way', value: wip.map(r => `${stage[r.status] || '📝'} · **${tidy(reqTitle(r), 70)}**\n-# idea from ${who(r)}`).join('\n').slice(0, 1024) || '_Nothing right now. Be the first to suggest something!_' },
        { name: '🎉 Recently shipped', value: done.map(r => `✅ **${tidy(reqTitle(r), 70)}**${/\./.test(String(r.version || '')) ? ` · v${String(r.version).replace(/^v/, '')}` : ''}\n-# idea from ${who(r)}`).join('\n').slice(0, 1024) || '_Nothing yet_' }
      ], footer: { text: 'Updates by itself' }, timestamp: new Date().toISOString() }], allowed_mentions: { parse: [] } };
  }
  async function renderRoadmap() {
    const ch = st.channels.roadmap; if (!ch || !guild) return;
    const body = roadmapBody();
    if (st.roadmapMsg) { try { await api('PATCH', `/channels/${ch}/messages/${st.roadmapMsg}`, body); return; } catch (e) { if (!/404|Unknown Message/.test(e.message)) throw e; } }
    const m = await api('POST', `/channels/${ch}/messages`, body);
    await api('PUT', `/channels/${ch}/pins/${m.id}`).catch(() => {});
    st.roadmapMsg = m.id; opts.save();
  }

  // ---------- #announcements: keep only the newest update post ----------
  const updateVersion = (m) => {
    const t = m && m.webhook_id && m.embeds && m.embeds[0] && m.embeds[0].title || '';
    return /^Midnight Market v?[\d.]+ is out/.test(t) ? t : null;
  };
  // #update-history: a copy of every update post, so people can catch up on ones they missed
  async function setupHistory(chans, everyone, ann) {
    let ch = chans.find(c => c.type === 0 && c.id === st.channels.hist) || chans.find(c => baseName(c.name) === 'update-history' && c.type === 0);
    if (!ch) ch = await api('POST', `/guilds/${guild.id}/channels`, { name: 'update-history', type: 0,
      parent_id: ann ? ann.parent_id : undefined, position: ann ? ann.position + 1 : undefined,
      topic: 'Every Midnight Market update, newest at the bottom. The latest one is also in announcements.',
      permission_overwrites: [
        { id: everyone, type: 0, deny: String(2048n | 274877906944n | 64n) },   // read only
        { id: botUser.id, type: 1, allow: String(1024n | 2048n | 16384n | 65536n) }
      ] });
    // members read only, the bot can post (also fixes a channel that was made by hand)
    await api('PUT', `/channels/${ch.id}/permissions/${everyone}`, { type: 0, deny: String(2048n | 274877906944n | 64n), allow: '0' }).catch(e => log('history perms', e.message));
    await api('PUT', `/channels/${ch.id}/permissions/${botUser.id}`, { type: 1, allow: String(1024n | 2048n | 16384n | 65536n), deny: '0' }).catch(e => log('history perms', e.message));
    st.channels.hist = ch.id; opts.save();
    status.sources.history = 'ready';
  }
  const cleanEmbed = (e) => {
    const o = {};
    for (const k of ['title', 'url', 'description', 'color', 'timestamp']) if (e[k] != null) o[k] = e[k];
    if (e.author) o.author = { name: e.author.name, icon_url: e.author.icon_url };
    if (e.thumbnail) o.thumbnail = { url: e.thumbnail.url };
    if (e.image) o.image = { url: e.image.url };
    if (e.footer) o.footer = { text: e.footer.text, icon_url: e.footer.icon_url };
    if (e.fields) o.fields = e.fields.map(f => ({ name: f.name, value: f.value, inline: !!f.inline }));
    return o;
  };
  async function archiveUpdates() {
    if (!st.channels.ann || !st.channels.hist) return;
    st.archived = st.archived || [];
    const msgs = await api('GET', `/channels/${st.channels.ann}/messages?limit=50`);
    const ups = msgs.filter(m => updateVersion(m) != null).sort((a, b) => (BigInt(a.id) > BigInt(b.id) ? 1 : -1));   // oldest first
    for (const m of ups) {
      const key = m.embeds[0].title;
      if (st.archived.includes(key)) continue;
      await api('POST', `/channels/${st.channels.hist}/messages`, { content: m.content || undefined, embeds: m.embeds.slice(0, 10).map(cleanEmbed), allowed_mentions: { parse: [] } });
      st.archived.push(key); if (st.archived.length > 300) st.archived.splice(0, 50);
      opts.save();
      await sleep(600);
    }
  }
  async function cleanAnnouncements() {
    if (!st.channels.ann) return;
    const msgs = await api('GET', `/channels/${st.channels.ann}/messages?limit=50`);
    const ups = msgs.filter(m => updateVersion(m) != null);
    if (ups.length < 2) return;
    // the newest post (highest message id) is always the latest release
    const sorted = ups.sort((a, b) => (BigInt(b.id) > BigInt(a.id) ? 1 : -1));
    for (const m of sorted.slice(1)) {
      await api('DELETE', `/channels/${st.channels.ann}/messages/${m.id}`, undefined, 'Older update announcement').catch(e => log('delete', e.message));
      await sleep(400);
    }
  }

  // ---------- posting ----------
  // market-wide posts (#market-pulse). Anything about someone's own stocks goes to their private feed instead.
  async function post(embed) {
    const id = st.channels.moves; if (!id) return;
    await api('POST', `/channels/${id}/messages`, { allowed_mentions: { parse: [] }, embeds: [embed] });
    status.lastPost = Date.now();
    setStatus({});
  }
  const posted = () => { status.lastPost = Date.now(); setStatus({}); };

  // ---------- tidy feed ----------
  // News is collected into a queue and posted as one compact digest (up to 6 stories) at most once an hour; Reddit gets its own digest
  // in #reddit-buzz. Overnight (9 PM to 7 AM Eastern) stories wait for a single morning digest. Each stock gets at most 2 stories a day,
  // stories must actually be about the company, and repeats from other sources are dropped.
  st.names = st.names || {};          // TICKER -> company name
  st.daily = st.daily || {};          // { day, counts: { TICKER: n } }
  st.queue = st.queue || [];
  const DIGEST_EVERY = 60 * 60 * 1000, PER_DIGEST = 6, PER_STOCK_DAY = 2;
  const GENERIC = new Set(['advanced', 'general', 'united', 'american', 'first', 'international', 'national', 'global', 'the', 'new']);
  const SUFFIX = /\b(incorporated|inc|corp|corporation|company|co|holdings?|group|ltd|plc|sa|nv|ag|class [a-z]|common stock|\.com)\b\.?/gi;
  async function nameOf(t) {
    if (st.names[t] !== undefined) return st.names[t];
    try { const q = opts.getQuote && await opts.getQuote(t); st.names[t] = (q && q.name && q.name !== t) ? q.name : ''; opts.save(); } catch { return ''; }
    return st.names[t];
  }
  async function about(t, text) {
    const x = ' ' + String(text || '') + ' ';
    if (new RegExp('(^|[^A-Za-z])\\$?' + t.replace('.', '\\.') + '(?![A-Za-z])').test(x) && (t.length >= 3 || x.includes('$' + t))) return true;
    const words = (await nameOf(t)).replace(SUFFIX, ' ').replace(/[^A-Za-z0-9& ]+/g, ' ').trim().split(/\s+/).filter(Boolean);
    if (!words.length) return false;
    const key = (GENERIC.has(words[0].toLowerCase()) && words[1]) ? words[0] + ' ' + words[1] : words[0];
    return key.length >= 3 && new RegExp('\\b' + key.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\b', 'i').test(x);
  }
  const etParts = () => {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short' }).formatToParts(new Date()).map(x => [x.type, x.value]));
    const day = `${p.year}-${p.month}-${p.day}`, H = require('./bot-plus.js');
    // "weekend" means the market is closed all day (weekends and NYSE holidays); "early" is a 1 PM close
    return { day, mins: (+p.hour) * 60 + (+p.minute), weekend: p.weekday === 'Sat' || p.weekday === 'Sun' || !!H.HOLIDAYS[day], holiday: H.HOLIDAYS[day] || null, early: !!H.EARLY_CLOSE[day] };
  };
  const quiet = () => { const m = etParts().mins; return m >= 21 * 60 || m < 7 * 60; };
  const SRC = { yahoo: ['📈', 'Yahoo Finance', 0x7b1fa2], benzinga: ['📰', 'Benzinga', COLORS.blue], sec: ['🏛', 'SEC filing', COLORS.gold],
    reddit: ['👽', 'Reddit', 0xff4500], x: ['𝕏', 'X', 0x1d9bf0] };
  const tidy = (x, n) => { x = String(x || '').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&#39;|&#x27;|’/g, "'").replace(/&quot;/g, '"').replace(/\s+/g, ' ').trim();
    return x.length > n ? x.slice(0, n - 1).replace(/\s+\S*$/, '') + '…' : x; };
  // add a story to the queue (relevance and duplicate checks happen here)
  async function queue(item) {
    // item: { tickers, title, url, summary, source, time, check: true to require the story be about the company }
    if (!item.title || seenTitle(item.title)) return;
    let tickers = item.tickers;
    if (item.check !== false) {
      const keep = [];
      for (const t of tickers) if (await about(t, item.title + ' ' + (item.summary || '').slice(0, 300))) keep.push(t);
      tickers = keep;
    }
    if (!tickers.length) return;
    for (const t of tickers) await nameOf(t);
    st.queue.push({ ...item, tickers, sent: [], at: Date.now() });
    if (st.queue.length > 40) st.queue.splice(0, st.queue.length - 40);
    opts.save();
  }
  function storyEmbed(it) {
    const [icon, name, color] = SRC[it.source] || ['📰', it.source || 'News', COLORS.purple];
    const who = it.tickers.map(t => '$' + t + (st.names[t] ? ' · ' + tidy(st.names[t].replace(SUFFIX, ''), 28).replace(/[ ,]+$/, '') : '')).join('   ');
    return { author: { name: who.slice(0, 250) }, title: tidy(it.title, 200), url: it.url || undefined,
      description: it.summary ? tidy(it.summary, 180) : undefined, color,
      footer: { text: `${icon} ${it.sourceName || name}${it.extra ? '  ·  ' + it.extra : ''}` }, timestamp: it.time || new Date(it.at).toISOString() };
  }
  st.lastDigests = st.lastDigests || {};   // uid -> time of their last roundup
  const hhmm = (t) => new Date(t).toLocaleTimeString('en-US', { timeZone: 'America/New_York', hour: 'numeric', minute: '2-digit' });
  // one tidy embed: a line per story (ticker, linked headline, source and time underneath)
  function digestEmbed(pick, morning, mine) {
    const lines = pick.map(it => {
      const [icon, name] = SRC[it.source] || ['📰', it.source || 'News'];
      const when = Date.parse(it.time) || it.at;
      return `${it.tickers.filter(t => !mine || mine.includes(t)).map(t => '**$' + t + '**').join(' ')}  [${tidy(it.title, 140).replace(/[[\]]/g, '')}](${it.url || 'https://finance.yahoo.com/quote/' + it.tickers[0]})\n-# ${icon} ${it.sourceName || name}${it.extra ? ' · ' + it.extra : ''} · ${hhmm(when)}`;
    });
    const title = morning ? '☀️ Overnight news for your stocks' : '🗞 News for your stocks';
    return { title, description: lines.join('\n\n').slice(0, 4000), color: COLORS.purple, footer: { text: 'Only you can see this · from the stocks you follow' } };
  }
  // each person gets their own roundup, in their private feed, with only the stories about stocks they follow
  async function flush(force) {
    if (!st.queue.length || !feeds) return;
    const now = etParts();
    if (!force && quiet()) return;                                    // hold overnight
    if (st.daily.day !== now.day) st.daily = { day: now.day, counts: {} };
    for (const uid of Object.keys(st.subs)) {
      const mine = userTickers(uid); if (!mine.length) continue;
      if (!force && Date.now() - (st.lastDigests[uid] || 0) < DIGEST_EVERY) continue;
      const theirs = st.queue.filter(it => !(it.sent || []).includes(uid) && it.tickers.some(t => mine.includes(t)));
      if (!theirs.length) continue;
      // newest first, one story per stock per roundup, at most PER_STOCK_DAY a day per stock
      const pick = [], used = new Set(), cnt = (t) => st.daily.counts[uid + '|' + t] || 0;
      for (const it of [...theirs].sort((a, b) => (Date.parse(b.time) || b.at) - (Date.parse(a.time) || a.at))) {
        if (pick.length >= PER_DIGEST) break;
        const ts = it.tickers.filter(t => mine.includes(t));
        if (ts.some(t => used.has(t)) || ts.every(t => cnt(t) >= PER_STOCK_DAY)) continue;
        pick.push(it); ts.forEach(t => used.add(t));
      }
      if (!pick.length) continue;
      const morning = pick.some(q => q.held);
      pick.forEach(it => { (it.sent = it.sent || []).push(uid); it.tickers.filter(t => mine.includes(t)).forEach(t => st.daily.counts[uid + '|' + t] = cnt(t) + 1); });
      st.lastDigests[uid] = Date.now(); opts.save();
      const sorted = pick.sort((a, b) => a.tickers.filter(t => mine.includes(t))[0].localeCompare(b.tickers.filter(t => mine.includes(t))[0]));
      await feeds.send(uid, { embeds: [digestEmbed(sorted, morning, mine)] }, { ping: true }).then(posted).catch(e => log('digest', e.message));
      await sleep(400);
    }
    st.queue = st.queue.filter(it => Date.now() - it.at < 12 * 3600e3);
    opts.save();
  }
  // keep the feeds short: the bot deletes its own posts older than a day (pinned messages stay)
  async function cleanFeeds() {
    if (stopped) return;
    let removed = 0;
    for (const ch of ['moves', 'start']) {
      const id = ch === 'start' ? extras.channels().start : st.channels[ch]; if (!id) continue;
      try {
        let before = '';
        for (let page = 0; page < 5; page++) {
          const msgs = await api('GET', `/channels/${id}/messages?limit=100${before}`);
          if (!msgs.length) break;
          for (const m of msgs) {
            if (m.pinned || !botUser || m.author.id !== botUser.id || Date.now() - Date.parse(m.timestamp) < 24 * 3600e3) continue;
            await api('DELETE', `/channels/${id}/messages/${m.id}`, undefined, 'Feed cleanup (older than a day)').catch(e => log('cleanup', e.message));
            removed++; await sleep(600);
          }
          before = '&before=' + msgs[msgs.length - 1].id;
          if (msgs.length < 100) break;
        }
      } catch (e) { log('cleanup', e.message); }
    }
    removed += await feeds.clean().catch(e => { log('feeds', e.message); return 0; });
    await ticketFollowups().catch(e => log('followups', e.message));
    await cleanTickets().catch(e => log('tickets', e.message));
    status.sources.cleanup = `ok (${removed} old posts removed last run)`; setStatus({});
  }
  let flushTimer = null;
  function flushLoop() {
    if (stopped) return;
    if (quiet()) st.queue.forEach(q => q.held = true);
    const m = etParts().mins;
    flush(m >= 7 * 60 && m < 7 * 60 + 5 && st.queue.some(q => q.held)).catch(e => log('digest', e.message));
    extras.tick().catch(e => log('extras tick', e.message));
    if (plus) plus.tick().catch(e => log('plus tick', e.message));
    expr.tick().catch(e => log('bell', e.message)); expr.retry().catch(e => log('expressions', e.message));
    flushTimer = setTimeout(flushLoop, 60 * 1000);
  }

  // ---------- source 1: Alpaca / Benzinga real-time news ----------
  let newsWs = null;
  function startNews() {
    const a = opts.getAlpaca();
    if (!a || stopped) { status.sources.news = a ? 'stopped' : 'needs Alpaca keys'; return; }
    newsWs = new WSLite('wss://stream.data.alpaca.markets/v1beta1/news');
    newsWs.on('open', () => newsWs.send(JSON.stringify({ action: 'auth', key: a.id, secret: a.secret })));
    newsWs.on('message', (txt) => {
      let arr; try { arr = JSON.parse(txt); } catch { return; }
      for (const msg of arr) {
        if (msg.T === 'success' && msg.msg === 'authenticated') { newsWs.send(JSON.stringify({ action: 'subscribe', news: ['*'] })); status.sources.news = 'live'; setStatus({}); }
        if (msg.T === 'error') { status.sources.news = 'error: ' + msg.msg; setStatus({}); }
        if (msg.T === 'n') onNews(msg);
      }
    });
    newsWs.on('close', () => { status.sources.news = 'reconnecting'; if (!stopped) setTimeout(startNews, 5000); });
    newsWs.on('error', (e) => log('news ws', e.message));
  }
  const recentTitles = [];
  const normTitle = (t) => String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().slice(0, 70);
  const seenTitle = (t) => { const k = normTitle(t); if (!k) return false; if (recentTitles.includes(k)) return true; recentTitles.push(k); if (recentTitles.length > 400) recentTitles.splice(0, 100); return false; };
  function onNews(n) {
    if (st.newsSeen.includes(n.id)) return;
    st.newsSeen.push(n.id); if (st.newsSeen.length > 500) st.newsSeen.splice(0, 100);
    const f = followed();
    const hit = (n.symbols || []).filter(s => f.has(s));
    if (!hit.length) return;
    // earnings results ("EPS $1.85 Beats $1.78 Estimate") go straight to the people who own the stock
    if (/\bEPS\b/.test(n.headline || '') && /Estimate/i.test(n.headline || '')) {
      (async () => { const keep = []; for (const t of hit) if (await about(t, n.headline)) keep.push(t); const done = keep.length && await plus.earningsFromNews(keep, n); if (!done) queue({ tickers: hit, title: n.headline, url: n.url, summary: n.summary, source: 'benzinga', time: n.created_at }).catch(() => {}); })().catch(e => log('earnings', e.message));
      return;
    }
    // analyst rating changes go straight to the people who own the stock, not the hourly roundup
    const rating = /\b(upgrade[sd]?|downgrade[sd]?|initiate[sd]?|reiterate[sd]?|price target|PT (raised|lowered|cut)|raises? .{0,20}target|lowers? .{0,20}target|cuts? .{0,20}target|to (buy|sell|hold|outperform|underperform|overweight|underweight|neutral))\b/i;
    if (rating.test(n.headline || '') && !seenTitle(n.headline)) {
      (async () => { const keep = []; for (const t of hit) if (await about(t, n.headline)) keep.push(t); if (keep.length) await analystAlert(keep, n); })().catch(e => log('analyst', e.message));
      return;
    }
    queue({ tickers: hit, title: n.headline, url: n.url, summary: n.summary, source: 'benzinga', sourceName: n.source && n.source !== 'benzinga' ? n.source : 'Benzinga',
      time: n.created_at }).catch(e => log('queue', e.message));
  }
  async function analystAlert(tickers, n) {
    const h = n.headline || '';
    const up = /\bupgrade|raise[sd]? .{0,20}target|target raised|initiate[sd]? .{0,40}\b(buy|outperform|overweight)/i.test(h), down = /\bdowngrade|lower(s|ed)? .{0,20}target|cut(s)? .{0,20}target|target (cut|lowered)|initiate[sd]? .{0,40}\b(sell|underperform|underweight)/i.test(h);
    const embed = { author: { name: up ? '📈 Analyst upgrade' : down ? '📉 Analyst downgrade' : '📊 Analyst update' }, title: tidy(h, 200), url: n.url || undefined,
      description: n.summary ? tidy(n.summary, 220) : undefined, color: up ? COLORS.green : down ? COLORS.red : COLORS.blue,
      footer: { text: `${n.source && n.source !== 'benzinga' ? n.source : 'Benzinga'} · only you can see this` }, timestamp: n.created_at || new Date().toISOString() };
    for (const [uid, mine] of holders(tickers)) {
      await feeds.send(uid, { content: mine.map(t => `**$${t}**`).join(' '), embeds: [embed] }, { ping: up || down }).then(posted).catch(e => log('analyst', e.message));
      await sleep(300);
    }
  }
  async function alpacaNews(ticker, limit) {
    const a = opts.getAlpaca(); if (!a) return [];
    const r = await fetch(`https://data.alpaca.markets/v1beta1/news?symbols=${encodeURIComponent(ticker)}&limit=${limit}`,
      { headers: { 'APCA-API-KEY-ID': a.id, 'APCA-API-SECRET-KEY': a.secret } });
    if (!r.ok) return [];
    return ((await r.json()).news || []);
  }

  // ---------- source 2: SEC EDGAR filings ----------
  let cikMap = null, cikAt = 0;
  async function loadCiks() {
    if (cikMap && Date.now() - cikAt < 864e5) return cikMap;
    const r = await http('https://www.sec.gov/files/company_tickers.json', { headers: SEC_HEAD });
    if (!r.ok) throw new Error('SEC ' + r.status);
    const j = await r.json();
    cikMap = {}; for (const v of Object.values(j)) cikMap[v.ticker.toUpperCase()] = String(v.cik_str).padStart(10, '0');
    cikAt = Date.now();
    return cikMap;
  }
  const FORM_LABEL = { '8-K': 'Major company event', '10-Q': 'Quarterly report', '10-K': 'Annual report', '4': 'Insider buy/sell',
    'S-1': 'IPO / share registration', 'SC 13D': 'Large stake (activist)', 'SC 13G': 'Large stake', '6-K': 'Foreign issuer report', 'DEF 14A': 'Proxy statement' };
  const SEC_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36 MidnightMarket/1.0 MidnightMarketApp@users.noreply.github.com';
  // SEC asks automated tools to name themselves with a contact email, and to stay under 10 requests a second
  const SEC_HEAD = { 'User-Agent': 'MidnightMarket midnightmarket05@gmail.com', 'Accept-Encoding': 'gzip, deflate', Accept: 'application/json,text/xml,*/*' };
  const accPath = (cik, acc) => `https://www.sec.gov/Archives/edgar/data/${+cik}/${acc.replace(/-/g, '')}`;
  // a Form 4 (insider trade): who, their title, and the open-market buys/sells in it
  async function form4(cik, acc, doc) {
    const raw = String(doc || '').replace(/^xsl[^/]+\//, '');   // the filing's plain XML, not the styled copy
    const r = await http(`${accPath(cik, acc)}/${raw}`, { headers: SEC_HEAD });
    if (!r.ok) return null;
    const x = await r.text();
    const g = (s, re) => ((s.match(re) || [])[1] || '').trim();
    const who = g(x, /<rptOwnerName>([^<]+)<\/rptOwnerName>/);
    const title = g(x, /<officerTitle>([^<]+)<\/officerTitle>/) || (/<isDirector>\s*(1|true)/i.test(x) ? 'Director' : /<isTenPercentOwner>\s*(1|true)/i.test(x) ? '10% owner' : '');
    const trades = [...x.matchAll(/<nonDerivativeTransaction>([\s\S]*?)<\/nonDerivativeTransaction>/g)].map(m => {
      const t = m[1];
      return { code: g(t, /<transactionCode>([^<]+)<\/transactionCode>/), shares: +g(t, /<transactionShares>\s*<value>([^<]+)<\/value>/) || 0,
        price: +g(t, /<transactionPricePerShare>\s*<value>([^<]+)<\/value>/) || 0 };
    }).filter(t => (t.code === 'P' || t.code === 'S') && t.shares > 0);
    return { who, title, trades };
  }
  const usd = (v) => '$' + (v >= 1e6 ? (v / 1e6).toFixed(1) + 'M' : v >= 1e3 ? Math.round(v / 1e3) + 'K' : Math.round(v));
  let secErr = null;
  async function pollSec() {
    if (stopped) return;
    secErr = null;
    try {
      const ciks = await loadCiks();
      for (const t of followed()) {
        const cik = ciks[t]; if (!cik) continue;
        const r = await http(`https://data.sec.gov/submissions/CIK${cik}.json`, { headers: SEC_HEAD });
        if (!r.ok) { secErr = r.status; await sleep(400); continue; }
        const rec = ((await r.json()).filings || {}).recent || {};
        const list = (rec.accessionNumber || []).map((acc, k) => ({ acc, form: rec.form[k], date: rec.filingDate[k], doc: rec.primaryDocument[k] }))
          .filter(f => Date.now() - Date.parse(f.date + 'T12:00:00Z') < 4 * 864e5);
        const seen = st.secSeen[cik];
        if (!seen) { st.secSeen[cik] = list.map(f => f.acc); opts.save(); await sleep(150); continue; }   // first look: just remember
        for (const f of list.reverse()) {
          if (seen.includes(f.acc)) continue;
          seen.push(f.acc); if (seen.length > 80) seen.splice(0, 20);
          opts.save();
          if (f.form === '4') {
            const d = await form4(cik, f.acc, f.doc).catch(() => null); await sleep(150);
            if (!d) continue;
            const buys = d.trades.filter(x => x.code === 'P'), sells = d.trades.filter(x => x.code === 'S');
            const buyV = buys.reduce((a, x) => a + x.shares * x.price, 0), sellV = sells.reduce((a, x) => a + x.shares * x.price, 0);
            // insider BUYS are rare and worth a ping; big sells (over $1M) go out quietly
            if (buyV > 0 || sellV >= 1e6) await insiderAlert(t, d, buyV > 0 ? 'buy' : 'sell', buyV > 0 ? buyV : sellV, buyV > 0 ? buys : sells, `${accPath(cik, f.acc)}/`);
            continue;
          }
          if (!FORM_LABEL[f.form] || f.form === '4') continue;   // skip routine paperwork
          await queue({ tickers: [t], title: `${FORM_LABEL[f.form]} (Form ${f.form})`, url: `${accPath(cik, f.acc)}/`, source: 'sec', time: new Date(f.date + 'T12:00:00Z').toISOString(), check: false });
        }
        await sleep(150);
      }
      status.sources.sec = secErr ? 'blocked (' + secErr + ')' : 'live'; setStatus({});
    } catch (e) { status.sources.sec = 'error: ' + e.message; log('sec', e.message); }
    if (!stopped) setTimeout(pollSec, 5 * 60000);
  }
  async function insiderAlert(t, d, kind, value, trades, url) {
    const sh = trades.reduce((a, x) => a + x.shares, 0), px = value / (sh || 1);
    const embed = { author: { name: kind === 'buy' ? '🟢 Insider buy' : '🔴 Insider sale' }, color: kind === 'buy' ? COLORS.green : COLORS.red, url,
      title: `${tidy(d.who, 60) || 'An insider'}${d.title ? ` (${tidy(d.title, 40)})` : ''} ${kind === 'buy' ? 'bought' : 'sold'} ${usd(value)} of $${t}`,
      description: `${Math.round(sh).toLocaleString('en-US')} shares at about $${px.toFixed(2)}. ${kind === 'buy' ? 'Insiders buying with their own money on the open market is uncommon.' : 'Insiders sell for lots of reasons, like taxes or planned sales.'}`,
      footer: { text: 'SEC Form 4 · only you can see this' }, timestamp: new Date().toISOString() };
    for (const uid of holders([t]).keys()) { await feeds.send(uid, { embeds: [embed] }, { ping: kind === 'buy' }).then(posted).catch(e => log('insider', e.message)); await sleep(300); }
  }

  // ---------- source 3: Yahoo Finance headlines (free RSS) ----------
  st.yahooSeen = st.yahooSeen || {};
  if (st.catchupV !== 1) { st.yahooSeen = {}; st.catchupV = 1; }   // re-run first look once so the channel gets the latest story per stock
  const cleanText = (x) => String(x || '').replace(/<[^>]+>/g, '').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"');
  const yahooEmbed = (t, i, date) => ({ title: cleanText(i.title).slice(0, 250), url: i.link,
    description: cleanText(i.desc).slice(0, 300) || undefined,
    color: 0x7b1fa2, author: { name: '📈 Yahoo Finance' }, fields: [{ name: 'Stock', value: '$' + t, inline: true }],
    timestamp: date ? new Date(date).toISOString() : undefined });
  async function pollYahoo() {
    if (stopped) return;
    try {
      for (const t of followed()) {
        const r = await fetch(`https://feeds.finance.yahoo.com/rss/2.0/headline?s=${encodeURIComponent(t)}&region=US&lang=en-US`, { headers: { 'User-Agent': 'Mozilla/5.0 MidnightMarket' } });
        if (!r.ok) { await sleep(300); continue; }
        const xml = await r.text();
        const items = [...xml.matchAll(/<item>([\s\S]*?)<\/item>/g)].map(m => {
          const e = m[1], g = (re) => ((e.match(re) || [])[1] || '').replace(/<!\[CDATA\[|\]\]>/g, '').trim();
          return { id: g(/<guid[^>]*>([\s\S]*?)<\/guid>/) || g(/<link>([\s\S]*?)<\/link>/), title: g(/<title>([\s\S]*?)<\/title>/), link: g(/<link>([\s\S]*?)<\/link>/),
            desc: g(/<description>([\s\S]*?)<\/description>/), date: g(/<pubDate>([\s\S]*?)<\/pubDate>/) };
        }).filter(i => i.id && i.title);
        const seen = st.yahooSeen[t];
        if (!seen) {
          // first look at this stock: remember everything, but post the newest story from the last 24 hours so it doesn't start silent
          st.yahooSeen[t] = items.map(i => i.id).slice(0, 60); opts.save();
          const fresh = items.map(i => ({ i, d: Date.parse(i.date) || 0 })).filter(x => Date.now() - x.d < 24 * 3600e3).sort((a, b) => b.d - a.d)[0];
          items.forEach(i => { if (!fresh || i !== fresh.i) seenTitle(i.title); });
          if (fresh && !/\/video\//.test(fresh.i.link)) await queue({ tickers: [t], title: fresh.i.title, url: fresh.i.link, summary: fresh.i.desc, source: 'yahoo', time: new Date(fresh.d).toISOString() });
          await sleep(300); continue;
        }
        for (const i of items.reverse()) {
          if (seen.includes(i.id)) continue;
          seen.push(i.id); if (seen.length > 80) seen.splice(0, 20);
          opts.save();
          const date = Date.parse(i.date);
          if (date && Date.now() - date > 6 * 3600e3) continue;   // skip old stories that resurfaced
          if (/\/video\//.test(i.link)) continue;                 // skip video clips
          await queue({ tickers: [t], title: i.title, url: i.link, summary: i.desc, source: 'yahoo', time: date ? new Date(date).toISOString() : undefined });
        }
        await sleep(300);
      }
      status.sources.yahoo = 'live';
    } catch (e) { status.sources.yahoo = 'error: ' + e.message; log('yahoo', e.message); }
    setStatus({});
    if (!stopped) setTimeout(pollYahoo, 120000);
  }

  // ---------- source 6: prices (open/close recap, big moves) ----------
  st.recap = st.recap || {};   // { open: 'YYYY-MM-DD', close: 'YYYY-MM-DD', moves: { 'YYYY-MM-DD': { TICKER: level } } }
  const etNowOld = () => {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23', weekday: 'short' }).formatToParts(new Date()).map(x => [x.type, x.value]));
    return { day: `${p.year}-${p.month}-${p.day}`, mins: (+p.hour) * 60 + (+p.minute), weekend: p.weekday === 'Sat' || p.weekday === 'Sun' };
  };
  const pct = (q) => q && q.price != null && q.prevClose ? (q.price / q.prevClose - 1) * 100 : null;
  const fmt = (n) => (n >= 0 ? '+' : '') + n.toFixed(2) + '%';
  async function quotesFor(list) {
    const out = [];
    for (const t of list) { try { const q = await opts.getQuote(t); if (q && pct(q) != null) out.push({ t, q, p: pct(q) }); } catch {} await sleep(120); }
    return out;
  }
  // the big names everyone can see in #market-pulse (nobody's personal holdings)
  const INDEXES = [['^GSPC', 'S&P 500'], ['^IXIC', 'Nasdaq'], ['^DJI', 'Dow'], ['^RUT', 'Russell 2000']];
  const MEGA = ['AAPL', 'MSFT', 'NVDA', 'AMZN', 'GOOGL', 'META', 'TSLA', 'AVGO', 'AMD', 'NFLX', 'JPM', 'LLY', 'COST', 'PLTR', 'ORCL'];
  const EM = (n, f) => (expr ? expr.em(n, f) : f);
  const line = (x) => `${x.p >= 0 ? EM('up', '🟢') : EM('down', '🔴')} \`${('$' + x.t).padEnd(7)}${('$' + x.q.price.toFixed(2)).padStart(10)}  ${fmt(x.p).padStart(8)}\``;
  async function recap(kind) {
    // market-wide: indexes and the biggest movers among the largest companies
    const idx = []; let spx = null;
    for (const [sym, name] of INDEXES) { try { const q = await opts.getQuote(sym); if (q && pct(q) != null) { if (sym === '^GSPC') spx = pct(q); idx.push(`${pct(q) >= 0 ? EM('greencandle', '🟢') : EM('redcandle', '🔴')} **${name}** ${fmt(pct(q))}`); } } catch {} await sleep(120); }
    const big = (await quotesFor(MEGA)).sort((a, b) => Math.abs(b.p) - Math.abs(a.p)).slice(0, 6).sort((a, b) => b.p - a.p);
    if (idx.length || big.length) {
      const up = big.filter(x => x.p >= 0).length;
      await post({ title: kind === 'open' ? `${EM('openbell', '🔔')} The market is open` : `${EM('mooning', '🌙')} The market is closed`, color: up >= big.length / 2 ? COLORS.green : COLORS.red,
        fields: [{ name: 'Indexes', value: idx.join('\n') || 'Not available' },
          ...(big.length ? [{ name: kind === 'open' ? 'Biggest early movers' : 'Biggest movers today', value: big.map(line).join('\n') }] : [])],
        footer: { text: kind === 'open' ? 'Since yesterday\'s close' : 'Today' }, timestamp: new Date().toISOString() }).catch(e => log('pulse', e.message));
      // a big day for the S&P 500 gets a sticker under the close
      if (kind === 'close' && spx != null && Math.abs(spx) >= 1 && expr) await expr.sticker(st.channels.moves, spx >= 2 ? 'so_back' : spx >= 1 ? 'bull_run' : spx <= -2 ? 'so_over' : 'bear_market');
    }
    // personal: each person's own stocks, in their private feed
    const qs = await quotesFor([...followed()].sort());
    for (const [uid, mine] of holders(qs.map(x => x.t))) {
      const theirs = qs.filter(x => mine.includes(x.t)).sort((a, b) => b.p - a.p);
      const up = theirs.filter(x => x.p >= 0).length;
      await feeds.send(uid, { embeds: [{ title: kind === 'open' ? '🔔 Your stocks at the open' : '🌙 Your stocks at the close', color: up >= theirs.length / 2 ? COLORS.green : COLORS.red,
        description: theirs.map(line).join('\n').slice(0, 4000),
        footer: { text: `${up} up, ${theirs.length - up} down${kind === 'open' ? ' since yesterday\'s close' : ' today'} · only you can see this` }, timestamp: new Date().toISOString() }] })
        .then(posted).catch(e => log('recap', e.message));
      await sleep(400);
    }
  }
  // the latest headlines about a stock from the last day: what the bot already collected, then Alpaca/Benzinga
  async function whyMoving(t) {
    const out = [], seen = new Set();
    const add = (title, url, src, when) => { const k = normTitle(title); if (!title || seen.has(k) || out.length >= 2) return; seen.add(k); out.push({ title, url: url || `https://finance.yahoo.com/quote/${t}`, src, when }); };
    for (const it of [...st.queue].filter(it => it.tickers.includes(t) && it.source !== 'reddit').sort((a, b) => (Date.parse(b.time) || b.at) - (Date.parse(a.time) || a.at)))
      if (Date.now() - (Date.parse(it.time) || it.at) < 864e5) add(it.title, it.url, (SRC[it.source] || [])[1] || 'News', Date.parse(it.time) || it.at);
    if (out.length < 2) for (const n of await alpacaNews(t, 4).catch(() => []))
      if (Date.now() - Date.parse(n.created_at) < 864e5) add(n.headline, n.url, n.source && n.source !== 'benzinga' ? n.source : 'Benzinga', Date.parse(n.created_at));
    return out;
  }
  async function pollPrices() {
    if (stopped || !opts.getQuote) return;
    try {
      const n = etParts();
      if (!n.weekend && st.channels.moves) {
        if (n.mins >= 9 * 60 + 31 && n.mins < 10 * 60 + 30 && st.recap.open !== n.day) { st.recap.open = n.day; opts.save(); await recap('open'); }
        const closeAt = n.early ? 13 * 60 : 16 * 60;
        if (n.mins >= closeAt + 1 && n.mins < closeAt + 60 && st.recap.close !== n.day) { st.recap.close = n.day; opts.save(); await recap('close'); }
        if (n.mins >= 9 * 60 + 35 && n.mins < closeAt && followed().size) {
          st.recap.moves = { [n.day]: (st.recap.moves || {})[n.day] || {} };
          const done = st.recap.moves[n.day];
          for (const x of await quotesFor([...followed()])) {
            const level = Math.floor(Math.abs(x.p) / 5) * 5;   // alert at 5%, 10%, 15%...
            if (level >= 5 && level > (done[x.t] || 0)) {
              done[x.t] = level; opts.save();
              const embed = { title: `${x.p >= 0 ? '🚀' : '📉'} $${x.t} is ${x.p >= 0 ? 'up' : 'down'} ${Math.abs(x.p).toFixed(1)}% today`,
                description: `Now $${x.q.price.toFixed(2)} (yesterday's close $${x.q.prevClose.toFixed(2)})`, color: x.p >= 0 ? COLORS.green : COLORS.red,
                author: { name: '⚡ Big move in one of your stocks' }, timestamp: new Date().toISOString() };
              const why = await whyMoving(x.t);
              if (why.length) embed.fields = [{ name: '🧐 What\'s in the news', value: why.map(n => `• [${tidy(n.title, 120).replace(/[[\]]/g, '')}](${n.url})\n-# ${n.src} · ${hhmm(n.when)}`).join('\n') }];
              const card = await extras.bigMoveCard(x.t);
              if (card) embed.image = { url: 'attachment://' + card.name };
              for (const uid of holders([x.t]).keys()) {
                await feeds.send(uid, { embeds: [embed] }, { ping: true, files: card ? [card] : null }).then(posted).catch(e => log('move', e.message));
                await sleep(300);
              }
            }
          }
        }
      }
      status.sources.prices = 'live';
    } catch (e) { status.sources.prices = 'error: ' + e.message; log('prices', e.message); }
    setStatus({});
    if (!stopped) setTimeout(pollPrices, 5 * 60 * 1000);
  }

  // ---------- source 4: Reddit (free; popular posts that mention followed stocks) ----------
  const SUBS = ['wallstreetbets', 'stocks', 'investing'];
  const MIN_UPVOTES = 200;
  st.redditSeen = st.redditSeen || [];
  async function pollReddit() {
    if (stopped) return;
    try {
      const f = [...followed()];
      let blocked = 0;
      if (f.length) {
        for (const sub of SUBS) {
          const r = await http(`https://www.reddit.com/r/${sub}/hot.json?limit=50&raw_json=1`, { headers: { 'User-Agent': 'windows:midnight-market:1.0 (portfolio widget)' } });
          if (!r.ok) { blocked++; await sleep(2000); continue; }
          const posts = (((await r.json()).data || {}).children || []).map(c => c.data).filter(p => p && !p.stickied && p.score >= MIN_UPVOTES);
          for (const p of posts) {
            if (st.redditSeen.includes(p.id)) continue;
            const text = `${p.title} ${p.selftext || ''}`;
            const hit = f.filter(t => new RegExp((t.length <= 2 ? '\\$' : '(^|[^A-Za-z$])\\$?') + t.replace('.', '\\.') + '(?![A-Za-z])').test(text));
            if (!hit.length) continue;
            st.redditSeen.push(p.id); if (st.redditSeen.length > 400) st.redditSeen.splice(0, 100);
            opts.save();
            await queue({ tickers: hit, title: p.title, url: 'https://www.reddit.com' + p.permalink, summary: p.selftext, source: 'reddit', sourceName: 'r/' + sub,
              extra: p.score + ' upvotes', time: new Date(p.created_utc * 1000).toISOString(), check: false });
          }
          await sleep(2500);
        }
        status.sources.reddit = blocked === SUBS.length ? 'blocked by Reddit, using ApeWisdom trends' : 'live';
        await pollTrending(f);
      }
    } catch (e) { status.sources.reddit = 'error: ' + e.message; log('reddit', e.message); }
    setStatus({});
    if (!stopped) setTimeout(pollReddit, 120000);
  }

  // Reddit trends via ApeWisdom (free, counts ticker mentions across Reddit): post when a followed stock suddenly gets talked about
  st.trendSeen = st.trendSeen || {};   // TICKER -> 'YYYY-MM-DD'
  let trendAt = 0;
  async function pollTrending(f) {
    if (Date.now() - trendAt < 10 * 60 * 1000) return; trendAt = Date.now();
    try {
      const r = await http('https://apewisdom.io/api/v1.0/filter/all-stocks/page/1', { headers: { 'User-Agent': 'Mozilla/5.0 MidnightMarket' } });
      if (!r.ok) { status.sources.trends = 'error ' + r.status; return; }
      const rows = ((await r.json()).results || []);
      const today = new Date().toISOString().slice(0, 10);
      for (const x of rows) {
        const t = String(x.ticker || '').toUpperCase();
        if (!f.includes(t) || st.trendSeen[t] === today) continue;
        const now = +x.mentions || 0, before = +x.mentions_24h_ago || 0;
        if (now < 40 || now < before * 2.5) continue;   // only real spikes
        st.trendSeen[t] = today; opts.save();
        await queue({ tickers: [t], title: `🔥 Trending on Reddit: ${now} mentions today, up from ${before}`, url: `https://apewisdom.io/stocks/${t}/`,
          summary: `Now the #${x.rank} most talked-about stock on Reddit.`, source: 'reddit', sourceName: 'Reddit buzz', check: false });
      }
      status.sources.trends = 'live';
    } catch (e) { status.sources.trends = 'error: ' + e.message; }
  }

  // ---------- source 5: X (pay-per-use; only followed tickers from chosen accounts, daily cap) ----------
  async function pollX() {
    if (stopped) return;
    const accounts = (opts.xAccounts || []).map(a => a.replace(/^@/, '').trim()).filter(a => /^\w{1,15}$/.test(a));
    if (!opts.xBearer || !accounts.length) { status.sources.x = opts.xBearer ? 'no accounts set' : 'off (add a token later)'; setTimeout(pollX, 60000); return; }
    const today = new Date().toISOString().slice(0, 10);
    if (st.x.day !== today) { st.x.day = today; st.x.count = 0; }
    const cap = +opts.xDailyCap || 200;
    if (st.x.count >= cap) { status.sources.x = `paused (daily cap ${cap} reached)`; setTimeout(pollX, 60000); return; }
    try {
      const tickers = [...followed()];
      if (tickers.length) {
        const from = '(' + accounts.map(a => 'from:' + a).join(' OR ') + ')';
        // split cashtags into queries that fit X's length limit
        const groups = []; let cur = [];
        for (const t of tickers) { const q = `${from} (${[...cur, t].map(x => '$' + x).join(' OR ')}) -is:retweet`; if (q.length > 480 && cur.length) { groups.push(cur); cur = [t]; } else cur.push(t); }
        if (cur.length) groups.push(cur);
        st.x.sinceIds = st.x.sinceIds || {};
        for (const g of groups) {
          const key = g.join(',');
          const q = `${from} (${g.map(x => '$' + x).join(' OR ')}) -is:retweet`;
          const since = st.x.sinceIds[key];
          const params = new URLSearchParams({ query: q, max_results: since ? '25' : '10', 'tweet.fields': 'created_at,author_id', expansions: 'author_id', 'user.fields': 'username,name' });
          if (since) params.set('since_id', since);
          const r = await fetch('https://api.x.com/2/tweets/search/recent?' + params, { headers: { Authorization: 'Bearer ' + opts.xBearer } });
          if (r.status === 401 || r.status === 403) throw new Error('X rejected the token');
          if (r.status === 429) break;
          const j = await r.json();
          const posts = j.data || [];
          st.x.count += posts.length;
          if (posts.length) st.x.sinceIds[key] = posts[0].id;
          opts.save();
          if (!since) continue;   // first run: just set the starting point
          const users = Object.fromEntries(((j.includes || {}).users || []).map(u => [u.id, u]));
          st.x.seen = st.x.seen || [];
          for (const p of posts.reverse()) {
            if (st.x.seen.includes(p.id)) continue;
            st.x.seen.push(p.id); if (st.x.seen.length > 300) st.x.seen.splice(0, 100);
            const hit = g.filter(t => new RegExp('\\$' + t.replace('.', '\\.') + '\\b', 'i').test(p.text));
            const u = users[p.author_id] || {};
            await queue({ tickers: hit.length ? hit : g, title: tidy(p.text, 200), url: `https://x.com/${u.username || 'i'}/status/${p.id}`, source: 'x',
              sourceName: `${u.name || 'X'} @${u.username || ''}`, time: p.created_at, check: false });
          }
        }
      }
      status.sources.x = `live (${st.x.count}/${cap} today)`;
    } catch (e) { status.sources.x = 'error: ' + e.message; log('x', e.message); }
    setStatus({});
    if (!stopped) setTimeout(pollX, 60000);
  }

  // ---------- health: DM Nick when something has been broken for a while ----------
  // a news source erroring for over an hour, Discord disconnected for 15+ minutes, or a GitHub build that failed.
  // Each problem is sent once, and again only when it's fixed (or after a day if it's still broken).
  st.health = st.health || { since: {}, told: {}, runs: [] };
  const KNOWN_OK = /^(live|ready|ok|off|no accounts|paused|needs Alpaca|blocked by Reddit, using ApeWisdom)/;
  let downSince = null;
  async function healthCheck() {
    if (stopped || !guild) return;
    const H = st.health, now = Date.now();
    const problems = {};
    for (const [k, v] of Object.entries(status.sources)) if (v && !KNOWN_OK.test(String(v))) problems['src:' + k] = `**${k}**: ${tidy(v, 140)}`;
    if (downSince && now - downSince > 15 * 60e3) problems.gateway = `**Discord connection** has been down since ${hhmm(downSince)} (posts by REST still work)`;
    for (const k of Object.keys(problems)) H.since[k] = H.since[k] || now;
    for (const k of Object.keys(H.since)) if (!problems[k]) {
      if (H.told[k]) await dmOwner({ content: `✅ Fixed: ${k.replace(/^src:/, '')} is working again.` }).catch(() => {});
      delete H.since[k]; delete H.told[k];
    }
    const due = Object.keys(problems).filter(k => now - H.since[k] > (k === 'gateway' ? 0 : 3600e3) && (!H.told[k] || now - H.told[k] > 864e5));
    if (due.length) {
      due.forEach(k => H.told[k] = now);
      await dmOwner({ content: '🩺 **Midnight Market bot health**\n' + due.map(k => '• ' + problems[k]).join('\n') + '\n-# I\'ll tell you when it\'s fixed.' }).catch(e => log('health dm', e.message));
    }
    // GitHub builds (public repo, no sign-in needed)
    try {
      const r = await fetch('https://api.github.com/repos/MidnightMarketApp/stock-widget/actions/runs?per_page=8', { headers: { 'User-Agent': 'midnight-market-bot', Accept: 'application/vnd.github+json' } });
      if (r.ok) {
        const runs = ((await r.json()).workflow_runs || []).filter(x => x.status === 'completed');
        const first = !H.runs.length;
        for (const run of runs) {
          if (H.runs.includes(run.id)) continue;
          H.runs.push(run.id); if (H.runs.length > 60) H.runs.splice(0, 20);
          if (!first && run.conclusion === 'failure')
            await dmOwner({ content: `🔴 **GitHub build failed:** ${run.name} for "${tidy(run.display_title || run.head_commit?.message || '', 100)}"\n${run.html_url}` +
              (/iphone/i.test(run.name) ? '\n-# The compile errors are in the "iPhone build errors" release on GitHub.' : '') }).catch(e => log('build dm', e.message));
        }
      }
    } catch (e) { log('github check', e.message); }
    opts.save();
  }

  // ---------- gateway ----------
  function connect() {
    if (stopped) return;
    const url = (resumeUrl || 'wss://gateway.discord.gg') + '/?v=10&encoding=json';
    ws = new WSLite(url);
    ws.on('message', (txt) => {
      let p; try { p = JSON.parse(txt); } catch { return; }
      if (p.s != null) seq = p.s;
      if (p.op === 10) {
        clearInterval(hbTimer);
        hbTimer = setInterval(() => ws.send(JSON.stringify({ op: 1, d: seq })), p.d.heartbeat_interval);
        if (sessionId && resumeUrl) ws.send(JSON.stringify({ op: 6, d: { token: opts.token, session_id: sessionId, seq } }));
        else ws.send(JSON.stringify({ op: 2, d: { token: opts.token, intents: INTENTS, properties: { os: 'windows', browser: 'midnight-market', device: 'midnight-market' } } }));
      } else if (p.op === 7) { ws.close(4000); }
      else if (p.op === 9) { sessionId = null; resumeUrl = null; setTimeout(() => ws.close(4000), 2000); }
      else if (p.op === 0) dispatch(p.t, p.d);
    });
    ws.on('close', (code) => {
      clearInterval(hbTimer);
      if (stopped) return;
      if ([4004, 4010, 4011, 4012, 4013, 4014].includes(code)) {
        const why = { 4004: 'Bot token is wrong. Reset it in the Discord Developer Portal and paste the new one.', 4014: 'Turn on "Server Members Intent" and "Message Content Intent" for the bot in the Discord Developer Portal.' }[code] || ('Discord closed the connection (' + code + ')');
        setStatus({ state: 'error', error: why });
        return;
      }
      setStatus({ state: 'reconnecting' });
      downSince = downSince || Date.now();
      setTimeout(connect, 3000);
    });
    ws.on('error', (e) => log('gateway', e.message));
  }

  function dispatch(t, d) {
    if (t === 'MESSAGE_CREATE' && plus) { try { plus.onMessage(d); } catch (e) { log('xp', e.message); } }
    if (t === 'READY' || t === 'RESUMED') downSince = null;
    if (t === 'READY') {
      sessionId = d.session_id; resumeUrl = d.resume_gateway_url; botUser = d.user; appId = d.application.id;
      st.appId = appId; opts.save();
      setStatus({ user: d.user.username, userId: appId, state: d.guilds.length ? 'joining' : 'waiting' });
      if (!d.guilds.length) setStatus({ state: 'waiting', error: 'The bot isn\'t in a server yet. Use the invite link to add it to Midnight Market.' });
    } else if (t === 'GUILD_CREATE') {
      if (!guild) setup(d).catch(e => { setStatus({ state: 'error', error: 'Setup failed: ' + e.message + (e.status === 403 ? ' (give the bot the permissions in the invite link)' : '') }); log(e.message); });
    } else if (t === 'INTERACTION_CREATE') onInteraction(d);
    else if (t === 'MESSAGE_CREATE' && st.channels.req && d.channel_id === st.channels.req) onRequestMessage(d);
    else if (t === 'MESSAGE_CREATE') {
      if (st.channels.ann && d.channel_id === st.channels.ann && updateVersion(d) != null)
        setTimeout(() => creditUpdate(d).catch(e => log('credits', e.message)).then(() => archiveUpdates()).then(() => cleanAnnouncements()).catch(e => log('announcements', e.message)), 3000);
      else if (st.tickets && st.tickets[d.channel_id]) onTicketMessage(d);
      else onSyncMessage(d);
    }
    else if (t === 'GUILD_MEMBER_ADD') onMemberAdd(d);
    else if (t === 'VOICE_STATE_UPDATE') expr.onVoiceState(d);
    else if (t === 'GUILD_MEMBER_REMOVE' && d.user) { delete st.subs[d.user.id]; delete st.links[d.user.id]; opts.save(); feeds.onMemberRemove(d.user.id).catch(e => log('left', e.message)); }
  }

  extras = require('./bot-extras.js').createExtras({ api, st, opts, log, followed, mentionFor, ensureRole, cleanList, sleep, COLORS, etParts,
    getGuild: () => guild, getBot: () => botUser, getApp: () => appId, stocksPicker, channel: (k) => st.channels[k],
    downloadChannel: (n) => st.guides && st.guides[n] && st.guides[n].ch, helpChannel: () => st.channels.help,
    latestNews: (t) => alpacaNews(t, 5), setSource: (k, v) => { status.sources[k] = v; setStatus({}); },
    holders, userTickers, feedSend: (uid, body, o) => feeds.send(uid, body, o), award: (uid, n, why) => plus && plus.award(uid, n, why) });
  plus = require('./bot-plus.js').createPlus({ api, st, opts, log, sleep, COLORS, etParts, holders, followed, ensureRole, getGuild: () => guild, getBot: () => botUser,
    channel: (k) => st.channels[k], feedSend: (uid, body, o) => feeds.send(uid, body, o), setSource: (k, v) => { status.sources[k] = v; setStatus({}); },
    em: (n, f) => (expr ? expr.em(n, f) : f), isQuietChannel: (id) => id === st.channels.sync || Object.values(st.feeds || {}).some(f => f.ch === id) });
  expr = require('./bot-expressions.js').createExpressions({ api, st, opts, log, sleep, COLORS, etParts, ensureRole, getGuild: () => guild, getBot: () => botUser,
    setSource: (k, v) => { status.sources[k] = v; setStatus({}); }, downloadChannel: (n) => st.guides && st.guides[n] && st.guides[n].ch,
    feedEnsure: (uid) => feeds.ensure(uid), award: (uid, n, why) => plus && plus.award(uid, n, why),
    gatewaySend: (p) => { try { ws && ws.send(JSON.stringify(p)); } catch (e) { log('gateway', e.message); } } });
  feeds = require('./bot-feeds.js').createFeeds({ api, st, opts, log, sleep, COLORS, getGuild: () => guild, getBot: () => botUser,
    sendFiles: (...a) => extras.sendFiles(...a) });
  connect();
  startNews();
  setTimeout(pollSec, 20000);
  setTimeout(pollX, 30000);
  setTimeout(pollYahoo, 25000);
  setTimeout(pollReddit, 40000);
  setTimeout(pollPrices, 50000);
  setTimeout(flushLoop, 45000);
  setTimeout(cleanFeeds, 90000);
  const cleanTimer = setInterval(cleanFeeds, 60 * 60 * 1000);
  setTimeout(() => { saveRequests(); pollBuilds(); }, 20000);
  const ownerTimer = setInterval(syncOwner, 10 * 60 * 1000);
  const healthTimer = setInterval(() => healthCheck().catch(e => log('health', e.message)), 10 * 60 * 1000);
  const iconTimer = setInterval(() => serverIcon().catch(() => {}), 5 * 60 * 1000);

  return {
    status: () => ({ ...status }),
    _test: { expr: () => expr, plus: () => plus, extras: () => extras, onNews, healthCheck, onWidgetReport, ticketFollowups, analystAlert, insiderAlert, whyMoving, setup, creditUpdate, recap, renderRoadmap, organize, feeds: () => feeds, dispatch, pollPrices, queue, flush, cleanFeeds, digestEmbed, setupTickets, onInteraction, cleanTickets, st: () => st, setApp: (a) => { appId = a; }, about, storyEmbed, setupDownloads, cleanAnnouncements, archiveUpdates, setupHistory, onRequestMessage, onInteraction, pollBuilds, setGuild: (g, u) => { guild = g; botUser = u; } },
    syncOwner,
    update(o) { Object.assign(opts, o); },
    stop() {
      stopped = true; clearInterval(hbTimer); clearInterval(ownerTimer); clearInterval(healthTimer); clearInterval(iconTimer); clearInterval(cleanTimer); clearTimeout(flushTimer);
      try { ws && ws.close(1000); } catch {} try { newsWs && newsWs.close(1000); } catch {}
      setStatus({ state: 'stopped' });
    }
  };
}

module.exports = { createBot };
