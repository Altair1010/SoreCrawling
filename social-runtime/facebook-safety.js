const {createProviderSafety}=require('./provider-safety');
module.exports=createProviderSafety('facebook','facebookSafety',{"policyVersion":1,"softPerMinute":10,"hardPerMinute":20,"hardPer10Minutes":120,"defaultCooldownMs":900000,"minDelayMs":1000,"maxDelayMs":5000});
