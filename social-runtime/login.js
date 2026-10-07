const {config}=require('./lib');
const safety=require('./safety');
const {launchNativeEdgeLogin}=require('./native-edge-login');

const cfg=config();

launchNativeEdgeLogin({
  profileDir:cfg.profileDir,
  url:'https://www.threads.com/',
  label:'Threads',
  beforeLaunch:()=>safety.acquireLease('threads-native-interactive-login'),
  afterExit:()=>safety.releaseLease()
}).catch(e=>{console.error(e);process.exit(1);});
