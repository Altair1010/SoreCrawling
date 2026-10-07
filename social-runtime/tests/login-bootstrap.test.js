const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('fs');
const path=require('path');
const {buildNativeEdgeArgs}=require('../native-edge-login');
const {buildXtfEnv}=require('../twitter-adapter');

test('native login bootstrap uses a dedicated profile without automation flags',()=>{
  const profile='F:\\tmp\\gra-login-profile';
  const args=buildNativeEdgeArgs(profile,'https://www.linkedin.com/feed/');
  assert.ok(args.includes('--user-data-dir='+profile));
  assert.ok(args.includes('--profile-directory=Default'));
  assert.ok(args.includes('--new-window'));
  assert.doesNotMatch(args.join(' '),/remote-debugging|automationcontrolled|enable-automation/i);
});

test('Threads LinkedIn and X interactive login scripts do not import Playwright',()=>{
  for(const file of ['login.js','linkedin-login.js','twitter-login.js']){
    const src=fs.readFileSync(path.join(__dirname,'..',file),'utf8');
    assert.doesNotMatch(src,/require\(['"]playwright['"]\)/i,file);
    assert.match(src,/launchNativeEdgeLogin/,file);
  }
});

test('X browser fallback receives the dedicated Edge profile and Edge executable',()=>{
  const env=buildXtfEnv();
  assert.equal(env.XTF_BROWSER,'playwright');
  assert.match(env.XTF_EDGE_PROFILE_DIR,/profiles[\\/]twitter-edge$/i);
  assert.match(env.PLAYWRIGHT_CHROMIUM_EXEC,/msedge\.exe$/i);
});

test('X Playwright donor path does not use automation-evasion flags',()=>{
  const src=fs.readFileSync(path.join(__dirname,'..','..','external','x-tweet-fetcher','src','xtf','backends','_playwright_driver.py'),'utf8');
  assert.doesNotMatch(src,/AutomationControlled|disable-blink-features/i);
  assert.match(src,/launch_persistent_context/);
  assert.match(src,/XTF_EDGE_PROFILE_DIR/);
});
