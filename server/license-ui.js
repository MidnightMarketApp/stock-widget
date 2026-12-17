'use strict';

// The only persistent message is panel(). Every other builder is for the
// original deferred private interaction. The host checks staff membership,
// scopes each click to the caller and adds its nonce to these component IDs.
const terms = Object.freeze({'30d':'30 days','90d':'90 days','1y':'1 year',lifetime:'Lifetime'});
const colors = {iris:0xa99eff, mint:0x79f3db, gold:0xfac974, rose:0xff829e, muted:0x96a2c9};
const badges = {
  pending:['🟡','Pending',colors.gold],
  active:['🟢','Active',colors.mint],
  expired:['⚪','Expired',colors.muted],
  revoked:['🔴','Revoked',colors.rose]
};
const validId = id=>typeof id==='string' && /^\d{15,22}$/.test(id);
const member = id=>'<@'+id+'>';
const validTerm = t=>typeof t==='string' && Object.hasOwn(terms,t);
const code = text=>'`'+text+'`';
const row = (...components)=>({type:1,components});
const button = (id,label,style=2,emoji)=>({type:2,custom_id:'mmlic:'+id,label,style,...(emoji?{emoji:{name:emoji}}:{})});
const cancel = ()=>button('cancel','Cancel');
const field = (name,value,inline=true)=>({name,value,inline});
function card(title,description,components=[],{color=colors.iris,section='License desk',fields=[],footer}={}){
  return {allowed_mentions:{parse:[]},components,
    embeds:[{color,author:{name:'MIDNIGHT MARKET   /   '+section.toUpperCase()},title,description,
      ...(fields.length?{fields}:{}),...(footer?{footer:{text:footer}}:{})}]};
}

// Discord Components V2 places the artwork and action row in a single card.
// Never interpolate user input, server state or license records into this post.
function panel({image}={}){
  const hero=typeof image==='string' && image.length<=2048 &&
    (/^https:\/\/[a-z0-9.-]+\/[^\s<>]+$/i.test(image)||/^attachment:\/\/[A-Za-z0-9_.-]+$/.test(image));
  const heading=hero?'Widget access':'Midnight Market · License desk';
  const body='### '+heading+'\nChoose who can sync their portfolio and how long their access lasts.\n\n'+
    Object.values(terms).map(code).join('  ')+
    '\n-# Staff only · Replies are private. Members collect their own keys through `/mystocks`.';
  const components=[
    ...(hero?[{type:12,items:[{media:{url:image},description:'Midnight Market · License desk. A crystal key above the northern lights.'}]}]:[]),
    {type:10,content:body},{type:14,divider:true,spacing:1},
    row(button('issue','Issue key',1,'🔑'),button('lookup','Find member'),button('list','All licenses'))
  ];
  return {flags:32768,allowed_mentions:{parse:[]},components:[{type:17,accent_color:colors.iris,components}]};
}

function pick({mode}={}){
  if(mode!=='issue' && mode!=='lookup')return error({code:'invalid'});
  const issue=mode==='issue';
  const select={type:5,custom_id:'mmlic:member',placeholder:'Search this server for a member',min_values:1,max_values:1};
  return card(issue?'Who needs a key?':'Find a member',
    issue?'Select one person. Only their Discord account can use this key.':
      'Check their license, activation date and device count.',
    [row(select),row(cancel())],{section:issue?'New key   ·   1 of 3':'Member lookup'});
}

function duration({target}={}){
  if(!validId(target))return error({code:'invalid_member'});
  return card('Choose a duration','How long should '+member(target)+' have access?\n\n'+
    'Timed access starts when you issue the key. Lifetime access lasts until you revoke it.',
    [row(...Object.entries(terms).map(([id,label])=>button(id,label,1))),row(cancel())],
    {section:'New key   ·   2 of 3',footer:'Review the details before issuing the key.'});
}

function stamp(value,style='f'){
  const time = typeof value==='string' ? Math.floor(Date.parse(value)/1000) : NaN;
  return Number.isSafeInteger(time) && time>0 ? '<t:'+time+':'+style+'>' : null;
}
function mask(item){
  if(typeof item?.mask==='string' && /^[A-F0-9]{4}$/i.test(item.mask))return code('•••• '+item.mask.toUpperCase());
  return item?.protected?'Owner license':'Unavailable';
}
function deadline(item){
  if(item?.term==='lifetime')return 'No expiration';
  return stamp(item?.expires) || 'Unavailable';
}
function validItem(item,target){
  return !!item && validId(target) && item.target===target && validTerm(item.term) &&
    typeof item.status==='string' && Object.hasOwn(badges,item.status);
}
function confirm({action,target,term,item}={}){
  if(!validId(target))return error({code:'invalid_member'});
  if(action==='issue'||action==='reissue'){
    if(!validTerm(term))return error({code:'invalid'});
    return card('Issue this license?','Only '+member(target)+' can activate this key. They can collect it privately using `/mystocks`.',
      [row(button('confirm','Issue key',3,'🔑'),cancel())],{section:'New key   ·   3 of 3',
        fields:[field('Member ID',code(target)),field('Duration',terms[term])],
        footer:term==='lifetime'?'Access continues until revoked.':'The license starts when you confirm.'});
  }
  if(!validItem(item,target)||item.protected===true)return error({code:'invalid'});
  const fields=[field('Current key',mask(item)),field('Duration',terms[item.term])];
  if(action==='rotate' && item.status==='pending'){
    return card('Replace this unused key?',
      'The old key for '+member(target)+' will stop working immediately. They can collect the new key using `/mystocks`.',
      [row(button('confirm','Replace key',1),cancel())],{color:colors.gold,section:'Replacement',fields:[...fields,field('Original end date',deadline(item),false)]});
  }
  if(action==='revoke' && ['pending','active'].includes(item.status)){
    return card('Revoke this license?',
      member(target)+' will lose sync access and all devices will be signed out. Local portfolios and encrypted backups will remain in place.',
      [row(button('confirm','Revoke license',4),cancel())],{color:colors.rose,section:'Revoke access',fields,footer:'Restoring access requires a new license.'});
  }
  return error({code:'stale'});
}

// Only this builder can display a full license. Bind it to the recipient and
// the server's masked receipt. Keep it out of URLs, component IDs and logs.
function issued({action,target,item,term,key}={}){
  if(!validItem(item,target) || item.status!=='pending' || item.protected ||
    (term && item.term!==term) || typeof key!=='string' || !/^MM-L-[0-9A-F]{32}$/.test(key) ||
    typeof item.mask!=='string' || item.mask!==key.slice(-4))return error({code:'lost_key'});
  const replacement=action==='rotate';
  return card(replacement?'Replacement key ready':'License issued',
    'Only '+member(target)+' can use this key. They can collect it directly in Discord.\n\n'+
    '```\n'+key+'\n```',
    [],{color:colors.mint,section:'Private delivery',
      fields:[field('Duration',terms[item.term]),field('Expires',deadline(item)),
        field('First sign-in for the member','1. Run `/mystocks` → **Account & sync** in this server.\n2. Select **Show my key**. Paste it into the widget under **Settings → Account & sync**.\n3. Select **Get sign-in code** in Discord. Enter it in the widget within five minutes.',false)],
      footer:'This is your only full view of the key. Keep it private.'});
}

function list({items=[],page=0,hasMore=false,total}={}){
  if(!Number.isSafeInteger(page)||page<0||!Array.isArray(items)||items.length>5||
    !items.every(item=>validItem(item,item?.target))||new Set(items.map(i=>i.target)).size!==items.length)
    return error({code:'unavailable'});
  const pages=Number.isSafeInteger(total) && total>=page*5+items.length ? Math.max(1,Math.ceil(total/5)) : null;
  const section='Licenses   ·   Page '+(page+1)+(pages?' of '+pages:'');
  const text=items.map((item,i)=>{
    const [dot,label]=badges[item.status];
    const when=stamp(item.expires,'R');
    const tail=when && item.status!=='revoked' ? '  ·  '+(item.status==='expired'?'ended ':'ends ')+when : '';
    return code(i+1)+'  '+member(item.target)+'  ·  '+mask(item)+'\n'+dot+'  **'+label+'**  ·  '+terms[item.term]+tail;
  });
  const actions=[];
  if(items.length)actions.push(row(...items.map((item,i)=>button('status:'+item.target,String(i+1)))));
  actions.push(row(...(page>0?[button('prev','Previous')]:[]),...(hasMore?[button('next','Next')]:[]),button('cancel','Close')));
  return card(items.length?'All licenses'+(pages?'  ·  '+total:''):'No licenses on this page',
    text.join('\n\n') || (page?'Go back to the previous page.':'Choose **Issue key** at the desk to get started.'),
    actions,{section,footer:items.length?'Choose a number to open that license.':undefined});
}

function status({target,item,allowActions=true}={}){
  if(!validId(target))return error({code:'invalid_member'});
  const canChange=allowActions===true && !item?.protected;
  if(item===null){
    return card('No license on file',member(target)+' has no recorded license.',
      [row(...(canChange?[button('reissue','Issue key',1)]:[]),button('cancel','Close'))],{section:'Member lookup'});
  }
  if(!validItem(item,target))return error({code:'unavailable'});
  const [dot,label,color]=badges[item.status];
  const buttons=[];
  if(canChange){
    if(item.status==='pending')buttons.push(button('rotate','Replace key',1));
    if(item.status==='pending'||item.status==='active')buttons.push(button('revoke','Revoke',4));
    else buttons.push(button('reissue','Issue new key',1));
  }
  const devices=Number.isSafeInteger(item.devices)&&item.devices>=0?String(item.devices):'Unavailable';
  const issuedAt=stamp(item.issued),issuer=validId(item.issuer)?member(item.issuer):null;
  const fields=[field('License key',mask(item)),field('Duration',terms[item.term]),field('Devices',devices),
    field(issuedAt?'Issued':'Issued by',[issuedAt,issuer].filter(Boolean).join(' by ')||'Unavailable',false),
    field('Activated',stamp(item.activated)||'Not activated'),field(item.status==='revoked'?'Original end date':item.status==='expired'?'Expired':'Expires',deadline(item))];
  return card(dot+'  '+label+' license',member(target)+'  ·  '+code(target),
    [row(...buttons,button('cancel','Close'))],{section:'Member access',fields,color,
      footer:!canChange?'Read only. Manage the owner account through /mystocks.':
        item.status==='pending'?'The member can use /mystocks → Account & sync → Show my key until activation.':undefined});
}

function result({action,target}={}){
  if(action==='cancel')return card('Desk closed','No changes were made.',[],{color:colors.muted});
  if(action==='revoke' && validId(target))return card('License revoked',
    'Sync access ended for '+member(target)+'. All devices were signed out. Local portfolios and backups are unchanged.',[],{color:colors.rose});
  return error({code:'invalid'});
}

const problems={
  denied:['Access restricted','This control is available only to authorized staff in the private license channel.'],
  no_license:['No license found','Check the member or choose **Issue key** to create their first license.'],
  invalid:['Check your selection','Start again at the license desk and select a member and a duration.'],
  already_active:['Existing license','Use **Find member** to check their current license before making changes.'],
  not_pending:['Key already used or inactive','Only unused keys can be replaced. Use **Find member** to check this license.'],
  stale:['License changed','Open the member’s license again and review its current status.'],
  invalid_member:['Member unavailable','Select a current server member. Bot accounts cannot receive keys.'],
  unavailable:['Couldn’t verify the license','Check **Find member** before trying again. The last request may have completed.'],
  expired:['This control has expired','Start again from the private license desk.'],
  lost_key:['Check the issued key','Use **Find member** to verify the license. A member can get a pending key with `/mystocks` → **Account & sync → Show my key**.']
};
function error({code:reason}={}){
  const [title,text]=typeof reason==='string' && Object.hasOwn(problems,reason)?problems[reason]:problems.unavailable;
  return card(title,text,[],{color:colors.gold});
}

module.exports={terms,panel,pick,duration,confirm,issued,list,status,result,error};
