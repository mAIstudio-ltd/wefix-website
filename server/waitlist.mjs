// Launch waitlist, stored in the website's own database.
// Only the email, the consent wording shown and when it was given are kept.
export const CONSENT_TEXT="I agree to be emailed about the WeFix launch and my free upscales.";
const EMAIL=/^[^\s@<>()[\],;:"\\]{1,64}@[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;

export async function migrateWaitlist(pool){
  await pool.query(`
    CREATE TABLE IF NOT EXISTS wefix_waitlist (
      email_normalized text PRIMARY KEY CHECK (char_length(email_normalized) BETWEEN 3 AND 254),
      email text NOT NULL CHECK (char_length(email) BETWEEN 3 AND 254),
      consent_text text NOT NULL,
      consented_at timestamptz NOT NULL DEFAULT now(),
      created_at timestamptz NOT NULL DEFAULT now()
    )`);
}

// Returns a trimmed email, or "" when it is not a plausible address.
export function waitlistEmail(value){
  if(typeof value!=="string")return "";
  const email=value.trim();
  return email.length<=254&&EMAIL.test(email)?email:"";
}

// A small global limiter: the app sits behind a proxy without trusting
// forwarded addresses, so per-IP limits would all share one key anyway.
export function windowLimiter(max,ms,now=()=>Date.now()){
  let start=now(),count=0;
  return ()=>{const t=now();if(t-start>=ms){start=t;count=0;}return ++count<=max;};
}

// Joining twice is not an error and reveals nothing about who is listed.
export async function joinWaitlist(pool,email){
  await pool.query(`INSERT INTO wefix_waitlist(email_normalized,email,consent_text) VALUES ($1,$2,$3)
    ON CONFLICT (email_normalized) DO UPDATE SET consent_text=EXCLUDED.consent_text,consented_at=now()`,
    [email.toLowerCase(),email,CONSENT_TEXT]);
}

export function registerWaitlist(app,{pool,origin,noStore,allow=windowLimiter(60,60000),onError=()=>{},onJoined=()=>{}}){
  app.post("/api/waitlist",async(req,res)=>{
    noStore(res);
    if(req.get("origin")!==origin)return res.sendStatus(403);
    const body=req.body||{};
    // Honeypot: pretend success so bots learn nothing.
    if(typeof body.website==="string"&&body.website!=="")return res.json({ok:true});
    const email=waitlistEmail(body.email);
    if(!email||body.consent!=="on")return res.status(400).json({ok:false});
    if(!allow())return res.status(429).json({ok:false});
    try{await joinWaitlist(pool,email);}catch{onError();return res.status(503).json({ok:false});}
    onJoined();
    res.json({ok:true});
  });
}
