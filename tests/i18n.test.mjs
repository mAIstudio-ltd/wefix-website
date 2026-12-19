import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {LOCALES,DEFAULT_LOCALE,translate,splitLocale,localizedPath,isLocalizedPath,localizeHtml,languageSwitcher,clientStrings,withLocale,t} from "../server/i18n.mjs";
import {page} from "../server/ui.mjs";
import {cleanLanding} from "../js/analytics-consent.js";

const read=file=>readFileSync(new URL("../"+file,import.meta.url),"utf8");
const keys=(node,prefix="")=>Object.entries(node).flatMap(([k,v])=>v&&typeof v==="object"?keys(v,prefix+k+"."):[prefix+k]);
const locale=code=>JSON.parse(read("locales/"+code+".json"));
const placeholders=text=>[...text.matchAll(/\{(\w+)\}/g)].map(m=>m[1]).sort().join();
const tags=text=>[...text.matchAll(/<\/?([a-z]+)/g)].map(m=>m[1]).join();

test("every launch language has every English key, with the same placeholders and markup",()=>{
  const en=locale("en");
  const enKeys=keys(en);
  for(const code of LOCALES){
    const dict=locale(code);
    assert.deepEqual(keys(dict).sort(),[...enKeys].sort(),code+" keys match en");
    for(const key of enKeys){
      const a=translate("en",key),b=translate(code,key);
      assert.equal(placeholders(b),placeholders(a),code+" "+key+" placeholders");
      assert.equal(tags(b),tags(a),code+" "+key+" markup");
    }
  }
});

test("every key used by the pages exists in the English file",()=>{
  const en=new Set(keys(locale("en")));
  for(const file of ["index.html","404.html","server/ui.mjs","server/email-confirm.html"]){
    const source=read(file);
    const used=[...source.matchAll(/data-i18n(?:-html)?=\\?"([\w.-]+)\\?"/g)].map(m=>m[1])
      .concat([...source.matchAll(/data-i18n-attr=\\?"([^"\\]+)\\?"/g)].flatMap(m=>m[1].split(";").map(p=>p.split(":")[1])));
    assert(used.length>0,file+" uses keys");
    for(const key of used)assert(en.has(key),file+" uses missing key "+key);
  }
});

test("the English home page serves the same text as its source file",()=>{
  const source=read("index.html").replace(/<!--wefix:lang-switch(?::\w+)?-->/g,"");
  const rendered=localizeHtml(source,"en","/");
  const text=html=>html.replace(/<script[\s\S]*?<\/script>/g,"").replace(/<[^>]+>/g," ").replace(/\s+/g," ").trim();
  assert.equal(text(rendered),text(source));
  assert.doesNotMatch(rendered,/data-i18n/);
  assert.match(rendered,/<html lang="en">/);
  assert.match(rendered,/href="\/css\/styles.css"/);
});

test("Spanish pages live under /es/ and link to Spanish pages",()=>{
  assert.deepEqual(splitLocale("/es/help/articles/x"),{locale:"es",path:"/help/articles/x",bare:false});
  assert.deepEqual(splitLocale("/es"),{locale:"es",path:"/",bare:true});
  assert.deepEqual(splitLocale("/en/help"),{locale:DEFAULT_LOCALE,path:"/en/help",bare:false});
  assert.deepEqual(splitLocale("/essay"),{locale:DEFAULT_LOCALE,path:"/essay",bare:false});
  assert.equal(localizedPath("es","/"),"/es/");
  assert.equal(localizedPath("es","/#pricing"),"/es/#pricing");
  assert.equal(localizedPath("es","/help?q=x"),"/es/help?q=x");
  assert.equal(localizedPath("es","/sign-in?next=app"),"/es/sign-in?next=app");
  assert.equal(localizedPath("es","/privacy.html"),"/privacy.html");
  assert.equal(localizedPath("es","/api/pricing"),"/api/pricing");
  assert.equal(localizedPath("es","//evil.example/"),"//evil.example/");
  assert.equal(localizedPath("en","/help"),"/help");
  assert(!isLocalizedPath("/helpdesk"));

  const html=localizeHtml(read("index.html"),"es","/");
  assert.match(html,/<html lang="es">/);
  assert.match(html,/<title>WeFix: amplía fotos pequeñas y restaura las antiguas<\/title>/);
  assert.match(html,/<link rel="canonical" href="https:\/\/wefix.pics\/es\/">/);
  assert.match(html,/<meta property="og:url" content="https:\/\/wefix.pics\/es\/">/);
  assert.match(html,/hreflang="en" href="https:\/\/wefix.pics\/"/);
  assert.match(html,/hreflang="x-default" href="https:\/\/wefix.pics\/"/);
  assert.match(html,/<a class="help-entry" href="\/es\/help">Ayuda<\/a>/);
  assert.match(html,/<a class="btn" href="\/es\/app" data-app-link>Sube una foto<\/a>/);
  assert.match(html,/href="\/privacy.html">política de privacidad<\/a>/);
  assert.match(html,/<input id="wl-email"[^>]*>/);
  assert.match(html,/aria-label="Compara el original con el resultado de WeFix"/);
  assert.match(html,/<a class="lang-link" href="\/" hreflang="en" lang="en"/);
  assert.doesNotMatch(html,/Every pixel, back in place/);
});

test("untranslated pages in Spanish keep the English canonical and no hreflang",()=>{
  const html=withLocale("es",()=>page("Help",'<h1>Help</h1><p><a href="/help/articles/x">x</a></p>',{head:'<link rel="canonical" href="https://wefix.pics/help">'}));
  const out=localizeHtml(html,"es","/help");
  assert.match(out,/<link rel="canonical" href="https:\/\/wefix.pics\/help">/);
  assert.doesNotMatch(out,/hreflang="es" href/);
  assert.match(out,/href="\/es\/help\/articles\/x"/);
  assert.match(out,/<nav aria-label="Pie de página">/);
});

test("the switcher links to the same page in the other language",()=>{
  assert.match(languageSwitcher("en","/help"),/href="\/es\/help" hreflang="es" lang="es"[^>]*title="Switch to Español"/);
  assert.match(languageSwitcher("es","/help"),/href="\/help" hreflang="en" lang="en"[^>]*title="Cambiar a English"/);
  assert.match(languageSwitcher("es","/","footer"),/>English<\/a>/);
});

test("translations fall back to English and fill placeholders",()=>{
  assert.equal(translate("es","no.such.key"),"no.such.key");
  assert.equal(translate("es","client.pricing.credits",{count:5}),"5 créditos");
  assert.equal(withLocale("es",()=>t("nav.upload")),"Sube una foto");
  assert.equal(t("nav.upload"),"Upload a photo");
  assert.equal(clientStrings("es").waitlist.joined,"Ya estás en la lista. Te escribiremos en el lanzamiento.");
  assert.equal(clientStrings("en").waitlist.joined,"You're on the list. We'll email you at launch.");
});

test("translated landing pages stay eligible for analytics",()=>{
  const loc=pathname=>({protocol:"https:",hostname:"wefix.pics",port:"",search:"",hash:"",pathname});
  assert(cleanLanding(loc("/es/")));
  assert(cleanLanding(loc("/es/help")));
  assert(!cleanLanding(loc("/es/app")));
});

test("the cookie banner follows the page language and keeps its footer button",async()=>{
  const {renderAnalytics}=await import("../server/analytics.mjs");
  const settings={preferences:true,choice:"",load:false,containerId:"",host:"wefix.pics"};
  for(const [code,label,title] of [["en","Cookie settings","Analytics cookies"],["es","Configuración de cookies","Cookies de analítica"]]){
    const html=withLocale(code,()=>localizeHtml(renderAnalytics(read("index.html"),settings),code,"/"));
    assert.match(html,new RegExp('<nav aria-label="[^"]+">[\\s\\S]*?data-cookie-settings[^>]*>'+label+'</button></nav>'));
    assert.match(html,new RegExp("<h2>"+title+"</h2>"));
  }
});
