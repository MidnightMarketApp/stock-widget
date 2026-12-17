'use strict';
(()=>{
  const $=id=>document.getElementById(id);
  const key=$('licenseKey'),code=$('discordCode'),form=$('credentials');
  const main=document.querySelector('main');
  const messages={
    denied:'Your sign-in expired or access ended. Sign in again with the licensed Discord account.',
    expired:'This license has expired. Ask the server owner to renew it.',
    revoked:'This license was revoked. Contact the server owner to restore access.',
    no_license:'This Discord account has no active license. Check your account or ask the server owner for a license.',
    license_required:'Enter the MM-L- key issued to this Discord account.',
    bad_code:'Enter the MM-D- sign-in code from Account & sync in Discord.',
    wrong_account:'Sign in with the Discord account that owns this license.',
    unsynced_owner:'This computer has unsynced changes. Sign in with the previous account.',
    discord_failed:'Discord could not verify this account. Check your membership in Midnight Market and try again.',
    discord_port:'Close any other sign-in window and try again, or use a private code.',
    discord_cancelled:'Discord sign-in canceled.',
    discord_expired:'That sign-in request expired. Start a new one.',
    discord_unavailable:'Discord sign-in is unavailable. Try again or use a private sign-in code.',
    discord_recovery:'Discord could not unlock your backup. Sign in with a private code instead.',
    offline:'Connect to the internet so Midnight Market can verify your license.',
    unavailable:'The license service is unavailable. Check your connection and try again.',
    locked:'Secure storage is unavailable. Unlock your device and try again.',
    configuration:'Account setup is unavailable. Check for an update or contact the server owner.',
    busy:'Another check is in progress. Try again in a moment.',
    update_failed:'Could not check for updates. Check your connection and try again.',
    updated:'Update installed. Restarting Midnight Market…',
    up_to_date:'You have the latest version.'
  };
  let pending='',manual=false,poll,granted=false;
  let current={stage:'checking'};
  const normalize=input=>input.value.trim().toUpperCase();
  function clear(){
    key.value=code.value='';
    for(const field of [key,code])field.removeAttribute('aria-invalid');
  }
  function explain(error){
    // Never echo a remote message, credential or arbitrary IPC exception.
    $('error').textContent=error?(Object.hasOwn(messages,error)?messages[error]:messages.unavailable):'';
  }
  function show(title,description){
    $('title').textContent=title;
    $('description').textContent=description;
    main.scrollTop=0;
  }
  function render(state){
    clearTimeout(poll);
    current=state;
    const {stage,error,hasSession}=state;
    const storage=stage==='unconfigured'||error==='locked'||error==='configuration';
    const waiting=stage==='checking'||stage==='granted'||stage==='browser';
    const enter=!waiting&&!storage&&!hasSession;
    form.hidden=!enter;
    $('activation').hidden=manual;
    $('privateCode').hidden=$('firstUse').hidden=!manual;
    $('retry').hidden=waiting||enter;
    $('logout').hidden=waiting||storage||!hasSession;
    $('cancel').hidden=stage!=='browser';
    $('cancel').disabled=false;
    $('update').disabled=waiting;
    if(!enter&&stage!=='browser'&&stage!=='checking')clear();
    explain(error);
    if(stage==='granted'){
      granted=true;
      show('License verified','Opening Midnight Market…');
    }else if(stage==='checking'){
      show('Checking your license…','');
      poll=setTimeout(()=>run('state'),900);
    }else if(stage==='browser'){
      show('Continue in your browser','Authorize Midnight Market with your licensed Discord account, then come back here. The request expires in three minutes.');
      $('cancel').focus();
    }else if(storage){
      show('Unable to verify access','Your local data is still on this computer.');
      if(!error)explain('configuration');
    }else if(hasSession){
      show('Verify your license','Your data stays on this computer. Retry the check or sign out and reconnect with the same Discord account.');
    }else if(manual){
      show('Use a private code','Run /mystocks in Midnight Market and choose Account & sync → Get sign-in code. Codes expire in five minutes.');
    }else{
      show('Activate your license','Run /mystocks in the Midnight Market Discord. Choose Account & sync → Show my key, then paste your key below.');
    }
  }
  async function run(operation,args={}){
    if(pending||granted)return;
    pending=operation;
    clearTimeout(poll);
    const previous=current;
    $('update').disabled=true;
    if(operation==='discord_login'){
      render({stage:'browser'});
    }else{
      render({stage:'checking'});
      clearTimeout(poll);
      if(operation==='update')show('Checking for updates…','');
      if(operation==='signin')show('Verifying your code…','');
    }
    let result;
    try{result=await window.license(operation,args)}
    catch{result={...previous,error:'unavailable'}}
    finally{pending=''}
    if(!result?.stage){
      const fallback=previous.stage==='checking'?{stage:'unconfigured'}:previous;
      result={...fallback,error:result?.error||(operation==='update'?'update_failed':'unavailable')};
    }
    if(result.error==='unavailable'&&result.stage==='checking')result={...result,stage:'unconfigured'};
    if(operation==='signin'&&result.error==='denied')code.value='';
    if(operation==='logout'){clear();manual=false}
    render(result);
  }
  function invalid(field,reason){
    field.setAttribute('aria-invalid','true');
    explain(reason);
    field.focus();
    field.select();
  }
  form.onsubmit=e=>{
    e.preventDefault();
    if(pending||form.hidden)return;
    const license=normalize(key);
    if((!manual||license)&&!/^MM-L-[A-F0-9]{32}$/.test(license))return invalid(key,'license_required');
    if(!manual)return run('discord_login',{key:license});
    const ticket=normalize(code);
    if(!/^MM-D-[A-F0-9]{32}$/.test(ticket))return invalid(code,'bad_code');
    return run('signin',{key:license,code:ticket});
  };
  for(const field of [key,code])field.oninput=()=>{
    field.removeAttribute('aria-invalid');
    explain('');
  };
  function changeMode(useCode){
    if(pending||form.hidden)return;
    code.value='';
    manual=useCode;
    render({...current,error:''});
    (manual?code:key).focus();
  }
  $('manual').onclick=()=>changeMode(true);
  $('back').onclick=()=>changeMode(false);
  $('returning').onclick=()=>run('discord_login',{key:''});
  $('retry').onclick=()=>run('retry');
  $('logout').onclick=()=>run('logout');
  $('update').onclick=()=>run('update');
  $('quit').onclick=async()=>{
    $('quit').disabled=true;
    clear();
    try{await window.license('quit')}
    catch{explain('unavailable')}
    finally{$('quit').disabled=false}
  };
  $('cancel').onclick=async()=>{
    if(pending!=='discord_login'||$('cancel').disabled)return;
    $('cancel').disabled=true;
    // Only the original authorization promise settles the visible result.
    try{await window.license('discord_cancel')}
    catch{if(pending==='discord_login')$('cancel').disabled=false}
  };
  document.addEventListener('keydown',event=>{
    if(event.key==='Escape'&&!event.repeat&&!event.isComposing){
      if(pending==='discord_login')$('cancel').click();
      else if(manual)changeMode(false);
    }
  });
  window.addEventListener('pagehide',clear);
  run('state');
})();
