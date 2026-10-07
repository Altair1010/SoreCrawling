const fs=require('fs');
const path=require('path');
const {ROOT,writeJson}=require('./lib');

const DIR=path.join(ROOT,'state','checkpoints');

function ensure(){fs.mkdirSync(DIR,{recursive:true});}
function safe(s){return String(s||'').replace(/[^A-Za-z0-9._-]+/g,'_');}
function fileFor(jobId,platform){ensure();return path.join(DIR,safe(platform)+'-'+safe(jobId)+'.json');}
function load(jobId,platform){
  if(!jobId)return null;
  const p=fileFor(jobId,platform);
  if(!fs.existsSync(p))return null;
  try{return JSON.parse(fs.readFileSync(p,'utf8'));}catch{return null;}
}
function save(jobId,platform,patch={}){
  if(!jobId)return null;
  const p=fileFor(jobId,platform),old=load(jobId,platform)||{};
  const next={...old,...patch,jobId:String(jobId),platform:String(platform),updatedAt:new Date().toISOString()};
  writeJson(p,next);
  return next;
}
function clear(jobId,platform){
  if(!jobId)return;
  const p=fileFor(jobId,platform);
  try{fs.rmSync(p,{force:true});}catch{}
}
module.exports={DIR,fileFor,load,save,clear};
