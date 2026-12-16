// Midnight Market Discord: personal news feeds.
// Every member who follows stocks gets their own private channel in 📰 YOUR NEWS. Only they (and the bot) can see it,
// and it only ever shows news, big moves, open/close recaps and earnings for the stocks THEY follow.
// Nobody else's stocks are visible to anyone: there are no $TICKER roles and no shared news channel.
// Loaded by bot.js; everything it needs comes in through ctx.
'use strict';

const P = { view: 1024n, send: 2048n, embed: 16384n, attach: 32768n, history: 65536n, react: 64n, threads: 274877906944n, appCmds: 2147483648n, manage: 16n };
const FEED_CAT = '📰 YOUR NEWS';
const FEED_KEEP_MS = 3 * 864e5;   // personal feeds keep 3 days of posts

function createFeeds(ctx) {
  const { api, st, opts, log, sleep, COLORS } = ctx;
  st.feeds = st.feeds || {};       // uid -> { ch, name }
  st.prefs = st.prefs || {};       // uid -> { ping: bool }
  const guild = () => ctx.getGuild(), bot = () => ctx.getBot();
  const save = () => opts.save();
  let cat = null;
  const creating = new Map();      // uid -> promise, so two posts at once don't make two channels

  const slug = (s) => String(s || 'member').normalize('NFKD').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 24) || 'member';
  const pingOn = (uid) => !st.prefs[uid] || st.prefs[uid].ping !== false;

  async function setup(chans, everyone) {
    const b = bot();
    cat = chans.find(c => c.type === 4 && c.id === st.channels.feedCat) || chans.find(c => c.type === 4 && c.name === FEED_CAT);
    const perms = [{ id: everyone, type: 0, deny: String(P.view) },
      { id: b.id, type: 1, allow: String(P.view | P.send | P.embed | P.attach | P.history | P.manage) }];
    if (!cat) cat = await api('POST', `/guilds/${guild().id}/channels`, { name: FEED_CAT, type: 4, permission_overwrites: perms });
    st.channels.feedCat = cat.id;
    // forget feeds whose channel was deleted by hand
    for (const [uid, f] of Object.entries(st.feeds)) if (!chans.some(c => c.id === f.ch)) delete st.feeds[uid];
    save();
  }

  async function memberName(uid) {
    try { const m = await api('GET', `/guilds/${guild().id}/members/${uid}`); return m.nick || (m.user && (m.user.global_name || m.user.username)) || 'member'; }
    catch (e) { if (e.status === 404) return null; return 'member'; }   // null: they left the server
  }

  const introPanel = (uid) => ({ embeds: [{ title: '📰  Your personal news feed', color: COLORS.purple,
    description: `This channel is private. Only <@${uid}> can see it.\n\nIt shows news, big price moves, the open and close for **your** stocks, and earnings reminders. ` +
      'Nobody else sees what you follow, and you don\'t see theirs.',
    fields: [
      { name: '⭐ Choose your stocks', value: 'Press **My stocks**, or link your widget with `/link` so it follows your holdings by itself.', inline: false },
      { name: '🕐 How often', value: 'News comes in one roundup at most once an hour. Anything overnight waits for a 7 AM roundup.', inline: false }
    ], footer: { text: 'Posts here clear after 3 days' } }],
    components: [{ type: 1, components: [
      { type: 2, style: 1, label: 'My stocks', custom_id: 'mm:stocks', emoji: { name: '⭐' } },
      { type: 2, style: 2, label: 'Chart', custom_id: 'mm:chart', emoji: { name: '📈' } },
      { type: 2, style: 2, label: 'Price alert', custom_id: 'mm:alert', emoji: { name: '🔔' } },
      { type: 2, style: 2, label: pingOn(uid) ? 'Pings: on' : 'Pings: off', custom_id: 'fd:ping', emoji: { name: pingOn(uid) ? '🔔' : '🔕' } }] }] });

  async function ensure(uid) {
    if (!guild() || !cat) return null;
    const f = st.feeds[uid];
    if (f && f.ch) return f.ch;
    if (creating.has(uid)) return creating.get(uid);
    const job = (async () => {
      const name = await memberName(uid);
      if (name == null) return null;
      const ch = await api('POST', `/guilds/${guild().id}/channels`, { name: '📰┃' + slug(name), type: 0, parent_id: cat.id,
        topic: `${name}'s private news feed. Only they can see it. News, moves and recaps for the stocks they follow.`,
        permission_overwrites: [
          { id: guild().id, type: 0, deny: String(P.view) },
          { id: uid, type: 1, allow: String(P.view | P.history | P.appCmds), deny: String(P.send | P.threads) },
          { id: bot().id, type: 1, allow: String(P.view | P.send | P.embed | P.attach | P.history | P.manage) }] }, 'Personal news feed');
      st.feeds[uid] = { ch: ch.id, name }; save();
      try {
        const m = await api('POST', `/channels/${ch.id}/messages`, { ...introPanel(uid), allowed_mentions: { parse: [] } });
        await api('PUT', `/channels/${ch.id}/pins/${m.id}`).catch(() => {});
        st.feeds[uid].intro = m.id; save();
      } catch (e) { log('feed intro', e.message); }
      return ch.id;
    })().finally(() => creating.delete(uid));
    creating.set(uid, job);
    return job;
  }

  // post into someone's feed (made on first use). ping: mention them so they get a notification
  async function send(uid, body, { ping = false, files = null } = {}) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const ch = await ensure(uid);
      if (!ch) return null;
      const mention = ping && pingOn(uid);
      const payload = { ...body, content: mention ? `<@${uid}>${body.content ? ' ' + body.content : ''}` : body.content, allowed_mentions: { users: mention ? [uid] : [] } };
      if (!payload.content) delete payload.content;
      try {
        return files && files.length ? await ctx.sendFiles('POST', `/channels/${ch}/messages`, payload, files) : await api('POST', `/channels/${ch}/messages`, payload);
      } catch (e) {
        if (/ 404 |Unknown Channel|10003/.test(e.message) && attempt === 0) { delete st.feeds[uid]; save(); continue; }   // deleted by hand: make a new one
        throw e;
      }
    }
  }

  // the "Pings: on/off" button in each feed
  async function onInteraction(i, uid) {
    if (i.data.custom_id !== 'fd:ping') return false;
    st.prefs[uid] = { ...(st.prefs[uid] || {}), ping: !pingOn(uid) }; save();
    await api('POST', `/interactions/${i.id}/${i.token}/callback`, { type: 7, data: introPanel(uid) });
    return true;
  }

  // someone left: remove their private feed and what they followed
  async function onMemberRemove(uid) {
    const f = st.feeds[uid];
    if (f) { await api('DELETE', `/channels/${f.ch}`, undefined, 'Member left').catch(() => {}); delete st.feeds[uid]; }
    delete st.prefs[uid];
    save();
  }

  // the bot's own posts in personal feeds clear after a few days (the pinned intro stays)
  async function clean() {
    let removed = 0;
    for (const f of Object.values(st.feeds)) {
      try {
        const msgs = await api('GET', `/channels/${f.ch}/messages?limit=100`);
        for (const m of msgs) {
          if (m.pinned || !bot() || m.author.id !== bot().id || Date.now() - Date.parse(m.timestamp) < FEED_KEEP_MS) continue;
          await api('DELETE', `/channels/${f.ch}/messages/${m.id}`).catch(() => {}); removed++; await sleep(500);
        }
      } catch (e) { log('feed clean', e.message); }
    }
    return removed;
  }

  return { setup, ensure, send, onInteraction, onMemberRemove, clean, introPanel, pingOn, category: () => cat };
}

module.exports = { createFeeds, FEED_CAT };
