import {validSupportReference,ticketPath} from "./support-reference.mjs";
import {t} from "./i18n.mjs";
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
export function signIn(error=false,billing=false,newTicket=false,reference="",upload=false) {
  const purpose=upload?"upload":billing?"billing":newTicket?"newTicket":"tickets";
  return page(t("signIn.title."+purpose),'<section class="app-panel narrow"><p class="eyebrow">'+(upload?"WeFix":t("signIn.helpEyebrow"))+'</p><h1>'+t("signIn.heading")+'</h1><p>'+t("signIn.body."+purpose)+'</p>'+(error?'<p role="alert">'+t("signIn.failed")+'</p>':'')+'<button type="button" class="btn" data-google-signin '+(upload?'data-app-signin':billing?'data-billing-signin':newTicket?'data-new-ticket-signin'+(validSupportReference(reference)?' data-support-reference="'+esc(reference)+'"':''):'')+'>'+t("signIn.google")+'</button><p role="status" id="auth-status"></p><p>'+t("signIn.agree")+'</p></section>',{privatePage:true});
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
    '<form method="post" action="/account/delete" class="stack">'+fields+'<label class="check"><input type="checkbox" name="confirm" value="yes" required> '+t("account.deleteConfirm")+'</label><button class="btn danger-fill" type="submit">'+t("tool.account.button_2")+'</button></form></div>';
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
