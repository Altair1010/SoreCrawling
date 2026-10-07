const crypto=require('crypto');
const cfg=require('./config.json');
const safety=require('./facebook-safety');
const checkpoint=require('./checkpoint');
const contract=require('./adapter-contract');
const {envValue}=require('./lib');

function ownerFromUrl(url){
  try{
    const u=new URL(url),p=decodeURIComponent(u.pathname);
    const m=p.match(/\/([^/?#]+)\/(?:posts|videos|reel|permalink)/i);
    return m?m[1]:null;
  }catch{return null;}
}
function providerKey(){
  const key=envValue('SOCIALCRAWL_API_KEY')||'';
  if(!key){
    throw contract.error('facebook','PROVIDER_AUTH_REQUIRED','SOCIALCRAWL_API_KEY is not configured',{
      blocked:true,blockState:'PROVIDER_AUTH_REQUIRED',resumeAllowed:true,provider:'socialcrawl'
    });
  }
  return key;
}
function baseUrl(){return String(envValue('SOCIALCRAWL_BASE_URL')||cfg.facebook?.baseUrl||'https://www.socialcrawl.dev').replace(/\/+$/,'');}
function canonicalParams(params={}){
  return Object.keys(params).sort().map(k=>[k,String(params[k]??'')]);
}
function idem(jobId,resource,params,parentId){
  return crypto.createHash('sha256').update(JSON.stringify([jobId||'adhoc',resource,canonicalParams(params),parentId||''])).digest('hex').slice(0,40);
}
async function request(resource,params={},job={},meta={}){
  await safety.beforeRequest('socialcrawl_'+resource.replace(/\W+/g,'_'));
  const key=providerKey();
  const url=new URL(baseUrl()+'/v1/facebook/'+resource);
  for(const [k,v] of Object.entries(params))if(v!==undefined&&v!==null&&v!=='')url.searchParams.set(k,String(v));
  const controller=new AbortController();
  const timeoutMs=Number(cfg.facebook?.timeoutMs||45000);
  const timer=setTimeout(()=>controller.abort(),timeoutMs);
  let res;
  try{
    res=await fetch(url,{
      method:'GET',
      headers:{'x-api-key':key,'accept':'application/json','Idempotency-Key':idem(job.id,resource,params,meta.parentId)},
      signal:controller.signal
    });
  }catch(e){
    if(e?.name==='AbortError')throw contract.error('facebook','PROVIDER_TIMEOUT','SocialCrawl request timed out; automatic retry is disabled because the call may be billable',{provider:'socialcrawl'});
    throw contract.error('facebook','PROVIDER_UNAVAILABLE','Could not reach SocialCrawl: '+String(e.message||e),{provider:'socialcrawl'});
  }finally{clearTimeout(timer);}
  safety.inspectHttp(res.status,{'retry-after':res.headers.get('retry-after')},'socialcrawl');
  let body;
  try{body=await res.json();}catch{body=null;}
  if(!res.ok){
    const providerCode=body?.error?.type||body?.error_code||null;
    const providerMessage=body?.error?.message||body?.message||('SocialCrawl HTTP '+res.status);
    if(res.status===401)throw contract.error('facebook','PROVIDER_AUTH_REQUIRED',providerMessage,{blocked:true,blockState:'PROVIDER_AUTH_REQUIRED',resumeAllowed:true,provider:'socialcrawl',providerCode});
    if(res.status===402)throw contract.error('facebook','PROVIDER_BUDGET_EXHAUSTED',providerMessage,{blocked:true,blockState:'PROVIDER_BUDGET_EXHAUSTED',resumeAllowed:true,provider:'socialcrawl',providerCode});
    if(res.status===404)throw contract.error('facebook','RESOURCE_NOT_FOUND',providerMessage,{provider:'socialcrawl',providerCode});
    if(res.status===502||res.status===503)throw contract.error('facebook','PROVIDER_UNAVAILABLE',providerMessage,{provider:'socialcrawl',providerCode});
    throw contract.error('facebook','PROVIDER_ERROR',providerMessage,{provider:'socialcrawl',providerCode,httpStatus:res.status});
  }
  if(!body||typeof body!=='object')throw contract.error('facebook','PROVIDER_INVALID_RESPONSE','SocialCrawl returned an invalid JSON envelope',{provider:'socialcrawl'});
  return {body,requestId:res.headers.get('x-request-id')||body.request_id||null};
}
function unwrapItems(j){
  const data=j?.data??j??{};
  const arr=data.items||j?.items||[];
  return Array.isArray(arr)?arr:[];
}
function pagingOf(j){
  const data=j?.data??j??{};
  const p=data.paging||data.pagination||j?.paging||j?.pagination||{};
  const cursor=p.next_cursor??p.nextCursor??data.next_cursor??data.nextCursor??null;
  const sources=[p,data];
  let hasMorePresent=false,hasRaw;
  for(const src of sources){
    if(Object.prototype.hasOwnProperty.call(src,'has_more')){hasMorePresent=true;hasRaw=src.has_more;break;}
    if(Object.prototype.hasOwnProperty.call(src,'hasMore')){hasMorePresent=true;hasRaw=src.hasMore;break;}
  }
  if(hasMorePresent){
    const hasMore=!!hasRaw;
    if(hasMore&&cursor)return {state:'next',cursor,hasMore:true,exhaustionProven:false,reason:null};
    if(!hasMore&&!cursor)return {state:'complete',cursor:null,hasMore:false,exhaustionProven:true,reason:'explicit has_more=false'};
    if(hasMore&&!cursor)return {state:'incomplete',cursor:null,hasMore:true,exhaustionProven:false,reason:'has_more=true without continuation cursor'};
    return {state:'unknown',cursor,hasMore:false,exhaustionProven:false,reason:'paging contradiction: cursor present with has_more=false'};
  }
  if(cursor)return {state:'next',cursor,hasMore:true,exhaustionProven:false,reason:'cursor present; continuation proven'};
  return {state:'unknown',cursor:null,hasMore:null,exhaustionProven:false,reason:'paging metadata lacks an exhaustion signal'};
}
function postFromEnvelope(j){return j?.data?.post||j?.post||null;}
function cleanUsername(c){
  return String(c?.author?.username||c?.author?.display_name||'unknown').trim().replace(/^@/,'').replace(/\s+/g,'-');
}
function normalizeFbComment(row,parentId,layer,order){
  const c=row?.comment||row||{};
  const ext=c.ext||{};
  return contract.normalizeComment({
    id:c.id,
    parentId,layer,order,
    username:cleanUsername(c),
    content:c.text||'',
    like:c.engagement?.likes||0,
    share:0,
    directReplyCount:c.engagement?.replies==null?null:Number(c.engagement.replies),
    createdAt:c.published_at||null,
    flags:c.flags||{},
    providerExt:{feedbackId:ext.feedback_id||null,expansionToken:ext.expansion_token||null}
  },{platform:'facebook',parentId,layer,order});
}
function dedupe(items){
  const m=new Map();
  for(const x of items||[]){if(!x?.id)continue;const old=m.get(String(x.id));m.set(String(x.id),old?{...old,...x}:x);}
  return [...m.values()];
}
function childCount(items,parentId){return (items||[]).filter(x=>String(x.parentId||'')===String(parentId)).length;}
function deriveFacebookCompleteness({
  rootDone=false,rootUnproven=false,rootKnownIncomplete=false,capHit=false,
  gapCount=0,nestedIssueCount=0,unknownReplyCounters=0
}={}){
  if(Number(gapCount||0)>0||Number(nestedIssueCount||0)>0)return {status:'partial',reason:'nested reply gaps remain'};
  if(capHit)return {status:'partial',reason:'pagination page cap hit'};
  if(rootKnownIncomplete)return {status:'partial',reason:'provider reports more root comments but no continuation cursor'};
  if(rootUnproven)return {status:'unknown',reason:'root pagination exhaustion unproven'};
  if(!rootDone)return {status:'unknown',reason:'root pagination not exhausted'};
  if(Number(unknownReplyCounters||0)>0)return {status:'unknown',reason:'one or more comments lack a reply-count signal'};
  return {status:'complete',reason:null};
}

async function collect(url,job={}){
  safety.preflight();
  const jobId=job.id||null,maxPages=Number(cfg.facebook?.maxPages||100),maxDepth=Number(cfg.facebook?.maxDepth||3);
  let cp=checkpoint.load(jobId,'facebook');
  if(cp&&cp.url&&cp.url!==url)cp=null;
  let root=cp?.root||null,comments=Array.isArray(cp?.comments)?cp.comments:[],requestIds=Array.isArray(cp?.requestIds)?cp.requestIds:[];
  if(!root){
    const r=await request('post',{url},job);
    root=r.body;requestIds.push(r.requestId);
    checkpoint.save(jobId,'facebook',{url,phase:'root_fetched',root,comments,requestIds});
  }
  const post=postFromEnvelope(root)||{};
  const ownerUsername=String(post.author?.username||ownerFromUrl(url)||post.author?.display_name||'unknown').replace(/^@/,'').replace(/\s+/g,'-');
  const expectedRootNum=post.engagement?.comments==null?NaN:Number(post.engagement.comments);
  const expectedRoot=Number.isFinite(expectedRootNum)?expectedRootNum:null;
  const rootFeedbackId=post.ext?.feedback_id||post.feedback_id||null;

  let cursor=cp?.rootCursor??null,rootDone=!!cp?.rootDone,rootUnproven=!!cp?.rootUnproven,rootKnownIncomplete=!!cp?.rootKnownIncomplete,rootPages=Number(cp?.rootPages||0),capHit=!!cp?.capHit;
  if(!rootDone&&!rootUnproven&&!rootKnownIncomplete){
    for(let n=rootPages;n<maxPages;n++){
      const rootParams=rootFeedbackId?{feedback_id:rootFeedbackId,cursor}:{url,cursor};
      const r=await request('post/comments',rootParams,job);
      requestIds.push(r.requestId);
      const rows=unwrapItems(r.body);
      const pageItems=rows.map((x,i)=>normalizeFbComment(x,null,1,comments.length+i));
      comments=dedupe([...comments,...pageItems]);
      const pg=pagingOf(r.body);rootPages=n+1;
      if(pg.state==='next'){
        cursor=pg.cursor;
        checkpoint.save(jobId,'facebook',{url,phase:'root_comments',root,comments,requestIds,rootCursor:cursor,rootDone:false,rootUnproven:false,rootKnownIncomplete:false,rootPages,capHit:false});
        continue;
      }
      cursor=null;
      if(pg.state==='complete')rootDone=true;
      else if(pg.state==='incomplete')rootKnownIncomplete=true;
      else rootUnproven=true;
      checkpoint.save(jobId,'facebook',{url,phase:rootDone?'root_complete':'root_unproven',root,comments,requestIds,rootCursor:cursor,rootDone,rootUnproven,rootKnownIncomplete,rootPagingReason:pg.reason,rootPages,capHit:false});
      break;
    }
    if(!rootDone&&!rootUnproven&&!rootKnownIncomplete&&rootPages>=maxPages){
      capHit=true;
      checkpoint.save(jobId,'facebook',{url,phase:'root_comments_cap',root,comments,requestIds,rootCursor:cursor,rootDone:false,rootUnproven:false,rootKnownIncomplete:false,rootPages,capHit:true});
    }
  }

  const processed=new Set(cp?.processedParents||[]);
  const unresolved=[];
  let parentPages=Number(cp?.parentPages||0);
  for(let qi=0;qi<comments.length;qi++){
    const parent=comments[qi];
    if(parent.layer>=maxDepth||Number(parent.directReplyCount||0)<=0||processed.has(parent.id))continue;
    const feedbackId=parent.providerExt?.feedbackId,expansionToken=parent.providerExt?.expansionToken;
    if(!feedbackId||!expansionToken){
      unresolved.push({id:parent.id,expected:parent.directReplyCount,got:childCount(comments,parent.id),reason:'missing feedback_id/expansion_token'});
      processed.add(parent.id);
      checkpoint.save(jobId,'facebook',{
        url,phase:'nested_parent_unexpandable',root,comments,requestIds,rootCursor:cursor,rootDone,rootUnproven,rootKnownIncomplete,rootPages,capHit,
        processedParents:[...processed],parentPages,activeParent:null
      });
      continue;
    }
    let pcursor=null,pdone=false,punproven=false,pknownIncomplete=false,pages=0;
    const active=cp?.activeParent?.id===parent.id?cp.activeParent:null;
    if(active){
      pcursor=active.cursor??null;pages=Number(active.pages||0);
      punproven=!!active.unproven;pknownIncomplete=!!active.knownIncomplete;
      if(punproven||pknownIncomplete){
        unresolved.push({id:parent.id,expected:parent.directReplyCount,got:childCount(comments,parent.id),reason:active.reason||(pknownIncomplete?'known additional replies but no continuation cursor':'nested pagination exhaustion unproven')});
        processed.add(parent.id);
        checkpoint.save(jobId,'facebook',{
          url,phase:'nested_parent_done',root,comments,requestIds,rootCursor:cursor,rootDone,rootUnproven,rootKnownIncomplete,rootPages,capHit,
          processedParents:[...processed],parentPages,activeParent:null
        });
        continue;
      }
    }
    for(let n=pages;n<maxPages;n++){
      const r=await request('post/comment/replies',{feedback_id:feedbackId,expansion_token:expansionToken,cursor:pcursor},job,{parentId:parent.id});
      requestIds.push(r.requestId);parentPages++;pages=n+1;
      const rows=unwrapItems(r.body),layer=parent.layer+1;
      comments=dedupe([...comments,...rows.map((x,i)=>normalizeFbComment(x,parent.id,layer,childCount(comments,parent.id)+i))]);
      const expected=Number(parent.directReplyCount||0),got=childCount(comments,parent.id);
      if(expected>0&&got>=expected){
        pdone=true;pcursor=null;
        checkpoint.save(jobId,'facebook',{
          url,phase:'nested_replies',root,comments,requestIds,rootCursor:cursor,rootDone,rootUnproven,rootKnownIncomplete,rootPages,capHit,
          processedParents:[...processed],parentPages,activeParent:{id:parent.id,cursor:null,pages:n+1,completionBasis:'reply_count_reached'}
        });
        break;
      }
      const pg=pagingOf(r.body);
      if(pg.state==='next'){
        pcursor=pg.cursor;
        checkpoint.save(jobId,'facebook',{
          url,phase:'nested_replies',root,comments,requestIds,rootCursor:cursor,rootDone,rootUnproven,rootKnownIncomplete,rootPages,capHit,
          processedParents:[...processed],parentPages,activeParent:{id:parent.id,cursor:pcursor,pages:n+1}
        });
        continue;
      }
      pcursor=null;
      if(pg.state==='complete')pdone=true;
      else if(pg.state==='incomplete')pknownIncomplete=true;
      else punproven=true;
      checkpoint.save(jobId,'facebook',{
        url,phase:'nested_replies',root,comments,requestIds,rootCursor:cursor,rootDone,rootUnproven,rootKnownIncomplete,rootPages,capHit,
        processedParents:[...processed],parentPages,activeParent:{id:parent.id,cursor:null,pages:n+1,unproven:punproven,knownIncomplete:pknownIncomplete,reason:pg.reason}
      });
      break;
    }
    if(!pdone){
      const got=childCount(comments,parent.id);
      if(!punproven&&!pknownIncomplete&&pages>=maxPages)capHit=true;
      unresolved.push({id:parent.id,expected:parent.directReplyCount,got,reason:pknownIncomplete?'known additional replies but no continuation cursor':(punproven?'nested pagination exhaustion unproven':'page cap hit')});
    }
    processed.add(parent.id);
    checkpoint.save(jobId,'facebook',{
      url,phase:'nested_parent_done',root,comments,requestIds,rootCursor:cursor,rootDone,rootPages,capHit,
      processedParents:[...processed],parentPages,activeParent:null
    });
  }

  comments=dedupe(comments);
  const gaps=[];
  for(const p of comments){
    if(p.directReplyCount==null||p.layer>=maxDepth)continue;
    const got=childCount(comments,p.id),expected=Number(p.directReplyCount||0);
    if(expected>got)gaps.push({id:p.id,expected,got,gap:expected-got});
  }
  for(const u of unresolved)if(!gaps.some(g=>g.id===u.id))gaps.push({...u,gap:Math.max(0,Number(u.expected||0)-Number(u.got||0))});
  const gapCount=gaps.reduce((s,g)=>s+Number(g.gap||0),0);
  const unknownReplyCounters=comments.filter(p=>p.layer<maxDepth&&p.directReplyCount==null).length;

  if(expectedRoot>0&&comments.length===0&&rootDone){
    throw contract.error('facebook','EMPTY_RESULT_INCONSISTENT','Facebook post reports comments but SocialCrawl returned an exhausted empty result',{provider:'socialcrawl'});
  }
  const completeness=deriveFacebookCompleteness({
    rootDone,rootUnproven,rootKnownIncomplete,capHit,
    gapCount,nestedIssueCount:gaps.length,unknownReplyCounters
  });
  const status=completeness.status,reason=completeness.reason;
  const raw={
    title:'Facebook comments',
    url,
    ownerUsername,
    comments,
    provider:{primary:'socialcrawl',used:['socialcrawl'],fallbackUsed:false,detail:{endpoint:'facebook/post/comments',rootLookup:rootFeedbackId?'feedback_id':'url'}},
    pagination:{style:'cursor',pages:rootPages+parentPages,complete:status==='complete',cursor:rootDone?null:cursor,capHit,reason},
    completeness:{status,expected:null,collected:comments.length,gap:gapCount,basis:'SocialCrawl cursor exhaustion + per-comment reply counters',reason},
    gapCount,gaps,
    telemetry:{requestIds:requestIds.filter(Boolean),rootPages,parentPages,expectedRootComments:expectedRoot,rootFeedbackIdUsed:!!rootFeedbackId,rootUnproven,rootKnownIncomplete,unknownReplyCounters},
    checkpoint:{resumed:!!cp,phase:'complete'}
  };
  checkpoint.save(jobId,'facebook',{
    url,phase:'collected',root,comments,requestIds,rootCursor:cursor,rootDone,rootUnproven,rootKnownIncomplete,rootPages,capHit,
    processedParents:[...processed],parentPages,activeParent:null
  });
  return raw;
}

function parseCards(raw){return raw.comments||[];}
function toMarkdown(raw,rows){
  const esc=s=>String(s??'').replace(/\r?\n/g,' ').replace(/\s+/g,' ').trim();
  const pad=l=>'&nbsp;'.repeat(Math.max(0,l-1)*8),branch=l=>l===1?'':pad(l)+'└─ ',body=l=>l===1?'':pad(l)+'&nbsp;&nbsp;&nbsp;';
  let md='# Facebook comments\n\n';
  md+='- Post: '+raw.url+'\n- Owner: @'+raw.ownerUsername+'\n';
  md+='- Total unique comments/replies: **'+rows.length+'**.\n';
  if(raw.completeness)md+='- Completeness: **'+raw.completeness.status+'**'+(raw.completeness.reason?' — '+raw.completeness.reason:'')+'.\n';
  md+='- Provider: **socialcrawl**.\n\n';
  for(const x of rows){md+=branch(x.layer)+'**@'+esc(x.username)+'**  _👍 '+Number(x.like||0)+'_  \n';md+=body(x.layer)+esc(x.content)+'\n\n';}
  return md;
}

module.exports={collect,parseCards,toMarkdown,ownerFromUrl,unwrapItems,pagingOf,normalizeFbComment,canonicalParams,idem,deriveFacebookCompleteness};
