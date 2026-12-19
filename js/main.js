// WeFix site behaviour. No dependencies.

// Where "Upload a photo" should go once the app exists. Leave empty to keep links inert.
const APP_URL = "/app";

// Waitlist endpoint on this site: accepts a form POST (email, consent) and returns 2xx.
// While empty, the section is shown but the form is disabled ("Opening soon").
const WAITLIST_URL = "/api/waitlist";

// Public credit packs from this site (WEFIX_CREDIT_PACKAGES). If this fails, the placeholder text stays.
const PRICING_URL = "/api/pricing";

// Page language strings (js/i18n.js). The English fallback is used when a key is missing.
const i18n = window.wefixI18n;
const T = (key, fallback, vars) => {
  if (i18n) return i18n.t(key, vars, fallback);
  return vars ? fallback.replace(/\{(\w+)\}/g, (m, n) => (n in vars ? String(vars[n]) : m)) : fallback;
};
const INTL = i18n ? i18n.intl : "en-IE";

// ?theme=warm switches to palette B (navy / peach / sand) for comparing.
(function theme() {
  const t = new URLSearchParams(location.search).get("theme");
  if (t === "warm") document.documentElement.dataset.theme = "warm";
})();

// The server already points these links at the app in the page language.
document.querySelectorAll("[data-app-link]").forEach((a) => {
  if (!APP_URL) a.addEventListener("click", (e) => e.preventDefault());
});

// ---------- before/after sliders ----------
const reduceMotion = matchMedia("(prefers-reduced-motion: reduce)").matches;

function setPos(compare, value) {
  compare.style.setProperty("--pos", value + "%");
  compare.querySelector("input").value = value;
}

document.querySelectorAll(".compare").forEach((compare) => {
  const input = compare.querySelector("input");
  input.addEventListener("input", () => compare.style.setProperty("--pos", input.value + "%"));
});

// One sweep on load: the pixels resolve as the handle travels right. Cancelled by any input.
(function intro() {
  const compare = document.querySelector('[role="tabpanel"]:not([hidden]) .compare');
  if (!compare) return;
  if (reduceMotion) { setPos(compare, 50); return; }

  let cancelled = false;
  const stop = () => { cancelled = true; };
  compare.addEventListener("pointerdown", stop, { once: true });
  compare.addEventListener("keydown", stop, { once: true });

  const from = 96, to = 46, duration = 1700;
  const start = performance.now() + 350;
  setPos(compare, from);
  (function frame(now) {
    if (cancelled) return;
    const t = Math.min(1, Math.max(0, (now - start) / duration));
    const eased = 1 - Math.pow(1 - t, 3);
    setPos(compare, from + (to - from) * eased);
    if (t < 1) requestAnimationFrame(frame);
  })(performance.now());
})();

// ---------- tabs ----------
const tabs = [...document.querySelectorAll('[role="tab"]')];
function selectTab(tab) {
  tabs.forEach((t) => {
    const on = t === tab;
    t.setAttribute("aria-selected", on);
    t.tabIndex = on ? 0 : -1;
    const panel = document.getElementById(t.getAttribute("aria-controls"));
    panel.hidden = !on;
    if (on) setPos(panel.querySelector(".compare"), 50);
  });
}
tabs.forEach((tab, i) => {
  tab.addEventListener("click", () => selectTab(tab));
  tab.addEventListener("keydown", (e) => {
    if (e.key !== "ArrowRight" && e.key !== "ArrowLeft") return;
    const next = tabs[(i + (e.key === "ArrowRight" ? 1 : tabs.length - 1)) % tabs.length];
    next.focus();
    selectTab(next);
  });
});

// ---------- waitlist ----------
(function waitlist() {
  const form = document.getElementById("waitlist-form");
  if (!form) return;
  const status = form.querySelector(".wl-status");
  const email = form.elements.email;
  const button = form.querySelector("button");

  // No endpoint yet: show the offer, but keep the form closed so nobody types an email into nothing.
  if (!WAITLIST_URL) {
    [...form.elements].forEach((el) => { el.disabled = true; });
    button.textContent = T("waitlist.openingSoon", "Opening soon");
    status.textContent = T("waitlist.opensShortly", "The waitlist opens shortly. Check back soon.");
    return;
  }

  form.addEventListener("submit", async (e) => {
    e.preventDefault();
    status.textContent = "";
    if (form.elements.website.value) return; // honeypot
    if (!form.checkValidity()) {
      status.textContent = !email.validity.valid
        ? T("waitlist.invalidEmail", "Enter a valid email address.")
        : T("waitlist.consentRequired", "Tick the box to agree to be emailed.");
      (!email.validity.valid ? email : form.elements.consent).focus();
      return;
    }
    button.disabled = true;
    try {
      const res = await fetch(WAITLIST_URL, { method: "POST", body: new URLSearchParams(new FormData(form)), headers: { Accept: "application/json" } });
      if (!res.ok) throw new Error(res.status);
      form.reset();
      status.textContent = T("waitlist.joined", "You're on the list. We'll email you at launch.");
      if (window.wefixAnalytics) document.dispatchEvent(new Event("wefix:waitlist-joined"));
    } catch (err) {
      status.textContent = T("waitlist.failed", "That didn't go through. Check your connection and try again.");
    } finally { button.disabled = false; }
  });
})();

// ---------- live pricing ----------
(function pricing() {
  const box = document.getElementById("pack-live");
  const status = document.getElementById("pack-status");
  if (!box || !PRICING_URL || !window.fetch) {
    if (status) { status.hidden = true; status.textContent = ""; }
    return;
  }
  if (status) { status.hidden = false; status.textContent = T("pricing.loading", "Loading current prices…"); }
  const credits = (n) => { const count = new Intl.NumberFormat(INTL).format(n); return n === 1 ? T("pricing.credit", "{count} credit", { count }) : T("pricing.credits", "{count} credits", { count }); };
  const hideStatus = () => { if (status) { status.hidden = true; status.textContent = ""; } };
  const fallback = () => { hideStatus(); box.hidden = true; };
  const ctrl = typeof AbortController === "function" ? new AbortController() : null;
  const timer = setTimeout(() => { if (ctrl) ctrl.abort(); }, 8000);
  fetch(PRICING_URL, { headers: { Accept: "application/json" }, signal: ctrl ? ctrl.signal : undefined })
    .then((r) => (r.ok ? r.json() : Promise.reject()))
    .then((p) => {
      const packs = (Array.isArray(p && p.packages) ? p.packages : []).filter((k) => k &&
        Number.isSafeInteger(k.credits) && k.credits > 0 && Number.isSafeInteger(k.amount) && k.amount > 0 &&
        ["eur", "usd", "gbp", "cad", "aud"].includes(k.currency)).sort((a, b) => a.credits - b.credits);
      if (!packs.length) { fallback(); return; }
      const money = (k, n, d) => new Intl.NumberFormat(INTL, { style: "currency", currency: k.currency, minimumFractionDigits: d, maximumFractionDigits: d }).format(n);
      const names = { small: T("pricing.small", "Small"), medium: T("pricing.medium", "Medium"), large: T("pricing.large", "Large") };
      const grid = document.getElementById("pack-grid");
      grid.replaceChildren();
      packs.forEach((k, i) => {
        const card = document.createElement("div");
        card.className = "pack-card";
        const name = document.createElement("b");
        name.textContent = packs.length === 3 ? [names.small, names.medium, names.large][i] : (Object.hasOwn(names, k.id) ? names[k.id] : credits(k.credits));
        const price = document.createElement("span"); price.className = "pack-price"; price.textContent = money(k, k.amount / 100, 2);
        const small = document.createElement("small"); small.textContent = credits(k.credits) + " · " + money(k, k.amount / 100 / k.credits, 3) + " " + T("pricing.perCredit", "per credit");
        card.append(name, price, small);
        grid.appendChild(card);
      });
      const row = document.getElementById("pack-from");
      if (row && packs.every((k) => k.currency === packs[0].currency)) {
        const low = packs.reduce((a, b) => (b.amount * a.credits < a.amount * b.credits ? b : a));
        row.textContent = T("pricing.from", "from {price}", { price: money(low, low.amount / 100 / low.credits, 3) }) + " ";
        const sm = document.createElement("small"); sm.textContent = T("pricing.perCredit", "per credit"); row.appendChild(sm);
      }
      const note = document.getElementById("pack-note");
      if (note) note.textContent = T("pricing.sameCredits", "Upscaling, restoration and both together use the same credits.");
      const launch = document.getElementById("pack-launch-note");
      if (launch) launch.textContent = T("pricing.checkoutPrices", "Pack prices are the ones charged at checkout.");
      hideStatus();
      box.hidden = false;
    })
    .catch(fallback)
    .finally(() => clearTimeout(timer));
})();
