#!/usr/bin/env python3
"""Build the standalone page from source. Regenerates it every time from
   app2.jsx + mini.js rather than splicing into the previous output."""
import os, re, shutil, subprocess, sys

HERE = os.path.dirname(os.path.abspath(__file__))
SRC = sys.argv[1] if len(sys.argv) > 1 else "app2.jsx"
# the output name follows the VERSION constant in the source, so a version bump
# in one place names the page and nobody edits this file to ship a build
_m = re.search(r'const VERSION = "(v\d+)"', open(os.path.join(HERE, SRC)).read())
OUT = "/mnt/user-data/outputs/reading-the-eeg-%s.html" % (_m.group(1) if _m else "build")

build = os.path.join(HERE, "_bundle")
shutil.rmtree(build, ignore_errors=True)
os.makedirs(build)
shutil.copy(os.path.join(HERE, SRC), os.path.join(build, "app.tsx"))
# v32: the compiler emits something even from a source it cannot parse, and what it emits can parse and run with a
# module quietly damaged (a list of points left open did exactly that). So its syntax errors, the TS1000s, stop the build.
_d = subprocess.run(["tsc", "--noEmit", "--jsx", "preserve", "--skipLibCheck", os.path.join(build, "app.tsx")], capture_output=True, text=True)
_syn = [l for l in (_d.stdout + _d.stderr).split("\n") if re.search(r"error TS1\d{3}:", l)]
if _syn:
    sys.exit("build failed: the app source does not parse: " + _syn[0][:300])
subprocess.run(["tsc", os.path.join(build, "app.tsx"), "--jsx", "react", "--target", "es2018",
                "--module", "esnext", "--outDir", build, "--skipLibCheck"], capture_output=True)
js_path = os.path.join(build, "app.js")
if not os.path.exists(js_path):
    sys.exit("tsc emitted nothing")

js = open(js_path).read()
js = js.replace('import React, { useState, useEffect, useRef, useCallback } from "react";',
                "const { useState, useEffect, useRef, useCallback } = React;")
js = js.replace("export default function Root", "function Root")
js = js.replace("export function App", "function App")
js = js.replace("export ", "")
for bad in ("import ", "export "):
    if re.search(r"^\s*" + bad, js, re.M):
        sys.exit("build failed: module syntax left in the bundle")
if re.search(r"<[A-Z][A-Za-z]*[\s/>]", js):
    sys.exit("build failed: untransformed JSX left in the bundle")
# v32: the compiler emits something even from a source it could not parse, and the page then fails to start.
# So the script is parsed here, and a build that would not start is not written.
_chk = os.path.join(build, "check.js")
open(_chk, "w", encoding="utf8").write(js)
_r = subprocess.run(["node", "--check", _chk], capture_output=True, text=True)
if _r.returncode != 0:
    sys.exit("build failed: the app script does not parse: " + _r.stderr[:400])

mini = open(os.path.join(HERE, "mini.js")).read()

SHIM = """
if (!window.storage) {
  window.storage = {
    get: function (k) {
      return new Promise(function (res, rej) {
        var v = null;
        try { v = localStorage.getItem(k); } catch (e) { rej(e); return; }
        if (v === null) rej(new Error("not found")); else res({ key: k, value: v });
      });
    },
    set: function (k, v) {
      return new Promise(function (res, rej) {
        try { localStorage.setItem(k, v); res({ key: k, value: v }); } catch (e) { rej(e); }
      });
    }
  };
}
"""

MOUNT = """
(function () {
  var root = document.getElementById("root");
  var reported = false;
  function report(what, detail) {
    if (reported) return;
    reported = true;
    var diag = ["where: " + what,
      "renderer loaded: " + (typeof React !== "undefined" && !!React.createElement),
      "mount loaded: " + (typeof ReactDOM !== "undefined" && !!ReactDOM.createRoot),
      "app loaded: " + (typeof Root === "function"),
      "page bytes: " + (document.documentElement.outerHTML.length),
      "detail: " + String(detail || "none")].join("\\n");
    root.innerHTML = '<div class="boot"><b>The programme did not start.</b>' +
      'Nothing here is downloaded, so this is not a connection problem. Send the block below and it will say where it stopped.' +
      '<code>' + diag.replace(/[<>&]/g, "") + '</code></div>';
  }
  window.addEventListener("error", function (e) { if (!root.firstElementChild) report("uncaught error", e && e.message); });
  window.addEventListener("unhandledrejection", function (e) { if (!root.firstElementChild) report("unhandled promise", e && e.reason && e.reason.message); });
  try {
    if (typeof Root !== "function") { report("app script did not define Root", "the third script block did not finish"); return; }
    ReactDOM.createRoot(root).render(React.createElement(Root));
  } catch (e) { report("first render threw", (e && e.message) || e); return; }
  setTimeout(function () { if (!root.firstElementChild) report("rendered nothing within 1.5 s", "no error was thrown"); }, 1500);
})();
"""

# The published address, used only in link-preview metadata. Until 4 Dec 2026 this was the github.io address, which
# redirects to the one below, so a shared link carried a card that named the old address.
SITE = "https://ganeshsivasankara.com/reading-the-eeg/"
BOOT = {"bg": "#0E1116", "ink": "#F2EEE6", "dim": "#99A2AE", "warn": "#E0796E", "accent": "#F0A63C"}
ICON = ("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'%3E"
        "%3Crect width='100' height='100' fill='%23" + BOOT["bg"][1:] + "'/%3E%3Cpath d='M8 50 L22 50 L28 26 L36 74 "
        "L44 38 L50 62 L56 50 L92 50' stroke='%23" + BOOT["accent"][1:] + "' stroke-width='6' fill='none' "
        "stroke-linejoin='round'/%3E%3C/svg%3E")

# v32: the count in the description is taken from the source, so a new module cannot leave it stale again
_WORDS = "zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty twenty-one twenty-two twenty-three twenty-four".split()
_n_mod = len(re.findall(r'^\s*n: "\d\d", id: "', open(os.path.join(HERE, SRC), encoding="utf8").read(), re.M))
if not 10 <= _n_mod < len(_WORDS):
    sys.exit("build failed: could not count the modules in the source")
DESC = ("A teaching instrument on the raw EEG and the density spectral array for anaesthetists. A basics primer, "
        + _WORDS[_n_mod] + " modules and drills. Waveforms are synthesised, beside recordings from real patients.")

# v32: the page keeps a copy of itself on the device so that it opens without a signal. The worker that does it is
# sw.js, beside index.html. It is registered only where the page is at its own address: in a secure context, not
# from a file, and not inside another page's frame (the private preview is one).
KEEP = """
(function () {
  try {
    if (!("serviceWorker" in navigator) || !window.isSecureContext || location.protocol === "file:" || window.top !== window.self) return;
    window.addEventListener("load", function () { navigator.serviceWorker.register("sw.js").catch(function () {}); });
  } catch (e) { /* a frame that may not look at its parent keeps no copy */ }
})();
"""

html = f"""<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<meta name="theme-color" content="{BOOT["bg"]}">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-status-bar-style" content="black-translucent">
<title>Reading the EEG</title>
<meta name="author" content="Dr Ganesh Sivasankara">
<meta name="description" content="{DESC}">
<link rel="apple-touch-icon" href="{ICON}">
<!-- Home-screen shell and link-preview card. These were pasted into index.html
     by hand on 8 August 2026 and a rebuild wiped them; they live here now.
     The two PNGs sit in the repository root beside index.html. -->
<meta name="mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="Reading EEG">
<link rel="apple-touch-icon" sizes="180x180" href="eeg-icon-180.png">
<link rel="icon" type="image/png" href="eeg-icon-180.png">
<meta property="og:type" content="website">
<meta property="og:site_name" content="Reading the EEG">
<meta property="og:title" content="Reading the EEG">
<meta property="og:description" content="{DESC}">
<meta property="og:url" content="{SITE}">
<meta property="og:image" content="{SITE}reading-the-eeg-card.png">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="Reading the EEG">
<meta name="twitter:image" content="{SITE}reading-the-eeg-card.png">
<style>
  html,body{{margin:0;padding:0;background:{BOOT["bg"]};-webkit-text-size-adjust:100%;}}
  #root{{min-height:100vh;box-sizing:border-box;
        padding:env(safe-area-inset-top) env(safe-area-inset-right) 0 env(safe-area-inset-left);}}
  .boot{{color:{BOOT["dim"]};font:15px/1.55 -apple-system,system-ui,sans-serif;padding:48px 22px;max-width:520px;margin:0 auto;}}
  .boot b{{color:{BOOT["ink"]};display:block;font-size:19px;margin-bottom:8px;}}
  .boot code{{color:{BOOT["warn"]};font-size:13px;display:block;margin-top:14px;white-space:pre-wrap;}}
</style>
</head>
<body>
<div id="root"></div>
<script>{SHIM}</script>
<script>
{mini}
</script>
<script>
{js}
</script>
<script>{MOUNT}</script>
<script>{KEEP}</script>
</body>
</html>
"""

os.makedirs("/mnt/user-data/outputs", exist_ok=True)
open(OUT, "w").write(html)

# A URL the page FETCHES is banned: it would send every reader's IP somewhere without them choosing to.
# (v32: the one thing the page asks its own site for is sw.js, the worker that keeps a copy of the page
# on the device. That is checked further down, with the worker itself.) A URL the
# reader can TAP is not the same thing — it opens a new tab on a deliberate
# action, and the page still needs no network at all to run. The old gate could
# not tell them apart and so banned both, which is why nothing was tappable.
RESOURCE = re.compile(
    r"""(<script[^>]+\bsrc\s*=|@import|<link[^>]+\bhref\s*=\s*["']https?:"""
    r"""|<img[^>]+\bsrc\s*=\s*["']?https?:|url\(\s*["']?https?:"""
    r"""|\bfetch\(\s*["']https?:|XMLHttpRequest|new\s+Image\(|navigator\.sendBeacon)""",
    re.I)
hit = RESOURCE.search(html)
if hit:
    sys.exit("build failed: the page fetches something: " + html[hit.start():hit.start() + 90])

# and every outbound destination that IS present must be one the reader taps
ALLOWED_PREFIXES = (
    "http://www.w3.org/2000/svg",     # an inert XML namespace, not a request
    "https://doi.org/",               # every reference and further-reading item
    "https://pedseeg.com",            # PALNET, named in Where to see real records
    "https://youtube.com/",           # the EEG for Anesthesia channel
    SITE,                             # link-preview metadata: read by LinkedIn's scraper, never fetched by the page
    "https://ganeshsivasankara.com/reading-the-clot/",       # More from the same author, on the About page
    "https://ganeshsivasankara.com/cannulation-geometry/",   # (tappable only, like every other outbound link);
    "https://ganeshsivasankara.com/how-the-ai-works/",       # at the site's address since 4 Dec 2026, as the app itself is
    "https://ganeshsivasankara.com/work.html",           # the full list of apps, on the About page
)
found = sorted(u for u in set(re.findall(r"https?://[^\"')> ]+", html))
              if not u.startswith(ALLOWED_PREFIXES))
if found:
    sys.exit("build failed: unexpected outbound destination:\n  " + "\n  ".join(found))
# The link preview names the app at the address people are sent to: one address in its three tags. The page names
# no github.io address at all: the app and the author's other apps are all given at his own site.
_card = re.findall(r'<meta (?:property|name)="(og:url|og:image|twitter:image)" content="([^"]*)">', html)
if (sorted(k for k, _ in _card) != ["og:image", "og:url", "twitter:image"] or len({re.sub(r"reading-the-eeg-card\.png$", "", v) for _, v in _card}) != 1
        or not _card[0][1].startswith("https://") or "github.io" in html):
    sys.exit("build failed: the link preview must name the app at one address, and the page must name no github.io address")

# v32, the worker. The page registers one worker and only that one; the worker holds no address of its own, answers
# only GET requests for the page and its icon in its own folder, and keeps its copy under the name the page looks for.
if len(re.findall(r"serviceWorker\.register\(", html)) != 1 or 'serviceWorker.register("sw.js")' not in html:
    sys.exit("build failed: the page must register sw.js, once, and nothing else")
# the worker's source is sw32/sw.js in the folder the page is worked on in, and sw.js beside this script in the repository
SW = next((_p for _p in (os.path.join(HERE, "sw32", "sw.js"), os.path.join(HERE, "sw.js")) if os.path.exists(_p)), None)
if SW is None:
    sys.exit("build failed: sw.js was not found beside the build script")
sw = open(SW, encoding="utf8").read()
_r = subprocess.run(["node", "--check", SW], capture_output=True, text=True)
if _r.returncode != 0:
    sys.exit("build failed: sw.js does not parse: " + _r.stderr[:300])
_m = re.search(r'const CACHE = "([a-z0-9-]+)";', sw)
if not _m or ('caches.open("%s")' % _m.group(1)) not in html:
    sys.exit("build failed: the page and sw.js do not agree on the name of the kept copy")
for _bad, _why in ((r"https?:", "holds an address"), (r"importScripts", "loads another script"), (r"\bpostMessage\b|\bsendBeacon\b|XMLHttpRequest|WebSocket", "sends something"),
                   (r"\bclients\.(?!claim\b)", "reaches into open pages")):
    if re.search(_bad, sw):
        sys.exit("build failed: sw.js " + _why)
for _need, _why in (('req.method !== "GET"', "must leave everything but GET alone"), ("url.origin !== HOME.origin", "must leave other sites alone"),
                    ("if (!key) return;", "must leave everything but the page and its icon alone"), ('n.indexOf("reading-the-eeg-") === 0', "must delete only its own old copies")):
    if _need not in sw:
        sys.exit("build failed: sw.js " + _why)
if len(re.findall(r"\bfetch\(", sw)) != 1 or "fetch(req)" not in sw:
    sys.exit("build failed: sw.js must fetch only the request it was handed")
shutil.copy(SW, "/mnt/user-data/outputs/sw.js")

outs = sorted(set(re.findall(r"https?://[^\"')> ]+", html)) - {"http://www.w3.org/2000/svg"})
print(f"built {OUT}: {round(len(html)/1024)} KB, 0 fetched resources, "
      f"{len(outs)} tappable destination(s): {', '.join(outs)}")
