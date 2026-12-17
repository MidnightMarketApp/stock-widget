'use strict';
// Hosted Discord owner controls. Nothing from a button is a credential, a
// database argument, or a license action until it matches the current screen.
const {randomBytes,randomUUID}=require('node:crypto');
const ui=require('./license-ui.js');
const id=s=>typeof s==='string' && /^\d{15,22}$/.test(s);
const terms=new Set(['30d','90d','1y','lifetime']);
const statuses=new Set(['pending','active','expired','revoked']);
const roots=new Set(['mmlic:issue','mmlic:lookup','mmlic:list']);
const errors=new Set(['no_license','already_active','not_pending','stale','invalid_member',
  'denied','invalid','expired','unavailable','lost_key']);
const fail=code=>{throw Error(code)};
const fullKey=/^MM-L-[A-F0-9]{32}$/;
const validDate=x=>x===null || (typeof x==='string' && x.length<50 && /^\d{4}-\d\d-\d\dT/.test(x) && Number.isFinite(Date.parse(x)));

// Drop all unrecognized fields before rendering or retaining a screen.
// Even a malformed RPC response must not put a secret in the license list.
function license(raw,expected,owner) {
  if(!raw || !id(raw.target) || raw.target!==expected || !terms.has(raw.term) ||
     !statuses.has(raw.status) || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(raw.version) ||
     !(raw.mask===null || (typeof raw.mask==='string' && /^[A-F0-9]{4}$/.test(raw.mask))) ||
     ![raw.issued,raw.activated,raw.expires].every(validDate) ||
     !Number.isSafeInteger(raw.devices) || raw.devices<0 || typeof raw.enabled!=='boolean' ||
     !(raw.issuer===null || id(raw.issuer)))fail('unavailable');
  const {target,term,status,version,mask,issued,activated,expires,devices,enabled,issuer}=raw;
  return {target,term,status,version,mask,issued,activated,expires,devices,enabled,issuer,protected:target===owner};
}

function create({app,guild,owner,channel,call,issueKey,now=Date.now}) {
  if(![app,guild,owner].every(id) || !channel?.allows || !channel.verify || typeof call!=='function')throw Error('invalid setup');
  const screens=new Map();
  const expire=()=>{
    const time=now();
    for(const [nonce,screen] of screens)if(screen.until<=time)screens.delete(nonce);
  };
  const privateReply=(body)=>({...body,flags:64,allowed_mentions:{parse:[]}});
  const deny=async (i,reply,code)=>{
    try{await reply(i,privateReply(ui.error({code})),4)}catch{}
    return true;
  };
  // Build a new, single-use control set on every navigation. Keep no
  // interaction tokens, raw payloads, or license keys in the map.
  function prepare(body,flow){
    if(!flow)return {data:body};
    const nonce=randomBytes(16).toString('base64url');
    const controls=new Map();
    const components=body.components.map(row=>({...row,components:row.components.map(c=>{
      if(!c.custom_id)return c;
      const custom_id=c.custom_id+':'+nonce;
      if(!c.disabled)controls.set(custom_id,c.type);
      return {...c,custom_id};
    })}));
    return {data:{...body,components},nonce,controls,flow};
  }

  async function status(target){
    const r=await call('license_status',{target});
    if(r?.error==='no_license')return null;
    if(!r?.ok)fail(r?.error);
    return license(r.license,target,owner);
  }
  function record(target,item){
    return prepare(ui.status({target,item,allowActions:target!==owner}),{target,item});
  }
  async function list(page){
    if(!Number.isSafeInteger(page)||page<0)fail('stale');
    const r=await call('license_list',{page});
    if(!r?.ok)fail(r?.error);
    if(!Array.isArray(r.licenses)||r.licenses.length>5 || r.page!==page ||
       !Number.isSafeInteger(r.total) || r.total<0)fail('unavailable');
    const items=r.licenses.map(x=>license(x,x?.target,owner));
    return prepare(ui.list({items,page,total:r.total,hasMore:(page+1)*5<r.total}),{page});
  }
  const human=(user,target)=>user?.id===target && !user.bot && !user.system;
  async function member(target,api){
    if(!id(target)||target===app)fail('invalid_member');
    let m;
    try{m=await api('GET','/guilds/'+guild+'/members/'+target)}
    catch(e){fail(e?.status===404?'invalid_member':'unavailable')}
    if(!human(m?.user,target)||m.pending)fail('invalid_member');
  }
  async function issueForm(target,item,api){
    if(target===owner)fail('invalid_member');
    if(item && ['active','pending'].includes(item.status))return record(target,item);
    await member(target,api);
    return prepare(ui.duration({target,item}),{target,item});
  }
  async function submit(flow,api) {
    const {target,term,action,item}=flow;
    const issuing=action==='issue'||action==='reissue';
    const actionName=issuing?'license_issue':action==='rotate'?'license_rotate':'license_revoke';
    if(!id(target)||target===owner||target===app||!['issue','reissue','rotate','revoke'].includes(action)||
       (!issuing && !item) || (issuing && !terms.has(term)))fail('denied');
    const args={target};
    // The DB rejects stale versions and concurrent changes even across restarts.
    if(item)args.version=item.version;
    if(issuing)args.term=term;
    if(action!=='revoke'){
      // Recheck after the review screen. A departed member can still be revoked.
      await member(target,api);
      if(issueKey){
        args.serial=randomUUID();
        args.key=issueKey(target,args.serial);
      }else args.key='MM-L-'+randomBytes(16).toString('hex').toUpperCase();
      if(typeof args.key!=='string'||!fullKey.test(args.key))fail('invalid');
    }
    const r=await call(actionName,args);
    if(!r?.ok)fail(r?.error);
    const updated=license(r.license,target,owner);
    if(action==='revoke')return prepare(ui.result({action,target,item:updated}));
    if(updated.mask!==args.key.slice(-4) || updated.status!=='pending' ||
       (args.serial && updated.version!==args.serial) ||
       updated.term!==(issuing?term:item.term) || !fullKey.test(args.key))fail('lost_key');
    return prepare(ui.issued({target,action,term:updated.term,item:updated,key:args.key}));
  }
  async function next(i,action,flow,api){
    if(action==='issue'||action==='lookup')return prepare(ui.pick({mode:action}),{mode:action});
    if(action==='list')return list(0);
    if(action==='prev'||action==='next')return list(flow.page+(action==='prev'?-1:1));
    if(action==='cancel')return prepare(ui.result({action}));
    if(action.startsWith('status:')){
      const target=action.slice('status:'.length);
      if(!id(target))fail('invalid_member');
      return record(target,await status(target));
    }
    if(action==='member'){
      const {values,resolved}=i.data;
      if(!Array.isArray(values)||values.length!==1||!id(values[0]))fail('invalid_member');
      const target=values[0];
      if(!human(resolved?.users?.[target],target) || !resolved?.members?.[target] ||
         resolved.members[target].pending || target===app)fail('invalid_member');
      if(flow.mode==='issue' && target===owner)fail('invalid_member');
      const item=await status(target);
      return flow.mode==='issue'?issueForm(target,item,api):record(target,item);
    }
    const {target,item}=flow;
    if(!id(target)||target===owner||target===app)fail('denied');
    if(action==='reissue')return issueForm(target,item,api);
    if(action==='confirm')return submit(flow,api);
    if(terms.has(action)){
      const confirm={action:item?'reissue':'issue',target,item,term:action};
      return prepare(ui.confirm(confirm),confirm);
    }
    if((action==='rotate'&&item?.status==='pending')||
       (action==='revoke'&&['pending','active'].includes(item?.status))){
      const confirm={action,target,item,term:item.term};
      return prepare(ui.confirm(confirm),confirm);
    }
    fail('stale');
  }

  async function interact(i,g,reply,api){
    const custom=i?.data?.custom_id;
    if(i?.type!==3||typeof custom!=='string'||!custom.startsWith('mmlic:'))return false;
    // Never let the bot's general error handler log interaction tokens or data.
    try{
      const root=roots.has(custom), ephemeral=(i.message?.flags&64)===64;
      if(i.application_id!==app || i.guild_id!==guild || g?.id!==guild || g.owner!==owner ||
         !id(i.id)||!id(i.channel_id)||!id(i.message?.id)||!i.token||i.member?.user?.id!==owner ||
         root===ephemeral || (root && i.data.component_type!==2) || !channel.allows(i,g,root))return deny(i,reply,'denied');
      expire();
      let action=custom.slice(6),flow=null;
      if(!root){
        const nonce=custom.slice(custom.lastIndexOf(':')+1);
        const screen=screens.get(nonce);
        if(!screen || screen.channel!==i.channel_id || screen.id!==i.message.id ||
           !screen.controls.has(custom)||screen.controls.get(custom)!==i.data.component_type)return deny(i,reply,'expired');
        // Consume before the first await. A double click cannot re-run a write.
        screens.delete(nonce);
        action=action.slice(0,-nonce.length-1);
        flow=screen.flow;
      }
      const token=encodeURIComponent(i.token);
      // A fresh private response for each root click. Only an authenticated,
      // already ephemeral message can ever be edited in place (callback 6).
      if(root)await reply(i,{flags:64},5);
      else await api('POST','/interactions/'+i.id+'/'+token+'/callback',{type:6});
      let screen;
      try{
        if(!await channel.verify(i,g,root))fail('denied');
        screen=await next(i,action,flow,api);
      }catch(e){screen=prepare(ui.error({code:errors.has(e?.message)?e.message:'unavailable'}))}
      const path='/webhooks/'+app+'/'+token+'/messages/@original';
      const payload={content:null,components:[],...screen.data,allowed_mentions:{parse:[]}};
      let message;
      try {message=await api('PATCH',path,payload)}
      catch {
        // Retrying a PATCH is safe. Never repeat the database action or send
        // content to a channel, a DM, a follow-up, or a diagnostic logger.
        if(action==='confirm')await api('PATCH',path,payload);
        return true;
      }
      if(screen.nonce && id(message?.id) && (message.flags&64)===64 &&
         message.channel_id===i.channel_id && (root||message.id===i.message.id)){
        if(screens.size>=64)screens.delete(screens.keys().next().value);
        screens.set(screen.nonce,{channel:i.channel_id,id:message.id,controls:screen.controls,
          until:now()+5*60*1000,flow:screen.flow});
      }
    }catch{}
    return true;
  }
  return {interact};
}
module.exports={create};
