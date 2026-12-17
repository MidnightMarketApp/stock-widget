'use strict';
// Optional owner-only buttons for the hosted bot. Never send tickers, Discord
// interaction tokens, or message bodies to the action service.
const validId = s => typeof s === 'string' && /^\d{15,22}$/.test(s);
const validAction = s => typeof s === 'string' && /^[a-z_]{1,30}$/.test(s);
const prefix = 'owner-tools:';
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
  let context, button, warming;
  async function call(action) {
    const response=await request(url,{method:'POST',credentials:'omit',redirect:'error',
      signal:AbortSignal.timeout(8000),headers:{'Content-Type':'application/json',apikey},
      body:JSON.stringify({args:{app,anchor,bot,...context,action}})});
    if (!response.ok) throw Error('unavailable');
    const data=await response.json();
    if (!data || data.error) throw Error('unavailable');
    return data;
  }
  function warm() {
    if (!warming) warming=call('init').then(r=>{button=row([{id:'panel',label:r.label,style:1}]);})
      .catch(()=>{button=null;}).finally(()=>{warming=null;});
    return warming;
  }
  const allowed=(i,g)=>!!(context && g && i?.application_id===app && g.id===context.guild &&
    i.guild_id===g.id && g.owner===context.actor && i.member?.user?.id===context.actor);
  return {
    async setup(g,appId,channels) {
      if (context || appId!==app || !validId(g?.id) || !validId(g.owner) ||
          !channels?.some(c=>c.guild_id===g.id && c.id===anchor)) return;
      context={guild:g.id,actor:g.owner};
      await warm();
    },
    extra(i,g) {
      if (!allowed(i,g) || i.type!==2 || i.data?.name!=='mystocks') return {};
      if (!button) { void warm(); return {}; }
      return {components:button,flags:64};
    },
    async interact(i,g,reply,api) {
      const id=i.data?.custom_id;
      if (i.type!==3 || typeof id!=='string' || !id.startsWith(prefix)) return false;
      // Do not let the general error logger see callback URLs or message data.
      const action=id.slice(prefix.length);
      if (!allowed(i,g) || !button || !validAction(action) || i.data.component_type!==2 ||
          (i.message?.flags & 64)!==64) {
        try { await reply(i,{flags:64,content:'This private control is unavailable.'}); } catch {}
        return true;
      }
      try { await reply(i,{flags:64},5); } catch { return true; }
      let data={content:'Could not complete that action. Try again shortly.',components:[]};
      try {
        const response=await call(action);
        if (typeof response.content==='string' && response.content.trim() && response.content.length<=1900)
          data={content:response.content,components:row(response.buttons||[])};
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
