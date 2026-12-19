import {validSupportReference,ticketPath} from "./support-reference.mjs";
import {t,currentLocale} from "./i18n.mjs";
import {topicLabel} from "./guidance.mjs";
export const esc=v=>String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
// Match the existing marketing website chrome; regression tests compare links
// and branding with index.html. Relative landing anchors become root anchors.
const header="<header class=\"site-header\">\n    <div class=\"wrap\">\n      <a class=\"brand\" href=\"/\" aria-label=\"WeFix home\" data-i18n-attr=\"aria-label:nav.home\"><img src=\"/assets/wordmark.svg\" width=\"106\" height=\"40\" alt=\"WeFix\"></a>\n      <nav class=\"nav\" aria-label=\"Main\" data-i18n-attr=\"aria-label:nav.label\">\n        <a href=\"/#what\" data-i18n=\"nav.what\">What it does</a>\n        <a href=\"/#examples\" data-i18n=\"nav.examples\">Examples</a>\n        <a href=\"/#how\" data-i18n=\"nav.how\">How it works</a>\n        <a href=\"/#pricing\" data-i18n=\"nav.pricing\">Pricing</a>\n        <a href=\"/#waitlist\" data-i18n=\"nav.earlyBird\">Early bird</a>\n        <a href=\"/#faq\" data-i18n=\"nav.questions\">Questions</a>\n        <a class=\"help-entry\" href=\"/help\" aria-current=\"page\" data-i18n=\"nav.help\">Help Centre</a>\n        <a class=\"btn\" href=\"/app\" data-i18n=\"nav.upload\">Upload a photo</a>\n        <!--wefix:lang-switch-->\n      </nav>\n    </div>\n  </header>";
export const footer="<footer class=\"site-footer\">\n    <div class=\"wrap\">\n      <p class=\"legal\" data-i18n=\"footer.legal\">© WeFix. Company details to be added before launch.</p>\n      <nav aria-label=\"Footer\" data-i18n-attr=\"aria-label:footer.label\">\n        <a href=\"/#what\" data-i18n=\"nav.what\">What it does</a>\n        <a href=\"/#pricing\" data-i18n=\"nav.pricing\">Pricing</a>\n        <a href=\"/#faq\" data-i18n=\"nav.questions\">Questions</a>\n        <a href=\"/help\" data-i18n=\"nav.help\">Help Centre</a>\n        <a href=\"/privacy.html\" data-i18n=\"footer.privacy\">Privacy</a>\n        <a href=\"/terms.html\" data-i18n=\"footer.terms\">Terms</a>\n      </nav>\n      <!--wefix:lang-switch:footer-->\n    </div>\n  </footer>";
// Shared signed-in chrome across the photo tool, Help Centre and billing.
export function accountHeader(active="fix",local=false){
  const href=local?"":"/app";
  const link=(key,url,label)=>'<a data-app-nav="'+key+'" href="'+url+'"'+(active===key?' aria-current="page"':'')+'>'+label+'</a>';
  return '<header class="wefix-account-header"><div class="wrap wefix-account-row"><a class="brand" href="/app" aria-label="'+t("nav.home")+'"><img src="/assets/wordmark.svg" width="106" height="40" alt="WeFix"></a><nav class="wefix-account-tabs" aria-label="'+t("tool.top.a_4")+'">'+link("fix",href+"#/fix",t("tool.top.a_2"))+link("photos",href+"#/photos",t("tool.top.a_3"))+link("account",href+"#/account",t("tool.top.a_4"))+'</nav><div class="wefix-account-actions"><a class="wefix-credit-pill" href="'+href+'#/account"><span data-nav-credit>'+t("tool.account.dt_2")+'</span></a>'+link("help","/help",t("nav.help"))+'<!--wefix:lang-switch--></div></div></header>';
}
export function accountSubnav(active="overview",local=false){
  const href=local?"":"/app";
  return '<nav class="wefix-account-subnav" aria-label="'+t("account.sections")+'">'+[["overview",href+"#/account",t("account.overview")],["settings",href+"#/account/settings",t("account.settings")],["cards",href+"#/account/cards",t("account.paymentMethods")],["buy","/billing/checkout",t("tool.account.a_1")],["history","/billing/history",t("tool.account.a_2")]].map(([key,url,label])=>'<a data-account-nav="'+key+'" href="'+url+'"'+(active===key?' aria-current="page"':'')+'>'+label+'</a>').join("")+'</nav>';
}
function accountOverview(user,mode,deleteFields=""){
  return '<section class="view" id="preview-account" hidden aria-labelledby="preview-account-title"><div class="wrap narrow-wide wefix-account-content"><h1 id="preview-account-title">'+t("tool.top.a_4")+'</h1>'+accountSubnav("overview",true)+
    '<div data-account-view="overview"><div class="panel"><h2>'+t("tool.account.dt_2")+'</h2><p class="wefix-credit-total" id="account-credits" role="status">'+t("account.loading")+'</p><a class="btn" href="/billing/checkout">'+t("tool.account.a_1")+'</a></div><div class="panel"><h2>'+t("tool.account.a_2")+'</h2><p>'+t("account.viewPayments")+'</p><a href="/billing/history">'+t("account.viewPurchases")+'</a></div><div class="panel"><h2>'+t("tool.account.h2_1")+'</h2><p id="credit-history-note" class="small"></p><p id="credit-history-status" class="small" role="status" aria-live="polite">'+t("account.loadingCreditHistory")+'</p><div class="scroll"><table class="hist" id="credit-history-table" hidden><thead><tr><th scope="col">'+t("tool.account.th_1")+'</th><th scope="col">'+t("tool.account.th_2")+'</th><th scope="col" class="num">'+t("tool.account.dt_2")+'</th></tr></thead><tbody id="credit-history-rows"></tbody></table></div><button id="credit-history-more" type="button" class="btn ghost" hidden>'+t("tickets.tryAgain")+'</button><nav id="credit-pagination" class="wefix-pagination" aria-label="'+t("account.creditPages")+'" hidden></nav></div><div class="wefix-signout"><button class="btn ghost" type="button" data-signout>'+t("tool.migration.button_3")+'</button></div></div>'+
    '<div data-account-view="settings" hidden><div class="panel"><h2>'+t("account.profile")+'</h2><dl><dt>'+t("account.name")+'</dt><dd>'+esc(user.name)+'</dd><dt>'+t("tool.account.dt_1")+'</dt><dd>'+esc(user.email)+'</dd></dl><p class="small">'+t("account.identityNote")+'</p></div><div class="panel"><h2>'+t("account.privacyAndAccount")+'</h2><p><a href="/privacy.html">'+t("consent.privacy")+'</a> · <a href="/terms.html">'+t("footer.terms")+'</a></p></div>'+(deleteFields?deleteAccountPanel(deleteFields):"")+'</div>'+
    '<div data-account-view="cards" hidden><div class="panel"><div class="wefix-panel-heading"><h2>'+t("account.paymentMethods")+'</h2>'+(mode==="test"?'<button type="button" class="btn" id="manage-cards">'+t("account.addCard")+'</button>':"")+'</div>'+(mode==="test"?'<ul id="saved-cards" class="wefix-saved-cards" aria-label="'+t("account.savedCards")+'"></ul><p class="small" id="saved-cards-status" role="status"></p><form id="card-setup-form" hidden><h3>'+t("account.addACard")+'</h3><div id="card-payment-element"></div><p class="small">'+t("account.cardConsent")+'</p><div class="wefix-card-actions"><button type="submit" class="btn" id="save-card" disabled>'+t("account.saveCard")+'</button><button type="button" class="btn ghost" id="cancel-card">'+t("tool.consent.button_2")+'</button></div></form><form id="card-edit-form" hidden><h3>'+t("account.updateExpiry")+'</h3><div class="wefix-card-identity"><span id="card-edit-brand" class="wefix-card-brand" aria-hidden="true"></span><strong id="card-edit-label"></strong></div><div class="wefix-card-fields"><label>'+t("account.expiryMonth")+' <select id="card-exp-month" required></select></label><label>'+t("account.expiryYear")+' <select id="card-exp-year" required></select></label></div><div class="wefix-card-actions"><button type="submit" class="btn">'+t("account.saveChanges")+'</button><button type="button" class="btn ghost" id="cancel-card-edit">'+t("tool.consent.button_2")+'</button></div></form><p id="cards-status" role="status" aria-live="polite"></p>':'<p>'+t("account.cardsUnavailable")+'</p>')+'</div></div></div></section>';
}
export function page(title,body,{privatePage=false,signedIn=false,head=""}={}) {
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>'+esc(title)+' | WeFix</title><link rel="icon" href="/assets/favicon.svg" type="image/svg+xml"><link rel="stylesheet" href="/css/styles.css"><link rel="stylesheet" href="/css/app.css">'+(signedIn?'<link rel="stylesheet" href="/css/account-nav.css"><script type="module" src="/js/account-ui.js"></script>':'')+(privatePage?'<meta name="robots" content="noindex,nofollow">':head)+'</head><body class="wefix-page-shell"><a class="skip" href="#main" data-i18n="nav.skip">Skip to content</a>'+(signedIn?accountHeader("help"):header)+'<main class="wrap app-main" id="main">'+body+'</main>'+footer+'<script src="/js/auth.js" defer></script><script type="module" src="/js/help-ui.js"></script></body></html>';
}
export function helpNav(active="help",signedIn=false) {
  return '<nav class="help-nav" aria-label="'+t("nav.help")+'"><a href="/help"'+(active==="help"?' aria-current="page"':'')+'>'+t("nav.help")+'</a><a href="/help/conversations"'+(active==="tickets"?' aria-current="page"':'')+'>'+t("tickets.title")+'</a>'+'</nav>';
}
export const supportForm=(action,securityFields,body)=>'<form method="post" class="stack" action="'+esc(action)+'">'+securityFields+body+'</form>';
export function newTicketForm(reference,securityFields,topics,suggestions){
  return supportForm(ticketPath(reference),securityFields,'<label for="subject">'+t("tickets.subject")+'</label><input id="subject" name="subject" required maxlength="120"><label for="topic">'+t("tickets.topic")+'</label><select id="topic" name="topic" required><option value="" selected disabled>'+t("tickets.chooseTopic")+'</option>'+Object.entries(topics).map(([v,l])=>'<option value="'+v+'">'+esc(topicLabel(v,l))+'</option>').join("")+'</select>'+suggestions+'<label for="message">'+t("tickets.message")+'</label><textarea id="message" name="message" rows="7" required maxlength="4000"></textarea><button class="btn">'+t("tickets.send")+'</button>');
}
// Provider marks, drawn inline (no third-party requests).
const PROVIDER_ICONS={
  google:'<svg aria-hidden="true" focusable="false" viewBox="0 0 48 48" width="20" height="20"><path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z"/><path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z"/><path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z"/><path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z"/></svg>',
  apple:'<svg aria-hidden="true" focusable="false" viewBox="0 0 24 24" width="20" height="20"><path fill="currentColor" d="M16.37 12.78c-.02-2.3 1.88-3.41 1.96-3.46-1.07-1.56-2.73-1.78-3.32-1.8-1.41-.14-2.76.83-3.48.83-.72 0-1.82-.81-3-.79-1.54.02-2.96.9-3.76 2.27-1.6 2.78-.41 6.9 1.15 9.16.76 1.1 1.67 2.34 2.86 2.3 1.15-.05 1.58-.74 2.97-.74 1.38 0 1.77.74 2.98.72 1.23-.02 2.01-1.12 2.77-2.23.87-1.28 1.23-2.52 1.25-2.58-.03-.01-2.4-.92-2.42-3.66zM14.1 6.03c.63-.77 1.06-1.83.94-2.89-.91.04-2.01.61-2.66 1.37-.58.67-1.09 1.75-.96 2.79 1.02.08 2.05-.51 2.68-1.27z"/></svg>',
  microsoft:'<svg aria-hidden="true" focusable="false" viewBox="0 0 21 21" width="20" height="20"><path fill="#F25022" d="M0 0h10v10H0z"/><path fill="#7FBA00" d="M11 0h10v10H11z"/><path fill="#00A4EF" d="M0 11h10v10H0z"/><path fill="#FFB900" d="M11 11h10v10H11z"/></svg>',
};
export function signinButtons(providers,attributes=""){
  return '<div class="signin-providers">'+providers.filter(p=>PROVIDER_ICONS[p]).map(p=>'<button type="button" class="btn signin-provider signin-'+p+'" data-signin-provider="'+p+'" '+attributes+'>'+PROVIDER_ICONS[p]+'<span>'+t("signIn."+p)+'</span></button>').join("")+'</div>';
}
// error: false, "failed", or "notLinked" (the email already has an account
// that signs in another way).
export function signIn(error=false,billing=false,newTicket=false,reference="",upload=false,providers=["google"]) {
  const purpose=upload?"upload":billing?"billing":newTicket?"newTicket":"tickets";
  const attributes=upload?'data-app-signin':billing?'data-billing-signin':newTicket?'data-new-ticket-signin'+(validSupportReference(reference)?' data-support-reference="'+esc(reference)+'"':''):'';
  return page(t("signIn.title."+purpose),'<section class="app-panel narrow"><p class="eyebrow">'+(upload?"WeFix":t("signIn.helpEyebrow"))+'</p><h1>'+t("signIn.heading")+'</h1><p>'+t("signIn.body."+purpose)+'</p>'+(error?'<p role="alert">'+t(error==="notLinked"?"signIn.notLinked":"signIn.failed")+'</p>':'')+signinButtons(providers,attributes)+'<p role="status" id="auth-status"></p><p>'+t("signIn.agree")+'</p></section>',{privatePage:true});
}
export function contactNote(){return '<div class="wefix-ticket-cta"><a class="btn" href="/help/conversations">'+t("tickets.title")+'</a></div>';}

export function publicHelpPage(title,body,signedIn=false,head=""){
  return page(title,body+(signedIn?contactNote():""),{privatePage:signedIn,signedIn,head});
}
// The authenticated native UI can select photos locally while the processing
// bridge is unadmitted. No photo data or jobs leave the browser in this mode.
// Self-service deletion request. The server signs the customer out at once and
// blocks sign-in; erasure downstream follows the privacy policy's timetable.
export function deleteAccountPanel(fields){
  return '<div class="panel wefix-delete-account"><h2>'+t("account.deleteTitle")+'</h2><p>'+t("account.deleteBody")+'</p>'+
    '<form method="post" action="/account/delete" class="stack">'+fields+'<input type="hidden" name="locale" value="'+currentLocale()+'">'+'<label class="check"><input type="checkbox" name="confirm" value="yes" required> '+t("account.deleteConfirm")+'</label><button class="btn danger-fill" type="submit">'+t("tool.account.button_2")+'</button></form></div>';
}
export function accountDeletedPage(){
  return '<h1>'+t("deletion.deletedHeading")+'</h1><p>'+t("deletion.deletedBody")+'</p><p>'+t("deletion.deletedHelp")+'</p>';
}
export function photoToolPreview(html,user={},mode="test",deleteFields=""){
  return html.replace(/<header class="top">[\s\S]*?<\/header>/,accountHeader("fix",true))
    .replace('<body>','<body class="wefix-page-shell wefix-portal-shell">')
    .replace('</head>','<link rel="stylesheet" href="/css/account-nav.css"></head>')
    .replace('</body>',footer+'</body>')
    .replace('id="v-fix" hidden','id="v-fix"')
    .replace('<form class="step" id="job" novalidate>','<form class="step" id="job" method="post" action="/app" novalidate>')
    .replace('<p class="msg" id="go-msg" role="status" aria-live="polite"></p>','<p class="msg" id="go-msg" role="status" aria-live="polite" data-i18n="preview.notConnected">Photo processing is not connected yet.</p>')
    .replace('<p class="small" id="jobs-empty" data-i18n="tool.fix.p_4">Photos you fix appear here while they are made.</p>','<p class="small" id="jobs-empty" data-i18n="preview.jobsEmpty">Recent jobs will appear here when photo processing is connected.</p>')
    .replace('<p class="msg" id="photos-msg" role="status" aria-live="polite"></p>','<p class="msg" id="photos-msg" role="status" aria-live="polite" data-i18n="preview.libraryNotConnected">Your photo library is not connected yet.</p>')
    .replace('<p class="small" data-i18n="tool.photos.p_1">The originals you uploaded. Deleting one doesn\'t delete what was made from it.</p>','<p class="small" data-i18n="preview.uploadsNote">Your uploaded originals will appear here when photo processing is connected.</p>')
    .replace('</main>',()=>accountOverview(user,mode,deleteFields)+'</main>')
    .replace('<script src="/js/photo-tool.js" defer></script>','<script src="/js/auth.js" defer></script><script type="module" src="/js/photo-tool-preview.js"></script><script type="module" src="/js/account-ui.js"></script>');
}
