const path=require('path');
const cp=require('child_process');
const crypto=require('crypto');
const {promisify}=require('util');
const cfg=require('./config.json');
const safety=require('./twitter-safety');
const checkpoint=require('./checkpoint');
const contract=require('./adapter-contract');
const {ROOT,sanitizedChildEnv}=require('./lib');

const execFile=promisify(cp.execFile);
const SCRIPT=path.resolve(__dirname,'..','external','x-tweet-fetcher','scripts','fetch_tweet.py');

function ownerFromUrl(url){const m=String(url||'').match(/(?:x|twitter)\.com\/([^/?#]+)\/status\/\d+/i);return m?m[1]:null;}
function rootIdFromUrl(url){const m=String(url||'').match(/\/status\/(\d+)/i);return m?m[1]:null;}
function stable(parent,author,text,index){return crypto.createHash('sha1').update([parent,author,text,index].join('|')).digest('hex').slice(0,20);}
function buildXtfEnv(){
  const sc=cfg.twitterSafety||{},rc=sc.requests||{},jc=sc.actionJitter||{};
  const stateDir=process.env.SORC_SOCIAL_STATE_DIR?path.resolve(process.env.SORC_SOCIAL_STATE_DIR):path.join(ROOT,'state');
  const disableDelays=process.env.SORC_SOCIAL_DISABLE_DELAYS==='1'||process.env.SORC_X_WIRE_DISABLE_DELAYS==='1';
  return sanitizedChildEnv({
    PYTHONUTF8:'1',
    PYTHONIOENCODING:'utf-8',
    XTF_BROWSER:'playwright',
    XTF_EDGE_PROFILE_DIR:cfg.twitter?.profileDir||'',
    PLAYWRIGHT_CHROMIUM_EXEC:cfg.edgeExecutable||'',
    SORC_X_WIRE_STATE:path.join(stateDir,'twitter-wire.json'),
    SORC_X_WIRE_SOFT_PER_MINUTE:String(rc.softPerMinute||10),
    SORC_X_WIRE_HARD_PER_MINUTE:String(rc.hardPerMinute||20),
    SORC_X_WIRE_HARD_PER_10_MINUTES:String(rc.hardPer10Minutes||120),
    SORC_X_WIRE_MIN_DELAY_MS:String(jc.minDelayMs??1000),
    SORC_X_WIRE_MAX_DELAY_MS:String(jc.maxDelayMs??5000),
    SORC_X_WIRE_DISABLE_DELAYS:disableDelays?'1':'0'
  },['XTF_','NITTER_','PLAYWRIGHT_']);
}

async function runXtf(args,kind){
  safety.preflight();
  const python=process.env.SORC_X_PYTHON||cfg.twitter?.python||'python';
  let stdout='',stderr='';
  try{
    const r=await execFile(python,[SCRIPT,...args],{
      cwd:path.dirname(SCRIPT),
      windowsHide:true,
      timeout:Number(cfg.twitter?.timeoutMs||120000),
      maxBuffer:Number(cfg.twitter?.maxBufferBytes||20*1024*1024),
      env:buildXtfEnv()
    });
    stdout=r.stdout||'';stderr=r.stderr||'';
  }catch(e){
    stdout=e.stdout||'';stderr=e.stderr||'';
    if(e.killed||e.signal==='SIGTERM')throw contract.error('twitter','PROVIDER_TIMEOUT','x-tweet-fetcher timed out',{provider:'x-tweet-fetcher'});
    if(!stdout.trim())throw contract.error('twitter','PROVIDER_UNAVAILABLE','x-tweet-fetcher failed: '+String(e.message||e),{provider:'x-tweet-fetcher'});
  }
  let data;
  try{data=JSON.parse(stdout.trim());}
  catch{throw contract.error('twitter','PROVIDER_INVALID_RESPONSE','x-tweet-fetcher returned non-JSON output',{provider:'x-tweet-fetcher',stderrTail:String(stderr).slice(-500)});}
  if(data.error){
    const code=String(data.error_code||'provider_error');
    if(code==='rate_limited'){safety.signal('RATE_LIMITED',{provider:data.backend||'x-tweet-fetcher'});safety.block('COOLDOWN',data.error,false);}
    if(code==='local_circuit_breaker')safety.block('LOCAL_CIRCUIT_BREAKER',data.error,false);
    const mapped={
      invalid_input:'INVALID_INPUT',not_found:'RESOURCE_NOT_FOUND',upstream_down:'PROVIDER_UNAVAILABLE',
      backend_unavailable:'PROVIDER_UNAVAILABLE',all_backends_failed:'PROVIDER_UNAVAILABLE'
    }[code]||'PROVIDER_ERROR';
    throw contract.error('twitter',mapped,data.error,{provider:data.backend||'x-tweet-fetcher',providerCode:code,providerCauses:data.error_causes||null});
  }
  return data;
}

function flattenReplies(replies,rootId){
  const out=[],seen=new Set();
  function add(x,parentId,layer,index){
    if(!x||layer>8)return;
    const id=String(x.tweet_id||x.id||stable(parentId,x.author,x.text,index));
    if(seen.has(id))return;
    seen.add(id);
    const item=contract.normalizeComment({
      id,parentId,layer,order:index,
      username:String(x.author||x.username||'unknown').replace(/^@/,''),
      content:x.text||'',
      like:x.likes||0,share:x.retweets||0,
      directReplyCount:x.replies==null?null:Number(x.replies),
      createdAt:x.created_at||x.time_ago||null,
      media:x.media||[],
      links:x.links||[]
    },{platform:'twitter'});
    out.push(item);
    const nested=Array.isArray(x.thread_replies)?x.thread_replies:[];
    nested.forEach((c,i)=>add(c,id,layer+1,i));
  }
  (replies||[]).forEach((x,i)=>add(x,rootId,1,i));
  return out;
}

function normalizeXPayloads(url,root,replies){
  const rootTweet=root?.tweet||{};
  const rootId=String(root?.tweet_id||rootIdFromUrl(url)||'');
  const owner=String(root?.username||rootTweet.screen_name||ownerFromUrl(url)||'unknown').replace(/^@/,'');
  const comments=flattenReplies(replies?.replies||[],rootId);
  const expectedRaw=rootTweet.replies??rootTweet.reply_count??rootTweet.replies_count??null;
  const expectedNum=expectedRaw==null?NaN:Number(expectedRaw);
  const expected=Number.isFinite(expectedNum)?expectedNum:null;
  const backend=replies?.backend||'unknown';
  const providerUsed=['fxtwitter',backend].filter((x,i,a)=>x&&a.indexOf(x)===i);
  let status='unknown',reason='x-tweet-fetcher does not expose an exhaustion cursor/proof';
  if(expected===0&&comments.length===0){status='complete';reason=null;}
  else if(expected!=null&&comments.length<expected){status='partial';reason='public root reply count exceeds recovered replies';}
  return {
    title:'X/Twitter replies',
    url,
    rootPostId:rootId,
    ownerUsername:owner,
    comments,
    provider:{primary:'x-tweet-fetcher',used:providerUsed,fallbackUsed:backend==='browser',detail:{rootBackend:'fxtwitter',replyBackend:backend,autoFallbackInferred:backend==='browser'}},
    pagination:{style:'provider-managed',pages:null,complete:status==='complete'?true:null,cursor:null,capHit:false,reason:'provider does not expose cursor state'},
    completeness:{status,expected,collected:comments.length,gap:expected==null?null:Math.max(0,expected-comments.length),basis:'public root reply count + provider-managed reply fetch',reason},
    telemetry:{rootBackend:'fxtwitter',replyBackend:backend,providerWarning:replies?.warning||null}
  };
}

async function collect(url,job={}){
  safety.preflight();
  const jobId=job.id||null;
  let cpState=checkpoint.load(jobId,'twitter');
  if(cpState&&cpState.url&&cpState.url!==url)cpState=null;
  const resumed=!!cpState;
  let root=cpState?.root||null,replies=cpState?.replies||null;
  if(!root){
    root=await runXtf(['--url',url,'--pretty','--lang','en'],'xtf_root');
    cpState=checkpoint.save(jobId,'twitter',{url,phase:'root_fetched',root});
  }
  if(!replies){
    replies=await runXtf(['--url',url,'--replies','--pretty','--lang','en','--backend','auto'],'xtf_replies');
    checkpoint.save(jobId,'twitter',{url,phase:'replies_fetched',root,replies});
  }
  const raw=normalizeXPayloads(url,root,replies);
  raw.checkpoint={resumed,phase:'collected'};
  checkpoint.save(jobId,'twitter',{url,phase:'collected',root,replies});
  return raw;
}

function parseCards(raw){return raw.comments||[];}
function toMarkdown(raw,rows){
  const esc=s=>String(s??'').replace(/\r?\n/g,' ').replace(/\s+/g,' ').trim();
  const pad=l=>'&nbsp;'.repeat(Math.max(0,l-1)*8),branch=l=>l===1?'':pad(l)+'└─ ',body=l=>l===1?'':pad(l)+'&nbsp;&nbsp;&nbsp;';
  let md='# X/Twitter replies\n\n';
  md+='- Post: '+raw.url+'\n- Owner: @'+raw.ownerUsername+'\n';
  md+='- Total unique replies: **'+rows.length+'**.\n';
  if(raw.completeness)md+='- Completeness: **'+raw.completeness.status+'**'+(raw.completeness.reason?' — '+raw.completeness.reason:'')+'.\n';
  md+='- Provider: **'+(raw.provider?.primary||'x-tweet-fetcher')+'**.\n\n';
  for(const x of rows){md+=branch(x.layer)+'**@'+esc(x.username)+'**  _❤ '+Number(x.like||0)+' · ↻ '+Number(x.share||0)+'_  \n';md+=body(x.layer)+esc(x.content)+'\n\n';}
  return md;
}

module.exports={collect,parseCards,toMarkdown,normalizeXPayloads,flattenReplies,ownerFromUrl,rootIdFromUrl,buildXtfEnv};
