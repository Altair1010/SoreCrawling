const {chromium}=require('playwright');
const cfg=require('./config.json');
const safety=require('./safety');
const {sanitizedChildEnv}=require('./lib');

const B64='ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_';

let sharedCtx=null;
let sharedPage=null;
let cachedTopTpl=null;
let cachedRecentTpl=null;
let leaseHeld=false;
let listenerBound=false;

function emit(opts,phase,extra={}){try{if(opts&&typeof opts.onProgress==='function')opts.onProgress({phase,at:new Date().toISOString(),...extra});}catch{}}

function shortcodeToId(shortcode){
  let n=0n;
  for(const c of shortcode){
    const i=B64.indexOf(c);
    if(i<0)throw new Error('Invalid Threads shortcode');
    n=n*64n+BigInt(i);
  }
  return n.toString();
}

function rootIdFromUrl(url){
  const m=String(url).match(/\/post\/([^/?#]+)/);
  if(!m)throw new Error('Cannot resolve Threads canonical post URL');
  return shortcodeToId(m[1]);
}

function ownerFromUrl(url){
  const m=String(url).match(/threads\.com\/@([^/?#]+)/i);
  return m?decodeURIComponent(m[1]):null;
}

async function launch(){
  safety.preflight();
  return chromium.launchPersistentContext(cfg.profileDir,{
    executablePath:cfg.edgeExecutable,
    headless:true,
    env:sanitizedChildEnv(),
    args:['--profile-directory=Default','--no-first-run']
  });
}

async function isLoggedIn(page){
  const body=await page.locator('body').innerText().catch(()=> '');
  return !/Log in or sign up for Threads|Continue with Instagram/i.test(body);
}

function itemFromNode(n,parentId,layer,order){
  if(!n?.pk)return null;
  const directReplyRaw=n.text_post_app_info?.direct_reply_count;
  return {
    id:String(n.pk),parentId:String(parentId),layer,order,
    username:n.user?.username||'',
    content:n.caption?.text||'',
    like:Number(n.like_count||0),
    share:n.text_post_app_info?.reshare_count??0,
    repost:n.text_post_app_info?.repost_count??0,
    directReplyCount:directReplyRaw==null?null:Number(directReplyRaw),
    code:n.code||''
  };
}
function deriveThreadsCompleteness({rootExpectedDirect,paginationCapHit=false,paginationUnproven=false,gapCount=0,unknownReplyCounters=0}={}){
  const knownGap=Number(gapCount||0)>0;
  if(knownGap)return {status:'partial',reason:'reply counter gaps remain'};
  if(paginationCapHit)return {status:'partial',reason:'pagination page cap hit'};
  if(paginationUnproven)return {status:'unknown',reason:'pagination exhaustion not proven'};
  if(rootExpectedDirect==null)return {status:'unknown',reason:'root direct-reply count unavailable'};
  if(Number(unknownReplyCounters||0)>0)return {status:'unknown',reason:'one or more recovered comments lack a direct-reply count'};
  return {status:'complete',reason:null};
}

async function ensureSession(opts={}){
  if(sharedCtx&&sharedPage&&!sharedPage.isClosed())return {ctx:sharedCtx,page:sharedPage};
  if(!leaseHeld){safety.acquireLease('threads-graphql-adapter');leaseHeld=true;}
  sharedCtx=await launch();
  sharedPage=sharedCtx.pages()[0]||await sharedCtx.newPage();
  await sharedPage.route('**/*',r=>['image','media','font'].includes(r.request().resourceType())?r.abort():r.continue());
  if(!listenerBound){
    sharedPage.on('request',r=>{
      if(r.method()!=='POST'||!r.url().includes('/api/graphql'))return;
      const q=new URLSearchParams(r.postData()||'');
      if(q.get('fb_api_req_friendly_name')!=='BarcelonaPostPageDirectRepliesRefetchQuery')return;
      let sort='TOP';try{sort=String(JSON.parse(q.get('variables')||'{}').sortOrder||'TOP').toUpperCase();}catch{}
      const captured={url:r.url(),postData:r.postData(),headers:r.headers()};
      if(sort==='RECENT')cachedRecentTpl=captured;else cachedTopTpl=captured;
    });
    listenerBound=true;
  }
  emit(opts,'session_ready');
  return {ctx:sharedCtx,page:sharedPage};
}

async function shutdown(){
  const ctx=sharedCtx;sharedCtx=null;sharedPage=null;listenerBound=false;
  if(ctx)await ctx.close().catch(()=>{});
  if(leaseHeld){safety.releaseLease();leaseHeld=false;}
}

async function collect(url,opts={}){
  const {ctx,page}=await ensureSession(opts);
  let topTpl=cachedTopTpl,recentTpl=cachedRecentTpl;
  let graphqlStarted=false;

  emit(opts,'navigating',{url});
  await safety.beforeAction('navigate_post');
  await page.goto(url,{waitUntil:'domcontentloaded',timeout:60000});
  await page.waitForTimeout(1800);
  await safety.inspectPage(page);

  topTpl=cachedTopTpl||topTpl; recentTpl=cachedRecentTpl||recentTpl;
  const canonical=page.url();
  const rootId=rootIdFromUrl(canonical);
  const ownerUsername=ownerFromUrl(canonical);
  if(!ownerUsername)throw new Error('THREADS_OWNER_USERNAME_NOT_RESOLVED');

  if(topTpl||recentTpl)emit(opts,'template_ready',{source:'cache_or_navigation'});
  else emit(opts,'acquiring_template');
  for(let i=0;i<12&&!topTpl&&!cachedTopTpl;i++){
    const more=page.getByText('Show more',{exact:true});
    for(let j=0,n=await more.count();j<n;j++){await safety.beforeAction('ui_click_show_more');try{await more.nth(j).click({timeout:220});}catch{}}
    await safety.beforeAction('ui_scroll');await page.evaluate(()=>scrollBy(0,650));await page.waitForTimeout(180);
    topTpl=cachedTopTpl||topTpl; recentTpl=cachedRecentTpl||recentTpl;
  }
  try{
    const sortBtn=page.locator('[role="button"][aria-haspopup="menu"]').filter({hasText:'Top'}).first();
    if(await sortBtn.count()){await safety.beforeAction('ui_click_sort');await sortBtn.click({force:true});await page.waitForTimeout(150);await safety.beforeAction('ui_click_recent');await page.evaluate(()=>{const e=[...document.querySelectorAll('[role="menuitem"]')].find(x=>(x.innerText||x.textContent||'').trim()==='Recent');if(e)e.click();});await page.waitForTimeout(700);}
    for(let i=0;i<8&&!recentTpl&&!cachedRecentTpl;i++){
      const more=page.getByText('Show more',{exact:true});for(let j=0,n=Math.min(await more.count(),3);j<n;j++){await safety.beforeAction('ui_click_show_more');try{await more.nth(j).click({timeout:220});}catch{}}
      await safety.beforeAction('ui_scroll');await page.evaluate(()=>scrollBy(0,600));await page.waitForTimeout(180);
      topTpl=cachedTopTpl||topTpl; recentTpl=cachedRecentTpl||recentTpl;
    }
  }catch(e){if(e?.safety)throw e;}
  topTpl=cachedTopTpl||topTpl; recentTpl=cachedRecentTpl||recentTpl;
  if(!topTpl&&!recentTpl)throw new Error('THREADS_DIRECT_QUERY_TEMPLATE_NOT_CAPTURED');
  emit(opts,'template_ready',{source:'captured_or_cached',hasTop:!!topTpl,hasRecent:!!recentTpl});
  if(opts.templateOnly)return {templateOnly:true,url:canonical,rootPostId:rootId,ownerUsername};

  async function gql(tpl,postID,after,sortOrder,filterType){
    const q=new URLSearchParams(tpl.postData);
    const vars=JSON.parse(q.get('variables')||'{}');
    Object.assign(vars,{postID,after,first:20,sortOrder,filterType});
    q.set('variables',JSON.stringify(vars));
    const headers={'content-type':'application/x-www-form-urlencoded'};
    for(const k of ['x-fb-lsd','x-asbd-id','x-ig-app-id','x-fb-friendly-name']){
      if(tpl.headers[k])headers[k]=tpl.headers[k];
    }
    if(!graphqlStarted){graphqlStarted=true;emit(opts,'graphql_crawling',{postID:String(postID)});}
    await safety.beforeGraphql();
    const res=await page.evaluate(async x=>{
      const r=await fetch(x.url,{method:'POST',credentials:'include',headers:x.headers,body:x.body});
      return {status:r.status,text:await r.text(),retryAfter:r.headers.get('retry-after')};
    },{url:tpl.url,headers,body:q.toString()});
    safety.inspectHttp(res.status,{'retry-after':res.retryAfter},tpl.url);
    if(res.status!==200)throw new Error('Threads GraphQL HTTP '+res.status);
    const sig=safety.classifyText(res.text);
    if(sig==='UNUSUAL_ACTIVITY'){safety.signal(sig,{url:tpl.url});safety.block('PLATFORM_RISK_HOLD',sig,false);}
    if(sig==='HUMAN_REQUIRED'){safety.signal(sig,{url:tpl.url});safety.block('HUMAN_REQUIRED',sig,true);}
    if(sig==='RATE_LIMITED'){safety.signal(sig,{url:tpl.url});safety.block('COOLDOWN',sig,false);}
    if(sig==='AUTH_REQUIRED')safety.block('AUTH_REQUIRED','session expired',true);
    return JSON.parse(res.text);
  }

  const map=new Map();
  const orderCounters=new Map();
  let rootExpectedDirect=null,totalGraphqlPages=0,paginationCapHit=false,paginationUnproven=false;

  function add(n,parentId,layer){
    if(!n?.pk||String(n.pk)===rootId||layer>3)return;
    const id=String(n.pk),pid=String(parentId);
    const order=orderCounters.get(pid)||0;
    orderCounters.set(pid,order+1);
    const item=itemFromNode(n,pid,layer,order);
    const old=map.get(id);
    if(!old||layer<old.layer)map.set(id,item);
    else map.set(id,{...old,...item,layer:old.layer,parentId:old.parentId,order:old.order});
  }

  function directCount(id){
    const pid=String(id);
    let n=0;
    for(const x of map.values())if(x.parentId===pid)n++;
    return n;
  }

  async function crawlParent(parentId,parentLayer,sortOrder,filterType,template=recentTpl||topTpl){
    let after=null,pages=0;
    const maxPagesPerParent=Number(cfg.safety?.graphql?.maxPagesPerParent||30);
    do{
      const json=await gql(template,parentId,after,sortOrder,filterType);
      const info=json?.data?.media?.text_post_app_info||{};
      if(String(parentId)===rootId&&rootExpectedDirect==null&&info.direct_reply_count!=null)rootExpectedDirect=Number(info.direct_reply_count);
      const dr=info.direct_replies;
      if(!dr){if(Number(info.direct_reply_count||0)>0)paginationUnproven=true;break;}
      for(const edge of dr.edges||[]){
        const posts=(edge?.node?.posts?.edges||[]).map(x=>x?.node).filter(Boolean);
        if(!posts.length)continue;
        add(posts[0],parentId,parentLayer+1);
        for(let i=1;i<posts.length;i++)add(posts[i],String(posts[0].pk),parentLayer+2);
      }
      pages++;totalGraphqlPages++;
      const pi=dr.page_info||{};
      const next=pi.end_cursor||null;
      if(!pi.has_next_page)break;
      if(!next||next===after){paginationUnproven=true;break;}
      if(pages>=maxPagesPerParent){paginationCapHit=true;break;}
      after=next;
      await page.waitForTimeout(40);
    }while(pages<maxPagesPerParent);
    return pages;
  }

  await crawlParent(rootId,0,'TOP',null,topTpl||recentTpl);
  await crawlParent(rootId,0,'RECENT','all',recentTpl||topTpl);

  for(let pass=0;pass<2;pass++){
    const l1=[...map.values()].filter(x=>x.layer===1);
    for(const x of l1){
      if(x.directReplyCount>directCount(x.id))await crawlParent(x.id,1,'RECENT','all');
    }
    const l2=[...map.values()].filter(x=>x.layer===2);
    for(const x of l2){
      if(x.directReplyCount>directCount(x.id))await crawlParent(x.id,2,'RECENT','all');
    }
  }

  const all=[...map.values()];
  const roots=all.filter(x=>x.layer===1).sort((a,b)=>b.like-a.like||a.order-b.order);
  const byParent=new Map();
  for(const x of all){
    if(!byParent.has(x.parentId))byParent.set(x.parentId,[]);
    byParent.get(x.parentId).push(x);
  }
  for(const arr of byParent.values())arr.sort((a,b)=>a.order-b.order);

  const ordered=[];
  for(const root of roots){
    ordered.push(root);
    for(const child of byParent.get(root.id)||[]){
      if(child.layer!==2)continue;
      ordered.push(child);
      for(const grand of byParent.get(child.id)||[])if(grand.layer===3)ordered.push(grand);
    }
  }

  const gaps=[];
  for(const x of ordered){
    if(x.layer>=3)continue;
    const got=(byParent.get(x.id)||[]).filter(c=>c.layer===x.layer+1).length;
    if(x.directReplyCount>got){
      gaps.push({id:x.id,user:x.username,layer:x.layer,expected:x.directReplyCount,got,gap:x.directReplyCount-got});
    }
  }
  const rootGap=rootExpectedDirect==null?0:Math.max(0,Number(rootExpectedDirect)-roots.length);
  if(rootGap>0)gaps.unshift({id:rootId,user:ownerUsername,layer:0,expected:Number(rootExpectedDirect),got:roots.length,gap:rootGap});
  const gapCount=gaps.reduce((s,x)=>s+Number(x.gap||0),0);
  const unknownReplyCounters=ordered.filter(x=>x.layer<3&&x.directReplyCount==null).length;
  const paginationComplete=!paginationCapHit&&!paginationUnproven;
  const completeness=deriveThreadsCompleteness({
    rootExpectedDirect,paginationCapHit,paginationUnproven,gapCount,unknownReplyCounters
  });

  const title=await page.title().catch(()=> '');
  emit(opts,'candidate_collected',{count:ordered.length,gapCount});
  return {
    title,url:canonical,rootPostId:rootId,ownerUsername,rootExpectedDirect,comments:ordered,
    total:ordered.length,l1:roots.length,
    l2:all.filter(x=>x.layer===2).length,
    l3:all.filter(x=>x.layer===3).length,
    provider:{primary:'threads-web-graphql',used:['threads-web-graphql'],fallbackUsed:false,detail:{hasTopTemplate:!!topTpl,hasRecentTemplate:!!recentTpl}},
    pagination:{style:'relay-cursor',pages:totalGraphqlPages,complete:paginationComplete,cursor:null,capHit:paginationCapHit,reason:paginationCapHit?'maxPagesPerParent reached':(paginationUnproven?'cursor/direct_replies exhaustion not proven':null)},
    completeness:{status:completeness.status,expected:rootExpectedDirect,collected:ordered.length,gap:gapCount,basis:'Relay cursor exhaustion + direct-reply counters',reason:completeness.reason},
    gapCount,gaps,
    telemetry:{unknownReplyCounters,totalGraphqlPages}
  };
}


function parseCards(raw){
  return raw.comments||[];
}

function toMarkdown(raw,rows){
  const esc=s=>String(s??'').replace(/\r?\n/g,' ').replace(/\s+/g,' ').trim();
  const pad=layer=>'&nbsp;'.repeat((layer-1)*8);
  const branch=layer=>layer===1?'':pad(layer)+'└─ ';
  const bodyPad=layer=>layer===1?'':pad(layer)+'&nbsp;&nbsp;&nbsp;';
  let md='# Threads comments\n\n';
  md+='- Post: '+raw.url+'\n';
  md+='- Owner: @'+raw.ownerUsername+'\n';
  md+='- Total unique replies collected: **'+rows.length+'** (L1 '+raw.l1+', L2 '+raw.l2+', L3 '+raw.l3+').\n';
  md+='- Remaining direct-reply gaps by recovered API counters: **'+raw.gapCount+'**.\n';
  if(raw.completeness)md+='- Completeness: **'+raw.completeness.status+'**'+(raw.completeness.reason?' — '+raw.completeness.reason:'')+'.\n';
  if(raw.rootDisplayedReplies!=null)md+='- Threads currently displays **'+raw.rootDisplayedReplies+' replies** on the root post; collected **'+rows.length+'**; remaining visible-count delta: **'+Math.max(0,raw.rootDisplayedReplies-rows.length)+'**.\n';
  if(raw.rootExpectedDirect!=null)md+='- Root direct-reply counter: **'+raw.rootExpectedDirect+'**; recovered L1: **'+raw.l1+'**.\n';
  md+='- L1 sorted descending by likes; L2/L3 remain directly under their parent.\n\n';
  for(const x of rows){
    const metrics='👍 '+Number(x.like||0)+' · ↗ '+Number(x.share||0);
    md+=branch(x.layer)+'**@'+esc(x.username)+'**  _'+metrics+'_  \n';
    md+=bodyPad(x.layer)+esc(x.content)+'\n\n';
  }
  return md;
}

module.exports={launch,isLoggedIn,collect,shutdown,parseCards,toMarkdown,shortcodeToId,rootIdFromUrl,itemFromNode,deriveThreadsCompleteness};
