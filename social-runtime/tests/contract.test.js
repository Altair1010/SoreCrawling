const test=require('node:test');
const assert=require('node:assert/strict');
const c=require('../adapter-contract');

test('contract finalizes threads completeness and hierarchy',()=>{
  const raw={
    ownerUsername:'u',rootExpectedDirect:2,gapCount:0,
    comments:[
      {id:'1',parentId:'root',layer:1,username:'a',content:'x'},
      {id:'2',parentId:'root',layer:1,username:'b',content:'y'}
    ],
    pagination:{style:'relay-cursor',complete:true,capHit:false}
  };
  const out=c.finalize('threads',raw,{id:'j1'});
  assert.equal(out.contractVersion,'1.0.0');
  assert.equal(out.hierarchy.l1,2);
  assert.equal(out.completeness.status,'complete');
  assert.equal(out.jobId,'j1');
});

test('contract never upgrades a known gap to complete',()=>{
  const out=c.finalize('threads',{
    ownerUsername:'u',rootExpectedDirect:3,gapCount:1,
    comments:[{id:'1',parentId:'root',layer:1,username:'a',content:'x'}],
    pagination:{style:'relay-cursor',complete:true,capHit:false}
  });
  assert.equal(out.completeness.status,'partial');
  assert.ok(out.completeness.gap>=1);
});

test('explicit zero gap cannot override an expected-count shortfall',()=>{
  const x=c.normalizeCompleteness({status:'complete',expected:5,collected:3,gap:0},3);
  assert.equal(x.status,'partial');
  assert.equal(x.gap,2);
  assert.equal(x.proven,false);
});

test('adapter shape is enforced',()=>{
  assert.equal(c.assertAdapter('threads',{collect(){},parseCards(){},toMarkdown(){}}),true);
  assert.throws(()=>c.assertAdapter('threads',{collect(){}}),/ADAPTER_CONTRACT_INVALID/);
});

test('platform aliases canonicalize',()=>{
  assert.equal(c.canonicalPlatform('x'),'twitter');
  assert.equal(c.canonicalPlatform('fb'),'facebook');
  assert.equal(c.canonicalPlatform('li'),'linkedin');
});
