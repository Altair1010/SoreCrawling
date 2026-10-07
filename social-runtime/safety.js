const fs=require('fs');
const path=require('path');
const os=require('os');
const crypto=require('crypto');
const {ROOT,config,writeJson}=require('./lib');

const cfg=config();
const sc=cfg.safety||{};
const gc=sc.graphql||{};
const jc=sc.actionJitter||{};
const POLICY_VERSION=Number(sc.policyVersion||3);
const stateDir=process.env.SORC_SOCIAL_STATE_DIR?path.resolve(process.env.SORC_SOCIAL_STATE_DIR):path.join(ROOT,'state');
const stateFile=path.join(stateDir,'threads-safety.json');
const leaseFile=path.join(stateDir,'threads-profile.lease.json');

function ensure(){fs.mkdirSync(stateDir,{recursive:true});}
function now(){return Date.now();}
function iso(ms=now()){return new Date(ms).toISOString();}
function sleep(ms){return new Promise(r=>setTimeout(r,ms));}
function base(){return {schemaVersion:3,policyVersion:POLICY_VERSION,cooldownUntil:null,humanHold:null,lastSignal:null,graphqlEvents:[],throttleStreak:0,lastActionDelay:null,counters:{windowStartedAt:iso(),traversalRounds:0,launches:0},lastLease:null};}
function rawRead(){ensure();if(!fs.existsSync(stateFile))return base();try{return JSON.parse(fs.readFileSync(stateFile,'utf8'));}catch{return base();}}
function migrate(s){
  const from=Number(s.policyVersion||2);
  const n={...base(),...s,counters:{...base().counters,...(s.counters||{})}};
  if(!Array.isArray(n.graphqlEvents))n.graphqlEvents=[];
  if(from<POLICY_VERSION){
    if(n.lastSignal?.type==='LOCAL_BUDGET_EXCEEDED'){
      n.cooldownUntil=null;
      n.lastSignal={type:'LOCAL_POLICY_MIGRATED',at:iso(),fromPolicy:from,toPolicy:POLICY_VERSION,previousSignal:'LOCAL_BUDGET_EXCEEDED'};
    }
    n.graphqlEvents=[];
    n.throttleStreak=0;
    n.policyVersion=POLICY_VERSION;
    n.schemaVersion=3;
    save(n);
  }
  return n;
}
function readState(){return migrate(rawRead());}
function save(s){ensure();writeJson(stateFile,s);return s;}
function pruneEvents(s){
  const cutoff=now()-10*60*1000;
  s.graphqlEvents=(s.graphqlEvents||[]).filter(t=>Number(t)>=cutoff);
  return s;
}
function resetCounterWindow(s){const start=Date.parse(s.counters?.windowStartedAt||0);if(!start||now()-start>=600000)s.counters={windowStartedAt:iso(),traversalRounds:0,launches:0};return s;}
function graphqlUsage(s=readState()){
  pruneEvents(s);
  const t=now();
  return {
    lastMinute:s.graphqlEvents.filter(x=>t-Number(x)<60000).length,
    last10Minutes:s.graphqlEvents.filter(x=>t-Number(x)<600000).length,
    lastEventAt:s.graphqlEvents.length?iso(s.graphqlEvents[s.graphqlEvents.length-1]):null
  };
}
function limits(){return {
  softGraphqlPerMinute:Number(gc.softPerMinute||18),
  burstGraphqlPerMinute:Number(gc.burstPerMinute||25),
  sustainedWindowMinutes:Number(gc.sustainedWindowMinutes||5),
  hardGraphqlPerMinute:Number(gc.hardPerMinute||30),
  hardGraphqlPer10Minutes:Number(gc.hardPer10Minutes||300),
  minGraphqlDelayMs:Number(gc.minDelayMs||250),
  throttleBackoffBaseMs:Number(gc.throttleBackoffBaseMs||60000),
  throttleBackoffMaxMs:Number(gc.throttleBackoffMaxMs||3600000),
  maxTraversalRounds:Number(sc.maxTraversalRounds||160),
  maxLaunches:Number(sc.maxLaunches||6),
  leaseStaleMs:Number(sc.leaseStaleMs||1800000),
  actionJitterEnabled:jc.enabled!==false,
  actionJitterMinMs:Number(jc.minDelayMs||1000),
  actionJitterMaxMs:Number(jc.maxDelayMs||5000)
};}
function status(){
  const s=resetCounterWindow(pruneEvents(readState()));save(s);
  const cooldownActive=!!(s.cooldownUntil&&Date.parse(s.cooldownUntil)>now());
  return {...s,graphqlUsage:graphqlUsage(s),cooldownActive,humanHoldActive:!!s.humanHold,limits:limits()};
}
function block(state,detail='',resumeAllowed=false){
  const e=new Error(state+(detail?': '+detail:''));
  e.code='THREADS_'+state;e.safety=true;e.blockState=state;e.resumeAllowed=!!resumeAllowed;throw e;
}
function preflight(){
  const s=status();
  if(s.humanHoldActive)block(s.humanHold.reason,s.humanHold.signal||'review required',!!s.humanHold.resumeAllowed);
  if(s.cooldownActive)block('COOLDOWN',s.cooldownUntil,false);
  return s;
}
async function beforeAction(kind='platform_action'){
  preflight();
  if(jc.enabled===false)return 0;
  const min=Math.max(0,Number(jc.minDelayMs||1000));
  const max=Math.max(min,Number(jc.maxDelayMs||5000));
  const delay=crypto.randomInt(Math.floor(min),Math.floor(max)+1);
  const s=readState();
  s.lastActionDelay={kind:String(kind),delayMs:delay,at:iso()};
  save(s);
  await sleep(delay);
  return delay;
}
async function beforeGraphql(){
  await beforeAction('graphql_request');
  preflight();
  let s=pruneEvents(readState());
  const lim=limits(),t=now();
  let minute=s.graphqlEvents.filter(x=>t-Number(x)<60000);
  let ten=s.graphqlEvents.filter(x=>t-Number(x)<600000);
  if(minute.length>=lim.hardGraphqlPerMinute){
    s.lastSignal={type:'LOCAL_CIRCUIT_BREAKER',kind:'graphql_1m',at:iso(),count:minute.length,limit:lim.hardGraphqlPerMinute};
    save(s);block('LOCAL_CIRCUIT_BREAKER','graphql 1m '+minute.length+'/'+lim.hardGraphqlPerMinute,false);
  }
  if(ten.length>=lim.hardGraphqlPer10Minutes){
    s.lastSignal={type:'LOCAL_CIRCUIT_BREAKER',kind:'graphql_10m',at:iso(),count:ten.length,limit:lim.hardGraphqlPer10Minutes};
    save(s);block('LOCAL_CIRCUIT_BREAKER','graphql 10m '+ten.length+'/'+lim.hardGraphqlPer10Minutes,false);
  }
  let wait=0;
  if(minute.length>=lim.burstGraphqlPerMinute){
    wait=Math.max(wait,60000-(t-Number(minute[0]))+25);
  }
  const sustainedWindowMs=Math.max(1,lim.sustainedWindowMinutes)*60000;
  const sustained=s.graphqlEvents.filter(x=>t-Number(x)<sustainedWindowMs);
  const sustainedCap=Math.max(1,lim.softGraphqlPerMinute)*Math.max(1,lim.sustainedWindowMinutes);
  if(sustained.length>=sustainedCap){
    wait=Math.max(wait,sustainedWindowMs-(t-Number(sustained[0]))+25);
  }
  const last=s.graphqlEvents.length?Number(s.graphqlEvents[s.graphqlEvents.length-1]):0;
  if(last)wait=Math.max(wait,lim.minGraphqlDelayMs-(t-last));
  if(wait>0)await sleep(wait);
  s=pruneEvents(readState());
  s.graphqlEvents.push(now());
  save(s);
  return graphqlUsage(s);
}
function afterGraphqlSuccess(){
  const s=readState();
  if(Number(s.throttleStreak||0)!==0){s.throttleStreak=0;save(s);}
}
function record(kind,amount=1){
  const s=resetCounterWindow(readState());
  s.counters[kind]=(Number(s.counters[kind])||0)+amount;
  const max={traversalRounds:Number(sc.maxTraversalRounds||160),launches:Number(sc.maxLaunches||6)}[kind];
  if(max&&s.counters[kind]>max){
    s.lastSignal={type:'LOCAL_CIRCUIT_BREAKER',kind,at:iso(),count:s.counters[kind],limit:max};save(s);
    block('LOCAL_CIRCUIT_BREAKER',kind+' '+s.counters[kind]+'/'+max,false);
  }
  save(s);return s;
}
function parseRetryAfter(v){
  if(!v)return null;const n=Number(v);if(Number.isFinite(n))return Math.max(0,n*1000);
  const t=Date.parse(v);return Number.isFinite(t)?Math.max(0,t-now()):null;
}
function signal(type,meta={},opts={}){
  const s=readState();
  s.lastSignal={type,at:iso(),status:meta.status||null,url:meta.url||null};
  if(type==='RATE_LIMITED'){
    s.throttleStreak=Number(s.throttleStreak||0)+1;
    const retry=Number(opts.retryAfterMs||0);
    const fallback=Math.min(Number(gc.throttleBackoffMaxMs||3600000),Number(gc.throttleBackoffBaseMs||60000)*Math.pow(2,Math.max(0,s.throttleStreak-1)));
    s.cooldownUntil=iso(now()+Math.max(retry,fallback));
  }else if(type==='UNUSUAL_ACTIVITY'){
    s.humanHold={reason:'PLATFORM_RISK_HOLD',signal:type,at:iso(),resumeAllowed:false};
  }else if(type==='SECURITY_CHALLENGE'||type==='HUMAN_REQUIRED'){
    s.humanHold={reason:'HUMAN_REQUIRED',signal:type,at:iso(),resumeAllowed:true};
  }
  save(s);return status();
}
function classifyText(text=''){
  const t=String(text);
  if(/captcha|verify you are human|human verification|security check|checkpoint|verify your identity|confirm your identity/i.test(t))return 'HUMAN_REQUIRED';
  if(/suspicious activity|unusual activity|automated behavior|account has been temporarily locked|temporarily blocked|confirm it.?s you/i.test(t))return 'UNUSUAL_ACTIVITY';
  if(/too many requests|try again later|rate limit/i.test(t))return 'RATE_LIMITED';
  if(/log in or sign up for Threads|Continue with Instagram/i.test(t))return 'AUTH_REQUIRED';
  return null;
}
async function inspectPage(page){
  const body=await page.locator('body').innerText().catch(()=> '');
  const type=classifyText(body);
  if(type==='UNUSUAL_ACTIVITY'){signal(type,{url:page.url()});block('PLATFORM_RISK_HOLD',type,false);}
  if(type==='HUMAN_REQUIRED'){signal(type,{url:page.url()});block('HUMAN_REQUIRED',type,true);}
  if(type==='RATE_LIMITED'){signal(type,{url:page.url()});block('COOLDOWN','rate limit signal',false);}
  if(type==='AUTH_REQUIRED')block('AUTH_REQUIRED','interactive login required',true);
  return null;
}
function inspectHttp(statusCode,headers={},url=''){
  if(Number(statusCode)===429){
    const retry=parseRetryAfter(headers['retry-after']||headers['Retry-After']);
    signal('RATE_LIMITED',{status:429,url},{retryAfterMs:retry||0});
    block('COOLDOWN','HTTP 429',false);
  }
  if(Number(statusCode)>=400){signal('UNUSUAL_ACTIVITY',{status:Number(statusCode),url});block('PLATFORM_RISK_HOLD','unexpected HTTP '+statusCode,false);}
  afterGraphqlSuccess();
}
function leaseProcessAlive(old){
  if(!old||old.host!==os.hostname()||!Number(old.pid))return null;
  try{process.kill(Number(old.pid),0);return true;}catch{return false;}
}
function acquireLease(owner='runtime'){
  ensure();preflight();
  const stale=Number(sc.leaseStaleMs||1800000);
  if(fs.existsSync(leaseFile)){
    try{
      const old=JSON.parse(fs.readFileSync(leaseFile,'utf8')),age=now()-Date.parse(old.acquiredAt||0);
      const alive=leaseProcessAlive(old);
      if(alive===true)block('PROFILE_BUSY',(old.owner||'unknown')+' pid='+(old.pid||'?'),true);
      if(alive===null&&age<stale)block('PROFILE_BUSY',(old.owner||'unknown')+' pid='+(old.pid||'?'),true);
      fs.rmSync(leaseFile,{force:true});
    }catch(e){if(e.safety)throw e;fs.rmSync(leaseFile,{force:true});}
  }
  const s=resetCounterWindow(readState());
  const nextLaunch=(Number(s.counters.launches)||0)+1,maxLaunches=Number(sc.maxLaunches||6);
  if(nextLaunch>maxLaunches){
    s.lastSignal={type:'LOCAL_CIRCUIT_BREAKER',kind:'launches',at:iso(),count:nextLaunch,limit:maxLaunches};
    save(s);
    block('LOCAL_CIRCUIT_BREAKER','launches '+nextLaunch+'/'+maxLaunches,false);
  }
  const lease={owner,pid:process.pid,host:os.hostname(),acquiredAt:iso()};
  try{const fd=fs.openSync(leaseFile,'wx');fs.writeFileSync(fd,JSON.stringify(lease,null,2));fs.closeSync(fd);}catch{block('PROFILE_BUSY','lease acquisition failed',true);}
  s.lastLease=lease;s.counters.launches=nextLaunch;save(s);return lease;
}
function releaseLease(){try{if(fs.existsSync(leaseFile)){const l=JSON.parse(fs.readFileSync(leaseFile,'utf8'));if(Number(l.pid)===process.pid)fs.rmSync(leaseFile,{force:true});}}catch{}}
function resumeHumanHold(approval){
  if(!approval)block('APPROVAL_REQUIRED','--approval is required',false);
  const s=readState();
  if(s.cooldownUntil&&Date.parse(s.cooldownUntil)>now())block('COOLDOWN',s.cooldownUntil,false);
  if(!s.humanHold)return status();
  if(s.humanHold.resumeAllowed!==true)block('PLATFORM_RISK_HOLD','manual resume disabled',false);
  s.humanHold=null;s.lastHumanClearAt=iso();s.lastHumanClearApprovalId=String(approval);save(s);return status();
}
module.exports={status,preflight,beforeAction,beforeGraphql,afterGraphqlSuccess,record,signal,classifyText,inspectPage,inspectHttp,acquireLease,releaseLease,resumeHumanHold,block,stateFile,leaseFile};
