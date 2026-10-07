const test=require('node:test');
const assert=require('node:assert/strict');
const {unwrapItems,pagingOf,normalizeFbComment,idem,deriveFacebookCompleteness}=require('../facebook-adapter');

test('Facebook SocialCrawl envelope is unwrapped',()=>{
  const j={data:{items:[{comment:{id:'c1'}}]}};
  assert.equal(unwrapItems(j).length,1);
});

test('Facebook paging requires positive exhaustion proof',()=>{
  assert.equal(pagingOf({data:{paging:{has_more:true,next_cursor:'abc'}}}).state,'next');
  assert.equal(pagingOf({data:{paging:{has_more:false}}}).state,'complete');
  assert.equal(pagingOf({data:{paging:{has_more:true}}}).state,'incomplete');
  assert.equal(pagingOf({data:{}}).state,'unknown');
  assert.equal(pagingOf({data:{paging:{next_cursor:'abc'}}}).state,'next');
  assert.equal(pagingOf({data:{paging:{has_more:false,next_cursor:'abc'}}}).state,'unknown');
});

test('Facebook comment normalization preserves expansion tokens',()=>{
  const row={comment:{
    id:'c1',text:'hello',
    author:{username:'user1'},
    engagement:{likes:3,replies:2},
    ext:{feedback_id:'f1',expansion_token:'e1'}
  }};
  const x=normalizeFbComment(row,null,1,0);
  assert.equal(x.id,'c1');
  assert.equal(x.username,'user1');
  assert.equal(x.directReplyCount,2);
  assert.equal(x.providerExt.feedbackId,'f1');
  assert.equal(x.providerExt.expansionToken,'e1');
});

test('Facebook missing reply-count cannot be promoted to complete',()=>{
  const x=deriveFacebookCompleteness({
    rootDone:true,rootUnproven:false,rootKnownIncomplete:false,capHit:false,
    gapCount:0,nestedIssueCount:0,unknownReplyCounters:1
  });
  assert.equal(x.status,'unknown');
  assert.match(x.reason,/reply-count/i);
});

test('Facebook positive exhaustion with known reply-counts can be complete',()=>{
  const x=deriveFacebookCompleteness({
    rootDone:true,rootUnproven:false,rootKnownIncomplete:false,capHit:false,
    gapCount:0,nestedIssueCount:0,unknownReplyCounters:0
  });
  assert.equal(x.status,'complete');
});

test('Facebook idempotency key binds full request params independent of key order',()=>{
  const a=idem('job1','post/comments',{url:'https://facebook.com/p/1',cursor:'c1'},'');
  const b=idem('job1','post/comments',{cursor:'c1',url:'https://facebook.com/p/1'},'');
  const c=idem('job1','post/comments',{url:'https://facebook.com/p/2',cursor:'c1'},'');
  assert.equal(a,b);
  assert.notEqual(a,c);
});
