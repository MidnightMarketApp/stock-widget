'use strict';

// Railway only. No tokens or license data here. The only persistent message
// is the static launch panel. Every management action is an owner-only reply.
const {createHash}=require('node:crypto');
const NAME='🔑┃license-desk';
const TOPIC='Midnight Market  •  Widget licenses  /  Private owner controls. Never post sign-in codes or recovery keys here.';
const ROOT_IDS=['mmlic:issue','mmlic:list','mmlic:lookup'];
const V2=1<<15, EPHEMERAL=1<<6;
const VIEW=1024, SEND=2048, EMBED=16384, HISTORY=65536;
const validId=id=>typeof id==='string'&&/^\d{15,22}$/.test(id);

function overwrites(guild,owner,bot) {
  return [
    {id:guild,type:0,deny:String(VIEW),allow:'0'},
    {id:owner,type:1,allow:String(VIEW|SEND|HISTORY),deny:'0'},
    {id:bot,type:1,allow:String(VIEW|SEND|HISTORY|EMBED),deny:'0'}
  ];
}
function exactPrivacy(channel,expected) {
  const list=channel?.permission_overwrites;
  // Compare complete, unordered overwrites so an extra role/member grant,
  // a hidden channel stub, or category sync can never silently broaden access.
  return channel?.parent_id==null && Array.isArray(list) && list.length===expected.length &&
    expected.every(w=>list.some(x=>x?.id===w.id && x.type===w.type &&
      x.allow===w.allow && x.deny===w.deny));
}
function panelControls(components) {
  if(!Array.isArray(components))return false;
  const ids=[];
  function visit(items) {
    for(const item of items) {
      if(item?.type===2&&!item.disabled)ids.push(item.custom_id);
      if(Array.isArray(item?.components))visit(item.components);
    }
  }
  visit(components);
  return ids.length===ROOT_IDS.length && ROOT_IDS.every(id=>ids.includes(id));
}

function create({api,app,anchor,guild,owner,state,save,panel,image}={}) {
  const expected=overwrites(guild,owner,app);
  let result={ready:false,code:'pending'}, flight;
  const status=()=>({...result});
  const identity=g=>g?.id===guild && g?.owner===owner;
  const anchored=channels=>Array.isArray(channels)&&channels.some(c=>c?.id===anchor&&c.guild_id===guild);
  const validChannel=(c,id)=>validId(id) && c?.id===id && c.guild_id===guild && c.type===0 &&
    c.name===NAME && c.topic===TOPIC && exactPrivacy(c,expected);
  const ownMessage=(m,id)=>validId(m?.id) && m.channel_id===id && m.author?.id===app &&
    m.author.bot!==false && (m.application_id==null||m.application_id===app) &&
    (m.guild_id==null||m.guild_id===guild) && Number.isInteger(m.flags);
  const isPanel=(m,id)=>ownMessage(m,id) && !m.webhook_id && (m.flags & (V2|EPHEMERAL))===V2 &&
    panelControls(m.components);
  async function liveOwner() {
    const current=await api('GET','/guilds/'+guild);
    return current?.id===guild && current.owner_id===owner;
  }
  function allows(i,g,root=false) {
    const m=i?.message, d=i?.data;
    if(!result.ready || !identity(g) || i?.type!==3 || i.application_id!==app ||
       i.guild_id!==guild || i.channel_id!==result.channelId || i.member?.user?.id!==owner ||
       i.member.user.bot || !ownMessage(m,result.channelId) || typeof d?.custom_id!=='string' ||
       !d.custom_id.startsWith('mmlic:') || ![2,5].includes(d.component_type))return false;
    if(root===true)return m.id===result.messageId && !m.webhook_id && !(m.flags & EPHEMERAL) &&
      d.component_type===2 && ROOT_IDS.includes(d.custom_id);
    return root===false && m.id!==result.messageId && !!(m.flags & EPHEMERAL) &&
      !ROOT_IDS.includes(d.custom_id) && (m.webhook_id==null||m.webhook_id===app);
  }
  // Defer privately before calling verify. GUILD_CREATE caches the owner,
  // which may be stale after a server transfer. Don't trust that alone.
  async function verify(i,g,root=false) {
    if(!allows(i,g,root))return false;
    const id=result.channelId;
    try {
      const [ok,c]=await Promise.all([liveOwner(),api('GET','/channels/'+id)]);
      return ok && validChannel(c,id) && allows(i,g,root);
    }catch{return false}
  }
  async function provision() {
    let stage='panel_format';
    const stop=code=>({ready:false,code});
    try {
      const view=panel({image});
      if(view?.flags!==V2 || !panelControls(view.components))return stop(stage);
      const body={flags:V2,components:view.components,allowed_mentions:{parse:[]}};
      const raw=JSON.stringify(body);
      if(/MM-[DLR]-[A-Za-z0-9_-]{8,}/i.test(raw))return stop(stage);
      const revision=createHash('sha256').update(raw).digest('hex');
      stage='guild_verify';
      if(!await liveOwner())return stop('owner_mismatch');
      stage='guild_channels';
      const live=await api('GET','/guilds/'+guild+'/channels');
      if(!anchored(live))return stop('anchor_mismatch');

      const prior=state.licenseDesk;
      if(prior!=null && (!validId(prior.channelId) ||
         (prior.messageId!=null&&!validId(prior.messageId))))return stop('invalid_binding');
      const matches=live.filter(c=>c?.name===NAME && c.guild_id===guild);
      if(matches.length>1)return stop('ambiguous_channel');
      let id=prior?.channelId||matches[0]?.id;
      let trusted=!!prior;
      if(!prior && matches.length===1 && !validChannel(matches[0],id))return stop('name_in_use');
      // Do not resurrect an intentionally removed channel or adopt a different
      // channel just because it has the right name.
      if(prior && matches[0]?.id!==id)return stop('bound_channel_missing');
      if(!id) {
        stage='channel_create';
        const c=await api('POST','/guilds/'+guild+'/channels',
          {name:NAME,topic:TOPIC,type:0,permission_overwrites:expected},
          'Create private Midnight Market license desk');
        if(!validId(c?.id) || c.guild_id!==guild || c.type!==0)return stop('channel_response');
        id=c.id;trusted=true;
      }
      stage='channel_read';
      const path='/channels/'+id;
      if(!validChannel(await api('GET',path),id))return stop('channel_privacy');
      if(!prior && trusted) {
        // Checkpoint before the first post so a transient error is recoverable.
        stage='save_channel';state.licenseDesk={channelId:id};await save();
      }

      const messages=path+'/messages';
      let msg;
      if(prior?.messageId){
        stage='panel_read';
        try {msg=await api('GET',messages+'/'+prior.messageId)}
        catch(e){if(e?.status!==404)throw e}
        if(msg && (!isPanel(msg,id)||msg.id!==prior.messageId))return stop('panel_mismatch');
      }
      if(!msg){
        stage='panel_scan';
        const recent=await api('GET',messages+'?limit=50');
        if(!Array.isArray(recent))return stop('panel_response');
        const found=recent.filter(m=>isPanel(m,id));
        if(found.length>1)return stop('ambiguous_panel');
        msg=found[0];
        // Lost state can be recovered only from the app's own exact launch
        // panel in a verified private channel. Never claim a lookalike.
        if(!trusted&&!msg)return stop('name_in_use');
      }
      if(!msg || prior?.revision!==revision || msg.id!==prior?.messageId) {
        stage='before_post';
        if(!await liveOwner() || !validChannel(await api('GET',path),id))return stop('privacy_changed');
        if(msg) {
          stage='panel_update';
          const changed=await api('PATCH',messages+'/'+msg.id,body);
          if(changed?.id!==msg.id)return stop('panel_mismatch');
        } else {
          stage='panel_create';
          msg=await api('POST',messages,{...body,nonce:'ml'+id,enforce_nonce:true});
          if(!validId(msg?.id))return stop('panel_response');
        }
        stage='panel_confirm';
        const check=await api('GET',messages+'/'+msg.id);
        if(!isPanel(check,id) || check.id!==msg.id)return stop('panel_mismatch');
      }
      stage='privacy_confirm';
      if(!validChannel(await api('GET',path),id))return stop('channel_privacy');
      stage='save_panel';
      state.licenseDesk={channelId:id,messageId:msg.id,revision};
      await save();
      return {ready:true,code:'ready',channelId:id,messageId:msg.id};
    }catch(e){
      // The gateway's Error.message contains a URL and Discord response text.
      // Only return fixed stage names plus an HTTP status. Never log raw errors.
      return stop(stage+(Number.isInteger(e?.status)&&e.status>=400&&e.status<=599?'_'+e.status:''));
    }
  }
  function setup(g,appId,channels,botId=appId) {
    if(![app,anchor,guild,owner].every(validId) || new Set([app,anchor,guild,owner]).size!==4 ||
       !identity(g) || appId!==app || botId!==app || !anchored(channels) ||
       typeof api!=='function' || !state || typeof save!=='function' || typeof panel!=='function')
      return Promise.resolve({ready:false,code:'binding_mismatch'});
    if(!flight){
      result={ready:false,code:'checking'};
      flight=provision().then(r=>{result=r;return status()}).finally(()=>{flight=null});
    }
    return flight;
  }
  return {setup,allows,verify,status};
}
module.exports={create};
