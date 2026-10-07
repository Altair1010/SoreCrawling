const {chromium}=require('playwright');
const fs=require('fs');
const cfg=require('./config.json');
const safety=require('./safety');

(async()=>{
  safety.acquireLease('full-traverse');
  let ctx;
  try{
    const url=process.argv[2]||'https://www.threads.com/share/BAWrv4NCM-/';
    ctx=await chromium.launchPersistentContext(cfg.profileDir,{executablePath:cfg.edgeExecutable,headless:true,args:['--profile-directory=Default','--no-first-run']});
    const p=ctx.pages()[0]||await ctx.newPage();
    await p.setViewportSize({width:1400,height:1200});
    await safety.beforeAction('navigate_post');
    await p.goto(url,{waitUntil:'domcontentloaded',timeout:60000});
    await p.waitForTimeout(1800);
    await safety.inspectPage(p);

    const seen=new Map();
    async function harvest(){
      const cards=await p.evaluate(()=>{const out=[];for(const a of document.querySelectorAll('a[href^="/@"]')){const href=a.getAttribute('href')||'';const user=(href.match(/^\/@([^/]+)/)||[])[1];if(!user)continue;let e=a;for(let i=0;i<9&&e;i++,e=e.parentElement){const t=(e.innerText||'').trim();if(t.length>20&&t.length<4000&&t.includes('\n')){const r=e.getBoundingClientRect();out.push({user,left:Math.round(r.left),top:Math.round(r.top+scrollY),text:t});break;}}}return out;});
      for(const c of cards){const k=c.user+'|'+c.text.slice(0,500),prev=seen.get(k);if(!prev||c.left>prev.left)seen.set(k,c);}
    }
    let idle=0,last=0;
    for(let round=0;round<Number(cfg.threads?.maxRounds||120);round++){
      safety.record('traversalRounds',1);
      if(round%10===0)await safety.inspectPage(p);
      await harvest();
      const btn=p.getByText('Show more',{exact:true});let clicked=0;
      for(let i=0,n=await btn.count();i<n;i++){try{await safety.beforeAction('ui_click_show_more');await btn.nth(i).click({timeout:350});clicked++;}catch{}}
      await p.waitForTimeout(180);await harvest();
      await safety.beforeAction('ui_scroll');await p.evaluate(()=>window.scrollBy(0,700));await p.waitForTimeout(Number(cfg.threads?.settleMs||800));await harvest();
      if(seen.size<=last&&clicked===0)idle++;else idle=0;last=seen.size;
      if(idle>=Number(cfg.threads?.maxIdleRounds||20))break;
    }
    const cards=[...seen.values()].sort((a,b)=>a.top-b.top);
    fs.writeFileSync('F:/Codex/SoreCrawling/social-runtime/logs/full-traverse-cards.json',JSON.stringify(cards,null,2),'utf8');
    console.log(JSON.stringify({cards:cards.length,lefts:[...new Set(cards.map(x=>x.left))].sort((a,b)=>a-b)},null,2));
  } finally {
    if(ctx)await ctx.close().catch(()=>{});
    safety.releaseLease();
  }
})().catch(e=>{console.error(e);process.exit(1);});
