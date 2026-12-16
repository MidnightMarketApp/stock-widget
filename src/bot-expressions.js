// Midnight Market Discord: the server's own emoji pack, stickers and soundboard (boost Level 1 slots),
// the opening and closing bell rung in the 🔔 trading-floor voice channel, and the join questions
// (which device, then which stocks) that set up a new member's private feed.
// Loaded by bot.js; everything it needs comes in through ctx.
'use strict';
const fs = require('fs');
const path = require('path');

const API = 'https://discord.com/api/v10';
const ASSETS = path.join(__dirname, '..', 'assets');
const asset = (f) => fs.readFileSync(path.join(ASSETS, f));

// [emoji name, file in assets/]
const EMOJIS = ['bull', 'bear', 'rocket', 'stonks', 'notstonks', 'diamondhands', 'paperhands', 'greencandle', 'redcandle', 'bagholder', 'hodl',
  'openbell', 'tendies', 'whale', 'buy', 'sell', 'up', 'down', 'earnings', 'money', 'mooning'];
// [file name, sticker name, description, related emoji (Discord uses it to suggest the sticker)]
const STICKERS = [
  ['to_the_moon', 'To the moon', 'Rocket headed for the moon', 'rocket'],
  ['buy_the_dip', 'Buy the dip', 'Prices dipped, time to buy', 'chart_with_downwards_trend'],
  ['hodl', 'HODL', 'Hold on for dear life', 'gem'],
  ['stonks', 'Stonks', 'Number go up', 'chart_with_upwards_trend'],
  ['diamond_hands', 'Diamond hands', 'Not selling. Ever.', 'gem'],
  ['so_back', "We're so back", 'Green day energy', 'rocket'],
  ['so_over', "It's so over", 'Red day energy', 'chart_with_downwards_trend'],
  ['market_open', 'Market open', 'The opening bell', 'bell'],
  ['tendies', 'Tendies', 'Gains secured', 'poultry_leg'],
  ['bull_run', 'Bull run', 'Everything is going up', 'ox'],
  ['bear_market', 'Bear market', 'Everything is going down', 'bear']
];
// [file, sound name, emoji]
const SOUNDS = [
  ['opening_bell', 'Opening bell', '🔔'], ['closing_bell', 'Closing bell', '🛎️'], ['ka_ching', 'Ka-ching', '💰'], ['sad_trombone', 'Sad trombone', '🎺'],
  ['rocket_launch', 'To the moon', '🚀'], ['drumroll', 'Drumroll', '🥁'], ['level_up', 'Level up', '⬆️'], ['air_horn', 'Air horn', '📯']
];
const DEVICES = [['windows', '🪟 Windows', '🪟', 'Windows PC'], ['mac', '🍎 Mac', '🍎', 'Mac'], ['iphone', '📱 iPhone', '📱', 'iPhone']];
const VOICE_NAME = '🔔┃trading-floor';
const PERM = { view: 1024n, connect: 1048576n, speak: 2097152n, soundboard: 4398046511104n, history: 65536n, send: 2048n, voiceStatus: 0n };
const ONBOARD_V = 1;

function createExpressions(ctx) {
  const { api, st, opts, log, sleep, COLORS } = ctx;
  const E = st.expr = st.expr || {};
  E.emojis = E.emojis || {};      // name -> { id, animated }
  E.stickers = E.stickers || {};  // file -> id
  E.sounds = E.sounds || {};      // file -> id
  E.roles = E.roles || {};        // device -> role id
  E.joined = E.joined || {};      // uid -> { msg, ch, done }
  E.rang = E.rang || {};          // 'open'/'close' -> day
  const save = () => opts.save();
  const guild = () => ctx.getGuild(), bot = () => ctx.getBot();
  const src = (k, v) => ctx.setSource && ctx.setSource(k, v);
  const problems = {};
  const report = () => src('expressions', Object.keys(problems).length ? Object.entries(problems).map(([k, v]) => `${k}: ${v}`).join('; ')
    : `ready (${Object.keys(E.emojis).length} emojis, ${Object.keys(E.stickers).length} stickers, ${Object.keys(E.sounds).length} sounds)`);
  const noPerm = (e) => e && (e.status === 403 || / 403 /.test(e.message));
  const full = (e) => e && /30008|30039|30045|Maximum number/i.test(e.message);

  // ---------- custom emojis ----------
  const em = (name, fallback = '') => { const e = E.emojis[name]; return e ? `<${e.animated ? 'a' : ''}:${name}:${e.id}>` : fallback; };
  const emObj = (name, fallback) => { const e = E.emojis[name]; return e ? { id: e.id, name } : { name: fallback }; };

  async function syncEmojis() {
    const g = guild(); const have = await api('GET', `/guilds/${g.id}/emojis`);
    for (const e of have) if (EMOJIS.includes(e.name)) E.emojis[e.name] = { id: e.id, animated: !!e.animated };
    for (const k of Object.keys(E.emojis)) if (!have.some(e => e.id === E.emojis[k].id)) delete E.emojis[k];   // deleted by hand: make it again
    for (const name of EMOJIS) {
      if (E.emojis[name]) continue;
      try {
        const e = await api('POST', `/guilds/${g.id}/emojis`, { name, image: 'data:image/png;base64,' + asset(`bot-emoji-${name}.png`).toString('base64') }, 'Midnight Market emoji pack');
        E.emojis[name] = { id: e.id, animated: false }; save(); await sleep(1500);
      } catch (e) {
        if (noPerm(e)) { problems.emojis = 'give the bot "Create Expressions" (Server Settings → Roles → Midnight Market)'; return; }
        if (full(e)) { problems.emojis = 'no free emoji slots'; return; }
        log('emoji', name, e.message);
      }
    }
    delete problems.emojis;
  }

  // ---------- stickers (need a file upload) ----------
  async function upload(method, p, fields, file) {
    for (let attempt = 0; attempt < 4; attempt++) {
      const fd = new FormData();
      for (const [k, v] of Object.entries(fields)) fd.append(k, v);
      fd.append('file', new Blob([file.buf], { type: file.type }), file.name);
      const r = await fetch(API + p, { method, headers: { Authorization: 'Bot ' + opts.token, 'User-Agent': 'DiscordBot (midnight-market, 1.0)', 'X-Audit-Log-Reason': 'Midnight%20Market%20stickers' }, body: fd });
      if (r.status === 429) { const j = await r.json().catch(() => ({})); await sleep(((j.retry_after || 1) * 1000) + 100); continue; }
      const text = await r.text(); let j = null; try { j = text ? JSON.parse(text) : null; } catch {}
      if (!r.ok) { const e = new Error(`Discord ${method} ${p} → ${r.status} ${(j && (j.code ? j.code + ' ' : '') + j.message) || text.slice(0, 120)}`); e.status = r.status; throw e; }
      return j;
    }
    throw new Error('Discord rate limit');
  }
  async function syncStickers() {
    const g = guild(); const have = await api('GET', `/guilds/${g.id}/stickers`);
    for (const [file, name] of STICKERS) { const s = have.find(x => x.name === name); if (s) E.stickers[file] = s.id; else delete E.stickers[file]; }
    for (const [file, name, description, tags] of STICKERS) {
      if (E.stickers[file]) continue;
      try {
        const s = await upload('POST', `/guilds/${g.id}/stickers`, { name, description, tags }, { buf: asset(`bot-sticker-${file}.png`), type: 'image/png', name: file + '.png' });
        E.stickers[file] = s.id; save(); await sleep(1500);
      } catch (e) {
        if (noPerm(e)) { problems.stickers = 'give the bot "Create Expressions"'; return; }
        if (full(e)) { problems.stickers = 'no free sticker slots'; return; }
        log('sticker', name, e.message);
      }
    }
    delete problems.stickers;
  }
  // post a sticker somewhere (quietly skipped if it isn't there)
  async function sticker(chId, file, content) {
    if (!chId || !E.stickers[file]) return null;
    return api('POST', `/channels/${chId}/messages`, { ...(content ? { content } : {}), sticker_ids: [E.stickers[file]], allowed_mentions: { parse: [] } }).catch(e => log('sticker post', e.message));
  }

  // ---------- soundboard ----------
  async function syncSounds() {
    const g = guild(); const r = await api('GET', `/guilds/${g.id}/soundboard-sounds`); const have = (r && r.items) || [];
    for (const [file, name] of SOUNDS) { const s = have.find(x => x.name === name); if (s) E.sounds[file] = s.sound_id; else delete E.sounds[file]; }
    for (const [file, name, emoji] of SOUNDS) {
      if (E.sounds[file]) continue;
      try {
        const s = await api('POST', `/guilds/${g.id}/soundboard-sounds`, { name, volume: 1, emoji_name: emoji, sound: 'data:audio/mpeg;base64,' + asset(`bot-sound-${file}.mp3`).toString('base64') }, 'Midnight Market soundboard');
        E.sounds[file] = s.sound_id; save(); await sleep(1500);
      } catch (e) {
        if (noPerm(e)) { problems.sounds = 'give the bot "Create Expressions"'; return; }
        if (full(e)) { problems.sounds = 'no free soundboard slots'; return; }
        log('sound', name, e.message);
      }
    }
    delete problems.sounds;
  }

  // ---------- the trading floor: a voice channel where the bot rings the bell ----------
  const voice = new Map();   // user id -> voice channel id
  let waiters = [];
  function onVoiceState(d) {
    if (!d || !d.user_id) return;
    if (d.channel_id) voice.set(d.user_id, d.channel_id); else voice.delete(d.user_id);
    const b = bot();
    if (b && d.user_id === b.id) { const w = waiters; waiters = []; w.forEach(f => f(d.channel_id)); }
  }
  function initVoice(states) { voice.clear(); for (const s of states || []) if (s.channel_id) voice.set(s.user_id, s.channel_id); }
  const humansIn = (chId) => [...voice.entries()].filter(([u, c]) => c === chId && (!bot() || u !== bot().id)).length;
  const botIn = (want, ms) => new Promise(res => { const t = setTimeout(() => res(false), ms); waiters.push((c) => { if (c === want) { clearTimeout(t); res(true); } }); });

  async function setupVoice(chans, everyone) {
    const g = guild(), b = bot();
    let vc = chans.find(c => c.id === E.voiceCh) || chans.find(c => c.type === 2 && String(c.name).replace(/^.*┃/, '') === 'trading-floor');
    const parent = (st.plus && st.plus.communityCat) || st.channels.marketCat;
    if (!vc) {
      vc = await api('POST', `/guilds/${g.id}/channels`, { name: VOICE_NAME, type: 2, parent_id: parent || undefined, bitrate: 64000,
        permission_overwrites: [{ id: b.id, type: 1, allow: String(PERM.view | PERM.connect | PERM.speak | PERM.soundboard), deny: '0' }] }, 'Trading floor voice channel');
    }
    E.voiceCh = vc.id; save();
  }

  let ringing = false;
  async function ring(file, why) {
    const g = guild();
    if (ringing || !g || !E.voiceCh || !E.sounds[file] || !ctx.gatewaySend) return false;
    if (!humansIn(E.voiceCh)) return false;   // nobody listening, don't join
    ringing = true;
    try {
      const joined = botIn(E.voiceCh, 10000);
      ctx.gatewaySend({ op: 4, d: { guild_id: g.id, channel_id: E.voiceCh, self_mute: false, self_deaf: false } });
      if (!(await joined)) { log('bell', 'could not join the trading floor'); return false; }
      await sleep(1200);
      await api('POST', `/channels/${E.voiceCh}/send-soundboard-sound`, { sound_id: E.sounds[file], source_guild_id: g.id });
      log('bell', why || file);
      await sleep(6000);
      return true;
    } catch (e) { log('bell', e.message); return false; }
    finally { ctx.gatewaySend({ op: 4, d: { guild_id: g.id, channel_id: null, self_mute: false, self_deaf: false } }); ringing = false; }
  }
  // called every minute: the opening bell at 9:30 and the closing bell at 4:00 (1:00 on early-close days)
  async function tick() {
    const n = ctx.etParts();
    if (!guild() || n.weekend) return;
    const closeAt = n.early ? 13 * 60 : 16 * 60;
    const due = (kind, at) => n.mins >= at && n.mins < at + 3 && E.rang[kind] !== n.day;
    for (const [kind, at, file] of [['open', 9 * 60 + 30, 'opening_bell'], ['close', closeAt, 'closing_bell']]) {
      if (!due(kind, at)) continue;
      E.rang[kind] = n.day; save();
      await ring(file, kind === 'open' ? 'opening bell' : 'closing bell');
    }
  }

  // ---------- join questions ----------
  async function ensureDeviceRoles() {
    for (const [key, name] of DEVICES) if (!E.roles[key]) { const r = await ctx.ensureRole(name, { color: 0, hoist: false, mentionable: false }); E.roles[key] = r.id; }
    save();
  }
  const guideCh = (key) => ctx.downloadChannel && ctx.downloadChannel(key);
  const STEPS = {
    windows: 'Download **Midnight-Market-Windows.zip**, unzip it and open **Midnight Market.exe**. It updates itself after that.',
    mac: 'Download **Midnight-Market-Mac.zip**, drag the app into Applications and open it (right-click → Open the first time).',
    iphone: 'Install the iPhone app from the guide, then add the Home Screen and Lock Screen widgets.'
  };
  function joinCard(uid, roles = []) {
    const has = (k) => E.roles[k] && roles.includes(E.roles[k]);
    const picked = DEVICES.filter(([k]) => has(k));
    const fields = [];
    if (picked.length) fields.push({ name: '📥 Your downloads', value: picked.map(([k, , emoji, label]) => `${emoji} **${label}**: ${guideCh(k) ? `<#${guideCh(k)}>` : 'see 📥 DOWNLOADS'}\n${STEPS[k]}`).join('\n\n') });
    const done = E.joined[uid] && E.joined[uid].done;
    return {
      embeds: [{ color: COLORS.purple, title: `${em('mooning', '🌙')}  Welcome to Midnight Market!`,
        description: done
          ? `You're all set. ${em('rocket', '🚀')}\n\n• News for your stocks shows up **right here**, and only you can see it.\n• ${guideCh('windows') ? '📥 DOWNLOADS has the install guides.' : 'The install guides are in 📥 DOWNLOADS.'}\n• Chat, play the weekly pick contest and earn levels in 💬 COMMUNITY. The bell rings in 🔔 trading-floor at the open and close.\n\nYou can press the buttons again any time.`
          : 'Two quick questions and you\'re set up. Only you can see this channel.\n\n**1. Which device will you use it on?** Pick one or more.\n**2. Which stocks do you want news for?** Press **My stocks**.',
        fields, footer: { text: done ? 'Questions? Open a ticket in 🎫 get-help' : 'Step 1 gives you the right install guide · step 2 fills this feed with your news' } }],
      components: [
        { type: 1, components: DEVICES.map(([k, , emoji, label]) => ({ type: 2, style: has(k) ? 3 : 2, label: label, custom_id: 'ob:dev:' + k, emoji: { name: emoji } })) },
        { type: 1, components: [{ type: 2, style: 1, label: 'My stocks', custom_id: 'mm:stocks', emoji: emObj('stonks', '⭐') },
          { type: 2, style: done ? 2 : 3, label: done ? 'Done' : 'I\'m done', custom_id: 'ob:done', emoji: { name: '✅' } }] }]
    };
  }
  async function welcome(m) {
    if (!m.user || m.user.bot || !ctx.feedEnsure) return;
    const uid = m.user.id;
    const ch = await ctx.feedEnsure(uid);
    if (!ch) return;
    const msg = await api('POST', `/channels/${ch}/messages`, { content: `<@${uid}>`, ...joinCard(uid, m.roles || []), allowed_mentions: { users: [uid] } });
    E.joined[uid] = { ch, msg: msg.id, at: Date.now() }; save();
    return msg;
  }
  async function onInteraction(i, uid) {
    const id = (i.data && i.data.custom_id) || '';
    if (!/^ob:/.test(id)) return false;
    const g = guild(); let roles = [...((i.member && i.member.roles) || [])];
    if (id.startsWith('ob:dev:')) {
      const key = id.slice(7), rid = E.roles[key];
      if (rid) {
        const on = roles.includes(rid);
        await api(on ? 'DELETE' : 'PUT', `/guilds/${g.id}/members/${uid}/roles/${rid}`, undefined, 'Join question: device').catch(e => log('device role', e.message));
        roles = on ? roles.filter(r => r !== rid) : [...roles, rid];
      }
    } else if (id === 'ob:done') {
      const j = E.joined[uid] = E.joined[uid] || {};
      if (!j.done) { j.done = true; save(); if (ctx.award) Promise.resolve(ctx.award(uid, 50, 'finished setting up')).catch(() => {}); }
    }
    await api('POST', `/interactions/${i.id}/${i.token}/callback`, { type: 7, data: joinCard(uid, roles) });
    return true;
  }
  // /start: show the join questions again (in their feed)
  async function restart(i, uid) {
    const ch = ctx.feedEnsure ? await ctx.feedEnsure(uid) : null;
    if (ch) {
      const msg = await api('POST', `/channels/${ch}/messages`, { ...joinCard(uid, (i.member && i.member.roles) || []), allowed_mentions: { parse: [] } });
      E.joined[uid] = { ...(E.joined[uid] || {}), ch, msg: msg.id }; save();
    }
    await api('POST', `/interactions/${i.id}/${i.token}/callback`, { type: 4, data: { flags: 64, content: ch ? `Your setup questions are in <#${ch}>.` : 'Couldn\'t open your feed right now, try again in a minute.' } });
  }

  // Discord's own onboarding screen (only on Community servers): ask the device question before they even see a channel
  async function nativeOnboarding(g, chans, everyone) {
    if (!(g.features || []).includes('COMMUNITY')) { src('onboarding', 'ready (bot welcome in each new member\'s feed; Discord\'s own join screen needs Community turned on)'); return; }
    if (E.onboardV === ONBOARD_V) { src('onboarding', 'ready (Discord join screen + bot welcome)'); return; }
    const pub = chans.filter(c => [0, 2, 5].includes(c.type) && !(c.permission_overwrites || []).some(o => o.id === everyone && (BigInt(o.deny || 0) & PERM.view)));
    const options = DEVICES.map(([k, , emoji, label]) => ({ title: label, description: 'Get the ' + label + ' install guide', emoji: { name: emoji }, role_ids: E.roles[k] ? [E.roles[k]] : [], channel_ids: guideCh(k) ? [guideCh(k)] : [] }));
    try {
      await api('PUT', `/guilds/${g.id}/onboarding`, { enabled: true, mode: 0, default_channel_ids: pub.slice(0, 20).map(c => c.id),
        prompts: [{ type: 0, title: 'Which device will you use Midnight Market on?', single_select: false, required: false, in_onboarding: true, options }] }, 'Join questions');
      E.onboardV = ONBOARD_V; save();
      src('onboarding', 'ready (Discord join screen + bot welcome)');
    } catch (e) { log('onboarding', e.message); src('onboarding', 'ready (bot welcome only; Discord join screen said: ' + String(e.message).replace(/^.*→ /, '').slice(0, 120) + ')'); }
  }

  // ---------- setup and retries ----------
  let lastTry = 0;
  async function setup(chans, everyone, g) {
    lastTry = Date.now();
    await ensureDeviceRoles().catch(e => log('device roles', e.message));
    await setupVoice(chans, everyone).catch(e => { log('trading floor', e.message); problems.voice = 'could not make the trading-floor channel'; });
    await syncAll();
    report();
    await nativeOnboarding(g || guild(), chans, everyone).catch(e => log('onboarding', e.message));
  }
  async function syncAll() {
    for (const [k, f] of [['emojis', syncEmojis], ['stickers', syncStickers], ['sounds', syncSounds]])
      await f().catch(e => { log('expressions', k, e.message); problems[k] = noPerm(e) ? 'give the bot "Create Expressions"' : 'error: ' + e.message.slice(0, 80); });
  }
  // missing permissions or slots: try again every 10 minutes until it works
  async function retry() {
    if (!guild() || !['emojis', 'stickers', 'sounds'].some(k => problems[k]) || Date.now() - lastTry < 10 * 60e3) return;
    lastTry = Date.now();
    await syncAll(); report();
  }

  return { setup, tick, retry, em, emObj, sticker, ring, onVoiceState, initVoice, welcome, onInteraction, restart, joinCard, humansIn,
    EMOJIS, STICKERS, SOUNDS, voiceChannel: () => E.voiceCh, problems: () => ({ ...problems }) };
}

module.exports = { createExpressions, EMOJIS, STICKERS, SOUNDS };
