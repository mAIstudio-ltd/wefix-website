// No customer identifiers, raw provider errors, amounts or payment IDs in metrics.
const states=["pending","paid","fulfilled","review","expired"];
const operations=["checkout","webhook","reconciliation","fulfilment","receipt","risk_reconciliation","webhook_processing"];
const outcomes=["success","error","retry","review","ignored"];
export class BillingMetrics {
  constructor(){this.workerStart=0;this.workerLast=0;this.workerHealthy=0;this.counts=new Map(operations.flatMap(o=>outcomes.map(v=>[o+":"+v,0])));}
  workerStarted(){this.workerStart=Date.now()/1000;this.workerLast=0;this.workerHealthy=0;}
  workerStopped(){this.workerStart=0;this.workerLast=0;this.workerHealthy=0;}
  workerCycle(healthy){this.workerLast=Date.now()/1000;this.workerHealthy=healthy?1:0;}
  workerExposition(mode){
    if(!["test","live"].includes(mode))throw Error("Invalid billing mode");
    const label=`{payment_mode="${mode}"}`;
    return [["started_timestamp_seconds",this.workerStart],["last_cycle_timestamp_seconds",this.workerLast],["cycle_healthy",this.workerHealthy]].map(([name,value])=>`# TYPE wefix_billing_worker_${name} gauge\nwefix_billing_worker_${name}${label} ${value}\n`).join("");
  }
  observe(operation,outcome){
    const key=operation+":"+outcome;
    if(this.counts.has(key))this.counts.set(key,this.counts.get(key)+1);
  }
  exposition(mode){
    if(!["test","live"].includes(mode))throw Error("Invalid billing mode");
    return ["# TYPE wefix_billing_operations_total counter",...Array.from(this.counts,([key,count])=>{
      const [operation,outcome]=key.split(":");
      return 'wefix_billing_operations_total{operation="'+operation+'",outcome="'+outcome+'",payment_mode="'+mode+'"} '+count;
    })].join("\n")+"\n";
  }
}
export async function billingSnapshot(pool,config){
  // Scope mandatory. Never count unrelated accounts or mix test/live records.
  if(!["test","live"].includes(config?.mode)||!/^acct_[A-Za-z0-9]+$/.test(config.account||""))throw Error("Invalid billing metrics scope");
  const rows=(await pool.query(`
    SELECT state,count(*)::float8 AS count,
      greatest(0,coalesce(max(extract(epoch FROM now()-CASE WHEN state='paid' THEN coalesce(paid_verified_at,created_at) ELSE updated_at END)),0))::float8 AS oldest_seconds,
      (count(*) FILTER (WHERE state='fulfilled' AND payment_intent IS NOT NULL
        AND coalesce(risk_checked_at,updated_at)+interval '1 day'<=now()))::float8 AS risk_due,
      greatest(0,coalesce(max(extract(epoch FROM now()-(coalesce(risk_checked_at,updated_at)+interval '1 day')))
        FILTER (WHERE state='fulfilled' AND payment_intent IS NOT NULL),0))::float8 AS risk_overdue_seconds
    FROM wefix_purchases WHERE stripe_account=$1 AND stripe_mode=$2 GROUP BY state
    UNION ALL
    SELECT 'webhook',count(*)::float8,
      greatest(0,coalesce(max(extract(epoch FROM now()-received_at)),0))::float8,
      0::float8,0::float8
    FROM wefix_stripe_events WHERE stripe_account=$1 AND stripe_mode=$2 AND processed_at IS NULL
  `,[config.account,config.mode])).rows;
  const out=["# TYPE wefix_billing_purchases gauge","# TYPE wefix_billing_oldest_state_seconds gauge"];
  for(const state of states){
    const r=rows.find(x=>x.state===state);
    const count=r?.count??0,age=r?.oldest_seconds??0;
    if(!Number.isFinite(count)||count<0||!Number.isFinite(age)||age<0)throw Error("Invalid billing metrics snapshot");
    out.push('wefix_billing_purchases{state="'+state+'",payment_mode="'+config.mode+'"} '+count);
    out.push('wefix_billing_oldest_state_seconds{state="'+state+'",payment_mode="'+config.mode+'"} '+age);
  }
  const fulfilled=rows.find(x=>x.state==="fulfilled");
  for(const [name,value] of [["risk_due",fulfilled?.risk_due??0],["risk_overdue_seconds",fulfilled?.risk_overdue_seconds??0]]){
    if(!Number.isFinite(value)||value<0)throw Error("Invalid risk snapshot");
    out.push('# TYPE wefix_billing_'+name+' gauge','wefix_billing_'+name+'{payment_mode="'+config.mode+'"} '+value);
  }
  // Sales by package for Grafana: counts and totals in the smallest currency
  // unit (cents). Only configured packages and currencies become labels.
  const packages=new Set((config.packages||[]).map(p=>p.id).filter(id=>/^[a-z][a-z0-9_-]{0,39}$/.test(id)));
  const sales=packages.size?(await pool.query(`
    SELECT package_id,currency,count(*)::float8 AS count,coalesce(sum(amount),0)::float8 AS amount
    FROM wefix_purchases WHERE stripe_account=$1 AND stripe_mode=$2 AND state='fulfilled' GROUP BY package_id,currency
  `,[config.account,config.mode])).rows:[];
  out.push("# TYPE wefix_billing_fulfilled_purchases gauge","# TYPE wefix_billing_fulfilled_amount_minor gauge");
  for(const r of sales){
    if(!packages.has(r.package_id)||!/^[a-z]{3}$/.test(r.currency)||!Number.isFinite(r.count)||r.count<0||!Number.isFinite(r.amount)||r.amount<0)continue;
    const labels='{package="'+r.package_id+'",currency="'+r.currency+'",payment_mode="'+config.mode+'"}';
    out.push("wefix_billing_fulfilled_purchases"+labels+" "+r.count,"wefix_billing_fulfilled_amount_minor"+labels+" "+r.amount);
  }
  const events=rows.find(x=>x.state==="webhook");
  for(const [name,value] of [["webhook_pending",events?.count??0],["webhook_oldest_pending_seconds",events?.oldest_seconds??0]]){
    if(!Number.isFinite(value)||value<0)throw Error("Invalid webhook snapshot");
    out.push('# TYPE wefix_billing_'+name+' gauge','wefix_billing_'+name+'{payment_mode="'+config.mode+'"} '+value);
  }
  return out.join("\n")+"\n";
}
// Only called by an admitted billing runtime from its authenticated scrape
// handler. Snapshot failure must not masquerade as an empty payment queue.
export async function billingExposition(pool,config,metrics){
  const counters=metrics.exposition(config.mode)+metrics.workerExposition(config.mode);
  const health='wefix_billing_snapshot_up{payment_mode="'+config.mode+'"} ';
  try{return counters+await billingSnapshot(pool,config)+health+"1\n";}
  catch{return counters+health+"0\n";}
}
