import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {BillingMetrics,billingSnapshot,billingExposition} from "../server/billing-metrics.mjs";
import {Telemetry} from "../server/telemetry.mjs";
const config={mode:"test",account:"acct_example"};
test("billing metrics use only fixed labels and omit unknown input",()=>{
  const metrics=new BillingMetrics();
  metrics.observe("fulfilment","retry");metrics.observe("customer@example.invalid","error");
  assert.match(metrics.exposition("test"),/operation="fulfilment",outcome="retry",payment_mode="test"} 1/);
  assert.doesNotMatch(metrics.exposition("test"),/customer@example/);
  assert.equal(metrics.exposition("test").split("\n").filter(x=>x.startsWith("wefix_")).length,35);
});
test("snapshot is scoped and failure never reports empty queues",async()=>{
  const pool={query:async(sql,args)=>{assert.deepEqual(args,["acct_example","test"]);return {rows:[{state:"paid",count:2,oldest_seconds:301},{state:"fulfilled",count:5,oldest_seconds:86401,risk_due:1,risk_overdue_seconds:7200},{state:"webhook",count:2,oldest_seconds:451}]};}};
  const out=await billingSnapshot(pool,config);
  assert.match(out,/wefix_billing_purchases{state="paid",payment_mode="test"} 2/);
  assert.match(out,/wefix_billing_oldest_state_seconds{state="paid",payment_mode="test"} 301/);
  assert.match(out,/wefix_billing_purchases{state="review",payment_mode="test"} 0/);
  assert.match(out,/wefix_billing_risk_due\{payment_mode="test"\} 1/);
  assert.match(out,/wefix_billing_risk_overdue_seconds\{payment_mode="test"\} 7200/);
  assert.match(out,/wefix_billing_webhook_pending\{payment_mode="test"\} 2/);
  assert.match(out,/wefix_billing_webhook_oldest_pending_seconds\{payment_mode="test"\} 451/);
  await assert.rejects(billingSnapshot(pool,{...config,mode:"invalid"}));
  const failed=await billingExposition({query:async()=>{throw Error("database");}},config,new BillingMetrics());
  assert.match(failed,/wefix_billing_snapshot_up\{payment_mode="test"\} 0/);
  assert.doesNotMatch(failed,/wefix_billing_purchases{/);
});
test("collector admits all existing and billing metric samples within bounded limit",async()=>{
  const alloy=readFileSync(new URL("../deploy/observability/config.alloy",import.meta.url),"utf8");
  const rule=alloy.match(/regex = "([^"]+)"\s+action = "keep"/)[1];
  const matcher=new RegExp("^(?:"+rule+")$");
  const out=new Telemetry().exposition()+await billingExposition({query:async()=>({rows:[]})},config,new BillingMetrics());
  const samples=out.split("\n").filter(x=>x&&!x.startsWith("#"));
  for(const sample of samples){
    const [,name,labels=""]=sample.match(/^([a-z_]+)(?:{([^}]+)})? /);
    const values=Object.fromEntries(Array.from(labels.matchAll(/([a-z_]+)="([^"]*)"/g),m=>[m[1],m[2]]));
    const key=[name,...["route_group","status_class","le","operation","outcome","state","payment_mode"].map(k=>values[k]||"")].join(";");
    assert.ok(matcher.test(key),key);
  }
  assert.ok(samples.length<Number(alloy.match(/sample_limit = (\d+)/)[1]));
});

test("worker health distinguishes startup, completed failure and successful cycle",()=>{
  const metrics=new BillingMetrics();
  assert.match(metrics.workerExposition("test"),/last_cycle_timestamp_seconds\{payment_mode="test"\} 0/);
  metrics.workerStarted();
  assert.ok(metrics.workerStart>0);
  assert.equal(metrics.workerLast,0);
  metrics.workerCycle(false);
  assert.ok(metrics.workerLast>=metrics.workerStart);
  assert.equal(metrics.workerHealthy,0);
  metrics.workerCycle(true);
  assert.match(metrics.workerExposition("live"),/cycle_healthy\{payment_mode="live"\} 1/);
  assert.throws(()=>metrics.workerExposition("arbitrary"));
  metrics.workerStopped();
  assert.equal(metrics.workerStart,0);
  assert.equal(metrics.workerLast,0);
});
test("sales by package report only configured packages and currencies, in cents",async()=>{
  const scoped={...config,packages:[{id:"small"},{id:"large"}]};
  const pool={query:async sql=>({rows:sql.includes("package_id")?[{package_id:"small",currency:"eur",count:3,amount:1497},{package_id:"secret-test",currency:"eur",count:1,amount:1},{package_id:"large",currency:"EUR<x>",count:1,amount:1}]:[]})};
  const out=await billingSnapshot(pool,scoped);
  assert.match(out,/wefix_billing_fulfilled_purchases\{package="small",currency="eur",payment_mode="test"\} 3/);
  assert.match(out,/wefix_billing_fulfilled_amount_minor\{package="small",currency="eur",payment_mode="test"\} 1497/);
  assert(!out.includes("secret-test")&&!out.includes("<x>"));
});
