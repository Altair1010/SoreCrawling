const {config}=require('./lib');
const safety=require('./linkedin-safety');
const {launchNativeEdgeLogin}=require('./native-edge-login');

const cfg=config();

launchNativeEdgeLogin({
  profileDir:cfg.linkedin.profileDir,
  url:'https://www.linkedin.com/feed/',
  label:'LinkedIn',
  beforeLaunch:()=>safety.acquireLease('linkedin-native-interactive-login'),
  afterExit:()=>safety.releaseLease()
}).catch(e=>{console.error(e);process.exit(1);});
