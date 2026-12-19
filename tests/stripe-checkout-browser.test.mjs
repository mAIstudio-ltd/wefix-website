import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {verifiedTotal,initialise,confirmPayment,appearance,STRIPE_JS_URL} from "../js/stripe-checkout.js";
const quote={amount:500,currency:"eur",credits:100,publishableKey:"pk_test_example",sessionId:"cs_test_example",clientSecret:"cs_test_example_secret_example"};
const session={currency:"EUR",total:{total:{amount:"€5.00",minorUnitsAmount:500}}};
test("read provider total and reject amount or currency mismatch",()=>{
  assert.equal(verifiedTotal({getSession:()=>session},quote),"€5.00");
  for(const q of [{...quote,amount:501},{...quote,currency:"usd"}])assert.throws(()=>verifiedTotal({getSession:()=>session},q));
  assert.throws(()=>verifiedTotal({getSession:()=>({})},quote));
});
test("initialise named Checkout SDK with wallet policy and confirm without identity overrides",async()=>{
  let options,fields,confirmed;
  const actions={getSession:()=>session,confirm:async o=>{confirmed=o;return {type:"success"};}};
  const factory=k=>{assert.equal(k,quote.publishableKey);return {initCheckoutElementsSdk:o=>{options=o;return {loadActions:async()=>({type:"success",actions}),createPaymentElement:o=>{fields=o;return {};}};}};};
  const style=appearance(()=>"#123456");
  assert.equal((await initialise(factory,quote,style)).total,"€5.00");
  assert.deepEqual(options,{clientSecret:quote.clientSecret,elementsOptions:{appearance:style}});
  assert.deepEqual(fields.wallets,{applePay:"auto",googlePay:"auto",link:"auto"});
  await confirmPayment(actions,quote);
  assert.deepEqual(confirmed,{redirect:"if_required"});
  await assert.rejects(confirmPayment(actions,{...quote,amount:1}));
  await assert.rejects(initialise(factory,{...quote,publishableKey:"pk_live_example"},style));
  const encoded={...quote,clientSecret:quote.sessionId+"_secret_fixture%3D"};
  await initialise(factory,encoded,style);
  assert.equal(options.clientSecret,encoded.clientSecret);
  for(const clientSecret of ["cs_test_other_secret_fixture","cs_test_example_secret_","cs_test_example_secret_fixture\n","cs_test_example_secret_"+"a".repeat(2048)])
    await assert.rejects(initialise(factory,{...quote,clientSecret},style));
});
test("checkout routes are mounted and browser SDK matches server release",()=>{
  const read=p=>readFileSync(new URL("../"+p,import.meta.url),"utf8");
  assert.match(read("server/index.mjs"),/registerBillingPreview\(app,/);
  assert.ok(read("server/stripe.mjs").includes(STRIPE_JS_URL));
  assert.match(read("js/billing.js"),/confirmPayment\(actions,quote\)/);
  assert.match(read("js/billing.js"),/api\("return"/);
});
