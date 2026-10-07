const test=require('node:test');
const assert=require('node:assert/strict');
const {parsePayloads,classifyPaging}=require('../linkedin-adapter');

test('LinkedIn parser preserves unknown reply-count as null',()=>{
  const payload={
    included:[{
      $type:'com.linkedin.voyager.feed.Comment',
      entityUrn:'urn:li:comment:(urn:li:activity:123,456)',
      commentary:{text:'hello'},
      commenter:{publicIdentifier:'alice'}
    }]
  };
  const rows=parsePayloads([payload],'urn:li:activity:123');
  assert.equal(rows.length,1);
  assert.equal(rows[0].replyCount,null);
  assert.equal(rows[0].username,'alice');
});

test('LinkedIn short or metadata-free pages never prove exhaustion',()=>{
  assert.equal(classifyPaging(null,0,0).state,'unknown');
  assert.equal(classifyPaging({},1,0).state,'unknown');
  assert.equal(classifyPaging({},0,0).state,'unknown');
});

test('LinkedIn paging accepts only explicit continuation or terminal evidence',()=>{
  assert.deepEqual(classifyPaging({total:100,start:0,count:50},50,0),{state:'next-start',start:50});
  assert.equal(classifyPaging({total:50,start:0,count:50},50,0).state,'complete');
  assert.equal(classifyPaging({has_more:false},1,0).state,'complete');
  assert.equal(classifyPaging({has_more:true},1,0).state,'unknown');
  assert.equal(classifyPaging({links:[]},1,0).state,'complete');
  const next=classifyPaging({links:[{rel:'next',href:'/next'}]},1,0);
  assert.equal(next.state,'next-link');
  assert.equal(next.link,'/next');
});
