import test from "node:test";
import assert from "node:assert/strict";
import {waitlistEmail,windowLimiter,registerWaitlist,CONSENT_TEXT} from "../server/waitlist.mjs";
import {readFile} from "node:fs/promises";

test("waitlist email validation",()=>{
  assert.equal(waitlistEmail("  Someone@Example.com "),"Someone@Example.com");
  for(const bad of ["", "nope", "a@b", "a b@example.com", "<x>@example.com", "a@-example.com", "a".repeat(250)+"@example.com", null, ["a@example.com"]])
    assert.equal(waitlistEmail(bad),"",String(bad));
});

test("the stored consent wording matches the form",async()=>{
  assert((await readFile(new URL("../index.html",import.meta.url),"utf8")).includes(CONSENT_TEXT));
});

test("window limiter resets after the window",()=>{
  let t=0;const allow=windowLimiter(2,1000,()=>t);
  assert.equal(allow(),true);assert.equal(allow(),true);assert.equal(allow(),false);
  t=1000;assert.equal(allow(),true);
});

function harness(opts={}){
  let handler;const queries=[];
  const app={post:(path,fn)=>{assert.equal(path,"/api/waitlist");handler=fn;}};
  const pool={query:async(sql,params)=>{if(opts.fail)throw Error("db");queries.push(params);}};
  registerWaitlist(app,{pool,origin:"https://wefix.pics",noStore:()=>{},...opts});
  const call=async(body,origin="https://wefix.pics")=>{
    const res={code:200,body:null,status(c){this.code=c;return this;},json(b){this.body=b;return this;},sendStatus(c){this.code=c;return this;}};
    await handler({body,get:h=>h==="origin"?origin:undefined},res);return res;
  };
  return {call,queries};
}

test("waitlist endpoint stores consented signups only",async()=>{
  const {call,queries}=harness();
  assert.equal((await call({email:"a@example.com",consent:"on"},"https://evil.example")).code,403);
  assert.equal((await call({email:"a@example.com"})).code,400);
  assert.equal((await call({email:"bad",consent:"on"})).code,400);
  const bot=await call({email:"a@example.com",consent:"on",website:"spam"});
  assert.deepEqual([bot.code,bot.body],[200,{ok:true}]);
  assert.equal(queries.length,0);
  const ok=await call({email:" A@Example.com ",consent:"on",website:""});
  assert.deepEqual([ok.code,ok.body],[200,{ok:true}]);
  assert.deepEqual(queries,[["a@example.com","A@Example.com",CONSENT_TEXT]]);
});

test("waitlist endpoint reports storage failures and rate limits",async()=>{
  let errors=0;
  assert.equal((await harness({fail:true,onError:()=>errors++}).call({email:"a@example.com",consent:"on"})).code,503);
  assert.equal(errors,1);
  assert.equal((await harness({allow:()=>false}).call({email:"a@example.com",consent:"on"})).code,429);
});
