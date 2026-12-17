'use strict';
// Hosted only. OAuth never uses a widget-supplied Discord ID, app, redirect or origin.
// No login material enters bot state, Discord messages, request URLs here or logs.
const {randomBytes,createHmac}=require('node:crypto');
const fs=require('node:fs'),path=require('node:path');
const {eligible}=require('./license-member.js');
const redirect='http://127.0.0.1:48672/discord/callback';
const api='https://discord.com/api/v10';
const id=x=>typeof x==='string'&&/^\d{15,22}$/.test(x);
const hex=x=>typeof x==='string'&&/^[a-f0-9]{64}$/.test(x);
const uuid=x=>typeof x==='string'&&/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(x);
const random=()=>randomBytes(32).toString('hex');
const fail=error=>({error});
function create(env,dir,request=fetch,now=Date.now){
  const {MM_TOOLS_APP:app,MM_TOOLS_ANCHOR:anchor,MM_TOOLS_URL:url,MM_TOOLS_SECRET:bot,
    MM_TOOLS_APIKEY:apikey,MM_DISCORD_GUILD:guild,MM_UNLOCK_MASTER:master,DISCORD_TOKEN:token}=env;
  const ready=id(app)&&id(anchor)&&id(guild)&&token&&apikey&&bot?.length>=32&&hex(master)&&
    /^https:\/\/[a-z0-9]{16,32}\.supabase\.co\/rest\/v1\/rpc\/mm_owner_tools$/.test(url);
  const folder=path.join(dir,'discord-unlock-v1');
  const pending=new Map();
  function derive(uid,version,salt){
    return createHmac('sha256',Buffer.from(master,'hex'))
      .update(['midnight/discord-unlock/v1',app,guild,uid,version,salt].join('/')).digest('hex');
  }
  function file(uid){return path.join(folder,uid+'.json')}
  // A release probe checks the real application's registered callback without
  // issuing codes, contacting a member, reading a vault, or exposing secrets.
  let probe,refreshAt=0;
  async function readiness(){
    if(!ready)return {ready:false,reason:'configuration'};
    if(probe&&now()<refreshAt)return probe;
    refreshAt=now()+60000;
    probe=(async()=>{
      try{fs.accessSync(dir,fs.constants.W_OK)}
      catch{return {ready:false,reason:'storage'}}
      try{
        const current=await get(api+'/applications/@me',{headers:{Authorization:'Bot '+token.trim()}});
        if(current.id!==app)return {ready:false,reason:'application'};
        if(!Array.isArray(current.redirect_uris))return {ready:false,reason:'unverified'};
        if(!current.redirect_uris.includes(redirect))return {ready:false,reason:'redirect'};
        return {ready:true};
      }catch{return {ready:false,reason:'unverified'}}
    })();
    return probe;
  }
  function read(uid,version){
    let record;
    try{record=JSON.parse(fs.readFileSync(file(uid),'utf8'))}
    catch(e){if(e.code==='ENOENT')return null;throw e}
    if(record.version!==version)return null;
    if(!hex(record.salt)||!validBox(record.box))throw Error('invalid');
    return record;
  }
  // 12-byte IV + 32-byte encrypted vault key + 16-byte authentication tag.
  const validBox=x=>typeof x==='string'&&/^[0-9a-f]{120}$/.test(x);
  function write(uid,record){
    fs.mkdirSync(folder,{recursive:true,mode:0o700});
    const tmp=file(uid)+'.'+random()+'.tmp';
    try{
      fs.writeFileSync(tmp,JSON.stringify(record),{mode:0o600,flag:'wx',flush:true});
      fs.renameSync(tmp,file(uid));
    }finally{try{fs.unlinkSync(tmp)}catch{}}
  }
  async function get(url,opts){
    const r=await request(url,{...opts,signal:AbortSignal.timeout(5000),redirect:'error',credentials:'omit',cache:'no-store'});
    if(!r.ok||r.redirected)throw Error('unavailable');
    return r.json();
  }
  async function identity(code,verifier){
    const body=new URLSearchParams({grant_type:'authorization_code',client_id:app,code,
      redirect_uri:redirect,code_verifier:verifier});
    const access=await get('https://discord.com/api/oauth2/token',{method:'POST',
      headers:{'Content-Type':'application/x-www-form-urlencoded'},body});
    if(access.token_type!=='Bearer'||!access.access_token)return null;
    const me=await get(api+'/oauth2/@me',{headers:{Authorization:'Bearer '+access.access_token}});
    const uid=me.user?.id;
    if(me.application?.id!==app||!Array.isArray(me.scopes)||!me.scopes.includes('identify')||
       !id(uid)||me.user.bot)return null;
    const member=await get(api+'/guilds/'+guild+'/members/'+uid,{headers:{Authorization:'Bot '+token.trim()}});
    return member.user?.id===uid&&!member.user.bot&&!member.pending?uid:null;
  }
  const call=(actor,action,fields={})=>get(url,{method:'POST',headers:{apikey,'Content-Type':'application/json'},
    body:JSON.stringify({args:{action,app,anchor,guild,actor,bot,...fields}})});
  async function license(uid){
    const {license:l}=await call(uid,'license_member');
    return eligible(l,uid)&&uuid(l.version)?l:null;
  }
  async function run(p){
    if(!ready)return fail('discord_unavailable');
    if(p.op==='config')return {app};
    if(p.op==='finish'){
      if(!hex(p.ticket))return fail('discord_expired');
      const entry=pending.get(p.ticket);
      pending.delete(p.ticket);
      if(!entry||entry.until<=now())return fail('discord_expired');
      const {uid,version,salt}=entry;
      const current=await license(uid);
      if(current?.status!=='active'||current.version!==version||entry.until<=now())return fail('discord_expired');
      // A newer completed change invalidates all outstanding settings screens.
      if((read(uid,version)?.salt??null)!==entry.previous)return fail('discord_expired');
      if(p.enabled===true&&validBox(p.box))write(uid,{version,salt,box:p.box});
      else if(p.enabled===false)fs.rmSync(file(uid),{force:true});
      else return fail('discord_failed');
      for(const [key,value] of pending)if(value.uid===uid)pending.delete(key);
      return {uid,enabled:p.enabled};
    }
    if(!['login','manage'].includes(p.op)||typeof p.code!=='string'||!/^[-A-Za-z0-9._~]{8,512}$/.test(p.code)||
       !hex(p.verifier))return fail('discord_failed');
    const uid=await identity(p.code,p.verifier);
    if(!uid)return fail('discord_failed');
    const l=await license(uid);
    if(!l)return fail('no_license');
    const version=l.version;
    if(p.op==='manage'){
      if(l.status!=='active')return fail('license_required');
      const previous=read(uid,version)?.salt??null;
      for(const [key,value] of pending)if(value.until<=now()||value.uid===uid)pending.delete(key);
      if(pending.size>=256)return fail('discord_unavailable');
      const ticket=random(),salt=random();
      pending.set(ticket,{uid,version,salt,previous,until:now()+120000});
      return {uid,enabled:!!previous,version,ticket,key:derive(uid,version,salt)};
    }
    if(l.status==='pending'&&p.activating!==true)return fail('license_required');
    const code='MM-D-'+randomBytes(16).toString('hex').toUpperCase();
    const issued=await call(uid,'license_code',{code});
    if(issued.ok!==true||issued.first!==(l.status==='pending'))return fail('discord_expired');
    const result={uid,code};
    if(!issued.first){
      // A reissue after revocation must never inherit an earlier opt-in.
      const current=await license(uid);
      if(current?.status!=='active'||current.version!==version)return fail('discord_expired');
      const saved=read(uid,version);
      if(saved)result.unlock={version,key:derive(uid,version,saved.salt),box:saved.box};
    }
    return result;
  }
  let active=0,windowStart=now(),count=0;
  return async function handle(req,res){
    const reply=(status,data)=>{
      res.writeHead(status,{'Content-Type':'application/json','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});
      res.end(JSON.stringify(data));
    };
    if(req.method==='GET'&&req.url==='/desktop/discord')return reply(200,await readiness());
    if(req.method!=='POST'||req.url!=='/desktop/discord'||req.headers.origin||
       req.headers['content-type']!=='application/json')return reply(400,fail('discord_failed'));
    if(now()-windowStart>=60000){count=0;windowStart=now()}
    if(active>=12||++count>120)return reply(429,fail('discord_unavailable'));
    active++;
    try{
      let body='';
      req.setTimeout(10000,()=>req.destroy());
      req.setEncoding('utf8');
      for await(const chunk of req){
        body+=chunk;
        if(body.length>2048)return reply(413,fail('discord_failed'));
      }
      return reply(200,await run(JSON.parse(body)));
    }catch{return reply(400,fail('discord_failed'))}
    finally{active--}
  };
}
module.exports={create};
