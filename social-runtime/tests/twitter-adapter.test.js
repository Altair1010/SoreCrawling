const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('fs');
const os=require('os');
const path=require('path');
const cp=require('child_process');
const {normalizeXPayloads,flattenReplies,buildXtfEnv}=require('../twitter-adapter');

test('X reply tree is flattened with stable hierarchy',()=>{
  const rows=flattenReplies([
    {tweet_id:'11',author:'@a',text:'one',likes:2,replies:1,thread_replies:[
      {tweet_id:'12',author:'@b',text:'two',likes:1,replies:0}
    ]}
  ],'10');
  assert.equal(rows.length,2);
  assert.equal(rows[0].layer,1);
  assert.equal(rows[1].layer,2);
  assert.equal(rows[1].parentId,'11');
});

test('X completeness is explicit rather than silent success',()=>{
  const out=normalizeXPayloads(
    'https://x.com/root/status/10',
    {username:'root',tweet_id:'10',tweet:{screen_name:'root',replies:4}},
    {backend:'nitter',replies:[{tweet_id:'11',author:'@a',text:'one'}]}
  );
  assert.equal(out.completeness.status,'partial');
  assert.equal(out.completeness.expected,4);
  assert.equal(out.provider.primary,'x-tweet-fetcher');
});

test('zero expected X replies can be proven complete',()=>{
  const out=normalizeXPayloads(
    'https://x.com/root/status/10',
    {username:'root',tweet_id:'10',tweet:{screen_name:'root',replies:0}},
    {backend:'nitter',replies:[]}
  );
  assert.equal(out.completeness.status,'complete');
});

test('X child environment excludes unrelated provider secrets',()=>{
  const secret='SOCIALCRAWL_API_KEY',allowed='XTF_TEST_PUBLIC';
  const oldSecret=process.env[secret],oldAllowed=process.env[allowed];
  process.env[secret]='sentinel-socialcrawl-secret';
  process.env[allowed]='ok';
  try{
    const env=buildXtfEnv();
    assert.equal(env[secret],undefined);
    assert.equal(env[allowed],'ok');
    assert.ok(env.SORC_X_WIRE_STATE);
  }finally{
    if(oldSecret===undefined)delete process.env[secret];else process.env[secret]=oldSecret;
    if(oldAllowed===undefined)delete process.env[allowed];else process.env[allowed]=oldAllowed;
  }
});

test('X wire guard counts actual actions and blocks before exceeding hard budget',()=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'gra-x-wire-'));
  const state=path.join(dir,'wire.json');
  const env=buildXtfEnv();
  env.SORC_X_WIRE_STATE=state;
  env.SORC_X_WIRE_SOFT_PER_MINUTE='0';
  env.SORC_X_WIRE_HARD_PER_MINUTE='1';
  env.SORC_X_WIRE_HARD_PER_10_MINUTES='1';
  env.SORC_X_WIRE_DISABLE_DELAYS='1';
  env.PYTHONPATH=path.resolve(__dirname,'..','..','external','x-tweet-fetcher','src');
  const script=[
    'from xtf.sorc_guard import before_wire',
    'from xtf.exceptions import LocalCircuitBreaker',
    'before_wire("first")',
    'try:',
    '    before_wire("second")',
    '    print("NO_BLOCK")',
    'except LocalCircuitBreaker:',
    '    print("BLOCK")'
  ].join('\n');
  try{
    const result=cp.spawnSync('python',['-c',script],{env,encoding:'utf8',timeout:20000});
    assert.equal(result.status,0,result.stderr||result.stdout);
    assert.match(result.stdout,/BLOCK/);
    const raw=JSON.parse(fs.readFileSync(state,'utf8'));
    assert.equal(raw.events.length,1);
    assert.equal(raw.events[0].kind,'first');
    assert.equal(raw.lastSignal.type,'LOCAL_CIRCUIT_BREAKER');
    const serialized=JSON.stringify(raw);
    assert.doesNotMatch(serialized,/https?:\/\//i);
    assert.doesNotMatch(serialized,/SOCIALCRAWL/i);
  }finally{
    fs.rmSync(dir,{recursive:true,force:true});
  }
});
