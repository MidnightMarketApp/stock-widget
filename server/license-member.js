'use strict';
const {randomBytes,createHmac}=require('node:crypto');
const ID=/^\d{15,22}$/;
const serialFormat=/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
const terms={'30d':'30 days','90d':'90 days','1y':'1 year',lifetime:'Lifetime'};
const prefix='mm-member:';
// A pending key can be delivered privately to its recipient without keeping
// plaintext in the bot state or the database. Only the host knows the secret.
// The serial is also the record version, so rotation invalidates old copies.
function makeIssuer(secret,app,guild){
  if(!ID.test(app)||!ID.test(guild)||typeof secret!=='string'||secret.length<32)throw Error('unconfigured');
  return (target,serial)=>{
    if(!ID.test(target)||!serialFormat.test(serial))throw Error('bad_recipient');
    const message=['midnight-market','member-activation','v1',app,guild,target,serial.toLowerCase()].join('\0');
    return 'MM-L-'+createHmac('sha256',secret).update(message,'utf8').digest('hex').slice(0,32).toUpperCase();
  };
}
const button=(id,label,style=2)=>({type:2,custom_id:prefix+id,label,style});
const buttons=(...components)=>[{type:1,components}];
const entry=()=>({flags:64,components:buttons(button('panel','Account & sync',1))});
const unavailable=()=>({content:'No current license is available for this Discord account. Ask the server owner to check your license.',embeds:[],components:[]});
const timestamp=value=>{const v=Date.parse(value);return Number.isFinite(v)?'<t:'+Math.floor(v/1000)+':D>':'—'};
const card=(title,description,components)=>({content:'',embeds:[{color:0x8d8aff,
  author:{name:'MIDNIGHT MARKET   /   ACCOUNT & SYNC'},title,description,
  footer:{text:'Only you can see this reply. Keep your sign-in code and recovery key private.'}}],components});
function eligible(license,actor){
  return !!(license && license.target===actor && license.enabled===true &&
    ['pending','active'].includes(license.status) && Object.hasOwn(terms,license.term) &&
    (license.term==='lifetime'?license.expires==null:Date.parse(license.expires)>Date.now()));
}
async function respond(action,actor,call,issueKey){
  if(!['panel','claim','code'].includes(action))return unavailable();
  const r=await call('license_member');
  if(r?.error && r.error!=='no_license')throw Error('unavailable');
  const l=r?.license;
  if(!eligible(l,actor))return unavailable();
  const pending=l.status==='pending';
  const back=button('panel','My license');
  const get=button('code','Get sign-in code',1);
  const claim=button('claim','Show my key',1);
  const where='Open **Settings → Account & sync** in your widget.';
  if(action==='claim'&&pending){
    const key=issueKey(actor,l.version);
    // Recheck the current key digest in the database. A changed version, wrong
    // actor or rotated host credential must never return a stale/wrong key.
    const match=await call('license_claim',{version:l.version,key});
    if(match?.ok!==true)return card('This key changed','Reopen My license. If the problem continues, ask the server owner to replace your pending key.',buttons(back));
    return card('Your activation key',where+'\nPaste this into **License key** for your first sign-in.\n\n```\n'+key+'\n```\nOnly your Discord account can activate this license. Get a separate sign-in code when you’re ready.',buttons(get,back));
  }
  if(action==='code'){
    const code='MM-D-'+randomBytes(16).toString('hex').toUpperCase();
    const issued=await call('license_code',{code});
    if(issued?.ok!==true)return unavailable();
    return card('Your one-time sign-in code',where+'\nPaste this into **Discord sign-in code**.\n\n```\n'+code+'\n```\nValid once for up to **5 minutes**. A new code replaces the last one.\n'+
      (issued.first?'Include your activation key on the first sign-in.':'Use your recovery key to unlock an existing encrypted backup.'),
      buttons(...(issued.first?[claim,back]:[back])));
  }
  const plan='**'+terms[l.term]+'**'+(l.expires?'   ·   Ends '+timestamp(l.expires):'   ·   No expiration');
  return card(pending?'Your license is ready':'Your license is active',
    plan+'\n\n'+(pending?'1. Select **Show my key** and paste it into the widget.\n2. Get your private sign-in code.\n3. Save your recovery key before you turn on sync.':
    'Get a new code to sign in on another device. You’ll need your recovery key to unlock your backup.')+'\n\n'+where,
    pending?buttons(claim,button('code','Get sign-in code')):buttons(get));
}
module.exports={makeIssuer,entry,respond,eligible,prefix};
