const test=require('node:test');
const assert=require('node:assert/strict');
const {itemFromNode,deriveThreadsCompleteness}=require('../threads-graphql-adapter');

test('Threads preserves missing direct-reply count as unknown',()=>{
  const row=itemFromNode({
    pk:'11',
    user:{username:'alice'},
    caption:{text:'hello'},
    text_post_app_info:{}
  },'10',1,0);
  assert.equal(row.directReplyCount,null);
});

test('Threads missing nested reply-count prevents complete',()=>{
  const x=deriveThreadsCompleteness({
    rootExpectedDirect:1,
    paginationCapHit:false,
    paginationUnproven:false,
    gapCount:0,
    unknownReplyCounters:1
  });
  assert.equal(x.status,'unknown');
  assert.match(x.reason,/direct-reply count/i);
});

test('Threads complete requires known counters and proven exhaustion',()=>{
  const x=deriveThreadsCompleteness({
    rootExpectedDirect:1,
    paginationCapHit:false,
    paginationUnproven:false,
    gapCount:0,
    unknownReplyCounters:0
  });
  assert.equal(x.status,'complete');
});
