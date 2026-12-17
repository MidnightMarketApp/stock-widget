'use strict';
// Assemble the Railway entry point separately. Desktop verifies the original
// src/bot.js against its signed-off manifest and has no server environment.
const fs=require('node:fs'), path=require('node:path');
function build(text) {
  function insert(match, replacement) {
    if (text.split(match).length!==2) throw Error('Hosted bot integration point changed: '+match);
    text=text.replace(match,()=>replacement);
  }
  const create='function createBot(opts) {';
  insert(create,create+"\n  const tools = require('../server/owner-tools.cjs').create();");
  const start='// slash commands for this server';
  insert(start,'if (tools) void tools.setup(guild, appId, chans, {api, state:st, save:opts.save, botId:botUser.id, log}).catch(() => log("license-desk unavailable"));\n    '+start);
  const handler='async function onInteraction(i) {';
  insert(handler,handler+"\n    if (tools && i.type === 3 && await tools.interact(i, guild, reply, api).catch(() => true)) return;");
  const stocks="return reply(i, { content: `**You follow:**";
  insert(stocks,"return reply(i, { ...await tools?.extra(i, guild), content: `**You follow:**");
  const end="feedNote(uid) + '\\nOnly you can see this list.' });";
  insert(end,end.slice(0,-1)+".catch(() => {});");
  return text;
}
if (require.main===module) {
  const dir=path.join(__dirname,'../src');
  fs.writeFileSync(path.join(dir,'hosted-bot.js'),build(fs.readFileSync(path.join(dir,'bot.js'),'utf8')));
}
module.exports={build};
