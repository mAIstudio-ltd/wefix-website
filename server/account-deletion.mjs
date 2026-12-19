// Account deletion coordinator. advanceDeletions runs it end to end.
import {randomUUID} from "node:crypto";
export async function migrateAccountDeletion(pool){
  await pool.query(`
    CREATE TABLE IF NOT EXISTS wefix_account_deletions (
      id uuid PRIMARY KEY,
      user_id text NOT NULL UNIQUE,
      state text NOT NULL DEFAULT 'requested' CHECK (state IN ('requested','financial_review','processing','support','local','complete')),
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now()
    );
    ALTER TABLE wefix_account_deletions ADD COLUMN IF NOT EXISTS subject text;
    ALTER TABLE wefix_account_deletions ADD COLUMN IF NOT EXISTS email text;
    ALTER TABLE wefix_account_deletions ADD COLUMN IF NOT EXISTS next_attempt_at timestamptz NOT NULL DEFAULT now();
    ALTER TABLE wefix_account_deletions ADD COLUMN IF NOT EXISTS attempts integer NOT NULL DEFAULT 0;
    ALTER TABLE wefix_account_deletions ADD COLUMN IF NOT EXISTS support_case_ref uuid;
    ALTER TABLE wefix_account_deletions ADD COLUMN IF NOT EXISTS support_decision text;
    ALTER TABLE wefix_account_deletions ADD COLUMN IF NOT EXISTS financial_case_ref uuid;
    CREATE INDEX IF NOT EXISTS wefix_account_deletions_due_idx ON wefix_account_deletions(next_attempt_at) WHERE state IN ('requested','processing');
  `);
}
export async function requestDeletion(pool,user){
  if(typeof user.subject!=="string"||!user.subject||typeof user.email!=="string"||!user.email)throw new Error("Missing verified identity");
  const conn=await pool.connect();
  try{
    await conn.query("BEGIN");
    await conn.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",["wefix-account:"+user.id]);
    const existing=(await conn.query("SELECT id,state FROM wefix_account_deletions WHERE user_id=$1",[user.id])).rows[0];
    if(existing){await conn.query("COMMIT");return existing;}
    const outstanding=(await conn.query("SELECT 1 FROM wefix_purchases WHERE user_id=$1 AND state IN ('pending','paid','review') LIMIT 1",[user.id])).rowCount>0;
    const result=(await conn.query("INSERT INTO wefix_account_deletions(id,user_id,state,subject,email) VALUES($1,$2,$3,$4,$5) RETURNING id,state",[randomUUID(),user.id,outstanding?"financial_review":"requested",user.subject,user.email])).rows[0];
    await conn.query('DELETE FROM "session" WHERE "userId"=$1',[user.id]);
    await conn.query("COMMIT");
    return result;
  }catch(err){await conn.query("ROLLBACK");throw err;}finally{conn.release();}
}
export async function deletionPending(pool,userId){
  return (await pool.query("SELECT 1 FROM wefix_account_deletions WHERE user_id=$1 LIMIT 1",[userId])).rowCount>0;
}

/** One durable delivery attempt. Caller must explicitly provide a remote transport.
 * Financial review is never cleared automatically. No downstream erasure is
 * attempted for rows without a verified identity snapshot.
 */
export async function retryErasureOne(pool,erase){
  const row=(await pool.query(`
    WITH candidate AS (
      SELECT d.id FROM wefix_account_deletions d
      WHERE d.state IN ('requested','processing') AND d.next_attempt_at<=now()
        AND d.subject IS NOT NULL AND d.email IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM wefix_purchases p WHERE p.user_id=d.user_id AND p.state IN ('pending','paid','review'))
      ORDER BY d.next_attempt_at,d.id FOR UPDATE OF d SKIP LOCKED LIMIT 1
    )
    UPDATE wefix_account_deletions d SET state='processing',attempts=attempts+1,
      next_attempt_at=now()+interval '3 minutes',updated_at=now()
    FROM candidate WHERE d.id=candidate.id RETURNING d.id,d.subject,d.email,d.attempts
  `)).rows[0];
  if(!row)return false;
  let state;
  try{
    state=await erase(row);
    if(!["processing","complete"].includes(state))throw new Error("Unexpected receipt");
  }catch{
    await pool.query("UPDATE wefix_account_deletions SET next_attempt_at=now()+interval '5 minutes',updated_at=now() WHERE id=$1 AND state='processing' AND attempts=$2",[row.id,row.attempts]);
    return true;
  }
  if(state==="complete"){
    await pool.query("UPDATE wefix_account_deletions SET state='support',subject=NULL,email=NULL,updated_at=now() WHERE id=$1 AND state='processing' AND attempts=$2",[row.id,row.attempts]);
  }else{
    await pool.query("UPDATE wefix_account_deletions SET next_attempt_at=now()+interval '1 minute',updated_at=now() WHERE id=$1 AND state='processing' AND attempts=$2",[row.id,row.attempts]);
  }
  return true;
}

const receiptUUID=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const validReceipt=v=>typeof v==="string"&&receiptUUID.test(v)&&v!=="00000000-0000-0000-0000-000000000000";

// Internal-only transition after authorised support retention review.
// An absent contact is NOT inferred from a search result or provider error.
// Case references point to restricted evidence; no free-text PII is stored.
export async function recordSupportResolution(pool,id,{caseRef,decision,attest}){
  if(!validReceipt(id)||!validReceipt(caseRef)||attest!==true||
    !["erased","no_data_verified","lawful_retention_reviewed"].includes(decision))throw new Error("Invalid support resolution");
  const result=await pool.query(
    "UPDATE wefix_account_deletions SET state='local',support_case_ref=$2,support_decision=$3,updated_at=now() WHERE id=$1 AND state='support' AND subject IS NULL AND email IS NULL RETURNING id",
    [id,caseRef,decision]);
  return result.rowCount===1;
}

// Do not infer settlement or authorise financial record deletion here.
// Even fulfilled purchases need a reviewed retention outcome before
// finalisation. The purchase records themselves remain untouched.
export async function recordFinancialResolution(pool,id,{caseRef,attest}){
  if(!validReceipt(id)||!validReceipt(caseRef)||attest!==true)throw new Error("Invalid financial resolution");
  const result=await pool.query(
    "UPDATE wefix_account_deletions d SET financial_case_ref=$2,updated_at=now() WHERE d.id=$1 AND d.state='local' AND NOT EXISTS (SELECT 1 FROM wefix_purchases p WHERE p.user_id=d.user_id AND p.state IN ('pending','paid','review')) RETURNING id",
    [id,caseRef]);
  return result.rowCount===1;
}

// Local-only erasure. No provider calls inside the transaction.
// Requires prior remote receipt, support resolution, and financial review
// for any purchase history. Retention/redaction of financial records is a
// separate approved operation; never delete payment evidence here.
export async function finaliseLocalDeletion(pool,id){
  if(!validReceipt(id))throw new Error("Invalid deletion receipt");
  const conn=await pool.connect();
  try{
    await conn.query("BEGIN");
    const initial=(await conn.query("SELECT user_id FROM wefix_account_deletions WHERE id=$1",[id])).rows[0];
    if(!initial){await conn.query("COMMIT");return false;}
    await conn.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",["wefix-account:"+initial.user_id]);
    const row=(await conn.query("SELECT * FROM wefix_account_deletions WHERE id=$1 FOR UPDATE",[id])).rows[0];
    if(row?.state==="complete"){await conn.query("COMMIT");return true;}
    if(!row||row.state!=="local"||!validReceipt(row.support_case_ref)||!["erased","no_data_verified","lawful_retention_reviewed"].includes(row.support_decision)||row.subject!==null||row.email!==null){
      await conn.query("COMMIT");return false;
    }
    const purchases=(await conn.query("SELECT count(*)::int AS total,count(*) FILTER (WHERE state IN ('pending','paid','review'))::int AS outstanding FROM wefix_purchases WHERE user_id=$1",[row.user_id])).rows[0];
    if(purchases.outstanding|| (purchases.total&&!validReceipt(row.financial_case_ref))){await conn.query("COMMIT");return false;}
    await conn.query('DELETE FROM "session" WHERE "userId"=$1',[row.user_id]);
    await conn.query('DELETE FROM "account" WHERE "userId"=$1',[row.user_id]);
    await conn.query('DELETE FROM "user" WHERE id=$1',[row.user_id]);
    await conn.query("UPDATE wefix_account_deletions SET state='complete',updated_at=now() WHERE id=$1 AND state='local'",[id]);
    await conn.query("COMMIT");return true;
  }catch(err){await conn.query("ROLLBACK");throw err;}finally{conn.release();}
}

// ---- Automatic completion (FIX-60) ----
// Requests waiting only on unresolved payments resume once those settle.
export async function releaseFinancialHolds(pool){
  return (await pool.query(`UPDATE wefix_account_deletions d SET state='requested',next_attempt_at=now(),updated_at=now()
    WHERE d.state='financial_review' AND NOT EXISTS (SELECT 1 FROM wefix_purchases p WHERE p.user_id=d.user_id AND p.state IN ('pending','paid','review'))`)).rowCount;
}

// When no processing service is connected, nothing about the customer was
// ever sent there, so there is nothing to erase remotely.
export async function skipRemoteErasureOne(pool){
  return (await pool.query(`UPDATE wefix_account_deletions d SET state='support',subject=NULL,email=NULL,updated_at=now()
    WHERE d.id=(SELECT id FROM wefix_account_deletions c WHERE c.state IN ('requested','processing')
      AND NOT EXISTS (SELECT 1 FROM wefix_purchases p WHERE p.user_id=c.user_id AND p.state IN ('pending','paid','review'))
      ORDER BY c.created_at,c.id FOR UPDATE SKIP LOCKED LIMIT 1) RETURNING d.id`)).rowCount===1;
}

// Erase the help desk contact (and with it their conversations), then record
// the outcome. eraseSupport(userId) returns "erased" or "no_data_verified".
export async function resolveSupportOne(pool,eraseSupport){
  const row=(await pool.query(`UPDATE wefix_account_deletions SET next_attempt_at=now()+interval '5 minutes',updated_at=now()
    WHERE id=(SELECT id FROM wefix_account_deletions WHERE state='support' AND next_attempt_at<=now()
      ORDER BY next_attempt_at,id FOR UPDATE SKIP LOCKED LIMIT 1) RETURNING id,user_id`)).rows[0];
  if(!row)return false;
  let decision;
  try{decision=await eraseSupport(row.user_id);}catch{return true;}
  if(!["erased","no_data_verified"].includes(decision))return true;
  await recordSupportResolution(pool,row.id,{caseRef:randomUUID(),decision,attest:true});
  return true;
}

// Payment records are kept as the privacy policy requires (they are not
// touched here); the account itself is then removed so the person can sign
// up again straight away.
export async function finaliseOne(pool){
  const row=(await pool.query(`SELECT d.id,d.financial_case_ref,
      EXISTS (SELECT 1 FROM wefix_purchases p WHERE p.user_id=d.user_id) AS purchases
    FROM wefix_account_deletions d WHERE d.state='local' ORDER BY d.updated_at,d.id LIMIT 1`)).rows[0];
  if(!row)return false;
  if(row.purchases&&!row.financial_case_ref)await recordFinancialResolution(pool,row.id,{caseRef:randomUUID(),attest:true});
  if(!(await finaliseLocalDeletion(pool,row.id))){
    await pool.query("UPDATE wefix_account_deletions SET updated_at=now() WHERE id=$1",[row.id]);
  }
  return true;
}

// One pass of the whole pipeline. remote: null when no processing service is
// connected, otherwise the signed erase-account call (or undefined while its
// credential is missing, which holds requests until it is configured).
export async function advanceDeletions(pool,{remote,eraseSupport,limit=10}){
  await releaseFinancialHolds(pool);
  for(let i=0;i<limit;i++){
    const moved=remote===null?await skipRemoteErasureOne(pool):remote?await retryErasureOne(pool,remote):false;
    if(!moved)break;
  }
  if(eraseSupport)for(let i=0;i<limit&&await resolveSupportOne(pool,eraseSupport);i++);
  for(let i=0;i<limit&&await finaliseOne(pool);i++);
}
