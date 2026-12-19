import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import vm from "node:vm";
import {validSupportReference,ticketPath,ticketSignInPath,ticketMessage} from "../server/support-reference.mjs";
import {signIn,newTicketForm} from "../server/ui.mjs";
const reference="550e8400-e29b-41d4-a716-446655440000";
test("only canonical UUIDv4 references survive continuation",()=>{
  assert.equal(ticketPath(reference),"/help/conversations/new?reference="+reference);
  assert.equal(ticketSignInPath(reference),"/sign-in?next=new-ticket&reference="+reference);
  for(const bad of [undefined,null,[],[reference],reference+"\n","https://evil.invalid","<script>",reference.toUpperCase()]){
    assert.equal(validSupportReference(bad),false);
    assert.equal(ticketPath(bad),"/help/conversations/new");
    assert.equal(ticketSignInPath(bad),"/sign-in?next=new-ticket");
    assert.equal(ticketMessage("Help",bad),"Help");
  }
  assert.equal(ticketMessage("Help",reference),"Help\n\nCustomer-provided support reference: "+reference);
});
test("new ticket has only customer-facing subject, topic and message fields",()=>{
  const hidden='<input type="hidden" name="csrf" value="fixture"><input type="hidden" name="nonce" value="fixture">';
  for(const [input,action] of [[undefined,ticketPath()],[reference,ticketPath(reference)],["not-a-reference",ticketPath()],[ [reference,reference],ticketPath()]]){
    const html=newTicketForm(input,hidden,{other:"Other"},"");
    assert.ok(html.includes('action="'+action+'"'));
    assert.ok(html.includes(hidden));
    assert.deepEqual([...html.matchAll(/<label for="([^"]+)"/g)].map(m=>m[1]),["subject","topic","message"]);
    assert.doesNotMatch(html,/name="reference"|id="reference"|Support reference/);
  }
});
test("sign-in renders only a validated reference",()=>{
  assert.match(signIn(false,false,true,reference),new RegExp('data-support-reference="'+reference+'"'));
  assert.ok(!signIn(false,false,true,'"><script>').includes('data-support-reference='));
  assert.ok(!signIn(false,true).includes('data-new-ticket-signin'));
});
test("Google continuation keeps the page language",async()=>{
  const code=readFileSync(new URL("../js/auth.js",import.meta.url),"utf8");
  let handler,body;
  const button={hasAttribute:k=>k==="data-app-signin",getAttribute:k=>k==="data-signin-provider"?"google":null};
  vm.runInNewContext(code,{window:{wefixI18n:{locale:"es",t:(k,v,f)=>f}},document:{addEventListener:(_,fn)=>handler=fn},fetch:async(_,init)=>{body=JSON.parse(init.body);return {ok:true,json:async()=>({url:"https://accounts.google.com/test"})};},URL,location:{assign:()=>{}}});
  await handler({target:{closest:()=>button}});
  assert.equal(body.callbackURL,"/es/app");
  assert.equal(body.errorCallbackURL,"/es/sign-in?next=app&error=1");
});
test("Google continuation uses fixed destinations and retains ticket reference",async()=>{
  const code=readFileSync(new URL("../js/auth.js",import.meta.url),"utf8");
  for(const [attrs,expected] of [
    [{"data-new-ticket-signin":"","data-support-reference":reference},ticketPath(reference)],
    [{"data-new-ticket-signin":"","data-support-reference":"https://evil.invalid"},ticketPath()],
    [{"data-billing-signin":""},"/billing/checkout"],
    [{"data-app-signin":""},"/app"],
    [{},"/help/conversations"]
  ]){
    let handler,body;
    const button={hasAttribute:k=>Object.hasOwn(attrs,k),getAttribute:k=>k==="data-signin-provider"?"google":attrs[k]??null};
    vm.runInNewContext(code,{document:{addEventListener:(_,fn)=>handler=fn},fetch:async(_,init)=>{body=JSON.parse(init.body);return {ok:true,json:async()=>({url:"https://accounts.google.com/test"})};},URL,location:{assign:()=>{}}});
    await handler({target:{closest:()=>button}});
    assert.equal(body.callbackURL,expected);
    if(expected==="/app")assert.equal(body.errorCallbackURL,"/sign-in?next=app&error=1");
    if(attrs["data-support-reference"]===reference)assert.equal(body.errorCallbackURL,ticketSignInPath(reference).replace("&reference=","&error=1&reference="));
  }
});
