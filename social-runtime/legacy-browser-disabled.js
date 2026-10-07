module.exports=function legacyBrowserDisabled(file){
  const e=new Error('TS-S: direct legacy browser entrypoint is disabled. Use cli.js/worker, login.js, or bounded full-traverse.js.');
  e.code='THREADS_LEGACY_DIRECT_BROWSER_DISABLED';
  e.file=file;
  throw e;
};
