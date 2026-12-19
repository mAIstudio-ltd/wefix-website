import test from "node:test";
import assert from "node:assert/strict";
import {bindLandingAnalytics} from "../js/landing-analytics.js";
import {createAnalytics} from "../js/analytics.js";
function fixture(){
  const handlers=new Map(),target={dataLayer:[]};let consent=false,active=true;
  const doc={addEventListener:(n,f)=>handlers.set(n,f),removeEventListener:n=>handlers.delete(n)};
  const analytics=createAnalytics({target,hasConsent:()=>consent,isActive:()=>active});
  const detach=bindLandingAnalytics(doc,analytics);
  const click=(over={})=>handlers.get("click")?.({isTrusted:true,defaultPrevented:false,button:0,target:{closest:()=>({getAttribute:()=>"/app"})},...over});
  const join=(source=doc)=>handlers.get("wefix:waitlist-joined")?.({target:source,email:"private@example.com"});
  return {target,doc,click,join,detach,consent:v=>consent=v,active:v=>active=v};
}
test("landing events never replay pre-consent or include personal data",()=>{
  const f=fixture();f.click();f.join();assert.deepEqual(f.target.dataLayer,[]);
  f.consent(true);f.click();f.join();
  assert.deepEqual(f.target.dataLayer,[{event:"photo_tool_open_requested",event_params:null},{event:"waitlist_joined",event_params:null}]);
  f.consent(false);f.click();f.join();assert.equal(f.target.dataLayer.length,2);
  f.consent(true);f.active(false);f.click();f.join();assert.equal(f.target.dataLayer.length,2);
});
test("reject unrelated, synthetic, cancelled and wrong destination clicks",()=>{
  const f=fixture();f.consent(true);
  for(const options of [{isTrusted:false},{defaultPrevented:true},{button:1},{target:{closest:()=>null}},{target:{closest:()=>({getAttribute:()=>"https://example.com"})}}])f.click(options);
  f.join({});assert.deepEqual(f.target.dataLayer,[]);
  f.detach();f.click();f.join();assert.deepEqual(f.target.dataLayer,[]);
});
