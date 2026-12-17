'use strict';
// Opt-in account and owner-only controls. Never send tickers, Discord
// interaction tokens, or message bodies to the action service.
const validId = s => typeof s === 'string' && /^\d{15,22}$/.test(s);
const validAction = s => typeof s === 'string' && /^[a-z_]{1,30}$/.test(s);
const prefix = 'owner-tools:';
const member = require('./license-member.js');
const memberDesk = require('./license-channel.js');
const staff = require('./license-flow.js');
const ui = require('./license-ui.js');
const personal = new Set(['panel','create','code','reset','confirm_reset','revoke','confirm_revoke']);
const staffActions = new Set(['license_list','license_status','license_issue','license_rotate','license_revoke']);
const memberActions = new Set(['license_member','license_claim','license_code']);
const image = 'https://raw.githubusercontent.com/MidnightMarketApp/stock-widget/main/server/license-banner.png';
function row(entries) {
  if (!Array.isArray(entries) || entries.length > 5) throw Error('bad_response');
  if (!entries.length) return [];
  return [{type:1,components:entries.map(({id,label,style=2})=>{
    if (!validAction(id) || typeof label !== 'string' || !label.trim() || label.length > 80 ||
        ![1,2,3,4].includes(style)) throw Error('bad_response');
    return {type:2,style,custom_id:prefix+id,label};
  })}];
}
function create(env=process.env, request=fetch) {
  const app=env.MM_TOOLS_APP, anchor=env.MM_TOOLS_ANCHOR, url=env.MM_TOOLS_URL;
  const bot=env.MM_TOOLS_SECRET, apikey=env.MM_TOOLS_APIKEY;
  if (!validId(app) || !validId(anchor) || !bot || bot.length<32 || !apikey ||
      !/^https:\/\/[a-z0-9]{16,32}\.supabase\.co\/rest\/v1\/rpc\/[a-z_]{1,48}$/.test(url)) return null;
  let context, button, warming, desk, flow, issueKey;
  async function call(action,fields={},actor=context.actor,timeout=8000) {
    // Never accept a caller-supplied actor, guild, proof or operation.
    if(!validId(actor) || !(memberActions.has(action) ||
      (actor===context.actor && (action==='init' || personal.has(action) || staffActions.has(action))))) throw Error('unavailable');
    const response=await request(url,{method:'POST',credentials:'omit',redirect:'error',
      signal:AbortSignal.timeout(timeout),headers:{'Content-Type':'application/json',apikey},
      body:JSON.stringify({args:{...fields,app,anchor,bot,guild:context.guild,actor,action}})});
    if (!response.ok) throw Error('unavailable');
    const data=await response.json();
    if (!data || typeof data!=='object' || Array.isArray(data)) throw Error('unavailable');
    return data;
  }
  function warm() {
    if (!warming) warming=call('init').then(r=>{button=row([{id:'panel',label:r.label,style:1}]);})
      .catch(()=>{button=null;}).finally(()=>{warming=null;});
    return warming;
  }
  const allowed=(i,g)=>!!(context && g && i?.application_id===app && g.id===context.guild &&
    i.guild_id===g.id && g.owner===context.actor && validId(i.member?.user?.id) && !i.member.user.bot);
  async function install(g,channels,host,attempt=0){
    const log=host.log||(()=>{});
    let result;
    try{
      if(!button)await warm();
      if(!button)throw Error('unavailable');
      const {guild,actor:owner}=context;
      desk ||= memberDesk.create({api:host.api,app,anchor,guild,owner,state:host.state,save:host.save,panel:ui.panel,image});
      flow ||= staff.create({app,guild,owner,channel:desk,call,issueKey});
      result=await desk.setup(g,app,channels,host.botId);
    }catch{result={ready:false,code:'unavailable'}}
    if(result.ready && validId(result.channelId) && validId(result.messageId)){
      log('license-desk ready',context.guild,result.channelId,result.messageId);
      return;
    }
    const code=/^[a-z_0-9]{1,60}$/.test(result.code)?result.code:'unavailable';
    log('license-desk unavailable',code);
    if(attempt<3 && !/privacy|mismatch|bound_channel|name_in_use|ambiguous|_40[013]/.test(code))
      setTimeout(()=>install(g,channels,host,attempt+1).catch(()=>{}),[15000,60000,180000][attempt]).unref();
  }
  return {
    async setup(g,appId,channels,host) {
      if (context || appId!==app || !validId(g?.id) || !validId(g.owner) ||
          !channels?.some(c=>c.guild_id===g.id && c.id===anchor)) return;
      context={guild:g.id,actor:g.owner};
      issueKey=member.makeIssuer(bot,app,g.id);
      if(host)await install(g,channels,host);
      else await warm();
    },
    async extra(i,g) {
      if (!allowed(i,g) || i.type!==2 || i.data?.name!=='mystocks') return {};
      if (!button) { void warm(); return {}; }
      const actor=i.member.user.id;
      if(actor===context.actor)return {components:button,flags:64};
      // Keep the regular /mystocks response available if the account service
      // is unreachable, without exceeding Discord's acknowledgement deadline.
      try {
        const r=await call('license_member',{},actor,1400);
        if(member.eligible(r?.license,actor))return member.entry();
      } catch {}
      return {};
    },
    async interact(i,g,reply,api) {
      const id=i.data?.custom_id;
      if (i.type!==3 || typeof id!=='string') return false;
      if(id.startsWith('mmlic:')){
        if(flow)return flow.interact(i,g,reply,api);
        try {await reply(i,{flags:64,content:'The license desk is starting. Please try again shortly.'});}catch{}
        return true;
      }
      const isMember=id.startsWith(member.prefix);
      if(!isMember && !id.startsWith(prefix))return false;
      // Do not let the general error logger see callback URLs or message data.
      const action=id.slice((isMember?member.prefix:prefix).length);
      const actor=i.member?.user?.id;
      if (!allowed(i,g) || !button || !validAction(action) || i.data.component_type!==2 ||
          (i.message?.flags & 64)!==64 || i.message?.author?.id!==app ||
          (isMember ? actor===context.actor : (actor!==context.actor || !personal.has(action)))) {
        try { await reply(i,{flags:64,content:'This private control is unavailable.'}); } catch {}
        return true;
      }
      try { await reply(i,{flags:64},5); } catch { return true; }
      let data={content:'Could not complete that action. Try again shortly.',components:[]};
      try {
        if (isMember){
          data=await member.respond(action,actor,(op,p)=>call(op,p,actor),issueKey);
        } else {
          const response=await call(action);
          if (typeof response.content==='string' && response.content.trim() && response.content.length<=1900)
            data={content:response.content,components:row(response.buttons||[])};
        }
      } catch {}
      try {
        await api('PATCH','/webhooks/'+app+'/'+i.token+'/messages/@original',
          {...data,allowed_mentions:{parse:[]}});
      } catch {}
      return true;
    }
  };
}
module.exports={create};
