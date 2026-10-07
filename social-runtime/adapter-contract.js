const crypto=require('crypto');

const CONTRACT_VERSION='1.0.0';
const COMPLETENESS=Object.freeze({COMPLETE:'complete',PARTIAL:'partial',UNKNOWN:'unknown'});

function canonicalPlatform(v){
  const k=String(v||'').toLowerCase();
  if(k==='x'||k==='twitter')return 'twitter';
  if(k==='fb'||k==='facebook')return 'facebook';
  if(k==='li'||k==='linkedin')return 'linkedin';
  if(k==='threads')return 'threads';
  throw new Error('Unsupported platform: '+v);
}
function num(v,fallback=0){const n=Number(v);return Number.isFinite(n)?n:fallback;}
function stableId(parts){
  return crypto.createHash('sha256').update(parts.map(x=>String(x??'')).join('\u241f')).digest('hex').slice(0,24);
}
function normalizeComment(x={},fallback={}){
  const id=String(x.id||x.pk||x.commentId||fallback.id||stableId([
    fallback.platform,fallback.parentId,x.username,x.author,x.content,x.text,fallback.order
  ]));
  const parentId=x.parentId==null?(fallback.parentId==null?null:String(fallback.parentId)):String(x.parentId);
  return {
    ...x,
    id,
    parentId,
    layer:Math.max(1,num(x.layer,fallback.layer||1)),
    order:num(x.order,fallback.order||0),
    username:String(x.username||x.author||fallback.username||'unknown').replace(/^@/,''),
    content:String(x.content??x.text??fallback.content??'').trim(),
    like:num(x.like??x.likes,0),
    share:num(x.share??x.shares??x.retweets,0),
    directReplyCount:x.directReplyCount==null?(x.replyCount==null?(x.replies==null?null:num(x.replies,0)):num(x.replyCount,0)):num(x.directReplyCount,0)
  };
}
function hierarchy(comments=[]){
  const out={l1:0,l2:0,l3:0,maxDepth:0};
  for(const x of comments){
    const l=Math.max(1,num(x.layer,1));out.maxDepth=Math.max(out.maxDepth,l);
    if(l===1)out.l1++;else if(l===2)out.l2++;else if(l===3)out.l3++;
  }
  return out;
}
function normalizePagination(p={}){
  return {
    style:p.style||'unknown',
    pages:p.pages==null?null:num(p.pages,0),
    complete:p.complete==null?null:!!p.complete,
    cursor:p.cursor??null,
    capHit:!!p.capHit,
    reason:p.reason||null
  };
}
function normalizeCompleteness(c={},collected=0){
  let status=Object.values(COMPLETENESS).includes(c.status)?c.status:COMPLETENESS.UNKNOWN;
  const collectedCount=num(c.collected,collected);
  const expected=c.expected==null?null:num(c.expected,0);
  const expectedGap=expected==null?null:Math.max(0,expected-collectedCount);
  const explicitGap=c.gap==null?null:Math.max(0,num(c.gap,0));
  const gap=explicitGap==null?expectedGap:(expectedGap==null?explicitGap:Math.max(explicitGap,expectedGap));
  if(status===COMPLETENESS.COMPLETE && ((gap!=null&&gap>0) || c.proven===false))status=COMPLETENESS.PARTIAL;
  return {
    status,
    proven:status===COMPLETENESS.COMPLETE,
    expected,
    collected:collectedCount,
    gap,
    basis:c.basis||null,
    reason:status===COMPLETENESS.COMPLETE?null:(c.reason||null)
  };
}
function inferProvider(platform,raw={}){
  const primary=raw.provider?.primary||raw.endpointMode||
    (platform==='threads'?'threads-web-graphql':platform==='linkedin'?'linkedin-voyager':'unknown');
  return {
    primary,
    used:Array.isArray(raw.provider?.used)?raw.provider.used:[primary],
    fallbackUsed:!!raw.provider?.fallbackUsed,
    detail:raw.provider?.detail||null
  };
}
function inferCompleteness(platform,raw,comments,pagination){
  if(raw.completeness)return normalizeCompleteness(raw.completeness,comments.length);
  if(platform==='threads'){
    const gap=num(raw.gapCount,0);
    const recoveredL1=raw.l1==null?comments.filter(x=>Number(x.layer||1)===1).length:num(raw.l1,0);
    const rootGap=raw.rootExpectedDirect==null?0:Math.max(0,num(raw.rootExpectedDirect,0)-recoveredL1);
    const totalGap=Math.max(gap,rootGap);
    const paginationProven=pagination.complete===true&&!pagination.capHit;
    const complete=paginationProven&&totalGap===0&&raw.rootExpectedDirect!=null;
    const partial=totalGap>0||pagination.capHit||pagination.complete===false;
    return normalizeCompleteness({
      status:complete?COMPLETENESS.COMPLETE:(partial?COMPLETENESS.PARTIAL:COMPLETENESS.UNKNOWN),
      expected:raw.rootExpectedDirect,
      gap:totalGap,
      basis:'direct-reply counters + Relay cursor exhaustion',
      reason:complete?null:(totalGap>0?'reply counter gaps remain':(pagination.capHit?'pagination page cap hit':(pagination.complete===false?'pagination exhaustion not proven':'root expected count unavailable')))
    },comments.length);
  }
  if(platform==='linkedin'){
    const gap=num(raw.gapCount,0);
    const complete=pagination.complete===true&&gap===0;
    return normalizeCompleteness({
      status:complete?COMPLETENESS.COMPLETE:(gap>0?COMPLETENESS.PARTIAL:COMPLETENESS.UNKNOWN),
      gap,
      basis:'Voyager pagination + recovered reply counters',
      reason:complete?null:(gap>0?'nested reply gaps remain':'endpoint exhaustion not proven')
    },comments.length);
  }
  return normalizeCompleteness({status:COMPLETENESS.UNKNOWN,reason:'adapter did not provide completeness proof'},comments.length);
}
function finalize(platformInput,raw={},job={}){
  const platform=canonicalPlatform(platformInput);
  const comments=(raw.comments||[]).map((x,i)=>normalizeComment(x,{platform,order:i}));
  const h=hierarchy(comments);
  const pagination=normalizePagination(raw.pagination||{
    style:raw.paginationStyle,
    pages:raw.directPages,
    complete:raw.paginationComplete,
    capHit:raw.paginationCapHit
  });
  const completeness=inferCompleteness(platform,raw,comments,pagination);
  return {
    ...raw,
    contractVersion:CONTRACT_VERSION,
    platform,
    jobId:job.id||raw.jobId||null,
    provider:inferProvider(platform,raw),
    comments,
    total:comments.length,
    hierarchy:h,
    l1:raw.l1==null?h.l1:num(raw.l1),
    l2:raw.l2==null?h.l2:num(raw.l2),
    l3:raw.l3==null?h.l3:num(raw.l3),
    pagination,
    paginationComplete:pagination.complete,
    completeness,
    gapCount:raw.gapCount==null?(completeness.gap||0):num(raw.gapCount,0),
    checkpoint:raw.checkpoint||null,
    telemetry:raw.telemetry||{}
  };
}
function error(platformInput,code,message,extra={}){
  const platform=canonicalPlatform(platformInput);
  const e=new Error(message||code);
  e.code=platform.toUpperCase()+'_'+String(code).toUpperCase();
  e.genericCode=String(code).toUpperCase();
  Object.assign(e,extra);
  return e;
}
function assertAdapter(platformInput,adapter){
  const platform=canonicalPlatform(platformInput);
  for(const name of ['collect','parseCards','toMarkdown']){
    if(typeof adapter?.[name]!=='function')throw new Error('ADAPTER_CONTRACT_INVALID '+platform+' missing '+name+'()');
  }
  return true;
}

module.exports={CONTRACT_VERSION,COMPLETENESS,canonicalPlatform,stableId,normalizeComment,hierarchy,normalizePagination,normalizeCompleteness,finalize,error,assertAdapter};
