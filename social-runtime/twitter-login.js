const {config}=require('./lib');
const {launchNativeEdgeLogin}=require('./native-edge-login');

const cfg=config();

launchNativeEdgeLogin({
  profileDir:cfg.twitter.profileDir,
  url:'https://x.com/home',
  label:'X/Twitter'
}).catch(e=>{console.error(e);process.exit(1);});
