const fs=require('fs');
const path=require('path');
const {ensure,config,list,moveJob,atomicWriteText,writeJson,defaultJobOutput,qdir,readJson}=require('./lib');
const contract=require('./adapter-contract');
const checkpoint=require('./checkpoint');
const threadsSafety=require('./safety');
const linkedinSafety=require('./linkedin-safety');
const twitterSafety=require('./twitter-safety');
const facebookSafety=require('./facebook-safety');
const threads=require('./threads-graphql-adapter');
const linkedin=require('./linkedin-adapter');
const twitter=require('./twitter-adapter');
const facebook=require('./facebook-adapter');

ensure();
const cfg=config(),pidFile=path.join(__dirname,'worker.pid');

const runtimes={
  threads:{adapter:threads,safety:threadsSafety},
  linkedin:{adapter:linkedin,safety:linkedinSafety},
  twitter:{adapter:twitter,safety:twitterSafety},
  facebook:{adapter:facebook,safety:facebookSafety}
};
for(const [platform,rt] of Object.entries(runtimes))contract.assertAdapter(platform,rt.adapter);

function log(s){const line=new Date().toISOString()+' '+s+'\n';fs.appendFileSync(path.join(__dirname,'logs','worker.log'),line);console.log(line.trim());}
function pidAlive(pid){
  const n=Number(pid);if(!Number.isInteger(n)||n<=0)return false;
  try{process.kill(n,0);return true;}catch(e){return e?.code==='EPERM';}
}
function workerLockError(pid){
  const e=new Error('WORKER_ALREADY_RUNNING'+(pid?' pid='+pid:''));
  e.code='WORKER_ALREADY_RUNNING';
  return e;
}
function acquirePidLock(file=pidFile){
  fs.mkdirSync(path.dirname(file),{recursive:true});
  for(let attempt=0;attempt<4;attempt++){
    try{
      fs.writeFileSync(file,String(process.pid),{encoding:'utf8',flag:'wx'});
      return process.pid;
    }catch(e){
      if(e?.code!=='EEXIST')throw e;
      let oldPid=null;try{oldPid=Number(fs.readFileSync(file,'utf8').trim())||null;}catch{}
      if(oldPid&&pidAlive(oldPid))throw workerLockError(oldPid);
      const tomb=file+'.stale-'+process.pid+'-'+Date.now()+'-'+attempt;
      try{
        fs.renameSync(file,tomb);
        try{fs.rmSync(tomb,{force:true});}catch{}
      }catch(renameError){
        if(renameError?.code!=='ENOENT')continue;
      }
    }
  }
  throw workerLockError();
}
function releasePidLock(file=pidFile){
  try{
    if(!fs.existsSync(file))return;
    const owner=Number(fs.readFileSync(file,'utf8').trim());
    if(owner===process.pid)fs.rmSync(file,{force:true});
  }catch{}
}
function safetyBlocked(e){
  if(e&&(e.safety||e.blocked||e.blockState))return true;
  return /_(AUTH_REQUIRED|PROVIDER_AUTH_REQUIRED|PROVIDER_BUDGET_EXHAUSTED|HUMAN_REQUIRED|PLATFORM_RISK_HOLD|COOLDOWN|RATE_LIMITED|LOCAL_CIRCUIT_BREAKER|PROFILE_BUSY)/.test(String(e?.code||e?.message||''));
}
function patchRunning(file,patch){
  const p=path.join(qdir('running'),file);
  try{const j={...readJson(p),...patch};writeJson(p,j);}catch{}
}
function durableOutputsExist(job){
  return !!(job?.output&&job?.jsonOutput&&fs.existsSync(job.output)&&fs.existsSync(job.jsonOutput));
}
function recoverRunning(){
  const recovered=[];
  for(const file of list('running')){
    try{
      const runningPath=path.join(qdir('running'),file);
      const current=readJson(runningPath);
      const prepared=String(current.status||'running').toLowerCase();
      const recoveredAt=new Date().toISOString();

      if(prepared==='done'&&durableOutputsExist(current)){
        moveJob(file,'running','done',{
          status:'done',
          recoveredAt,
          recoveryReason:'prepared_done_transition'
        });
        try{
          const platform=contract.canonicalPlatform(current.platform);
          checkpoint.clear(current.id,platform);
        }catch{}
        recovered.push(file);
        log('recovered '+file+' prepared running->done');
        continue;
      }

      if(prepared==='failed'||prepared==='blocked'){
        moveJob(file,'running',prepared,{
          status:prepared,
          recoveredAt,
          recoveryReason:'prepared_'+prepared+'_transition'
        });
        recovered.push(file);
        log('recovered '+file+' prepared running->'+prepared);
        continue;
      }

      const nextCrashRecoveries=Number(current.crashRecoveries||0)+1;
      const maxCrashRecoveries=Number(cfg.maxCrashRecoveries||3);
      if(nextCrashRecoveries>maxCrashRecoveries){
        moveJob(file,'running','failed',{
          status:'failed',
          finishedAt:recoveredAt,
          recoveredAt,
          crashRecoveries:nextCrashRecoveries,
          recoveryReason:'crash_loop_detected',
          error:'CRASH_LOOP_DETECTED after '+nextCrashRecoveries+' interrupted executions',
          errorCode:'CRASH_LOOP_DETECTED',
          genericCode:'CRASH_LOOP_DETECTED',
          resumeAllowed:false
        });
        recovered.push(file);
        log('recovered '+file+' running->failed crash_loop_detected');
        continue;
      }
      moveJob(file,'running','pending',{
        status:'pending',
        recoveredAt,
        crashRecoveries:nextCrashRecoveries,
        recoveryReason:prepared==='done'?'prepared_done_outputs_missing':'worker_restart',
        error:null
      });
      recovered.push(file);
      log('recovered '+file+' running->pending crashRecoveries='+nextCrashRecoveries);
    }catch(e){log('recover_failed '+file+' '+String(e.message||e));}
  }
  return recovered;
}
async function run(file){
  const job=moveJob(file,'pending','running',{status:'running',startedAt:new Date().toISOString(),runtimeVersion:cfg.runtimeVersion||'1.0.0'});
  let platform=String(job.platform||'unknown'),rt=null;
  try{
    platform=contract.canonicalPlatform(job.platform);
    rt=runtimes[platform];
    if(!rt)throw new Error('Unsupported platform: '+job.platform);
    rt.safety.preflight();
    const raw=await rt.adapter.collect(job.url,{
      ...job,
      onProgress:p=>patchRunning(file,{progress:p,lastProgressAt:new Date().toISOString()})
    });
    const normalized=contract.finalize(platform,raw,job);
    const rows=rt.adapter.parseCards(normalized);
    const out=job.output||defaultJobOutput(platform,normalized.ownerUsername,job.id,'md');
    fs.mkdirSync(path.dirname(out),{recursive:true});
    atomicWriteText(out,rt.adapter.toMarkdown(normalized,rows));
    const jsonOut=out.replace(/\.md$/i,'.json');
    writeJson(jsonOut,{job,contractVersion:contract.CONTRACT_VERSION,...normalized,comments:rows});
    moveJob(file,'running','done',{
      status:'done',
      finishedAt:new Date().toISOString(),
      output:out,
      jsonOutput:jsonOut,
      count:rows.length,
      l1:normalized.l1??null,l2:normalized.l2??null,l3:normalized.l3??null,
      gapCount:normalized.gapCount??null,
      paginationComplete:normalized.pagination?.complete??null,
      completenessStatus:normalized.completeness?.status??'unknown',
      provider:normalized.provider?.primary??null,
      contractVersion:contract.CONTRACT_VERSION
    });
    checkpoint.clear(job.id,platform);
    log('done '+job.id+' platform='+platform+' comments='+rows.length+' completeness='+normalized.completeness?.status);
  }catch(e){
    const to=safetyBlocked(e)?'blocked':'failed';
    moveJob(file,'running',to,{
      status:to,
      finishedAt:new Date().toISOString(),
      error:String(e.message||e),
      errorCode:e.code||null,
      genericCode:e.genericCode||null,
      safetyCode:e.safety?e.code||null:null,
      blockState:e.blockState||null,
      resumeAllowed:to==='blocked'?!!e.resumeAllowed:null,
      provider:e.provider||null
    });
    log(to+' '+job.id+' platform='+platform+' '+(e.code||'')+' resumeAllowed='+(to==='blocked'?!!e.resumeAllowed:'n/a')+' '+e.message);
  }
}
let signalStop=false;
async function shutdownRuntimes(){
  const seen=new Set();
  for(const rt of Object.values(runtimes)){
    const adapter=rt.adapter;
    if(seen.has(adapter))continue;
    seen.add(adapter);
    if(typeof adapter.shutdown==='function'){
      try{await adapter.shutdown();}catch(e){log('shutdown_adapter_failed '+String(e.message||e));}
    }
  }
}
function requestSignalStop(signal){
  signalStop=true;
  log('worker signal '+signal+' requested');
}
async function main(){
  acquirePidLock();
  recoverRunning();
  const onSigInt=()=>requestSignalStop('SIGINT');
  const onSigTerm=()=>requestSignalStop('SIGTERM');
  process.once('SIGINT',onSigInt);
  process.once('SIGTERM',onSigTerm);
  log('worker start pid='+process.pid+' runtimeVersion='+(cfg.runtimeVersion||'1.0.0'));
  try{
    while(!signalStop){
      const stopFile=path.join(__dirname,'stop.flag');
      if(fs.existsSync(stopFile)){fs.rmSync(stopFile,{force:true});log('worker stop requested');break;}
      const files=list('pending');
      if(files.length)await run(files[0]);else await new Promise(r=>setTimeout(r,cfg.pollMs));
    }
  }finally{
    process.removeListener('SIGINT',onSigInt);
    process.removeListener('SIGTERM',onSigTerm);
    await shutdownRuntimes();
    releasePidLock();
  }
}
if(require.main===module){
  main().catch(async e=>{
    try{await shutdownRuntimes();}catch{}
    releasePidLock();
    log('fatal '+e.stack);
    process.exit(1);
  });
}

module.exports={runtimes,safetyBlocked,durableOutputsExist,recoverRunning,run,shutdownRuntimes,pidAlive,acquirePidLock,releasePidLock,main};
