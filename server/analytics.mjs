import {t} from "./i18n.mjs";
// FIX-55: infrastructure only until FIX-19 is approved in a reviewed change.
export const analyticsPolicyApproved = false;
export const productionContainer = "GTM-KP4VPD6Z";
export function containerId(value = process.env.GTM_CONTAINER_ID) {
  return typeof value === "string" && /^GTM-[A-Z0-9]{4,20}$/.test(value) ? value : "";
}
// Runtime production configuration may only select the reviewed WeFix
// container or disable analytics. Explicit fixture IDs are injected only
// by isolated tests, not by an HTTP request or another runtime setting.
export function productionContainerId(value=process.env.GTM_CONTAINER_ID) {
  return containerId(value)===productionContainer?productionContainer:"";
}
// UAT (FIX-19) opens the consent gate for testing with a separate test
// container. It must never send UAT traffic to the production container.
export function uatAnalytics(env=process.env) {
  return env.MAI_LOGS_ENVIRONMENT==="uat"&&(env.RELEASE_TAG||"v0.0.0")==="v0.0.0";
}
export function uatContainerId(value=process.env.GTM_CONTAINER_ID) {
  const id=containerId(value);
  return id&&id!==productionContainer?id:"";
}
// Tags may load on public marketing and Help Centre pages, and on the reviewed
// signed-in pages in appPaths below. Never expose support tickets, payment
// pages, photo IDs or URL query parameters to a tag container.
const helpPage=/^\/help\/(?:categories|articles)\/[a-z0-9]+(?:-[a-z0-9]+)*$/;
export function trackedPath(path) {
  return ["/","/index.html","/help"].includes(path)||helpPage.test(path);
}
// Signed-in pages with a reviewed, fixed event list (js/analytics.js). The
// payment pages /billing/checkout and /billing/return never load tags: they
// record checkout steps locally and the next tracked page sends them.
// Support tickets, account deletion and email sign-in links never load tags.
export const appPaths=Object.freeze(["/sign-in","/app","/billing/history"]);
// The sign-in page may carry only where to go next and a fixed error flag,
// never a support reference. Other tracked pages take no query at all.
export function allowedSearch(path,search="") {
  if(!search)return true;
  if(path!=="/sign-in")return false;
  const params=new URLSearchParams(search);
  for(const [key,value] of params){
    if(key==="next"&&["app","billing","tickets"].includes(value)&&params.getAll("next").length===1)continue;
    if(key==="error"&&["1","account_not_linked"].includes(value)&&params.getAll("error").length<=2)continue;
    return false;
  }
  return "?"+params.toString()===search;
}
export function analyticsConfig({approved=analyticsPolicyApproved, production=false, path="/", search="", id=productionContainerId()}={}) {
  const valid=containerId(id);
  const eligible=trackedPath(path)?!search:appPaths.includes(path)&&allowedSearch(path,search);
  return Object.freeze({containerId: approved && production && eligible ? valid : ""});
}

export const consentCookie = "__Host-wefix_analytics_v1";
export function consentChoice(header="") {
  const values=String(header).split(";").map(v=>v.trim()).filter(v=>v.startsWith(consentCookie+"="));
  if(values.length!==1)return "";
  const choice=values[0].slice(consentCookie.length+1);
  return ["accepted","rejected"].includes(choice)?choice:"";
}
const legalPaths=["/privacy.html","/cookies.html","/terms.html","/acceptable-use.html"];
export function analyticsPage(options={},cookieHeader="") {
  const uat=options.uat??uatAnalytics();
  const opts=uat?{...options,approved:true,id:options.id??uatContainerId()}:options;
  const config=analyticsConfig(opts);
  const {approved=analyticsPolicyApproved,production=false,id=productionContainerId()}=opts;
  // Public pages (tracked pages and legal policies) carry the preference
  // controls; only trackedPath pages can load tags. Private, signed-in and
  // query pages never do. UAT shows the banner without a container so the
  // consent journey can be tested before a test container is admitted.
  const {path="/",search=""}=opts;
  const eligible=(trackedPath(path)||legalPaths.includes(path))?!search:appPaths.includes(path)&&allowedSearch(path,search);
  const preferences=Boolean(approved&&production&&eligible&&(containerId(id)||uat));
  const choice=preferences?consentChoice(cookieHeader):"";
  return Object.freeze({containerId:config.containerId,preferences,choice,load:Boolean(config.containerId&&choice==="accepted"),
    host:uat?"uat.wefix.pics":"wefix.pics"});
}
export function analyticsCsp(page) {
  // Advertising, preview tools, arbitrary origins and unsafe-eval remain blocked.
  return page.load?{
    script:" https://www.googletagmanager.com",
    image:" https://www.googletagmanager.com https://*.google-analytics.com",
    connect:" https://www.googletagmanager.com https://*.google-analytics.com"
  }:{script:"",image:"",connect:""};
}
// The banner opens on first visit; afterwards it stays closed and a
// "Cookie settings" button in the footer reopens it.
const footerNav=/(<nav aria-label="Footer"[^>]*>[\s\S]*?)(<\/nav>)/;
export function renderAnalytics(html,page) {
  if(!page.preferences)return html;
  const id=containerId(page.containerId);
  const panel='<aside id="analytics-consent" class="analytics-consent" aria-label="'+t("consent.label")+'" data-container="'+id+'" data-load="'+(page.load?"yes":"no")+'" data-host="'+(page.host==="uat.wefix.pics"?"uat.wefix.pics":"wefix.pics")+'"'+(page.choice?' hidden':'')+'>'+
    '<section id="analytics-options"><h2>'+t("consent.title")+'</h2>'+
    '<p>'+t("consent.body")+'</p>'+
    '<p><a href="/privacy.html">'+t("consent.privacy")+'</a> · <a href="/cookies.html">'+t("consent.cookies")+'</a></p>'+
    '<div class="analytics-actions"><button type="button" data-choice="accepted">'+t("consent.accept")+'</button><button type="button" data-choice="rejected">'+t("consent.reject")+'</button></div>'+
    '<p role="status" data-consent-status>'+t(page.choice==="accepted"?"consent.accepted":page.choice==="rejected"?"consent.rejected":"consent.none")+'</p></section></aside>';
  const assets='<link rel="stylesheet" href="/css/analytics-consent.css"><script type="module" src="/js/analytics-consent.js"></script>';
  const settings='<button type="button" class="footer-cookie-settings" data-cookie-settings aria-controls="analytics-consent" aria-expanded="'+(page.choice?"false":"true")+'">'+t("consent.settings")+'</button>';
  // The banner goes straight after the skip link so keyboard and screen reader
  // users reach it first, rather than after every link on the page.
  const skip=/<a class="skip"[^>]*>[\s\S]*?<\/a>/;
  const body=/<body[^>]*>/;
  const withPanel=skip.test(html)?html.replace(skip,m=>m+panel):body.test(html)?html.replace(body,m=>m+panel):html.replace("</body>",panel+"</body>");
  return withPanel.replace(footerNav,(_,open,close)=>open+settings+close).replace("</body>",assets+"</body>");
}

export function websiteCsp(path,page) {
  const ga=analyticsCsp(page);
  return "default-src 'self'; script-src 'self'"+ga.script+"; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:"+ga.image+"; font-src 'self'; connect-src 'self'"+ga.connect+"; form-action 'self'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'";
}
