"""Verify the shipped container's public files: static files byte-for-byte,
HTML pages by their visible English text (pages are rendered from the language
files, so their markup gains language links and translation data)."""
import hashlib
import html
import pathlib
import re
import urllib.request
import urllib.error

def visible_text(markup):
    markup = re.sub(r'<span class="lang-switch[\s\S]*?</a></span>', " ", markup)
    markup = re.sub(r"<script[\s\S]*?</script>|<!--[\s\S]*?-->", " ", markup)
    return " ".join(html.unescape(re.sub(r"<[^>]+>", " ", markup)).split())

ROOT = pathlib.Path(__file__).resolve().parents[1]
BASE = "http://127.0.0.1:8082"

for path in ["index.html","privacy.html","terms.html","acceptable-use.html","cookies.html","js/main.js","css/styles.css", *[str(p.relative_to(ROOT)) for p in (ROOT/"assets").rglob("*") if p.is_file()]]:
    with urllib.request.urlopen(BASE+"/"+path,timeout=10) as res:
        assert res.status==200, path
        body=res.read()
        if path.endswith(".html"):
            served=body.decode()
            assert '<html lang="en"' in served, path
            assert visible_text(served)==visible_text((ROOT/path).read_text()), path
        else:
            assert hashlib.sha256(body).digest()==hashlib.sha256((ROOT/path).read_bytes()).digest(),path
        if path in ("index.html","privacy.html","cookies.html"):
            assert "googletagmanager.com" not in res.headers.get("Content-Security-Policy",""), path
        if path.endswith(".woff2"):
            assert res.headers.get_content_type()=="font/woff2",path
for path in ["/missing/nested/page","/package.json","/deploy/website/release.py","/.git/config","/tests/fixtures/help-provider.mjs"]:
    try:
        urllib.request.urlopen(BASE+path,timeout=10)
        raise AssertionError("Unexpected public route: "+path)
    except urllib.error.HTTPError as error:
        assert error.code==404,path
        if path=="/missing/nested/page":
            assert b"That page is missing." in error.read()
# robots.txt and sitemap.xml are generated for the canonical origin.
with urllib.request.urlopen(BASE+"/robots.txt",timeout=10) as res:
    robots=res.read().decode()
    assert "Sitemap: https://wefix.pics/sitemap.xml" in robots and "Disallow: /api/" in robots, robots
with urllib.request.urlopen(BASE+"/sitemap.xml",timeout=10) as res:
    sitemap=res.read().decode()
    assert "<loc>https://wefix.pics/</loc>" in sitemap and "<loc>https://wefix.pics/help</loc>" in sitemap, sitemap
    assert "privacy.html" not in sitemap, sitemap
    assert "<loc>https://wefix.pics/es/</loc>" in sitemap, sitemap
# Spanish pages are served under /es/ with Spanish text and hreflang links.
with urllib.request.urlopen(BASE+"/es/",timeout=10) as res:
    page=res.read().decode()
    assert '<html lang="es"' in page and 'hreflang="en" href="https://wefix.pics/"' in page and "Sube una foto" in page, page[:500]
try:
    urllib.request.urlopen(BASE+"/es/privacy.html",timeout=10)
    raise AssertionError("Untranslated legal pages have no /es/ route")
except urllib.error.HTTPError as error:
    assert error.code==404
for path in ["/privacy.html","/terms.html"]:
    with urllib.request.urlopen(BASE+path,timeout=10) as res:
        assert "noindex" in res.headers.get("X-Robots-Tag",""), path
print("WEFIX_PUBLIC_FILE_PARITY=PASS")
