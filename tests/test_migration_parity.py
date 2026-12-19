"""Freeze the original marketing contract; allow reviewed Help Centre, live pricing and language additions."""
import hashlib
import pathlib
import re
import unittest

ROOT = pathlib.Path(__file__).resolve().parents[1]
ORIGINAL_HTML = ROOT / "tests/fixtures/marketing-original.html"

def git_blob(data):
    return hashlib.sha1(b"blob " + str(len(data)).encode() + b"\0" + data).hexdigest()

def without_i18n_markup(html):
    """Remove the language markup (docs/i18n.md) so the English source can be compared."""
    html = re.sub(rb' data-i18n(?:-html|-attr)?="[^"]*"', b"", html)
    html = re.sub(rb"\n *<!--wefix:lang-switch(?::\w+)?-->", b"", html)
    marked = b'<input type="checkbox" name="consent" required> <span>I agree to be emailed about the WeFix launch and my free upscales.</span></label>'
    assert html.count(marked) == 1
    return html.replace(marked, b'<input type="checkbox" name="consent" required> I agree to be emailed about the WeFix launch and my free upscales.</label>')

def without_i18n_script(js):
    """Turn translated strings back into their English fallbacks (js/i18n.js)."""
    js, helpers = re.subn(rb"// Page language strings \(js/i18n.js\)[\s\S]*?const INTL = [^\n]*\n\n", b"", js)
    assert helpers == 1
    js = re.sub(rb'T\("[\w.]+", ("(?:[^"\\]|\\.)*")\)', rb"\1", js)
    server_links = (b'// The server already points these links at the app in the page language.\n'
                    b'document.querySelectorAll("[data-app-link]").forEach((a) => {\n'
                    b'  if (!APP_URL) a.addEventListener("click", (e) => e.preventDefault());\n});')
    assert js.count(server_links) == 1
    return js.replace(server_links, b'document.querySelectorAll("[data-app-link]").forEach((a) => {\n'
                      b'  if (APP_URL) a.href = APP_URL;\n  else a.addEventListener("click", (e) => e.preventDefault());\n});')

class MarketingParity(unittest.TestCase):
    def test_exact_original_content_plus_help_links(self):
        original = ORIGINAL_HTML.read_bytes()
        self.assertEqual(git_blob(original), "f33320ea548c212219f10776c7f3f5e334ee05d1")
        current = without_i18n_markup((ROOT / "index.html").read_bytes())
        self.assertIn(b'        <a class="help-entry" href="/help">Help Centre</a>\n', current)
        self.assertIn(b'        <a href="/help">Help Centre</a>\n', current)
        current = current.replace(b'        <a class="help-entry" href="/help">Help Centre</a>\n', b"", 1)
        current = current.replace(b'        <a href="/help">Help Centre</a>\n', b"", 1)
        self.assertEqual(current.count(b'<div class="price" id="pack-from">'), 1)
        current = current.replace(b'<div class="price" id="pack-from">', b'<div class="price">', 1)
        pricing = (
            b'        <p id="pack-status" class="pack-status" role="status" aria-live="polite" hidden></p>\n'
            b'        <div id="pack-live" class="pack-live" hidden>\n'
            b'          <h3>Credit packs</h3>\n'
            b'          <div class="pack-grid" id="pack-grid"></div>\n'
            b'          <p class="pack-costs" id="pack-costs"></p>\n'
            b'        </div>\n'
        )
        self.assertEqual(current.count(pricing), 1)
        current = current.replace(pricing, b"", 1)
        self.assertEqual(current.count(b'<li id="pack-note">'), 1)
        current = current.replace(b'<li id="pack-note">', b'<li>', 1)
        self.assertEqual(current.count(b'<p class="placeholder-note" id="pack-launch-note">'), 1)
        current = current.replace(b'<p class="placeholder-note" id="pack-launch-note">', b'<p class="placeholder-note">', 1)
        # FIX-18 image loading: responsive hero source and lazy hidden-panel images.
        hero = b'srcset="assets/img/scene-960.jpg 960w, assets/img/scene-sharp.jpg 1440w" sizes="(max-width: 1240px) calc(100vw - 40px), 1184px" '
        self.assertEqual(current.count(hero), 2)
        current = current.replace(hero, b"")
        self.assertEqual(current.count(b' fetchpriority="high"'), 1)
        current = current.replace(b' fetchpriority="high"', b"", 1)
        lazy_hero = (b'width="1440" height="960" loading="lazy" alt=', b'width="1440" height="960" alt=')
        self.assertEqual(current.count(lazy_hero[0]), 2)
        current = current.replace(*lazy_hero)
        self.assertEqual(current.count(b'href="/app" data-app-link'), 3)
        current = current.replace(b'href="/app" data-app-link', b'href="#" data-app-link')
        self.assertEqual(current, original)

    def test_original_interactions_and_destinations(self):
        current = (ROOT / "js/main.js").read_bytes()
        hook = b'      if (window.wefixAnalytics) document.dispatchEvent(new Event("wefix:waitlist-joined"));\n'
        self.assertEqual(current.count(hook), 1)
        self.assertIn(b'      if (!res.ok) throw new Error(res.status);\n      form.reset();', current)
        pricing_config = b'// Public credit packs from this site (WEFIX_CREDIT_PACKAGES). If this fails, the placeholder text stays.\nconst PRICING_URL = "/api/pricing";\n\n'
        self.assertEqual(current.count(pricing_config), 1)
        self.assertTrue(current.endswith(b"\n})();\n"))
        marker = b"\n// ---------- live pricing ----------\n"
        self.assertEqual(current.count(marker), 1)
        original, pricing = current.split(marker, 1)
        original = without_i18n_script(original)
        self.assertIn(b"fetch(PRICING_URL,", pricing)
        self.assertIn(b".catch(fallback)", pricing)
        self.assertEqual(original.count(b'const APP_URL = "/app";'), 1)
        original = original.replace(b'const APP_URL = "/app";', b'const APP_URL = "https://djgl.lol/wefix";', 1)
        # The waitlist now posts to this site's own endpoint as a urlencoded form.
        waitlist_new = (b'// Waitlist endpoint on this site: accepts a form POST (email, consent) and returns 2xx.\n', b'const WAITLIST_URL = "/api/waitlist";', b'body: new URLSearchParams(new FormData(form)), headers')
        waitlist_old = (b'// Waitlist endpoint: a URL that accepts a POST with form fields (email, consent) and returns 2xx.\n', b'const WAITLIST_URL = "https://djgl.lol/wefix/api/waitlist";', b'body: new FormData(form), headers')
        for new, old in zip(waitlist_new, waitlist_old):
            self.assertEqual(original.count(new), 1)
            original = original.replace(new, old, 1)
        self.assertEqual(git_blob(original.replace(pricing_config, b"", 1).replace(hook, b"", 1)), "5ac1d092109658d7d9ba8286d8379129da4bdf0e")
