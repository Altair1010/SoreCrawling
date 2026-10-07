const test=require('node:test');
const assert=require('node:assert/strict');
const cp=require('../checkpoint');

test('checkpoint save/load/clear roundtrip',()=>{
  const id='test-'+Date.now();
  cp.save(id,'twitter',{phase:'a',cursor:'c1'});
  cp.save(id,'twitter',{phase:'b'});
  const x=cp.load(id,'twitter');
  assert.equal(x.phase,'b');
  assert.equal(x.cursor,'c1');
  cp.clear(id,'twitter');
  assert.equal(cp.load(id,'twitter'),null);
});
