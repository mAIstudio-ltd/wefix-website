import { betterAuth } from "better-auth";
import { fromNodeHeaders } from "better-auth/node";
import pg from "pg";
import { randomUUID,randomBytes } from "node:crypto";
import {deletionPending} from "./account-deletion.mjs";
import {magicLink} from "better-auth/plugins";
import {engineConfigured} from "./engine.mjs";
import {transactionalEmailAvailable,sendSigninLink,sendWelcome} from "./transactional-email.mjs";
import {currentLocale} from "./i18n.mjs";
import { origin, required, isProduction, validateEnvironment } from "./config.mjs";
import {signinProviders} from "./signin-providers.mjs";
validateEnvironment();
const signin=signinProviders();
// Providers shown on the sign-in page, in display order.
export const enabledProviders=signin.enabled;
export const pool = new pg.Pool({connectionString: required("DATABASE_URL"), max: 10,connectionTimeoutMillis:3000,statement_timeout:5000,query_timeout:6000});
export const nativeEmailEnabled=transactionalEmailAvailable()&&engineConfigured();
export const auth = betterAuth({
  plugins:nativeEmailEnabled?[magicLink({expiresIn:900,storeToken:"hashed",generateToken:()=>randomBytes(32).toString("base64url"),sendMagicLink:async({email,token})=>{await sendSigninLink(email,token,currentLocale());}})]:[],
  // Welcome email for every new account, in the language of the request
  // that created it. It never blocks or fails sign-up.
  databaseHooks: {user: {create: {after: async user=>{if(transactionalEmailAvailable()&&user?.email)void sendWelcome(user.email,currentLocale());}}}},
  appName: "WeFix",
  baseURL: origin,
  basePath: "/api/auth",
  trustedOrigins: [origin],
  secret: required("BETTER_AUTH_SECRET"),
  database: pool,
  emailAndPassword: {enabled: false},
  socialProviders: signin.providers,
  // One WeFix account per email. A new provider joins an existing account
  // only when both that provider and the account have verified the same
  // address; otherwise sign-in is refused with "account_not_linked". No
  // provider is trusted without verification, and different emails never link.
  account: {encryptOAuthTokens: true, accountLinking: {enabled: true, trustedProviders: [], allowDifferentEmails: false,
    requireLocalEmailVerified: true, updateUserInfoOnLink: false}},
  session: {expiresIn: 60*60*24*7, updateAge: 60*60*24, cookieCache: {enabled: false}},
  rateLimit: {enabled: true, storage: "database", window: 60, max: 60,
    customRules: {"/sign-in/social": {window:60,max:10}}},
  advanced: {cookiePrefix: "wefix", useSecureCookies: isProduction,
    defaultCookieAttributes: {httpOnly: true, secure: isProduction, sameSite: "lax", path: "/"},
    database: {generateId: () => randomUUID()}},
  telemetry: {enabled: false},
  logger: {disabled: true},
  onAPIError: {errorURL: "/sign-in?next=tickets&error=1"},
});
export async function identity(req) {
  const session = await auth.api.getSession({headers: fromNodeHeaders(req.headers), query: {disableCookieCache:true}});
  const user = session?.user;
  if (!user || user.emailVerified !== true || !user.id || !user.email) return null;
  if(await deletionPending(pool,user.id))return null;
  // Never accept provider identity or account ID from the browser.
  const subject=await identitySubject(pool,user.id);
  if(typeof subject!=="string"||(!/^[A-Za-z0-9_-]{1,255}$/.test(subject)&&!/^email:[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(subject)))return null;
  return {id:user.id,email:user.email,name:user.name||"WeFix customer",subject,sessionId:session.session.id};
}

// The identity sent to the processing service must never change for a person,
// even after they add another sign-in method. It is fixed the first time the
// account is seen: the Google account ID for accounts that started with Google
// (unchanged from before other providers existed), otherwise "email:" plus the
// website account ID, which the service treats as a verified WeFix mailbox.
export async function migrateIdentitySubjects(db){
  await db.query(`CREATE TABLE IF NOT EXISTS wefix_identity_subjects (
    user_id text PRIMARY KEY REFERENCES "user"(id) ON DELETE CASCADE,
    subject text NOT NULL UNIQUE,
    created_at timestamptz NOT NULL DEFAULT now())`);
}
const uuid=/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
export async function identitySubject(db,userId){
  const fixed=(await db.query("SELECT subject FROM wefix_identity_subjects WHERE user_id=$1",[userId])).rows[0];
  if(fixed)return fixed.subject;
  const accounts=(await db.query('SELECT "providerId","accountId" FROM "account" WHERE "userId"=$1 ORDER BY "createdAt","id"',[userId])).rows;
  const first=accounts[0];
  let subject;
  if(accounts.filter(a=>a.providerId==="google").length>1)return null;
  if(first?.providerId==="google")subject=first.accountId;
  else if(uuid.test(userId))subject="email:"+userId;
  else return null;
  await db.query("INSERT INTO wefix_identity_subjects(user_id,subject) VALUES($1,$2) ON CONFLICT DO NOTHING",[userId,subject]);
  return (await db.query("SELECT subject FROM wefix_identity_subjects WHERE user_id=$1",[userId])).rows[0]?.subject??null;
}
