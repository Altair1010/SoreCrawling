const fs=require('fs');
const cp=require('child_process');
const {config,ensure,sanitizedChildEnv}=require('./lib');

ensure();
const cfg=config();

function buildNativeEdgeArgs(profileDir,url){
  if(!profileDir)throw new Error('PROFILE_DIR_REQUIRED');
  if(!url)throw new Error('LOGIN_URL_REQUIRED');
  return [
    '--user-data-dir='+profileDir,
    '--profile-directory=Default',
    '--new-window',
    '--no-first-run',
    '--no-default-browser-check',
    url
  ];
}

function launchNativeEdgeLogin({profileDir,url,label='browser',beforeLaunch=null,afterExit=null}){
  fs.mkdirSync(profileDir,{recursive:true});
  if(typeof beforeLaunch==='function')beforeLaunch();

  const args=buildNativeEdgeArgs(profileDir,url);

  console.log('Opening native Microsoft Edge for '+label+' login.');
  console.log('This bootstrap is intentionally not controlled by Playwright. Complete login normally, then close this dedicated Edge window.');

  return new Promise((resolve,reject)=>{
    let settled=false;
    const child=cp.spawn(cfg.edgeExecutable,args,{
      stdio:'inherit',
      windowsHide:false,
      env:sanitizedChildEnv()
    });
    const finish=(err,code)=>{
      if(settled)return;
      settled=true;
      try{if(typeof afterExit==='function')afterExit();}catch{}
      if(err)reject(err);else resolve(code);
    };
    child.once('error',e=>finish(e,null));
    child.once('exit',code=>finish(null,code));
  });
}

module.exports={buildNativeEdgeArgs,launchNativeEdgeLogin};
