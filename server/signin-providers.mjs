// Sign-in providers. Google is always on; Apple and Microsoft switch on only
// when all of their settings are present, so an environment can add them one
// at a time without a code change.
import {createPrivateKey,sign} from "node:crypto";

export const PROVIDER_ORDER=["google","apple","microsoft"];
// Where each provider's consent screen lives. The browser refuses to follow a
// sign-in URL anywhere else.
export const PROVIDER_ORIGINS={google:"https://accounts.google.com",apple:"https://appleid.apple.com",microsoft:"https://login.microsoftonline.com"};
// Personal Microsoft accounts (Outlook, Hotmail, Live). Work and school
// tenants are refused: their email claim is set by the tenant admin and is
// not proof that the person owns the mailbox.
export const MICROSOFT_CONSUMER_TENANT="9188040d-6c67-4c5b-b112-36a304b66dad";

const trimmed=(env,name)=>typeof env[name]==="string"?env[name].trim():"";
const APPLE_KEYS=["APPLE_CLIENT_ID","APPLE_TEAM_ID","APPLE_KEY_ID","APPLE_PRIVATE_KEY"];
const MICROSOFT_KEYS=["MICROSOFT_CLIENT_ID","MICROSOFT_CLIENT_SECRET"];

function group(env,keys,label){
  const present=keys.filter(k=>trimmed(env,k));
  if(present.length===0)return null;
  if(present.length!==keys.length)throw new Error(label+" sign-in is partly configured");
  return Object.fromEntries(keys.map(k=>[k,trimmed(env,k)]));
}

// APPLE_PRIVATE_KEY is the .p8 file's base64 body on one line (the deploy
// receiver accepts single-line values only). Full PEM is accepted too.
export function applePrivateKey(raw){
  const body=raw.replace(/-----(?:BEGIN|END) PRIVATE KEY-----/g,"").replace(/\s+/g,"");
  if(!/^[A-Za-z0-9+/]+={0,2}$/.test(body))throw new Error("Invalid Apple private key");
  const key=createPrivateKey({key:"-----BEGIN PRIVATE KEY-----\n"+body.match(/.{1,64}/g).join("\n")+"\n-----END PRIVATE KEY-----\n",format:"pem"});
  if(key.asymmetricKeyType!=="ec"||key.asymmetricKeyDetails?.namedCurve!=="prime256v1")throw new Error("Invalid Apple private key");
  return key;
}

const b64url=v=>Buffer.from(typeof v==="string"?v:JSON.stringify(v)).toString("base64url");
// Apple wants an ES256 JWT as the client secret, valid for at most six months.
export function appleClientSecret({teamId,keyId,clientId,key},now=Date.now()){
  const iat=Math.floor(now/1000);
  const input=b64url({alg:"ES256",kid:keyId,typ:"JWT"})+"."+b64url({iss:teamId,iat,exp:iat+60*60*24*150,aud:"https://appleid.apple.com",sub:clientId});
  return input+"."+sign("sha256",Buffer.from(input),{key,dsaEncoding:"ieee-p1363"}).toString("base64url");
}

export function signinProviders(env=process.env,now=()=>Date.now()){
  const providers={google:{
    clientId:trimmed(env,"GOOGLE_CLIENT_ID"),
    clientSecret:trimmed(env,"GOOGLE_CLIENT_SECRET"),
    prompt:"select_account",
    disableIdTokenSignIn:true,
  }};
  const apple=group(env,APPLE_KEYS,"Apple");
  if(apple){
    if(!/^[A-Za-z0-9][A-Za-z0-9.-]{2,154}$/.test(apple.APPLE_CLIENT_ID))throw new Error("Invalid Apple Services ID");
    if(!/^[A-Z0-9]{10}$/.test(apple.APPLE_TEAM_ID)||!/^[A-Z0-9]{10}$/.test(apple.APPLE_KEY_ID))throw new Error("Invalid Apple team or key ID");
    const signer={teamId:apple.APPLE_TEAM_ID,keyId:apple.APPLE_KEY_ID,clientId:apple.APPLE_CLIENT_ID,key:applePrivateKey(apple.APPLE_PRIVATE_KEY)};
    // Re-sign daily so a long-running container never presents an expired secret.
    let cached="",signedAt=0;
    providers.apple={
      clientId:apple.APPLE_CLIENT_ID,
      get clientSecret(){
        const t=now();
        if(!cached||t-signedAt>24*60*60*1000){cached=appleClientSecret(signer,t);signedAt=t;}
        return cached;
      },
      disableIdTokenSignIn:true,
      // Apple only puts verified addresses (or its relay addresses) in the token.
      mapProfileToUser:profile=>({emailVerified:profile.email_verified===true||profile.email_verified==="true"}),
    };
  }
  const microsoft=group(env,MICROSOFT_KEYS,"Microsoft");
  if(microsoft){
    if(!/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(microsoft.MICROSOFT_CLIENT_ID))throw new Error("Invalid Microsoft client ID");
    providers.microsoft={
      clientId:microsoft.MICROSOFT_CLIENT_ID,
      clientSecret:microsoft.MICROSOFT_CLIENT_SECRET,
      tenantId:"consumers",
      prompt:"select_account",
      disableProfilePhoto:true,
      disableIdTokenSignIn:true,
      // A personal Microsoft account's sign-in address is verified when the
      // account is created. Anything else is treated as unverified.
      mapProfileToUser:profile=>({emailVerified:profile.tid===MICROSOFT_CONSUMER_TENANT&&typeof profile.email==="string"&&profile.email.includes("@")}),
    };
  }
  return {providers,enabled:PROVIDER_ORDER.filter(p=>providers[p])};
}
