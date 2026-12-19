// Browser strings for the current language, provided by the server as a JSON
// data block (see server/i18n.mjs). Scripts call wefixI18n.t("waitlist.joined").
// English is the fallback, so a missing block or key still shows English.
(function () {
  let data = { locale: "en", strings: {} };
  try {
    const el = document.getElementById("wefix-i18n");
    if (el) data = JSON.parse(el.textContent);
  } catch (err) { /* keep English */ }
  const lookup = (key) => key.split(".").reduce((node, part) => (node && typeof node === "object" ? node[part] : undefined), data.strings);
  function t(key, vars, fallback) {
    let text = lookup(key);
    if (typeof text !== "string") text = fallback !== undefined ? fallback : key;
    return vars ? text.replace(/\{(\w+)\}/g, (m, name) => (Object.prototype.hasOwnProperty.call(vars, name) ? String(vars[name]) : m)) : text;
  }
  // Number and currency formats follow the page language.
  const intl = data.locale === "en" ? "en-IE" : (document.documentElement.lang || data.locale);
  window.wefixI18n = Object.freeze({ locale: data.locale, intl, t });
  // Keep the in-page route (for example #/account) when switching language.
  document.addEventListener("click", (e) => {
    const link = e.target.closest && e.target.closest("a[data-lang-switch]");
    if (link && location.hash && !link.hash) link.href = link.href + location.hash;
  });
})();
