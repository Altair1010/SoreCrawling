const fs=require('fs');
const path=require('path');
const os=require('os');
const crypto=require('crypto');
const {ROOT,config,writeJson}=require('./lib');

const cfg=config();
const sc=cfg.linkedinSafety||{};
const rc=sc.requests||{};
const jc=sc.actionJitter||{};
const stateDir=process.env.SORC_SOCIAL_STATE_DIR?path.resolve(process.env.SORC_SOCIAL_STATE_DIR):path.join(ROOT,'state');
const stateFile=path.join(stateDir,'linkedin-safety.json');
const leaseFile=path.join(stateDir,'linkedin-profile.lease.json');

function ensure(){fs.mkdirSync(stateDir,{recursive:true});}
function now(){return Date.now();}
function iso(ms=now()){return new Date(ms).toISOString();}
function sleep(ms){return new Promise(r=>setTimeout(r,ms));}
function base(){return {schemaVersion:1,policyVersion:Number(sc.policyVersion||1),cooldownUntil:null,humanHold:null,lastSignal:null,requestEvents:[],lastActionDelay:null,counters:{windowStartedAt:iso(),launches:0},lastLease:null};}
function readState(){ensure();if(!fs.existsSync(stateFile))return base();try{return {...base(),...JSON.parse(fs.readFileSync(stateFile,'utf8'))};}catch{return base();}}
function save(s){ensure();writeJson(stateFile,s);return s;}
function prune(s){const cutoff=now()-600000;s.requestEvents=(s.requestEvents||[]).filter(x=>Number(x)>=cutoff);return s;}
function resetCounters(s){const start=Date.parse(s.counters?.windowStartedAt||0);if(!start||now()-start>=600000)s.counters={windowStartedAt:iso(),launches:0};return s;}
function limits(){return {softPerMinute:Number(rc.softPerMinute||15),hardPerMinute:Number(rc.hardPerMinute||25),hardPer10Minutes:Number(rc.hardPer10Minutes||200),defaultCooldownMs:Number(sc.defaultCooldownMs||1800000),maxLaunches:Number(sc.maxLaunches||6),leaseStaleMs:Number(sc.leaseStaleMs||1800000),actionJitterEnabled:jc.enabled!==false,actionJitterMinMs:Number(jc.minDelayMs||1000),actionJitterMaxMs:Number(jc.maxDelayMs||5000)};}
function usage(s=readState()){prune(s);const t=now();return {lastMinute:s.requestEvents.filter(x=>t-Number(x)<60000).length,last10Minutes:s.requestEvents.length,lastEventAt:s.requestEvents.length?iso(s.requestEvents[s.requestEvents.length-1]):null};}
function status(){const s=resetCounters(prune(readState()));save(s);return {...s,requestUsage:usage(s),cooldownActive:!!(s.cooldownUntil&&Date.parse(s.cooldownUntil)>now()),humanHoldActive:!!s.humanHold,limits:limits()};}
function block(state,detail='',resumeAllowed=false){const e=new Error(state+(detail?': '+detail:''));e.code='LINKEDIN_'+state;e.safety=true;e.blockState=state;e.resumeAllowed=!!resumeAllowed;throw e;}
function preflight(){const s=status();if(s.humanHoldActive)block(s.humanHold.reason,s.humanHold.signal||'review required',!!s.humanHold.resumeAllowed);if(s.cooldownActive)block('COOLDOWN',s.cooldownUntil,false);return s;}
async function beforeAction(kind='platform_action'){preflight();if(jc.enabled===false)return 0;const min=Math.max(0,Number(jc.minDelayMs||1000)),max=Math.max(min,Number(jc.maxDelayMs||5000)),delay=crypto.randomInt(Math.floor(min),Math.floor(max)+1);const s=readState();s.lastActionDelay={kind:String(kind),delayMs:delay,at:iso()};save(s);await sleep(delay);return delay;}
async function beforeRequest(){await beforeAction('voyager_request');let s=prune(readState());const lim=limits(),t=now(),m=s.requestEvents.filter(x=>t-Number(x)<60000),ten=s.requestEvents;if(m.length>=lim.hardPerMinute){s.lastSignal={type:'LOCAL_CIRCUIT_BREAKER',kind:'request_1m',at:iso(),count:m.length,limit:lim.hardPerMinute};save(s);block('LOCAL_CIRCUIT_BREAKER','1m '+m.length+'/'+lim.hardPerMinute,false);}if(ten.length>=lim.hardPer10Minutes){s.lastSignal={type:'LOCAL_CIRCUIT_BREAKER',kind:'request_10m',at:iso(),count:ten.length,limit:lim.hardPer10Minutes};save(s);block('LOCAL_CIRCUIT_BREAKER','10m '+ten.length+'/'+lim.hardPer10Minutes,false);}if(m.length>=lim.softPerMinute){const wait=60000-(t-Number(m[0]))+25;if(wait>0)await sleep(wait);}s=prune(readState());s.requestEvents.push(now());save(s);return usage(s);}
function classifyText(text=''){const t=String(text);if(/security verification|verify your identity|checkpoint|challenge|captcha|unusual activity|temporarily restricted|account has been restricted/i.test(t))return 'HUMAN_REQUIRED';if(/too many requests|rate limit|try again later/i.test(t))return 'RATE_LIMITED';if(/sign in|join linkedin|authwall|login/i.test(t))return 'AUTH_REQUIRED';return null;}
function signal(type,meta={}){const s=readState();s.lastSignal={type,at:iso(),status:meta.status||null,url:meta.url||null};if(type==='RATE_LIMITED')s.cooldownUntil=iso(now()+Number(sc.defaultCooldownMs||1800000));if(type==='HUMAN_REQUIRED')s.humanHold={reason:'HUMAN_REQUIRED',signal:type,at:iso(),resumeAllowed:true};if(type==='PLATFORM_RISK_HOLD')s.humanHold={reason:'PLATFORM_RISK_HOLD',signal:type,at:iso(),resumeAllowed:false};save(s);return status();}
async function inspectPage(page){const body=await page.locator('body').innerText().catch(()=> '');const type=classifyText(body);if(type==='AUTH_REQUIRED')block('AUTH_REQUIRED','one-time LinkedIn login required',true);if(type==='HUMAN_REQUIRED'){signal('HUMAN_REQUIRED',{url:page.url()});block('HUMAN_REQUIRED','LinkedIn verification required',true);}if(type==='RATE_LIMITED'){signal('RATE_LIMITED',{url:page.url()});block('COOLDOWN','LinkedIn rate-limit signal',false);}return null;}
function inspectHttp(status,headers={},url=''){const n=Number(status);if(n===429){signal('RATE_LIMITED',{status:n,url});block('COOLDOWN','HTTP 429',false);}if(n===401)block('AUTH_REQUIRED','HTTP 401',true);if(n===403){const e=new Error('LinkedIn HTTP 403');e.code='LINKEDIN_FORBIDDEN';throw e;}if(n>=500){const e=new Error('LinkedIn HTTP '+n);e.code='LINKEDIN_UPSTREAM_'+n;throw e;}if(n>=400){const e=new Error('LinkedIn HTTP '+n);e.code='LINKEDIN_HTTP_'+n;throw e;}}
function leaseProcessAlive(old){if(!old||old.host!==os.hostname()||!Number(old.pid))return null;try{process.kill(Number(old.pid),0);return true;}catch{return false;}}
function acquireLease(owner='linkedin-runtime'){
  ensure();preflight();const stale=Number(sc.leaseStaleMs||1800000);
  if(fs.existsSync(leaseFile)){
    try{
      const old=JSON.parse(fs.readFileSync(leaseFile,'utf8')),age=now()-Date.parse(old.acquiredAt||0),alive=leaseProcessAlive(old);
      if(alive===true)block('PROFILE_BUSY',(old.owner||'unknown')+' pid='+(old.pid||'?'),true);
      if(alive===null&&age<stale)block('PROFILE_BUSY',(old.owner||'unknown')+' pid='+(old.pid||'?'),true);
      fs.rmSync(leaseFile,{force:true});
    }catch(e){if(e.safety)throw e;fs.rmSync(leaseFile,{force:true});}
  }
  const s=resetCounters(readState()),nextLaunch=(Number(s.counters.launches)||0)+1,maxLaunches=Number(sc.maxLaunches||6);
  if(nextLaunch>maxLaunches){s.lastSignal={type:'LOCAL_CIRCUIT_BREAKER',kind:'launches',at:iso(),count:nextLaunch,limit:maxLaunches};save(s);block('LOCAL_CIRCUIT_BREAKER','launches '+nextLaunch+'/'+maxLaunches,false);}
  const lease={owner,pid:process.pid,host:os.hostname(),acquiredAt:iso()};
  try{const fd=fs.openSync(leaseFile,'wx');fs.writeFileSync(fd,JSON.stringify(lease,null,2));fs.closeSync(fd);}catch{block('PROFILE_BUSY','lease acquisition failed',true);}
  s.lastLease=lease;s.counters.launches=nextLaunch;save(s);return lease;
}
function releaseLease(){try{if(fs.existsSync(leaseFile)){const l=JSON.parse(fs.readFileSync(leaseFile,'utf8'));if(Number(l.pid)===process.pid)fs.rmSync(leaseFile,{force:true});}}catch{}}
function resumeHumanHold(approval){if(!approval)block('APPROVAL_REQUIRED','--approval required',false);const s=readState();if(s.cooldownUntil&&Date.parse(s.cooldownUntil)>now())block('COOLDOWN',s.cooldownUntil,false);if(!s.humanHold)return status();if(s.humanHold.resumeAllowed!==true)block('PLATFORM_RISK_HOLD','manual resume disabled',false);s.humanHold=null;s.lastHumanClearAt=iso();s.lastHumanClearApprovalId=String(approval);save(s);return status();}
module.exports={status,preflight,beforeAction,beforeRequest,classifyText,signal,inspectPage,inspectHttp,acquireLease,releaseLease,resumeHumanHold,block,stateFile,leaseFile};
