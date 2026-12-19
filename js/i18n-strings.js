// Strings for the page language, for module scripts (see js/i18n.js and
// docs/i18n.md). Without the language data (tests, old pages) the English
// fallback is used, so behaviour is unchanged.
export function tr(key,fallback,vars){
  const i18n=globalThis.wefixI18n;
  if(i18n)return i18n.t(key,vars,fallback);
  return vars?fallback.replace(/\{(\w+)\}/g,(m,n)=>Object.hasOwn(vars,n)?String(vars[n]):m):fallback;
}
// Locale for Intl number, currency and date formats: the page language, or
// the browser default on English pages.
export function intlLocale(){
  const i18n=globalThis.wefixI18n;
  return i18n&&i18n.locale!=="en"?i18n.intl:undefined;
}
