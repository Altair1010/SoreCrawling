const fs=require('fs');
const path=require('path');
const crypto=require('crypto');
const childProcess=require('child_process');

const ROOT=__dirname;
const APP_ROOT=path.resolve(ROOT,'..');
const WINDOWS_DURABLE_MOVE=path.join(ROOT,'native','sorc-durable-move.exe');

function parseDotEnv(file=path.join(APP_ROOT,'.env')){
  const out={};
  if(!fs.existsSync(file))return out;
  const lines=fs.readFileSync(file,'utf8').split(/\r?\n/);
  for(const line of lines){
    const t=line.trim();
    if(!t||t.startsWith('#'))continue;
    const eq=t.indexOf('=');
    if(eq<=0)continue;
    const key=t.slice(0,eq).trim();
    if(!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key))continue;
    let value=t.slice(eq+1).trim();
    if(value.length>=2&&((value.startsWith('"')&&value.endsWith('"'))||(value.startsWith("'")&&value.endsWith("'")))){
      value=value.slice(1,-1);
    }
    out[key]=value;
  }
  return out;
}
function envValue(key,file=path.join(APP_ROOT,'.env')){
  if(process.env[key]!==undefined)return process.env[key];
  return parseDotEnv(file)[key];
}
const SAFE_CHILD_KEYS=[
  'PATH','Path','PATHEXT','SYSTEMROOT','SystemRoot','WINDIR','COMSPEC',
  'TEMP','TMP','USERPROFILE','HOME','HOMEDRIVE','HOMEPATH',
  'LOCALAPPDATA','APPDATA','PROGRAMDATA','PROGRAMFILES','ProgramFiles',
  'PROGRAMFILES(X86)','ProgramFiles(x86)','PROCESSOR_ARCHITECTURE',
  'NUMBER_OF_PROCESSORS','USERNAME','USERDOMAIN'
];
function sanitizedChildEnv(extra={},prefixes=[]){
  const out={};
  for(const key of SAFE_CHILD_KEYS){
    if(process.env[key]!==undefined)out[key]=process.env[key];
  }
  for(const [key,value] of Object.entries(process.env)){
    if(prefixes.some(prefix=>key.startsWith(prefix)))out[key]=value;
  }
  for(const [key,value] of Object.entries(extra)){
    if(value!==undefined&&value!==null)out[key]=String(value);
  }
  return out;
}

function ensure(){
  for(const d of [
    'queue/pending','queue/running','queue/done','queue/failed','queue/blocked',
    'outputs','outputs/Twitter','outputs/Threads','outputs/Facebook','outputs/LinkedIn',
    'logs','profiles/edge','profiles/linkedin-edge','profiles/twitter-edge','state','state/checkpoints'
  ])fs.mkdirSync(path.join(ROOT,d),{recursive:true});
}
function config(){return JSON.parse(fs.readFileSync(path.join(ROOT,'config.json'),'utf8'));}
function id(){return new Date().toISOString().replace(/[-:.TZ]/g,'').slice(0,14)+'-'+crypto.randomBytes(3).toString('hex');}
function syncFilePath(p){
  let fd;
  try{
    fd=fs.openSync(p,'r+');
    fs.fsyncSync(fd);
    return true;
  }finally{
    if(fd!==undefined)try{fs.closeSync(fd);}catch{}
  }
}
function syncBarrierFile(dir){
  fs.mkdirSync(dir,{recursive:true});
  const barrier=path.join(dir,'.sorc-durability-barrier');
  let fd;
  try{
    fd=fs.openSync(barrier,fs.existsSync(barrier)?'r+':'w+');
    fs.writeSync(fd,Buffer.from('.'),0,1,0);
    fs.ftruncateSync(fd,1);
    fs.fsyncSync(fd);
    return barrier;
  }finally{
    if(fd!==undefined)try{fs.closeSync(fd);}catch{}
  }
}
function syncDirectoryMetadata(dir){
  let fd;
  try{
    fd=fs.openSync(dir,'r');
    fs.fsyncSync(fd);
    return {mode:'directory-fsync',dir};
  }catch(e){
    if(process.platform==='win32'&&(e?.code==='EPERM'||e?.code==='EINVAL'||e?.code==='EISDIR')){
      const barrier=syncBarrierFile(dir);
      return {mode:'windows-barrier-file',dir,barrier};
    }
    throw e;
  }finally{
    if(fd!==undefined)try{fs.closeSync(fd);}catch{}
  }
}
function windowsDurableMove(src,dst){
  if(!fs.existsSync(WINDOWS_DURABLE_MOVE)){
    const e=new Error('WINDOWS_DURABLE_MOVE_HELPER_MISSING '+WINDOWS_DURABLE_MOVE);
    e.code='WINDOWS_DURABLE_MOVE_HELPER_MISSING';
    throw e;
  }
  const r=childProcess.spawnSync(WINDOWS_DURABLE_MOVE,[src,dst],{
    windowsHide:true,
    encoding:'utf8',
    timeout:30000
  });
  if(r.error)throw r.error;
  if(r.status!==0){
    const detail=String(r.stderr||r.stdout||'').trim();
    const e=new Error('WINDOWS_DURABLE_MOVE_FAILED'+(detail?' '+detail:''));
    e.code='WINDOWS_DURABLE_MOVE_FAILED';
    throw e;
  }
  return {mode:'windows-movefileex-write-through',helper:WINDOWS_DURABLE_MOVE};
}
function durableRename(src,dst,hooks={}){
  let nativeBarrier=null;
  if(process.platform==='win32')nativeBarrier=windowsDurableMove(src,dst);
  else fs.renameSync(src,dst);
  if(typeof hooks.afterRename==='function')hooks.afterRename({src,dst,nativeBarrier});
  syncFilePath(dst);
  const dirs=[...new Set([path.dirname(src),path.dirname(dst)])];
  const barriers=[];
  if(nativeBarrier)barriers.push(nativeBarrier);
  barriers.push(...dirs.map(syncDirectoryMetadata));
  if(typeof hooks.afterDurabilityBarrier==='function')hooks.afterDurabilityBarrier({src,dst,barriers});
  return barriers;
}
function atomicWriteText(p,text){
  fs.mkdirSync(path.dirname(p),{recursive:true});
  const tmp=path.join(path.dirname(p),'.'+path.basename(p)+'.tmp-'+process.pid+'-'+crypto.randomBytes(5).toString('hex'));
  let fd;
  try{
    fd=fs.openSync(tmp,'wx');
    fs.writeFileSync(fd,text,'utf8');
    fs.fsyncSync(fd);
  }finally{
    if(fd!==undefined)try{fs.closeSync(fd);}catch{}
  }
  try{
    durableRename(tmp,p);
  }catch(e){
    try{fs.rmSync(tmp,{force:true});}catch{}
    throw e;
  }
}
function writeJson(p,o){atomicWriteText(p,JSON.stringify(o,null,2));}
function readJson(p){return JSON.parse(fs.readFileSync(p,'utf8'));}
function qdir(s){return path.join(ROOT,'queue',s);}
function list(s){ensure();return fs.readdirSync(qdir(s)).filter(x=>x.endsWith('.json')).sort();}
function moveJob(file,from,to,patch={},hooks={}){
  const src=path.join(qdir(from),file),dst=path.join(qdir(to),file);
  if(!fs.existsSync(src)){
    const e=new Error('QUEUE_SOURCE_MISSING '+from+'/'+file);
    e.code='QUEUE_SOURCE_MISSING';
    throw e;
  }
  if(fs.existsSync(dst)){
    const e=new Error('QUEUE_DESTINATION_EXISTS '+to+'/'+file);
    e.code='QUEUE_DESTINATION_EXISTS';
    throw e;
  }
  const j={...readJson(src),...patch};
  writeJson(src,j);
  if(typeof hooks.beforeRename==='function')hooks.beforeRename({src,dst,job:j});
  durableRename(src,dst,{
    afterRename:()=>{if(typeof hooks.afterRename==='function')hooks.afterRename({src,dst,job:j});},
    afterDurabilityBarrier:({barriers})=>{if(typeof hooks.afterDurabilityBarrier==='function')hooks.afterDurabilityBarrier({src,dst,job:j,barriers});}
  });
  return j;
}
function platformFolder(platform){
  const k=String(platform||'').toLowerCase();
  if(k==='twitter'||k==='x')return 'Twitter';
  if(k==='threads')return 'Threads';
  if(k==='facebook'||k==='fb')return 'Facebook';
  if(k==='linkedin'||k==='li')return 'LinkedIn';
  throw new Error('Unsupported output platform: '+platform);
}
function safeOwner(owner){
  const s=String(owner||'').trim().replace(/^@/,'').replace(/[<>:"/\\|?*\x00-\x1F]/g,'_').replace(/[. ]+$/g,'');
  if(!s)throw new Error('OWNER_USERNAME_REQUIRED');
  return s;
}
function defaultJobOutput(platform,owner,jobId,ext='md'){
  ensure();
  const dir=path.join(ROOT,'outputs',platformFolder(platform),safeOwner(owner));
  fs.mkdirSync(dir,{recursive:true});
  return path.join(dir,String(jobId)+'.'+String(ext).replace(/^\./,''));
}

module.exports={
  ROOT,APP_ROOT,parseDotEnv,envValue,sanitizedChildEnv,ensure,config,id,
  WINDOWS_DURABLE_MOVE,syncFilePath,syncBarrierFile,syncDirectoryMetadata,windowsDurableMove,durableRename,
  atomicWriteText,writeJson,readJson,qdir,list,moveJob,platformFolder,safeOwner,defaultJobOutput
};