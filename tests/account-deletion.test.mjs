import test from "node:test";
import assert from "node:assert/strict";
import {requestDeletion,deletionPending,retryErasureOne,recordSupportResolution,recordFinancialResolution,finaliseLocalDeletion} from "../server/account-deletion.mjs";
import {eraseRemote,erasureConfigured} from "../server/account-erasure.mjs";
import {createHmac} from "node:crypto";
const user={id:"customer",subject:"verified-google-subject",email:"test@example.invalid"};
function fixture({outstanding=false,existing=null,fail=false}={}){
  const calls=[];
  const conn={query:async(sql,args)=>{
    calls.push({sql,args});
    if(sql.startsWith("SELECT id,state"))return {rows:existing?[existing]:[]};
    if(sql.startsWith("SELECT 1 FROM wefix_purchases"))return {rowCount:outstanding?1:0};
    if(sql.startsWith("INSERT INTO"))return {rows:[{id:args[0],state:args[2]}]};
    if(sql.startsWith('DELETE FROM "session"')&&fail)throw Error("failure");
    return {rows:[],rowCount:0};
  },release:()=>calls.push({sql:"release"})};
  return {calls,pool:{connect:async()=>conn}};
}
test("deletion intent revokes sessions atomically and holds unresolved payments for review",async()=>{
  for(const outstanding of [false,true]){
    const {calls,pool}=fixture({outstanding});
    assert.equal((await requestDeletion(pool,user)).state,outstanding?"financial_review":"requested");
    assert.equal(calls[0].sql,"BEGIN");
    assert.deepEqual(calls[1].args,["wefix-account:customer"]);
    assert.ok(calls.some(c=>c.sql.startsWith('DELETE FROM "session"')));
    assert.equal(calls.at(-2).sql,"COMMIT");
  }
});
test("duplicate request returns original receipt; failed revocation rolls back",async()=>{
  const existing={id:"receipt",state:"requested"};
  const a=fixture({existing});
  assert.deepEqual(await requestDeletion(a.pool,user),existing);
  assert.ok(!a.calls.some(c=>c.sql.startsWith("INSERT")));
  const b=fixture({fail:true});
  await assert.rejects(requestDeletion(b.pool,user));
  assert.equal(b.calls.at(-2).sql,"ROLLBACK");
});
test("pending deletion blocks identity admission",async()=>{
  assert.equal(await deletionPending({query:async(sql,args)=>{assert.deepEqual(args,[user.id]);return {rowCount:1};}},user.id),true);
});

test("erasure uses isolated credential and stable receipt with fresh nonces",async()=>{
  const env={MAI_WEFIX_CONTROL_URL:"https://control.example.invalid",MAI_WEFIX_SERVICE_SECRET:"a".repeat(48),MAI_WEFIX_CREDIT_SECRET:"b".repeat(48),MAI_WEFIX_ERASURE_SECRET:"c".repeat(48)};
  const request={...user,id:"f83dd588-19e4-443f-8ab3-023a25fe1812"},nonces=[];
  const fetcher=async(url,opt)=>{
    const path="/internal/wefix/v1/erase-account",h=opt.headers;
    assert.equal(url,env.MAI_WEFIX_CONTROL_URL+path);
    assert.deepEqual(JSON.parse(opt.body),{identity:{subject:user.subject,email:user.email},input:{request_id:request.id}});
    assert.equal(h["x-wefix-signature"],createHmac("sha256",env.MAI_WEFIX_ERASURE_SECRET).update(h["x-wefix-timestamp"]+"\n"+h["x-wefix-nonce"]+"\n"+path+"\n"+opt.body).digest("hex"));
    nonces.push(h["x-wefix-nonce"]);
    return Response.json({request_id:request.id,state:"complete"});
  };
  assert.equal(await eraseRemote(request,env,fetcher),"complete");
  assert.equal(await eraseRemote(request,env,fetcher),"complete");
  assert.notEqual(nonces[0],nonces[1]);
  assert.equal(erasureConfigured({...env,MAI_WEFIX_ERASURE_SECRET:env.MAI_WEFIX_CREDIT_SECRET}),false);
  await assert.rejects(eraseRemote(request,env,async()=>Response.json({request_id:"other",state:"complete"})));
});
test("coordinator retries lost responses, waits for jobs and clears identity only on completion",async()=>{
  for(const outcome of ["lost","processing","complete"]){
    const row={...user,id:"receipt",attempts:3},calls=[];
    const pool={query:async(sql,args)=>{calls.push({sql,args});return {rows:calls.length===1?[row]:[],rowCount:1};}};
    assert.equal(await retryErasureOne(pool,async r=>{assert.equal(r.id,row.id);if(outcome==="lost")throw Error("lost");return outcome;}),true);
    assert.match(calls[0].sql,/SKIP LOCKED/);
    assert.match(calls[0].sql,/NOT EXISTS/);
    assert.deepEqual(calls[1].args,[row.id,3]);
    assert.match(calls[1].sql,/attempts=\$2/);
    if(outcome==="complete")assert.match(calls[1].sql,/state='support',subject=NULL,email=NULL/);
    else assert.match(calls[1].sql,outcome==="lost"?/5 minutes/:/1 minute/);
  }
  assert.equal(await retryErasureOne({query:async()=>({rows:[]})},async()=>assert.fail("no candidate")),false);
});

const deletionId="f83dd588-19e4-443f-8ab3-023a25fe1812",caseRef="efc9c010-99a2-4c09-9da2-160a49f409a1";
test("support resolution requires explicit bounded evidence and never calls Chatwoot",async()=>{
  const calls=[],pool={query:async(sql,args)=>{calls.push({sql,args});return {rowCount:1};}};
  for(const body of [{caseRef,decision:"erased",attest:false},{caseRef:"invalid",decision:"erased",attest:true},{caseRef,decision:"unknown",attest:true}])
    await assert.rejects(recordSupportResolution(pool,deletionId,body));
  assert.equal(calls.length,0);
  assert.equal(await recordSupportResolution(pool,deletionId,{caseRef,decision:"no_data_verified",attest:true}),true);
  assert.match(calls[0].sql,/state='support'/);
  assert.match(calls[0].sql,/state='local'/);
  assert.deepEqual(calls[0].args,[deletionId,caseRef,"no_data_verified"]);
  assert.equal(await recordFinancialResolution(pool,deletionId,{caseRef,attest:true}),true);
  assert.match(calls[1].sql,/NOT EXISTS/);
});
function localFixture({state="local",support=true,total=0,outstanding=0,financial=false,fail=false}={}){
  const calls=[],row={user_id:user.id,state,subject:null,email:null,support_case_ref:support?caseRef:null,support_decision:"erased",financial_case_ref:financial?caseRef:null};
  const conn={query:async(sql,args)=>{
    calls.push({sql,args});
    if(sql.startsWith("SELECT user_id"))return {rows:[row]};
    if(sql.startsWith("SELECT *"))return {rows:[row]};
    if(sql.startsWith("SELECT count"))return {rows:[{total,outstanding}]};
    if(fail&&sql.startsWith('DELETE FROM "account"'))throw Error("failure");
    return {rowCount:1,rows:[]};
  },release:()=>calls.push({sql:"release"})};
  return {calls,pool:{connect:async()=>conn}};
}
test("local erasure requires remote/support completion and financial clearance",async()=>{
  for(const options of [{state:"support"},{support:false},{total:1},{total:1,financial:true,outstanding:1}]){
    const {calls,pool}=localFixture(options);
    assert.equal(await finaliseLocalDeletion(pool,deletionId),false);
    assert.ok(!calls.some(c=>c.sql.startsWith("DELETE")));
  }
  for(const options of [{},{total:1,financial:true}]){
    const {calls,pool}=localFixture(options);
    assert.equal(await finaliseLocalDeletion(pool,deletionId),true);
    assert.deepEqual(calls.filter(c=>c.sql.startsWith("DELETE")).map(c=>c.sql),['DELETE FROM "session" WHERE "userId"=$1','DELETE FROM "account" WHERE "userId"=$1','DELETE FROM "user" WHERE id=$1']);
    assert.ok(!calls.some(c=>/^(DELETE FROM|UPDATE) wefix_purchases/.test(c.sql)));
    assert.equal(calls.at(-2).sql,"COMMIT");
  }
});
test("local erasure rollback and completed receipt replay",async()=>{
  const a=localFixture({fail:true});
  await assert.rejects(finaliseLocalDeletion(a.pool,deletionId));
  assert.equal(a.calls.at(-2).sql,"ROLLBACK");
  const b=localFixture({state:"complete"});
  assert.equal(await finaliseLocalDeletion(b.pool,deletionId),true);
  assert.ok(!b.calls.some(c=>c.sql.startsWith("DELETE")));
});

test("account settings offer a confirmed, CSRF-protected deletion form",async()=>{
  const {photoToolPreview,deleteAccountPanel,accountDeletedPage}=await import("../server/ui.mjs");
  const {readFile}=await import("node:fs/promises");
  const html=await readFile(new URL("../server/photo-tool.html",import.meta.url),"utf8");
  const user={name:"A",email:"a@example.invalid"};
  assert.ok(!photoToolPreview(html,user,"test").includes('action="/account/delete"'));
  const fields='<input type="hidden" name="csrf" value="token">';
  const page=photoToolPreview(html,user,"test",fields);
  assert.equal(page.split('action="/account/delete"').length,2);
  const panel=deleteAccountPanel(fields);
  assert.match(panel,/method="post" action="\/account\/delete"/);
  assert.ok(panel.includes(fields));
  assert.match(panel,/name="confirm" value="yes" required/);
  assert.match(accountDeletedPage(),/signed out/);
});

test("advanceDeletions skips remote erasure only when no processing service is connected",async()=>{
  const run=async remote=>{
    const sql=[];
    const pool={query:async q=>{sql.push(q);return {rows:[],rowCount:0};}};
    const {advanceDeletions}=await import("../server/account-deletion.mjs");
    await advanceDeletions(pool,{remote,eraseSupport:async()=>"erased"});
    return sql.join("\n");
  };
  assert.match(await run(null),/SET state='support',subject=NULL,email=NULL/);
  assert.doesNotMatch(await run(undefined),/SET state='support',subject=NULL/);
  assert.doesNotMatch(await run(undefined),/SET state='processing'/);
  assert.match(await run(async()=>"complete"),/SET state='processing'/);
});

test("support erasure deletes only this site's contact and verifies it is gone",async()=>{
  const {SupportClient,admissionValue}=await import("../server/support.mjs");
  const token="test-only-credential";
  const env={MAI_LOGS_ENVIRONMENT:"uat",CHATWOOT_BASE_URL:"https://support.rogueterrapin.io",CHATWOOT_ACCOUNT_ID:"5",CHATWOOT_INBOX_ID:"9",CHATWOOT_API_ACCESS_TOKEN:token,MAI_SUPPORT_CREDENTIAL_ADMISSION:admissionValue(token)};
  let contacts=[{id:7,identifier:"wefix-uat-user:u1"},{id:8,identifier:"wefix-uat-user:u10"}];const calls=[];
  const fetcher=async(url,init)=>{
    calls.push([init.method||"GET",url]);
    if((init.method||"GET")==="DELETE"){const id=Number(url.split("/").pop());contacts=contacts.filter(c=>c.id!==id);return new Response(null,{status:200});}
    return Response.json({payload:contacts,meta:{has_more:false}});
  };
  assert.equal(await new SupportClient(env,fetcher).eraseContact("u1"),"erased");
  assert.deepEqual(calls.filter(c=>c[0]==="DELETE").map(c=>c[1].split("/").pop()),["7"]);
  assert.equal(await new SupportClient(env,fetcher).eraseContact("u1"),"no_data_verified");
});
