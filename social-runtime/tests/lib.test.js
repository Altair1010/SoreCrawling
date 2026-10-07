const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('fs');
const os=require('os');
const path=require('path');
const lib=require('../lib');

function cleanupQueue(file){
  for(const state of ['pending','running','done','failed','blocked']){
    try{fs.rmSync(path.join(lib.qdir(state),file),{force:true});}catch{}
  }
}

test('queue move crash before rename leaves exactly the source state',()=>{
  const file='atomic-before-'+Date.now()+'.json';
  const src=path.join(lib.qdir('pending'),file),dst=path.join(lib.qdir('running'),file);
  cleanupQueue(file);
  lib.writeJson(src,{id:file,status:'pending'});
  assert.throws(()=>lib.moveJob(file,'pending','running',{status:'running'},{beforeRename(){throw new Error('SIMULATED_CRASH');}}),/SIMULATED_CRASH/);
  assert.equal(fs.existsSync(src),true);
  assert.equal(fs.existsSync(dst),false);
  assert.equal(lib.readJson(src).status,'running');
  cleanupQueue(file);
});

test('queue move commit is one atomic path rename',()=>{
  const file='atomic-after-'+Date.now()+'.json';
  const src=path.join(lib.qdir('pending'),file),dst=path.join(lib.qdir('running'),file);
  cleanupQueue(file);
  lib.writeJson(src,{id:file,status:'pending'});
  assert.throws(()=>lib.moveJob(file,'pending','running',{status:'running'},{afterRename(){throw new Error('SIMULATED_CRASH');}}),/SIMULATED_CRASH/);
  assert.equal(fs.existsSync(src),false);
  assert.equal(fs.existsSync(dst),true);
  assert.equal(lib.readJson(dst).status,'running');
  cleanupQueue(file);
});

test('queue move reports durability barrier only after rename commit',()=>{
  const file='durable-rename-'+Date.now()+'.json';
  const src=path.join(lib.qdir('pending'),file),dst=path.join(lib.qdir('running'),file);
  cleanupQueue(file);
  lib.writeJson(src,{id:file,status:'pending'});
  let observed=null;
  lib.moveJob(file,'pending','running',{status:'running'},{
    afterDurabilityBarrier(info){
      observed=info;
      assert.equal(fs.existsSync(src),false);
      assert.equal(fs.existsSync(dst),true);
      assert.ok(Array.isArray(info.barriers));
      assert.ok(info.barriers.length>=1);
      for(const b of info.barriers)assert.match(b.mode,/directory-fsync|windows-barrier-file|windows-movefileex-write-through/);
    }
  });
  assert.ok(observed);
  assert.equal(fs.existsSync(dst),true);
  cleanupQueue(file);
});

test('atomic write leaves a durability barrier on Windows or fsyncs directory elsewhere',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'sorc-durable-write-'));
  const file=path.join(dir,'value.txt');
  try{
    lib.atomicWriteText(file,'hello');
    assert.equal(fs.readFileSync(file,'utf8'),'hello');
    const result=lib.syncDirectoryMetadata(dir);
    assert.match(result.mode,/directory-fsync|windows-barrier-file/);
    if(process.platform==='win32')assert.equal(fs.existsSync(path.join(dir,'.sorc-durability-barrier')),true);
  }finally{
    fs.rmSync(dir,{recursive:true,force:true});
  }
});

test('atomic output write replaces a stale prior artifact',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gra-output-replace-'));
  const file=path.join(dir,'result.json');
  try{
    lib.atomicWriteText(file,'old');
    lib.atomicWriteText(file,'new');
    assert.equal(fs.readFileSync(file,'utf8'),'new');
  }finally{
    fs.rmSync(dir,{recursive:true,force:true});
  }
});

test('scoped dotenv lookup does not populate global process.env',()=>{
  const key='SORC_TEST_SENTINEL_SECRET';
  const old=process.env[key];
  delete process.env[key];
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gra-env-'));
  const file=path.join(dir,'.env');
  fs.writeFileSync(file,key+'=super-secret-value\n','utf8');
  try{
    assert.equal(lib.envValue(key,file),'super-secret-value');
    assert.equal(process.env[key],undefined);
  }finally{
    if(old===undefined)delete process.env[key];else process.env[key]=old;
    fs.rmSync(dir,{recursive:true,force:true});
  }
});

test('sanitized child env excludes unrelated secrets and keeps approved prefixes',()=>{
  const secret='SORC_TEST_DO_NOT_INHERIT',allowed='XTF_TEST_NONSECRET';
  const oldSecret=process.env[secret],oldAllowed=process.env[allowed];
  process.env[secret]='secret-value';
  process.env[allowed]='allowed-value';
  try{
    const env=lib.sanitizedChildEnv({},['XTF_']);
    assert.equal(env[secret],undefined);
    assert.equal(env[allowed],'allowed-value');
  }finally{
    if(oldSecret===undefined)delete process.env[secret];else process.env[secret]=oldSecret;
    if(oldAllowed===undefined)delete process.env[allowed];else process.env[allowed]=oldAllowed;
  }
});

test('native durability helper is packaged on Windows',()=>{
  if(process.platform!=='win32')return;
  assert.equal(fs.existsSync(lib.WINDOWS_DURABLE_MOVE),true);
  const source=fs.readFileSync(path.join(__dirname,'..','native','sorc-durable-move.cs'),'utf8');
  assert.equal(source.includes('MOVEFILE_WRITE_THROUGH'),true);
  assert.equal(source.includes('MoveFileEx'),true);
});
