#!/usr/bin/env node
const fs=require('fs');
const path=require('path');
const cp=require('child_process');
const {ensure,id,writeJson,readJson,qdir,list,moveJob}=require('./lib');
const contract=require('./adapter-contract');
const threadsSafety=require('./safety');
const linkedinSafety=require('./linkedin-safety');
const twitterSafety=require('./twitter-safety');
const facebookSafety=require('./facebook-safety');
const linkedin=require('./linkedin-adapter');

ensure();
const [,,cmd,...args]=process.argv;
const safeties={threads:threadsSafety,linkedin:linkedinSafety,twitter:twitterSafety,facebook:facebookSafety};

function approval(){const i=args.indexOf('--approval');return i>=0?args[i+1]:null;}
function canonicalCmd(c){
  if(c==='x'||c==='twitter')return 'twitter';
  if(c==='fb'||c==='facebook')return 'facebook';
  if(c==='li'||c==='linkedin')return 'linkedin';
  if(c==='threads')return 'threads';
  return c;
}
function enqueue(platformInput){
  const platform=contract.canonicalPlatform(platformInput),safety=safeties[platform];
  safety.preflight();
  const url=args[0];if(!url)return help();
  const oi=args.indexOf('--output'),jid=id();
  const job={id:jid,platform,url,createdAt:new Date().toISOString(),status:'pending',contractVersion:contract.CONTRACT_VERSION};
  if(oi>=0&&args[oi+1])job.output=path.resolve(args[oi+1]);
  writeJson(path.join(qdir('pending'),jid+'.json'),job);console.log(jid);
}
function help(){console.log([
  'sorc <threads|linkedin|twitter|facebook> <post-url> [--output file.md]',
  'sorc login | linkedin-login | twitter-login | x-login | linkedin-session-status',
  'sorc start | stop | status',
  'sorc safety-status | linkedin-safety-status | twitter-safety-status | facebook-safety-status',
  'sorc safety-resume --approval <id> | linkedin-safety-resume --approval <id>',
  'sorc twitter-safety-resume --approval <id> | facebook-safety-resume --approval <id>',
  'sorc blocked-resume <job-id> --approval <id>'
].join('\n'));}

const pcmd=canonicalCmd(cmd);
if(['threads','linkedin','twitter','facebook'].includes(pcmd)){
  enqueue(pcmd);
}else if(cmd==='start'){
  const pf=path.join(__dirname,'worker.pid');
  if(fs.existsSync(pf)){
    const raw=fs.readFileSync(pf,'utf8').trim();
    try{process.kill(Number(raw),0);console.log('worker already running pid '+raw);process.exit(0);}catch{fs.rmSync(pf,{force:true});}
  }
  const stop=path.join(__dirname,'stop.flag');try{fs.rmSync(stop,{force:true});}catch{}
  const out=fs.openSync(path.join(__dirname,'logs','worker.out.log'),'a');
  const p=cp.spawn(process.execPath,[path.join(__dirname,'worker.js')],{detached:true,stdio:['ignore',out,out],windowsHide:true});
  p.unref();console.log('worker pid '+p.pid);
}else if(cmd==='stop'){
  fs.writeFileSync(path.join(__dirname,'stop.flag'),'stop','utf8');console.log('stop requested');
}else if(cmd==='status'){
  for(const s of ['pending','running','done','failed','blocked'])console.log(s+': '+list(s).length);
  const pf=path.join(__dirname,'worker.pid');let pid='none';
  if(fs.existsSync(pf)){const raw=fs.readFileSync(pf,'utf8').trim();try{process.kill(Number(raw),0);pid=raw;}catch{fs.rmSync(pf,{force:true});}}
  console.log('pid: '+pid);
  for(const [name,safety] of Object.entries(safeties))console.log(name+'Safety: '+JSON.stringify(safety.status()));
}else if(cmd==='safety-status'){
  console.log(JSON.stringify(threadsSafety.status(),null,2));
}else if(cmd==='linkedin-safety-status'){
  console.log(JSON.stringify(linkedinSafety.status(),null,2));
}else if(cmd==='twitter-safety-status'){
  console.log(JSON.stringify(twitterSafety.status(),null,2));
}else if(cmd==='facebook-safety-status'){
  console.log(JSON.stringify(facebookSafety.status(),null,2));
}else if(cmd==='linkedin-session-status'){
  linkedin.probeSession().then(x=>console.log(JSON.stringify(x,null,2))).catch(e=>{console.error(JSON.stringify({loggedIn:false,code:e.code||null,blockState:e.blockState||null,message:e.message},null,2));process.exitCode=1;});
}else if(cmd==='safety-resume'){
  console.log(JSON.stringify(threadsSafety.resumeHumanHold(approval()),null,2));
}else if(cmd==='linkedin-safety-resume'){
  console.log(JSON.stringify(linkedinSafety.resumeHumanHold(approval()),null,2));
}else if(cmd==='twitter-safety-resume'){
  console.log(JSON.stringify(twitterSafety.resumeHumanHold(approval()),null,2));
}else if(cmd==='facebook-safety-resume'){
  console.log(JSON.stringify(facebookSafety.resumeHumanHold(approval()),null,2));
}else if(cmd==='blocked-resume'){
  const jid=args[0],ap=approval();if(!jid||!ap)return help();
  const file=jid.endsWith('.json')?jid:jid+'.json',p=path.join(qdir('blocked'),file);
  if(!fs.existsSync(p))throw new Error('Blocked job not found: '+jid);
  const job=readJson(p),platform=contract.canonicalPlatform(job.platform),safety=safeties[platform];
  if(job.resumeAllowed!==true)throw new Error('Blocked job is not resumable: '+(job.blockState||job.errorCode||'unknown'));
  if(job.blockState==='HUMAN_REQUIRED')safety.resumeHumanHold(ap);
  safety.preflight();
  moveJob(file,'blocked','pending',{status:'pending',resumedAt:new Date().toISOString(),resumeApprovalId:ap,error:null,errorCode:null,genericCode:null,safetyCode:null,blockState:null,resumeAllowed:null});
  console.log(job.id);
}else if(cmd==='login'){
  cp.spawnSync(process.execPath,[path.join(__dirname,'login.js')],{stdio:'inherit'});
}else if(cmd==='linkedin-login'){
  cp.spawnSync(process.execPath,[path.join(__dirname,'linkedin-login.js')],{stdio:'inherit'});
}else if(cmd==='twitter-login'||cmd==='x-login'){
  cp.spawnSync(process.execPath,[path.join(__dirname,'twitter-login.js')],{stdio:'inherit'});
}else help();
