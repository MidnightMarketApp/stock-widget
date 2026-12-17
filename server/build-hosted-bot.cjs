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
  insert(start,'if (tools) void tools.setup(guild, appId, chans).catch(() => {});\n    '+start);
  const handler='async function onInteraction(i) {';
  insert(handler,handler+"\n    if (tools && i.type === 3 && await tools.interact(i, guild, reply, api)) return;");
  const stocks="return reply(i, { content: `**You follow:**";
  insert(stocks,"return reply(i, { ...tools?.extra(i, guild), content: `**You follow:**");
  return text;
}
if (require.main===module) {
  const dir=path.join(__dirname,'../src');
  fs.writeFileSync(path.join(dir,'hosted-bot.js'),build(fs.readFileSync(path.join(dir,'bot.js'),'utf8')));
}
module.exports={build};
