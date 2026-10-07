const fs=require('fs');
const path=require('path');
const cp=require('child_process');

const ROOT=path.resolve(__dirname,'..','..');
const SR=path.join(ROOT,'social-runtime');
const checks=[];
function ok(name,pass,detail=''){checks.push({name,pass:!!pass,detail});}
function exists(rel){return fs.existsSync(path.join(ROOT,rel));}

const pkg=JSON.parse(fs.readFileSync(path.join(ROOT,'package.json'),'utf8'));
const cfg=JSON.parse(fs.readFileSync(path.join(SR,'config.json'),'utf8'));
const version=fs.readFileSync(path.join(ROOT,'VERSION'),'utf8').trim();
ok('VERSION is 1.0.0',version==='1.0.0',version);
ok('package version is 1.0.0',pkg.version==='1.0.0',pkg.version);
ok('runtime version is 1.0.0',cfg.runtimeVersion==='1.0.0',cfg.runtimeVersion);
ok('global versions agree',version===pkg.version&&version===cfg.runtimeVersion,version+' / '+pkg.version+' / '+cfg.runtimeVersion);

for(const f of [
  'social-runtime/adapter-contract.js','social-runtime/checkpoint.js',
  'social-runtime/threads-graphql-adapter.js','social-runtime/linkedin-adapter.js',
  'social-runtime/twitter-adapter.js','social-runtime/facebook-adapter.js',
  'social-runtime/safety.js','social-runtime/linkedin-safety.js',
  'social-runtime/twitter-safety.js','social-runtime/facebook-safety.js',
  'social-runtime/worker.js','social-runtime/cli.js',
  'social-runtime/native-edge-login.js','social-runtime/login.js','social-runtime/linkedin-login.js','social-runtime/twitter-login.js',
  'social-runtime/native/sorc-durable-move.cs','social-runtime/native/sorc-durable-move.exe',
  'social-runtime/native/build-durable-move.ps1',
  'external/x-tweet-fetcher/src/xtf/sorc_guard.py'
])ok('exists '+f,exists(f));

const worker=fs.readFileSync(path.join(SR,'worker.js'),'utf8');
for(const p of ['threads','linkedin','twitter','facebook'])ok('worker registers '+p,new RegExp('\\b'+p+':\\{adapter:').test(worker));
ok('worker clears checkpoints after durable done transition',/moveJob\(file,'running','done',[\s\S]*checkpoint\.clear\(job\.id,platform\)/.test(worker));
ok('worker has graceful adapter shutdown',/shutdownRuntimes/.test(worker)&&/SIGTERM/.test(worker)&&/SIGINT/.test(worker));
ok('worker PID lock uses exclusive create',/flag:'wx'/.test(worker)&&/acquirePidLock/.test(worker));
ok('worker bounds repeated crash recovery',/CRASH_LOOP_DETECTED/.test(worker)&&/maxCrashRecoveries/.test(worker));
ok('worker writes Markdown atomically',/atomicWriteText\(out,/.test(worker));

const lib=fs.readFileSync(path.join(SR,'lib.js'),'utf8');
ok('queue state transition commits by durable rename',/writeJson\(src,j\)[\s\S]*durableRename\(src,dst/.test(lib));
ok('durable rename fsyncs renamed file before reporting barrier',/function durableRename[\s\S]*fs\.renameSync\(src,dst\)[\s\S]*syncFilePath\(dst\)[\s\S]*syncDirectoryMetadata/.test(lib));
ok('Windows durable rename uses packaged native helper',/process\.platform==='win32'\)nativeBarrier=windowsDurableMove\(src,dst\)/.test(lib));
const nativeMoveSource=fs.readFileSync(path.join(SR,'native','sorc-durable-move.cs'),'utf8');
ok('Windows native helper requests MOVEFILE_WRITE_THROUGH',/MOVEFILE_WRITE_THROUGH/.test(nativeMoveSource)&&/MoveFileEx/.test(nativeMoveSource));
ok('Windows native helper supports atomic replacement',/MOVEFILE_REPLACE_EXISTING/.test(nativeMoveSource));
ok('Windows native helper bounds transient sharing retries',/ERROR_SHARING_VIOLATION/.test(nativeMoveSource)&&/ERROR_ACCESS_DENIED/.test(nativeMoveSource)&&/Thread\.Sleep/.test(nativeMoveSource));
ok('Windows durability fallback also uses fsynced barrier file',/function syncBarrierFile[\s\S]*fs\.fsyncSync\(fd\)/.test(lib)&&/windows-barrier-file/.test(lib));
ok('queue transition rejects existing destination',/QUEUE_DESTINATION_EXISTS/.test(lib));
ok('dotenv lookup is scoped, not global mutation',/function envValue/.test(lib)&&!/process\.env\[key\]\s*=\s*value/.test(lib));
ok('child environment is allowlisted',/function sanitizedChildEnv/.test(lib));

const nativeLogin=fs.readFileSync(path.join(SR,'native-edge-login.js'),'utf8');
ok('interactive login uses native Edge user-data-dir',/--user-data-dir=/.test(nativeLogin)&&/--new-window/.test(nativeLogin));
ok('interactive login helper has no automation/debug flags',!/remote-debugging|AutomationControlled|enable-automation/i.test(nativeLogin));
for(const f of ['login.js','linkedin-login.js','twitter-login.js']){
  const s=fs.readFileSync(path.join(SR,f),'utf8');
  ok(f+' uses native login bootstrap',/launchNativeEdgeLogin/.test(s)&&!/require\(['"]playwright['"]\)/.test(s));
}
ok('X dedicated profile is configured',/profiles\\\\twitter-edge/.test(JSON.stringify(cfg.twitter||{})));

const threadsSource=fs.readFileSync(path.join(SR,'threads-graphql-adapter.js'),'utf8');
ok('Threads runtime browser is headless',/headless:true/.test(threadsSource));

const linkedinSource=fs.readFileSync(path.join(SR,'linkedin-adapter.js'),'utf8');
ok('LinkedIn runtime browser is headless',/headless:true/.test(linkedinSource));
ok('LinkedIn completion uses explicit paging classifier',/function classifyPaging/.test(linkedinSource)&&/paging metadata absent/.test(linkedinSource));
ok('LinkedIn does not use short-page completion heuristic',!/els\.length\s*<\s*pageSize\)\s*\{directComplete=true/.test(linkedinSource));

const facebookSource=fs.readFileSync(path.join(SR,'facebook-adapter.js'),'utf8');
ok('Facebook paging is tri-state with unknown exhaustion',/state:'unknown'/.test(facebookSource)&&/exhaustionProven/.test(facebookSource));

const twitterSource=fs.readFileSync(path.join(SR,'twitter-adapter.js'),'utf8');
ok('X subprocess uses sanitized child environment',/env:buildXtfEnv\(\)/.test(twitterSource)&&!/env:\{\.\.\.process\.env/.test(twitterSource));
ok('X maps donor wire breaker to runtime safety',/local_circuit_breaker/.test(twitterSource)&&/LOCAL_CIRCUIT_BREAKER/.test(twitterSource));

const xtfRoot=path.join(ROOT,'external','x-tweet-fetcher','src','xtf');
const xtfHttp=fs.readFileSync(path.join(xtfRoot,'http.py'),'utf8');
const xtfCamo=fs.readFileSync(path.join(xtfRoot,'backends','_camofox_driver.py'),'utf8');
const xtfPw=fs.readFileSync(path.join(xtfRoot,'backends','_playwright_driver.py'),'utf8');
ok('X direct HTTP accounts wire actions',/before_wire\("direct_http_get"\)/.test(xtfHttp));
ok('X browser backends account navigation actions',/before_wire\("browser_navigation"\)/.test(xtfCamo)&&/before_wire\("browser_navigation"\)/.test(xtfPw));
ok('X Playwright browser reuses dedicated Edge profile',/XTF_EDGE_PROFILE_DIR/.test(xtfPw)&&/launch_persistent_context/.test(xtfPw));
ok('X Playwright runtime browser is headless',/"headless": True/.test(xtfPw));
ok('X donor Playwright path has no automation-evasion flag',!/AutomationControlled|disable-blink-features/.test(xtfPw));
const pyCheck=cp.spawnSync('python',['-m','py_compile',
  path.join(xtfRoot,'sorc_guard.py'),path.join(xtfRoot,'http.py'),path.join(xtfRoot,'exceptions.py'),
  path.join(xtfRoot,'backends','_camofox_driver.py'),path.join(xtfRoot,'backends','_playwright_driver.py')
],{encoding:'utf8'});
ok('X wire guard Python syntax',pyCheck.status===0,(pyCheck.stderr||'').trim());

for(const p of ['threads-graphql-adapter','linkedin-adapter','twitter-adapter','facebook-adapter']){
  try{
    const a=require(path.join(SR,p+'.js'));
    ok(p+' contract methods',typeof a.collect==='function'&&typeof a.parseCards==='function'&&typeof a.toMarkdown==='function');
  }catch(e){ok(p+' load',false,String(e.message||e));}
}

const jsFiles=fs.readdirSync(SR).filter(f=>f.endsWith('.js'));
for(const f of jsFiles){
  const r=cp.spawnSync(process.execPath,['--check',path.join(SR,f)],{encoding:'utf8'});
  ok('syntax '+f,r.status===0,(r.stderr||'').trim());
}

const forbidden=[
  ['proxy rotation',/proxy\s*rotation|rotate\s*proxy/i],
  ['challenge bypass',/challenge\s*bypass|captcha\s*bypass/i],
  ['fingerprint evasion',/fingerprint\s*(evasion|spoof)/i]
];
for(const f of ['threads-graphql-adapter.js','linkedin-adapter.js','twitter-adapter.js','facebook-adapter.js']){
  const s=fs.readFileSync(path.join(SR,f),'utf8');
  for(const [label,re] of forbidden)ok(f+' no '+label,!re.test(s));
}

const xtfVersion=fs.readFileSync(path.join(ROOT,'external','x-tweet-fetcher','VERSION'),'utf8').trim();
ok('x-tweet-fetcher donor version is 3.1.0',xtfVersion==='3.1.0',xtfVersion);
for(const resource of ['post','post/comments','post/comment/replies']){
  ok('Facebook adapter declares SocialCrawl resource '+resource,facebookSource.includes("'"+resource+"'")||facebookSource.includes('"'+resource+'"'));
}
for(const f of ['README.md','social-runtime/ADAPTER_CONTRACT.md','social-runtime/ARCHITECTURE_1.0.md','social-runtime/TS-S.md','social-runtime/LINKEDIN_ADAPTER.md']){
  ok('release doc '+f,exists(f));
}

const failures=checks.filter(x=>!x.pass);
for(const x of checks)console.log((x.pass?'PASS ':'FAIL ')+x.name+(x.detail?' :: '+x.detail:''));
console.log('\nSUMMARY '+(failures.length?'FAIL':'PASS')+' '+(checks.length-failures.length)+'/'+checks.length);
if(failures.length)process.exit(1);
