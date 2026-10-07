const {chromium}=require('playwright');
const cfg=require('./config.json');
const safety=require('./linkedin-safety');
const checkpoint=require('./checkpoint');
const {sanitizedChildEnv}=require('./lib');

function activityIdFromUrl(url){
  const s=decodeURIComponent(String(url||''));
  for(const re of [/urn:li:activity:(\d+)/i,/_activity-(\d+)(?:-|\?|$)/i,/activity-(\d+)(?:-|\?|$)/i]){
    const m=s.match(re);if(m)return m[1];
  }
  return null;
}
function ownerFromUrl(url){
  try{
    const u=new URL(url),p=decodeURIComponent(u.pathname);
    let m=p.match(/\/posts\/([^_/?#]+)_/i);if(m)return m[1];
    m=p.match(/\/in\/([^/?#]+)/i);if(m)return m[1];
    m=p.match(/\/company\/([^/?#]+)/i);if(m)return m[1];
  }catch{}
  return null;
}
function cleanOwner(s){return String(s||'').trim().replace(/^@/,'').replace(/[^A-Za-z0-9._-]+/g,'-').replace(/^-+|-+$/g,'');}
function getPath(o,path){let x=o;for(const k of path.split('.')){if(x==null)return undefined;x=x[k];}return x;}
function firstValue(o,paths){for(const p of paths){const v=getPath(o,p);if(v!==undefined&&v!==null&&v!=='')return v;}return null;}
function parseProfileFromString(s){
  const x=String(s||'');let m=x.match(/linkedin\.com\/in\/([^/?#]+)/i);if(m)return m[1];
  m=x.match(/linkedin\.com\/company\/([^/?#]+)/i);if(m)return m[1];
  return null;
}
function deepFindProfile(o,depth=0){
  if(depth>5||o==null)return null;
  if(typeof o==='string')return parseProfileFromString(o);
  if(Array.isArray(o)){for(const x of o){const v=deepFindProfile(x,depth+1);if(v)return v;}return null;}
  if(typeof o==='object'){
    for(const k of ['publicIdentifier','publicId','vanityName','universalName'])if(typeof o[k]==='string'&&o[k])return o[k];
    for(const k of ['navigationUrl','url','href']){const v=parseProfileFromString(o[k]);if(v)return v;}
    for(const v of Object.values(o)){const r=deepFindProfile(v,depth+1);if(r)return r;}
  }
  return null;
}
function collectCommentObjects(root){
  const out=[],seen=new Set();
  function walk(x,depth=0){
    if(depth>14||x==null)return;
    if(Array.isArray(x)){for(const y of x)walk(y,depth+1);return;}
    if(typeof x!=='object')return;
    const type=String(x.$type||x.type||'');
    const urn=String(x.urn||x.entityUrn||x.dashEntityUrn||x.commentUrn||'');
    if(type.includes('.Comment')||x.commentV2||/urn:li:(?:fsd_)?comment:/i.test(urn)){
      const key=urn||JSON.stringify([firstValue(x,['commentV2.text','commentary.text','text']),firstValue(x,['createdAt','created.time'])]);
      if(key&&!seen.has(key)){seen.add(key);out.push(x);}
    }
    for(const v of Object.values(x))walk(v,depth+1);
  }
  walk(root);return out;
}
function canonicalUrn(x){
  const vals=[x.urn,x.commentUrn,x.entityUrn,x.dashEntityUrn,getPath(x,'commentV2.urn')].filter(Boolean).map(String);
  return vals.find(v=>/urn:li:comment:/i.test(v))||vals.find(v=>/comment/i.test(v))||vals[0]||'';
}
function commentId(urn,obj={}){
  const s=String(urn||'');let m=s.match(/urn:li:(?:fsd_comment|fs_objectComment):\((\d+),/i);if(m)return m[1];
  m=s.match(/urn:li:comment:\([^,]+,(\d+)\)/i);if(m)return m[1];
  const nums=s.match(/\d+/g);if(nums?.length)return nums[nums.length-1];
  return String(firstValue(obj,['id','commentId','commentV2.id'])||'');
}
function parentUrn(obj,selfUrn){
  const v=firstValue(obj,['parentCommentUrn','replyToCommentUrn','commentV2.parentCommentUrn','parentComment.urn','replyToComment.urn','commentV2.parentComment.urn']);
  if(v&&String(v)!==String(selfUrn))return String(v);
  return null;
}
function displayName(obj){
  const v=firstValue(obj,['name','name.text','title.text','commenter.name','commenter.title.text','actor.name','author.name']);
  return typeof v==='string'?v:'';
}
function parsePayloads(payloads,activityUrn){
  const index=new Map(),objects=[];
  for(const p of payloads){
    const inc=[...(p?.included||[]),...(p?.data?.included||[])];
    for(const x of inc){for(const k of [x?.entityUrn,x?.urn,x?.dashEntityUrn].filter(Boolean))index.set(String(k),x);}
    for(const x of collectCommentObjects(p))objects.push(x);
  }
  const map=new Map();let order=0;
  for(const x of objects){
    const urn=canonicalUrn(x),id=commentId(urn,x);if(!id)continue;
    const text=String(firstValue(x,['commentV2.text','commentary.text','message.text','text.text','text'])||'').trim();
    if(!text)continue;
    let author=firstValue(x,['commenter','commenterV2','actor','author','commentV2.commenter']);
    if(typeof author==='string'&&index.has(author))author=index.get(author);
    const username=cleanOwner(deepFindProfile(author)||deepFindProfile(x)||displayName(author)||displayName(x)||'unknown');
    const purn=parentUrn(x,urn);
    const like=Number(firstValue(x,['socialDetail.totalSocialActivityCounts.numLikes','socialDetail.likesSummary.totalCount','reactionSummary.total','numLikes','likeCount'])||0);
    const replyCountRaw=firstValue(x,['socialDetail.totalSocialActivityCounts.numComments','replyCount','repliesCount','numComments']);
    const replyCount=replyCountRaw==null?null:Number(replyCountRaw);
    const item={id,urn:urn||('urn:li:comment:'+id),parentUrn:purn,parentId:null,layer:1,order:order++,username,content:text,like,share:0,replyCount,createdAt:firstValue(x,['createdAt','created.time','created'])||null};
    const old=map.get(item.urn)||map.get(id);
    if(!old){map.set(item.urn,item);map.set(id,item);}
  }
  const unique=[...new Set([...map.values()])];
  const byUrn=new Map();for(const x of unique){byUrn.set(x.urn,x);byUrn.set(x.id,x);}
  function layerOf(x,stack=new Set()){
    if(!x.parentUrn)return 1;
    if(stack.has(x.id))return 1;
    const p=byUrn.get(x.parentUrn)||byUrn.get(commentId(x.parentUrn));if(!p)return 1;
    stack.add(x.id);return Math.min(8,layerOf(p,stack)+1);
  }
  for(const x of unique){const p=x.parentUrn?(byUrn.get(x.parentUrn)||byUrn.get(commentId(x.parentUrn))):null;x.parentId=p?.id||null;x.layer=layerOf(x);}
  unique.sort((a,b)=>a.order-b.order);
  return unique;
}
function findPaging(j){
  const candidates=[j?.paging,j?.data?.paging,j?.metadata?.paging,j?.data?.metadata?.paging].filter(Boolean);
  return candidates[0]||null;
}
function nextLinkFromPaging(p){
  for(const x of p?.links||[]){if(String(x.rel||'').toLowerCase()==='next'&&x.href)return x.href;}
  return null;
}
function classifyPaging(p,elsLength,defaultStart=0){
  if(!p)return {state:'unknown',reason:'paging metadata absent'};
  const link=nextLinkFromPaging(p);
  const hasMorePresent=Object.prototype.hasOwnProperty.call(p,'hasMore')||Object.prototype.hasOwnProperty.call(p,'has_more');
  const hasMoreRaw=Object.prototype.hasOwnProperty.call(p,'hasMore')?p.hasMore:p.has_more;
  const hasMore=hasMorePresent?!!hasMoreRaw:null;
  const total=Number(p.total);
  const cur=Number(p.start??defaultStart);
  const count=Number(p.count??elsLength);
  const totalKnown=Number.isFinite(total)&&Number.isFinite(cur)&&Number.isFinite(count);
  if(link){
    if(hasMorePresent&&hasMore===false)return {state:'unknown',reason:'paging contradiction: next link with has_more=false'};
    return {state:'next-link',link};
  }
  if(totalKnown){
    const more=cur+count<total;
    if(hasMorePresent&&hasMore!==more)return {state:'unknown',reason:'paging contradiction: total and has_more disagree'};
    return more?{state:'next-start',start:cur+count}:{state:'complete',reason:'start+count reached total'};
  }
  if(hasMorePresent){
    return hasMore?{state:'unknown',reason:'has_more=true without continuation cursor/link'}:{state:'complete',reason:'explicit has_more=false'};
  }
  if(Array.isArray(p.links))return {state:'complete',reason:'explicit links envelope has no next relation'};
  return {state:'unknown',reason:'paging envelope lacks an exhaustion signal'};
}
async function resolveOwner(page,url,activityId){
  const direct=ownerFromUrl(url);if(direct)return cleanOwner(direct);
  const r=await page.evaluate(id=>{
    const selectors=[`[data-urn="urn:li:activity:${id}"]`,`[data-id="urn:li:activity:${id}"]`];
    let root=null;for(const s of selectors){root=document.querySelector(s);if(root)break;}
    root=root?.closest('div.feed-shared-update-v2, article')||root||document.querySelector('main')||document.body;
    const a=root?.querySelector('a[href*="/in/"],a[href*="/company/"]');
    return a?.href||null;
  },activityId).catch(()=>null);
  return cleanOwner(ownerFromUrl(r)||'activity-'+activityId);
}
async function resolveActivity(page,url){
  let id=activityIdFromUrl(url)||activityIdFromUrl(page.url());if(id)return id;
  id=await page.evaluate(()=>{
    const els=[...document.querySelectorAll('[data-urn^="urn:li:activity:"],[data-id^="urn:li:activity:"]')];
    for(const e of els){const s=e.getAttribute('data-urn')||e.getAttribute('data-id')||'';const m=s.match(/urn:li:activity:(\d+)/);if(m)return m[1];}
    const h=document.documentElement.innerHTML.match(/urn:li:activity:(\d+)/);return h?.[1]||null;
  }).catch(()=>null);
  return id;
}
async function voyagerFetch(page,url){
  await safety.beforeRequest();
  const res=await page.evaluate(async target=>{
    const m=document.cookie.match(/JSESSIONID="?([^";]+)"?/);
    if(!m)return {status:0,text:'',auth:false,url:target};
    const r=await fetch(target,{credentials:'include',headers:{'csrf-token':m[1],'accept':'application/vnd.linkedin.normalized+json+2.1','x-restli-protocol-version':'2.0.0'}});
    return {status:r.status,text:await r.text(),auth:true,url:r.url};
  },url);
  if(!res.auth)safety.block('AUTH_REQUIRED','JSESSIONID missing; run linkedin-login',true);
  safety.inspectHttp(res.status,{},res.url||url);
  let json;try{json=JSON.parse(res.text);}catch{throw new Error('LINKEDIN_NON_JSON_RESPONSE');}
  return {json,url:res.url||url,status:res.status};
}
async function expandUi(page,captured){
  let idle=0,last=captured.length;
  for(let round=0;round<Number(cfg.linkedin?.maxUiExpansionRounds||80);round++){
    await safety.inspectPage(page);
    const labels=/^(load|show|view|see) more (comments|replies)$|^more replies$/i;
    const controls=page.locator('button,[role="button"]').filter({hasText:labels});
    let clicked=0;
    for(let i=0,n=Math.min(await controls.count(),6);i<n;i++){await safety.beforeAction('linkedin_expand_comments');try{await controls.nth(i).click({timeout:500});clicked++;}catch{}}
    await safety.beforeAction('linkedin_scroll');await page.evaluate(()=>window.scrollBy(0,900));await page.waitForTimeout(250);
    if(captured.length===last&&clicked===0)idle++;else idle=0;
    last=captured.length;if(idle>=Number(cfg.linkedin?.maxIdleRounds||8))break;
  }
}
async function probeSession(){
  safety.acquireLease('linkedin-session-probe');let ctx;
  try{
    ctx=await chromium.launchPersistentContext(cfg.linkedin.profileDir,{executablePath:cfg.edgeExecutable,headless:true,env:sanitizedChildEnv(),args:['--profile-directory=Default','--no-first-run']});
    const page=ctx.pages()[0]||await ctx.newPage();
    await safety.beforeAction('linkedin_session_probe');
    await page.goto('https://www.linkedin.com/feed/',{waitUntil:'domcontentloaded',timeout:60000});
    const res=await voyagerFetch(page,'https://www.linkedin.com/voyager/api/me');
    return {loggedIn:true,status:res.status,url:page.url()};
  }finally{if(ctx)await ctx.close().catch(()=>{});safety.releaseLease();}
}
async function collect(url,job={}){
  safety.acquireLease('linkedin-adapter');let ctx;
  const jobId=job.id||null;
  let cp=checkpoint.load(jobId,'linkedin');
  if(cp&&cp.url&&cp.url!==url)cp=null;
  try{
    ctx=await chromium.launchPersistentContext(cfg.linkedin.profileDir,{executablePath:cfg.edgeExecutable,headless:true,env:sanitizedChildEnv(),args:['--profile-directory=Default','--no-first-run']});
    const page=ctx.pages()[0]||await ctx.newPage();
    await page.route('**/*',r=>['image','media','font'].includes(r.request().resourceType())?r.abort():r.continue());
    const captured=[],seenCapture=new Set(),pending=[];
    page.on('response',res=>{
      const u=res.url();if(!(/\/voyager\/api\/feed\/comments/i.test(u)||/voyagerSocialDashComments/i.test(u)))return;
      const key=u;if(seenCapture.has(key))return;seenCapture.add(key);
      pending.push((async()=>{try{if(res.status()===200){const j=await res.json();captured.push(j);}}catch{}})());
    });
    await safety.beforeAction('linkedin_navigate_post');
    await page.goto(url,{waitUntil:'domcontentloaded',timeout:60000});await page.waitForTimeout(1600);await safety.inspectPage(page);
    const activityId=await resolveActivity(page,url);if(!activityId)throw new Error('LINKEDIN_ACTIVITY_ID_NOT_RESOLVED');
    const activityUrn='urn:li:activity:'+activityId;
    const ownerUsername=await resolveOwner(page,page.url(),activityId);

    let directPages=Number(cp?.directPages||0);
    let directMode=cp?.directMode||'voyager-rest';
    let directComplete=!!cp?.directComplete;
    let directUnproven=!!cp?.directUnproven;
    let directPayloads=Array.isArray(cp?.directPayloads)?cp.directPayloads:[];
    const enc=encodeURIComponent(activityUrn),pageSize=Number(cfg.linkedin?.pageSize||50),maxPages=Number(cfg.linkedin?.maxPages||100);
    let start=Number(cp?.start||0),nextUrl=cp?.nextUrl||null,capHit=false;

    if(!directComplete&&!directUnproven&&directMode!=='live-capture-fallback'){
      for(let pageNo=directPages;pageNo<maxPages;pageNo++){
        const target=nextUrl||`https://www.linkedin.com/voyager/api/feed/comments?q=comments&updateId=${enc}&count=${pageSize}&start=${start}`;
        let got;
        try{got=await voyagerFetch(page,target);}
        catch(e){
          if(pageNo===0&&e.code==='LINKEDIN_HTTP_400'){
            try{got=await voyagerFetch(page,`https://www.linkedin.com/voyager/api/feed/comments?q=comments&updateId=${enc}`);}
            catch(e2){directMode='live-capture-fallback';checkpoint.save(jobId,'linkedin',{url,activityId,phase:'live_capture_fallback',directMode,directPages,directPayloads,start,nextUrl,directComplete:false});break;}
          }else throw e;
        }
        directPayloads.push(got.json);directPages++;
        const p=findPaging(got.json),els=collectCommentObjects(got.json),pg=classifyPaging(p,els.length,start);
        if(pg.state==='next-link'){
          nextUrl=pg.link.startsWith('http')?pg.link:'https://www.linkedin.com'+pg.link;
          checkpoint.save(jobId,'linkedin',{url,activityId,phase:'direct_pagination',directMode,directPages,directPayloads,start,nextUrl,directComplete:false,directUnproven:false});
          continue;
        }
        if(pg.state==='next-start'){
          start=pg.start;nextUrl=null;
          checkpoint.save(jobId,'linkedin',{url,activityId,phase:'direct_pagination',directMode,directPages,directPayloads,start,nextUrl,directComplete:false,directUnproven:false});
          continue;
        }
        if(pg.state==='complete'){
          directComplete=true;directUnproven=false;nextUrl=null;
          checkpoint.save(jobId,'linkedin',{url,activityId,phase:'direct_complete',directMode,directPages,directPayloads,start,nextUrl,directComplete:true,directUnproven:false,pagingProof:pg.reason});
          break;
        }
        directUnproven=true;nextUrl=null;
        if(!p)directMode='voyager-no-paging-metadata';
        checkpoint.save(jobId,'linkedin',{url,activityId,phase:'direct_unproven',directMode,directPages,directPayloads,start,nextUrl,directComplete:false,directUnproven:true,pagingReason:pg.reason});
        break;
      }
      if(!directComplete&&directMode!=='live-capture-fallback'&&directPages>=maxPages)capHit=true;
    }

    await expandUi(page,captured);await Promise.allSettled(pending);
    const payloads=[...directPayloads,...captured];
    const comments=parsePayloads(payloads,activityUrn);
    if(!comments.length&&directMode==='live-capture-fallback')throw new Error('LINKEDIN_COMMENTS_ENDPOINT_UNAVAILABLE');

    const byParent=new Map();
    for(const x of comments){const k=x.parentId||'ROOT';if(!byParent.has(k))byParent.set(k,[]);byParent.get(k).push(x);}
    const gaps=[];
    for(const x of comments){
      if(x.replyCount==null||Number(x.replyCount)<=0)continue;
      const got=(byParent.get(x.id)||[]).length,expected=Number(x.replyCount);
      if(expected>got)gaps.push({id:x.id,expected,got,gap:expected-got});
    }
    const gapCount=gaps.reduce((s,x)=>s+Number(x.gap||0),0);
    const unknownReplyCounters=comments.filter(x=>x.replyCount==null).length;
    const paginationComplete=directComplete&&!capHit;
    let completenessStatus='unknown',completenessReason='Voyager root pagination or nested reply exhaustion not proven';
    if(paginationComplete&&gapCount===0&&unknownReplyCounters===0){completenessStatus='complete';completenessReason=null;}
    else if(gapCount>0||capHit){completenessStatus='partial';completenessReason=gapCount>0?'nested reply gaps remain':'pagination page cap hit';}
    else if(!paginationComplete){completenessReason='root pagination exhaustion not proven';}
    else if(unknownReplyCounters>0){completenessReason='one or more comments lack a reply-count signal';}

    const title=await page.title().catch(()=>'');
    const raw={
      title,url:page.url(),activityId,activityUrn,ownerUsername,comments,total:comments.length,
      l1:comments.filter(x=>x.layer===1).length,l2:comments.filter(x=>x.layer===2).length,l3:comments.filter(x=>x.layer===3).length,
      endpointMode:directMode,directPages,capturedPayloads:captured.length,paginationComplete,
      provider:{primary:'linkedin-voyager',used:[directMode==='live-capture-fallback'?'linkedin-live-capture':'linkedin-voyager'],fallbackUsed:directMode==='live-capture-fallback',detail:{directMode,capturedPayloads:captured.length}},
      pagination:{style:'next-link/start-count',pages:directPages,complete:paginationComplete,cursor:nextUrl||null,capHit,reason:capHit?'page cap hit':(directUnproven?'pagination exhaustion unproven':null)},
      completeness:{status:completenessStatus,collected:comments.length,gap:gapCount,basis:'Voyager pagination + per-comment reply counters',reason:completenessReason},
      gapCount,gaps,
      telemetry:{unknownReplyCounters,directUnproven},
      checkpoint:{resumed:!!cp,phase:'complete'}
    };
    checkpoint.save(jobId,'linkedin',{
      url,activityId,phase:'collected',directMode,directPages,directPayloads,start,nextUrl,directComplete,directUnproven
    });
    await ctx.close();ctx=null;return raw;
  }finally{if(ctx)await ctx.close().catch(()=>{});safety.releaseLease();}
}

function parseCards(raw){return raw.comments||[];}
function toMarkdown(raw,rows){
  const esc=s=>String(s??'').replace(/\r?\n/g,' ').replace(/\s+/g,' ').trim();
  const pad=l=>'&nbsp;'.repeat(Math.max(0,l-1)*8),branch=l=>l===1?'':pad(l)+'└─ ',body=l=>l===1?'':pad(l)+'&nbsp;&nbsp;&nbsp;';
  let md='# LinkedIn comments\n\n';
  md+='- Post: '+raw.url+'\n- Owner: @'+raw.ownerUsername+'\n- Activity: '+raw.activityUrn+'\n';
  md+='- Total unique comments: **'+rows.length+'** (L1 '+raw.l1+', L2 '+raw.l2+', L3 '+raw.l3+').\n';
  md+='- Endpoint mode: **'+raw.endpointMode+'**; direct pages: **'+raw.directPages+'**; captured payloads: **'+raw.capturedPayloads+'**.\n';
  md+='- Pagination complete: **'+String(!!raw.paginationComplete)+'**.\n';
  if(raw.completeness)md+='- Completeness: **'+raw.completeness.status+'**'+(raw.completeness.reason?' — '+raw.completeness.reason:'')+'.\n';
  md+='\n';
  const by=new Map();for(const x of rows){const k=x.parentId||'ROOT';if(!by.has(k))by.set(k,[]);by.get(k).push(x);}
  const emitted=new Set(),ordered=[];
  function emit(x){if(emitted.has(x.id))return;emitted.add(x.id);ordered.push(x);for(const c of by.get(x.id)||[])emit(c);}
  for(const x of by.get('ROOT')||[])emit(x);for(const x of rows)if(!emitted.has(x.id))emit(x);
  for(const x of ordered){md+=branch(x.layer)+'**@'+esc(x.username||'unknown')+'**  _👍 '+Number(x.like||0)+'_  \n';md+=body(x.layer)+esc(x.content)+'\n\n';}
  return md;
}
module.exports={collect,probeSession,parseCards,toMarkdown,activityIdFromUrl,ownerFromUrl,parsePayloads,findPaging,classifyPaging};
