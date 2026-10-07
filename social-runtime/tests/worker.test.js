const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('fs');
const path=require('path');
const worker=require('../worker');
const {qdir,writeJson}=require('../lib');
const checkpoint=require('../checkpoint');

test('worker registers all four first-class runtimes',()=>{
  assert.deepEqual(Object.keys(worker.runtimes).sort(),['facebook','linkedin','threads','twitter']);
  for(const rt of Object.values(worker.runtimes)){
    assert.equal(typeof rt.adapter.collect,'function');
    assert.equal(typeof rt.adapter.parseCards,'function');
    assert.equal(typeof rt.adapter.toMarkdown,'function');
    assert.equal(typeof rt.safety.preflight,'function');
  }
});

test('worker recovers stale running jobs to pending',()=>{
  const id='recovery-test-'+Date.now(),file=id+'.json';
  const running=path.join(qdir('running'),file),pending=path.join(qdir('pending'),file);
  writeJson(running,{id,platform:'twitter',url:'https://x.com/a/status/1',status:'running'});
  const recovered=worker.recoverRunning();
  assert.ok(recovered.includes(file));
  assert.equal(fs.existsSync(running),false);
  assert.equal(fs.existsSync(pending),true);
  const j=JSON.parse(fs.readFileSync(pending,'utf8'));
  assert.equal(j.status,'pending');
  assert.equal(j.recoveryReason,'worker_restart');
  fs.rmSync(pending,{force:true});
});

test('repeated interrupted executions are bounded and fail closed',()=>{
  const id='crash-loop-'+Date.now(),file=id+'.json';
  const running=path.join(qdir('running'),file),failed=path.join(qdir('failed'),file),pending=path.join(qdir('pending'),file);
  try{
    writeJson(running,{id,platform:'twitter',url:'https://x.com/a/status/1',status:'running',crashRecoveries:3});
    worker.recoverRunning();
    assert.equal(fs.existsSync(running),false);
    assert.equal(fs.existsSync(pending),false);
    assert.equal(fs.existsSync(failed),true);
    const j=JSON.parse(fs.readFileSync(failed,'utf8'));
    assert.equal(j.status,'failed');
    assert.equal(j.errorCode,'CRASH_LOOP_DETECTED');
    assert.equal(j.crashRecoveries,4);
  }finally{
    fs.rmSync(running,{force:true});fs.rmSync(pending,{force:true});fs.rmSync(failed,{force:true});
  }
});

test('prepared done transition recovers to done without replay',()=>{
  const id='prepared-done-'+Date.now(),file=id+'.json';
  const running=path.join(qdir('running'),file),done=path.join(qdir('done'),file),pending=path.join(qdir('pending'),file);
  const outDir=path.join(__dirname,'..','outputs','Twitter','prepared-recovery');
  const md=path.join(outDir,id+'.md'),json=path.join(outDir,id+'.json');
  try{
    fs.mkdirSync(outDir,{recursive:true});
    fs.writeFileSync(md,'# done\n','utf8');
    fs.writeFileSync(json,'{}','utf8');
    checkpoint.save(id,'twitter',{phase:'collected'});
    writeJson(running,{id,platform:'twitter',url:'https://x.com/a/status/1',status:'done',output:md,jsonOutput:json});
    const recovered=worker.recoverRunning();
    assert.ok(recovered.includes(file));
    assert.equal(fs.existsSync(running),false);
    assert.equal(fs.existsSync(pending),false);
    assert.equal(fs.existsSync(done),true);
    const j=JSON.parse(fs.readFileSync(done,'utf8'));
    assert.equal(j.status,'done');
    assert.equal(j.recoveryReason,'prepared_done_transition');
    assert.equal(checkpoint.load(id,'twitter'),null);
  }finally{
    fs.rmSync(running,{force:true});fs.rmSync(done,{force:true});fs.rmSync(pending,{force:true});
    checkpoint.clear(id,'twitter');
    try{fs.rmSync(outDir,{recursive:true,force:true});}catch{}
  }
});

test('prepared done without durable outputs is requeued for replay',()=>{
  const id='prepared-done-missing-'+Date.now(),file=id+'.json';
  const running=path.join(qdir('running'),file),done=path.join(qdir('done'),file),pending=path.join(qdir('pending'),file);
  try{
    checkpoint.save(id,'twitter',{phase:'collected'});
    writeJson(running,{id,platform:'twitter',url:'https://x.com/a/status/1',status:'done',output:'Z:\\missing.md',jsonOutput:'Z:\\missing.json'});
    worker.recoverRunning();
    assert.equal(fs.existsSync(running),false);
    assert.equal(fs.existsSync(done),false);
    assert.equal(fs.existsSync(pending),true);
    const j=JSON.parse(fs.readFileSync(pending,'utf8'));
    assert.equal(j.status,'pending');
    assert.equal(j.recoveryReason,'prepared_done_outputs_missing');
    assert.notEqual(checkpoint.load(id,'twitter'),null);
  }finally{
    fs.rmSync(running,{force:true});fs.rmSync(done,{force:true});fs.rmSync(pending,{force:true});
    checkpoint.clear(id,'twitter');
  }
});

test('unsupported platform becomes failed instead of crashing the worker',async()=>{
  const id='invalid-platform-'+Date.now(),file=id+'.json';
  const pending=path.join(qdir('pending'),file),failed=path.join(qdir('failed'),file);
  writeJson(pending,{id,platform:'not-a-platform',url:'https://example.com',status:'pending'});
  await worker.run(file);
  assert.equal(fs.existsSync(pending),false);
  assert.equal(fs.existsSync(failed),true);
  const j=JSON.parse(fs.readFileSync(failed,'utf8'));
  assert.equal(j.status,'failed');
  assert.match(j.error,/Unsupported platform/i);
  fs.rmSync(failed,{force:true});
});

test('worker PID lock is exclusive and recovers a stale owner',()=>{
  const lock=path.join(__dirname,'..','state','worker-test-'+Date.now()+'.pid');
  try{
    worker.acquirePidLock(lock);
    assert.throws(()=>worker.acquirePidLock(lock),e=>e&&e.code==='WORKER_ALREADY_RUNNING');
    worker.releasePidLock(lock);
    assert.equal(fs.existsSync(lock),false);

    fs.writeFileSync(lock,'999999999','utf8');
    worker.acquirePidLock(lock);
    assert.equal(Number(fs.readFileSync(lock,'utf8').trim()),process.pid);
  }finally{
    worker.releasePidLock(lock);
    fs.rmSync(lock,{force:true});
    for(const f of fs.readdirSync(path.dirname(lock)).filter(x=>x.startsWith(path.basename(lock)+'.stale-'))){
      fs.rmSync(path.join(path.dirname(lock),f),{force:true});
    }
  }
});

test('checkpoint clears only after successful worker finalization',async()=>{
  const rt=worker.runtimes.twitter;
  const originalAdapter=rt.adapter;
  const originalPreflight=rt.safety.preflight;
  const okId='checkpoint-success-'+Date.now(),okFile=okId+'.json';
  const badId='checkpoint-fail-'+Date.now(),badFile=badId+'.json';
  const done=path.join(qdir('done'),okFile),failed=path.join(qdir('failed'),badFile);
  try{
    rt.safety.preflight=()=>({});
    rt.adapter={
      async collect(url,job){return {url,ownerUsername:'test-owner',comments:[],completeness:{status:'complete',expected:0,collected:0,gap:0,basis:'fixture'},pagination:{style:'fixture',complete:true,capHit:false},checkpoint:{resumed:true}};},
      parseCards(raw){return raw.comments;},
      toMarkdown(){return '# fixture\n';}
    };
    checkpoint.save(okId,'twitter',{phase:'fixture'});
    writeJson(path.join(qdir('pending'),okFile),{id:okId,platform:'twitter',url:'https://x.com/a/status/1',status:'pending'});
    await worker.run(okFile);
    assert.equal(fs.existsSync(done),true);
    assert.equal(checkpoint.load(okId,'twitter'),null);

    rt.adapter={
      async collect(url){return {url,ownerUsername:'',comments:[],completeness:{status:'complete',expected:0,collected:0,gap:0,basis:'fixture'},pagination:{style:'fixture',complete:true,capHit:false}};},
      parseCards(raw){return raw.comments;},
      toMarkdown(){return '# fixture\n';}
    };
    checkpoint.save(badId,'twitter',{phase:'fixture'});
    writeJson(path.join(qdir('pending'),badFile),{id:badId,platform:'twitter',url:'https://x.com/a/status/2',status:'pending'});
    await worker.run(badFile);
    assert.equal(fs.existsSync(failed),true);
    assert.notEqual(checkpoint.load(badId,'twitter'),null);
  }finally{
    rt.adapter=originalAdapter;
    rt.safety.preflight=originalPreflight;
    fs.rmSync(done,{force:true});
    fs.rmSync(failed,{force:true});
    checkpoint.clear(okId,'twitter');
    checkpoint.clear(badId,'twitter');
    const outDir=path.join(__dirname,'..','outputs','Twitter','test-owner');
    try{fs.rmSync(outDir,{recursive:true,force:true});}catch{}
  }
});
