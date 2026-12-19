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
// Tags may load only on public marketing and Help Centre pages. Never expose
// support tickets, auth, billing, the photo tool, photo IDs or URL query
// parameters to a tag container.
const helpPage=/^\/help\/(?:categories|articles)\/[a-z0-9]+(?:-[a-z0-9]+)*$/;
export function trackedPath(path) {
  return ["/","/index.html","/help"].includes(path)||helpPage.test(path);
}
export function analyticsConfig({approved=analyticsPolicyApproved, production=false, path="/", search="", id=productionContainerId()}={}) {
  const valid=containerId(id);
  return Object.freeze({containerId: approved && production && !search && trackedPath(path) ? valid : ""});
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
  const preferences=Boolean(approved&&production&&!search&&(trackedPath(path)||legalPaths.includes(path))&&(containerId(id)||uat));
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
const footerNav=/(<nav aria-label="Footer">[\s\S]*?)(<\/nav>)/;
export function renderAnalytics(html,page) {
  if(!page.preferences)return html;
  const id=containerId(page.containerId);
  const markup='<link rel="stylesheet" href="/css/analytics-consent.css">'+
    '<aside id="analytics-consent" class="analytics-consent" aria-label="Cookie settings" data-container="'+id+'" data-load="'+(page.load?"yes":"no")+'" data-host="'+(page.host==="uat.wefix.pics"?"uat.wefix.pics":"wefix.pics")+'"'+(page.choice?' hidden':'')+'>'+
    '<section id="analytics-options"><h2>Analytics cookies</h2>'+
    '<p>Optional analytics helps us understand how WeFix is used. We use Google Analytics for this purpose. You can accept or reject analytics and change your choice at any time. Essential website functions remain available.</p>'+
    '<p><a href="/privacy.html">Privacy policy</a> · <a href="/cookies.html">Cookie policy</a></p>'+
    '<div class="analytics-actions"><button type="button" data-choice="accepted">Accept analytics</button><button type="button" data-choice="rejected">Reject analytics</button></div>'+
    '<p role="status" data-consent-status>'+(page.choice==="accepted"?"Analytics accepted.":page.choice==="rejected"?"Analytics rejected.":"No preference saved.")+'</p></section></aside>'+
    '<script type="module" src="/js/analytics-consent.js"></script>';
  const settings='<button type="button" class="footer-cookie-settings" data-cookie-settings aria-controls="analytics-consent" aria-expanded="'+(page.choice?"false":"true")+'">Cookie settings</button>';
  return html.replace(footerNav,(_,open,close)=>open+settings+close).replace("</body>",markup+"</body>");
}

export function websiteCsp(path,page) {
  const ga=analyticsCsp(page);
  return "default-src 'self'; script-src 'self'"+ga.script+"; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:"+ga.image+"; font-src 'self'; connect-src 'self'"+ga.connect+"; form-action 'self'; base-uri 'none'; frame-ancestors 'none'; object-src 'none'";
}
