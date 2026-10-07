const fs=require('fs');
const path=require('path');
const {ROOT}=require('./lib');
const {createProviderSafety}=require('./provider-safety');

const base=createProviderSafety('twitter','twitterSafety',{
  policyVersion:1,
  softPerMinute:10,
  hardPerMinute:20,
  hardPer10Minutes:120,
  defaultCooldownMs:900000,
  minDelayMs:1000,
  maxDelayMs:5000
});

function wireStateFile(){
  const dir=process.env.SORC_SOCIAL_STATE_DIR?path.resolve(process.env.SORC_SOCIAL_STATE_DIR):path.join(ROOT,'state');
  return path.join(dir,'twitter-wire.json');
}
function wireStatus(){
  const file=wireStateFile(),now=Date.now();
  let raw={schemaVersion:1,events:[],lastSignal:null};
  try{
    const parsed=JSON.parse(fs.readFileSync(file,'utf8'));
    if(parsed&&typeof parsed==='object')raw={...raw,...parsed};
  }catch{}
  const events=(Array.isArray(raw.events)?raw.events:[]).map(e=>typeof e==='object'?e:{at:Number(e)||0,kind:'upstream_request'})
    .filter(e=>Number(e.at)>0&&now-Number(e.at)<600000);
  return {
    stateFile:file,
    lastMinute:events.filter(e=>now-Number(e.at)<60000).length,
    last10Minutes:events.length,
    lastEventAt:events.length?new Date(Number(events[events.length-1].at)).toISOString():null,
    lastSignal:raw.lastSignal||null
  };
}

module.exports={...base,status:()=>({...base.status(),wire:wireStatus()}),wireStatus,wireStateFile};
