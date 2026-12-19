// Website languages. Each language has one file in locales/<code>.json with
// the same keys as locales/en.json. English is the source language and the
// fallback for any key a translation does not have yet.
//
// URLs: English pages keep their unprefixed paths; every other language is
// served under /<code>/ (for example /es/help). The middleware strips the
// prefix before routing, so routes are written once, and remembers the
// language for the request so templates can call t() without threading it.
//
// To add a language: add locales/<code>.json and its code to LOCALES.
import {AsyncLocalStorage} from "node:async_hooks";
import {readFileSync} from "node:fs";
import {ORIGIN,origin} from "./config.mjs";

export const DEFAULT_LOCALE="en";
export const LOCALES=["en","es"];

const dictionaries=Object.fromEntries(LOCALES.map(code=>[code,JSON.parse(readFileSync(new URL("../locales/"+code+".json",import.meta.url),"utf8"))]));
export const dictionary=code=>dictionaries[code];
export const isLocale=code=>LOCALES.includes(code);

const lookup=(dict,key)=>key.split(".").reduce((node,part)=>node&&typeof node==="object"&&Object.hasOwn(node,part)?node[part]:undefined,dict);
const fill=(text,vars)=>vars?text.replace(/\{(\w+)\}/g,(match,name)=>Object.hasOwn(vars,name)?String(vars[name]):match):text;

// Missing keys fall back to English, then to the key itself so a gap is visible.
export function translate(locale,key,vars){
  let text=lookup(dictionaries[locale],key);
  if(typeof text!=="string")text=lookup(dictionaries[DEFAULT_LOCALE],key);
  return typeof text==="string"?fill(text,vars):key;
}

const context=new AsyncLocalStorage();
export const currentLocale=()=>context.getStore()?.locale||DEFAULT_LOCALE;
export const t=(key,vars)=>translate(currentLocale(),key,vars);
export const withLocale=(locale,fn)=>context.run({locale},fn);

// Paths that have a page in every language. Other paths (legal pages, APIs,
// assets) exist once and are linked without a language prefix.
const LOCALIZED=/^\/(?:$|[?#]|(?:help|app|sign-in)(?:[/?#]|$)|(?:billing|account)\/)/;
export const isLocalizedPath=pathname=>LOCALIZED.test(pathname);

// Pages whose content is translated. Only these get hreflang alternates and
// their own canonical URL in each language; the rest canonicalise to English.
const TRANSLATED=new Set(["/"]);
export const isTranslatedPath=pathname=>TRANSLATED.has(pathname);
export const translatedPaths=()=>[...TRANSLATED];

export function splitLocale(pathname){
  const match=/^\/([a-z]{2})(\/.*)?$/.exec(pathname);
  if(match&&match[1]!==DEFAULT_LOCALE&&isLocale(match[1]))return {locale:match[1],path:match[2]||"/",bare:!match[2]};
  return {locale:DEFAULT_LOCALE,path:pathname,bare:false};
}
// Language of a request whose path has no language prefix, such as an API
// call or form POST: the path prefix, then the page's language sent by our
// scripts (X-WeFix-Locale header) or forms (locale field), then the referring
// page (rarely sent, as pages use no-referrer), then the browser's languages.
export function requestLocale(req){
  const fromPath=req.res?.locals?.locale;
  if(fromPath&&fromPath!==DEFAULT_LOCALE)return fromPath;
  for(const sent of [req.get("x-wefix-locale"),req.body?.locale])if(typeof sent==="string"&&isLocale(sent))return sent;
  try{
    const from=new URL(req.get("referer")||"");
    if(from.origin===origin){const {locale}=splitLocale(from.pathname);if(locale!==DEFAULT_LOCALE)return locale;}
  }catch{}
  for(const part of String(req.get("accept-language")||"").split(",")){
    const code=part.trim().split(";")[0].slice(0,2).toLowerCase();
    if(isLocale(code))return code;
  }
  return DEFAULT_LOCALE;
}
export function localizedPath(locale,pathname){
  if(locale===DEFAULT_LOCALE||!pathname.startsWith("/")||pathname.startsWith("//")||!isLocalizedPath(pathname))return pathname;
  return "/"+locale+pathname;
}

const esc=v=>String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));

// Language switcher. Two languages get a single link to the other one; more
// languages get a menu that works without JavaScript.
export function languageSwitcher(locale,pathname,placement="header"){
  const others=LOCALES.filter(code=>code!==locale);
  const link=(code,cls)=>{
    const name=translate(code,"locale.name");
    return '<a class="'+cls+'" href="'+esc(localizedPath(code,pathname))+'" hreflang="'+code+'" lang="'+code+'" data-lang-switch'+
      (code===locale?' aria-current="true"':' title="'+esc(translate(locale,"language.switchTo",{language:name}))+'"')+'>'+
      (placement==="header"?'<span aria-hidden="true">'+code.toUpperCase()+'</span><span class="visually-hidden">'+esc(name)+'</span>':esc(name))+'</a>';
  };
  if(others.length===1)return '<span class="lang-switch lang-switch-'+placement+'">'+link(others[0],"lang-link")+'</span>';
  return '<details class="lang-switch lang-switch-'+placement+' lang-menu"><summary aria-label="'+esc(translate(locale,"language.label"))+'">'+locale.toUpperCase()+'</summary><div class="lang-menu-list">'+
    LOCALES.map(code=>link(code,"lang-link")).join("")+'</div></details>';
}

export function hreflangLinks(pathname){
  return LOCALES.map(code=>'<link rel="alternate" hreflang="'+code+'" href="'+esc(ORIGIN+localizedPath(code,pathname))+'">').join("")+
    '<link rel="alternate" hreflang="x-default" href="'+esc(ORIGIN+pathname)+'">';
}

// Strings the browser scripts need, as a JSON data block (not executed, so
// the CSP is unchanged). English fills any key the language does not have.
function merged(base,over){
  const out={...base};
  for(const [k,v] of Object.entries(over||{}))out[k]=v&&typeof v==="object"&&base[k]&&typeof base[k]==="object"?merged(base[k],v):v;
  return out;
}
export function clientStrings(locale){
  return merged(dictionaries[DEFAULT_LOCALE].client||{},locale===DEFAULT_LOCALE?{}:dictionaries[locale].client||{});
}

const SWITCH_SLOT=/<!--wefix:lang-switch(?::(\w+))?-->/g;
const ATTR_SAFE=/^[a-z][a-z0-9-]*$/;

// Localise a rendered HTML page:
//  - data-i18n="key" replaces the element's text, data-i18n-html="key" its
//    markup (from our own locale files only), and data-i18n-attr="attr:key;…"
//    the named attributes. The English text stays in the source file so it
//    reads naturally, but the locale file is what is served.
//  - relative links become root links, and links to localised pages gain the
//    language prefix;
//  - <html lang>, canonical, og:url, og:locale and hreflang are set;
//  - the language switcher fills <!--wefix:lang-switch--> slots;
//  - browser strings are added for the page scripts.
export function localizeHtml(html,locale,pathname){
  const dict=key=>translate(locale,key);
  let out=html.replace(/<([a-z][a-z0-9]*)\b([^>]*?)\sdata-i18n(-html)?="([\w.-]+)"([^>]*)>([\s\S]*?)<\/\1>/g,(m,tag,before,isHtml,key,after,inner)=>{
    if(new RegExp("<"+tag+"\\b").test(inner))return m;
    return "<"+tag+before+after+">"+(isHtml?dict(key):esc(dict(key)))+"</"+tag+">";
  });
  out=out.replace(/<([a-z][a-z0-9]*)\b([^>]*?)\sdata-i18n-attr="([^"]*)"([^>]*)>/g,(m,tag,before,spec,after)=>{
    let attrs=before+after;
    for(const pair of spec.split(";")){
      const [attr,key]=pair.split(":");
      if(!attr||!key||!ATTR_SAFE.test(attr))continue;
      const value=esc(dict(key));
      const re=new RegExp("(\\s"+attr+'=")[^"]*(")');
      attrs=re.test(attrs)?attrs.replace(re,(_,a,b)=>a+value+b):attrs+" "+attr+'="'+value+'"';
    }
    return "<"+tag+attrs+">";
  });
  out=out.replace(/(\s(?:href|src)=")([^"]*)(")/g,(m,a,url,b)=>{
    if(!url||/^(?:[a-z][a-z0-9+.-]*:|\/\/|#|\/)/i.test(url)){
      return url.startsWith("/")&&a.includes("href")?a+localizedPath(locale,url)+b:m;
    }
    const root="/"+url;
    return a+(a.includes("href")?localizedPath(locale,root):root)+b;
  });
  out=out.replace(/<html\b([^>]*)\slang="[^"]*"/,(_,a)=>'<html'+a+' lang="'+esc(translate(locale,"locale.htmlLang"))+'"');
  const translated=isTranslatedPath(pathname);
  const canonical=ORIGIN+(translated?localizedPath(locale,pathname):pathname);
  out=out.replace(/(<link rel="canonical" href=")[^"]*(")/,(_,a,b)=>a+esc(canonical)+b)
    .replace(/(<meta property="og:url" content=")[^"]*(")/,(_,a,b)=>a+esc(canonical)+b);
  const head=(translated?hreflangLinks(pathname)+(/property="og:type"/.test(out)?'<meta property="og:locale" content="'+esc(translate(locale,"locale.ogLocale"))+'">':""):"")+
    '<script type="application/json" id="wefix-i18n">'+JSON.stringify({locale,strings:clientStrings(locale)}).replace(/</g,"\\u003c")+'</script>'+
    '<script src="/js/i18n.js"></script>';
  out=out.replace("</head>",()=>head+"</head>");
  return out.replace(SWITCH_SLOT,(_,placement)=>languageSwitcher(locale,pathname,placement||"header"));
}
