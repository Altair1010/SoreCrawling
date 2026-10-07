const fs=require('fs');
const path=require('path');
const crypto=require('crypto');
const {ROOT,config,writeJson}=require('./lib');

function createProviderSafety(platform,configKey,defaults={}){
  const cfg=config(),sc=cfg[configKey]||{},rc=sc.requests||{},jc=sc.actionJitter||{};
  const stateDir=process.env.SORC_SOCIAL_STATE_DIR?path.resolve(process.env.SORC_SOCIAL_STATE_DIR):path.join(ROOT,'state');
  const stateFile=path.join(stateDir,platform+'-safety.json');
  const POLICY_VERSION=Number(sc.policyVersion||defaults.policyVersion||1);
  function ensure(){fs.mkdirSync(stateDir,{recursive:true});}
  function now(){return Date.now();}
  function iso(ms=now()){return new Date(ms).toISOString();}
  function sleep(ms){return new Promise(r=>setTimeout(r,ms));}
  function base(){return {schemaVersion:1,policyVersion:POLICY_VERSION,cooldownUntil:null,humanHold:null,lastSignal:null,requestEvents:[],lastActionDelay:null,counters:{windowStartedAt:iso(),requests:0},lastProvider:null};}
  function read(){ensure();if(!fs.existsSync(stateFile))return base();try{return {...base(),...JSON.parse(fs.readFileSync(stateFile,'utf8'))};}catch{return base();}}
  function save(s){ensure();writeJson(stateFile,s);return s;}
  function limits(){return {
    softPerMinute:Number(rc.softPerMinute||defaults.softPerMinute||12),
    hardPerMinute:Number(rc.hardPerMinute||defaults.hardPerMinute||24),
    hardPer10Minutes:Number(rc.hardPer10Minutes||defaults.hardPer10Minutes||160),
    defaultCooldownMs:Number(sc.defaultCooldownMs||defaults.defaultCooldownMs||900000),
    actionJitterEnabled:jc.enabled!==false,
    actionJitterMinMs:Number(jc.minDelayMs??defaults.minDelayMs??1000),
    actionJitterMaxMs:Number(jc.maxDelayMs??defaults.maxDelayMs??5000)
  };}
  function prune(s){const cutoff=now()-600000;s.requestEvents=(s.requestEvents||[]).filter(x=>Number(x)>=cutoff);return s;}
  function usage(s=read()){prune(s);const t=now();return {lastMinute:s.requestEvents.filter(x=>t-Number(x)<60000).length,last10Minutes:s.requestEvents.length,lastEventAt:s.requestEvents.length?iso(s.requestEvents[s.requestEvents.length-1]):null};}
  function status(){const s=prune(read());save(s);return {...s,requestUsage:usage(s),cooldownActive:!!(s.cooldownUntil&&Date.parse(s.cooldownUntil)>now()),humanHoldActive:!!s.humanHold,limits:limits()};}
  function block(state,detail='',resumeAllowed=false){
    const e=new Error(state+(detail?': '+detail:''));
    e.code=platform.toUpperCase()+'_'+state;e.genericCode=state;e.safety=true;e.blocked=true;e.blockState=state;e.resumeAllowed=!!resumeAllowed;throw e;
  }
  function preflight(){const s=status();if(s.humanHoldActive)block(s.humanHold.reason,s.humanHold.signal||'review required',!!s.humanHold.resumeAllowed);if(s.cooldownActive)block('COOLDOWN',s.cooldownUntil,false);return s;}
  async function beforeAction(kind='provider_request'){
    preflight();
    if(process.env.SORC_SOCIAL_DISABLE_DELAYS==='1'||jc.enabled===false)return 0;
    const min=Math.max(0,Number(jc.minDelayMs??defaults.minDelayMs??1000)),max=Math.max(min,Number(jc.maxDelayMs??defaults.maxDelayMs??5000));
    const delay=crypto.randomInt(Math.floor(min),Math.floor(max)+1),s=read();
    s.lastActionDelay={kind:String(kind),delayMs:delay,at:iso()};save(s);await sleep(delay);return delay;
  }
  async function beforeRequest(kind='provider_request'){
    await beforeAction(kind);preflight();
    let s=prune(read());const lim=limits(),t=now();
    const minute=s.requestEvents.filter(x=>t-Number(x)<60000),ten=s.requestEvents;
    if(minute.length>=lim.hardPerMinute){s.lastSignal={type:'LOCAL_CIRCUIT_BREAKER',kind:'request_1m',at:iso(),count:minute.length,limit:lim.hardPerMinute};save(s);block('LOCAL_CIRCUIT_BREAKER','1m '+minute.length+'/'+lim.hardPerMinute,false);}
    if(ten.length>=lim.hardPer10Minutes){s.lastSignal={type:'LOCAL_CIRCUIT_BREAKER',kind:'request_10m',at:iso(),count:ten.length,limit:lim.hardPer10Minutes};save(s);block('LOCAL_CIRCUIT_BREAKER','10m '+ten.length+'/'+lim.hardPer10Minutes,false);}
    if(minute.length>=lim.softPerMinute){const wait=60000-(t-Number(minute[0]))+25;if(wait>0&&process.env.SORC_SOCIAL_DISABLE_DELAYS!=='1')await sleep(wait);}
    s=prune(read());s.requestEvents.push(now());s.counters.requests=Number(s.counters.requests||0)+1;save(s);return usage(s);
  }
  function signal(type,meta={}){
    const s=read();s.lastSignal={type,at:iso(),status:meta.status||null,provider:meta.provider||null};
    if(type==='RATE_LIMITED')s.cooldownUntil=iso(now()+Number(meta.retryAfterMs||limits().defaultCooldownMs));
    if(type==='HUMAN_REQUIRED')s.humanHold={reason:'HUMAN_REQUIRED',signal:type,at:iso(),resumeAllowed:true};
    if(type==='PLATFORM_RISK_HOLD')s.humanHold={reason:'PLATFORM_RISK_HOLD',signal:type,at:iso(),resumeAllowed:false};
    if(meta.provider)s.lastProvider=String(meta.provider);save(s);return status();
  }
  function inspectHttp(statusCode,headers={},provider='provider'){
    const n=Number(statusCode);
    if(n===429){
      let ms=0;const v=headers['retry-after']||headers['Retry-After'];
      if(v){const num=Number(v);if(Number.isFinite(num))ms=Math.max(0,num*1000);else{const t=Date.parse(v);if(Number.isFinite(t))ms=Math.max(0,t-now());}}
      signal('RATE_LIMITED',{status:n,provider,retryAfterMs:ms||limits().defaultCooldownMs});block('COOLDOWN','HTTP 429',false);
    }
  }
  function resumeHumanHold(approval){
    if(!approval)block('APPROVAL_REQUIRED','--approval required',false);
    const s=read();if(s.cooldownUntil&&Date.parse(s.cooldownUntil)>now())block('COOLDOWN',s.cooldownUntil,false);
    if(!s.humanHold)return status();if(s.humanHold.resumeAllowed!==true)block('PLATFORM_RISK_HOLD','manual resume disabled',false);
    s.humanHold=null;s.lastHumanClearAt=iso();s.lastHumanClearApprovalId=String(approval);save(s);return status();
  }
  return {status,preflight,beforeAction,beforeRequest,signal,inspectHttp,resumeHumanHold,block,stateFile};
}
module.exports={createProviderSafety};
