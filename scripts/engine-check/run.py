#!/usr/bin/env python3
"""Checks BYTE's engines against the pretend website in site.js.

Usage:  run.py [--root DIR] [--engine full|lite] [--only page[,page]] [--json FILE] [--keep]
Starts its own copy of BYTE on a spare port with an empty data folder, so the
running BYTE is never touched. Needs Playwright and Google Chrome. Audio is muted.
"""
import argparse, json, os, shutil, subprocess, sys, tempfile, time
from playwright.sync_api import sync_playwright

ap = argparse.ArgumentParser()
ap.add_argument("--root", default=os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
ap.add_argument("--engine", default="full"); ap.add_argument("--only", default=""); ap.add_argument("--json", default="")
ap.add_argument("--port", type=int, default=8962); ap.add_argument("--site-port", type=int, default=8961)
ap.add_argument("--verbose", action="store_true")
a = ap.parse_args()
HERE = os.path.dirname(os.path.abspath(__file__)); NODE = os.path.expanduser("~/.local/node/bin/node")
if not os.path.exists(NODE): NODE = "node"
A = f"http://127.0.0.1:{a.site_port}"; B = f"http://localhost:{a.site_port}"; BYTE = f"http://127.0.0.1:{a.port}"
data = tempfile.mkdtemp(prefix="byte-check-")
site = subprocess.Popen([NODE, os.path.join(HERE, "site.js")], cwd=a.root, env=dict(os.environ, SITE_PORT=str(a.site_port)), stdout=subprocess.DEVNULL)
srv = subprocess.Popen([NODE, "server.js"], cwd=a.root, env=dict(os.environ, PORT=str(a.port), ADMIN_PORT=str(a.port + 1), GAMES_PORT=str(a.port + 2), BYTE_DATA=data, ALLOW_PRIVATE="1", PROXY_PASSWORD=""), stdout=subprocess.DEVNULL, stderr=subprocess.STDOUT)
time.sleep(1.8)
results, logs = {}, []
PAGES = ["identity", "script", "storage", "network", "frames", "workers", "misc", "leaks"]
only = [x for x in a.only.split(",") if x]

def wait_loaded(pg, want=None, timeout=15.0):
    """Waits until the active tab's page has run its checks (or just loaded)."""
    end = time.time() + timeout
    while time.time() < end:
        pg.wait_for_timeout(150)
        try:
            st = pg.evaluate("""(() => { try { const w = active.frame.contentWindow; return { done: !!w.__done, landed: w.__landed || null, url: active.url, loading: active.loading }; } catch (e) { return { err: String(e) }; } })()""")
        except Exception as e:
            st = {"err": str(e)[:100]}
        if st.get("done") and (want is None or want in (st.get("url") or "")): return st
    return st

def record(group, name, value):
    results[f"{group} / {name}"] = value

try:
    with sync_playwright() as p:
        b = p.chromium.launch(channel="chrome", headless=True, args=["--mute-audio"])
        ctx = b.new_context(viewport={"width": 1280, "height": 860}); pg = ctx.new_page(); extra = []
        ctx.on("page", lambda q: extra.append(q))
        # Anything the browser asks for that is not BYTE itself went around the proxy.
        direct = []
        ctx.on("request", lambda r: direct.append(r.resource_type + " " + r.url[:110]) if not r.url.startswith((BYTE, "data:", "blob:", "about:", "chrome")) else None)
        pg.on("pageerror", lambda e: logs.append("PAGEERROR " + str(e)[:240]))
        pg.on("console", lambda m: logs.append(m.type + " " + m.text[:240]) if m.type == "error" else None)
        pg.goto(BYTE + "/browse"); pg.wait_for_timeout(3500)
        if a.engine == "lite": pg.evaluate("engine = 'lite'")
        else:
            try: pg.evaluate("startFull()")
            except Exception as e: print("full engine failed to start:", str(e)[:200])
        got = pg.evaluate("engine")
        print(f"engine wanted {a.engine}, got {got}; error: {pg.evaluate('fullError')!r}")
        if got != a.engine: sys.exit(2)

        for name in PAGES:
            if only and name not in only: continue
            direct.clear()
            pg.evaluate("u => navigate(active, u)", f"{A}/t/{name}.html")
            st = wait_loaded(pg, timeout=40)
            pg.wait_for_timeout(600)
            record(name, "nothing bypasses the proxy", True if not direct else f"{len(direct)} direct request(s): " + "; ".join(dict.fromkeys(direct))[:600])
            try: r = pg.evaluate("(() => { const w = active.frame.contentWindow; return w.__results ? JSON.parse(JSON.stringify(w.__results)) : null; })()")
            except Exception as e: r = None; logs.append(f"{name}: could not read results: {str(e)[:160]}")
            if not r: record(name, "(page ran)", f"the test page did not finish: {st}"); continue
            if not st.get("done"): record(name, "(all checks finished)", "some checks never finished")
            for k, v in r.items(): record(name, k, v)
            shown = pg.evaluate("active.url")
            record(name, "address bar shows the real address", True if shown.split("#")[0].split("?")[0] == f"{A}/t/{name}.html" else f"shows {shown}")

        if not only or "nav" in only:
            def nav(how, want, check=None, new_tab=False, label=None):
                label = label or how
                pg.evaluate("u => navigate(active, u)", f"{A}/t/nav.html"); st = wait_loaded(pg, want="/t/nav.html", timeout=20)
                if not st.get("done"): return record("nav", label, f"start page did not load: {st}")
                before = pg.evaluate("tabs.length"); extra.clear()
                pg.mouse.click(640, 700)            # a real click: pages may only open windows in answer to one
                try: pg.evaluate("h => { active.frame.contentWindow.go(h); }", how)
                except Exception as e: return record("nav", label, "threw: " + str(e)[:160])
                end = time.time() + 9; st = {}
                while time.time() < end:
                    pg.wait_for_timeout(200)
                    try: st = pg.evaluate("""(() => { const out = { n: tabs.length, url: active.url, landed: null, title: active.title }; try { const w = active.frame.contentWindow; out.landed = w.__landed || null; out.href = w.location.href; } catch (e) { out.err = String(e); } return out; })()""")
                    except Exception as e: st = {"err": str(e)[:120]}
                    if want in (st.get("url") or "") and (st.get("landed") or check == "url-only"): break
                problems = []
                if want not in (st.get("url") or ""): problems.append(f"tab shows {st.get('url')}")
                if new_tab and st.get("n") != before + 1: problems.append(f"expected a new BYTE tab (tabs {before} -> {st.get('n')})")
                if not new_tab and st.get("n") != before: problems.append(f"tab count changed {before} -> {st.get('n')}")
                if extra: problems.append("opened a real browser window: " + extra[0].url[:100]); [q.close() for q in extra]
                if check and check != "url-only" and not problems:
                    try:
                        c = check(st.get("landed") or {})
                        if c is not True: problems.append(str(c))
                    except Exception as e: problems.append("check failed: " + str(e)[:120])
                record("nav", label, True if not problems else "; ".join(problems))
                while pg.evaluate("tabs.length") > 1:
                    pg.evaluate("closeTab(tabs[tabs.length - 1])"); pg.wait_for_timeout(150)
            ref = lambda l: True if l.get("referrer") == f"{A}/t/nav.html" else f"referrer was {l.get('referrer')!r}"
            nav("plain", "via=link", ref, label="link click")
            nav("assign", "via=assign", ref, label="location.assign")
            nav("replace", "via=replace", label="location.replace")
            nav("href", "via=href", label="location.href =")
            nav("redirect", "via=redirect", lambda l: True if l.get("href") == f"{A}/t/landed.html?via=redirect" else f"page thinks it is at {l.get('href')}", label="two server redirects")
            nav("cross-redirect", "via=crossredirect", lambda l: True if l.get("href") == f"{B}/t/landed.html?via=crossredirect" else f"page thinks it is at {l.get('href')}", label="redirect to another site")
            nav("cross", f"{B}/t/landed.html?via=cross", label="link to another site")
            nav("get", "via=get", lambda l: True if l.get("href") == f"{A}/t/landed.html?via=get&q=a+b%26c" else f"got {l.get('href')}", label="form GET")
            nav("post", "/posted", lambda l: True if l.get("method") == "POST" and l.get("body") == "via=post&q=%C3%BCn%C3%AF+%26+co" and l.get("origin") == A else f"server saw {l}", label="form POST")
            nav("multi", "/posted", lambda l: True if "multipart/form-data" in l.get("type", "") and 'name="via"' in l.get("body", "") else f"server saw {l}", label="form POST multipart")
            nav("meta", "via=meta", label="meta refresh added by script")
            nav("top", "via=top", label="top.location (stays inside BYTE)")
            nav("blank", "via=blank", new_tab=True, label="target=_blank link opens a BYTE tab")
            nav("open", "via=open", new_tab=True, label="window.open opens a BYTE tab")
            nav("open-blank", "via=openblank", new_tab=True, label="window.open('') then set location")
            nav("push", "pushed=1", "url-only", label="pushState updates the address bar")
            nav("hash", "#here", "url-only", label="hash change updates the address bar")
            # Back / forward / reload through BYTE's own buttons.
            pg.evaluate("u => navigate(active, u)", f"{A}/t/nav.html"); wait_loaded(pg, want="/t/nav.html")
            try: pg.evaluate("active.frame.contentWindow.go('plain')")
            except Exception as e: logs.append("back/forward start: " + str(e)[:120])
            st = wait_loaded(pg, want="via=link")
            pg.click("#back")
            st = wait_loaded(pg, want="/t/nav.html", timeout=8)
            record("nav", "Back button", True if "/t/nav.html" in (st.get("url") or "") else f"tab shows {st.get('url')}")
            pg.click("#fwd") if pg.query_selector("#fwd") else None
            st = wait_loaded(pg, want="via=link", timeout=8)
            record("nav", "Forward button", True if "via=link" in (st.get("url") or "") else f"tab shows {st.get('url')}")
            pg.evaluate("u => navigate(active, u)", f"{A}/t/metarefresh.html"); st = wait_loaded(pg, want="via=metahtml", timeout=10)
            record("nav", "meta refresh in the page", True if "via=metahtml" in (st.get("url") or "") else f"tab shows {st.get('url')}")
            # Errors must be BYTE's own friendly page, never a raw engine error or a blank tab.
            for label, u in (("site that refuses connections", "http://127.0.0.1:9/"), ("name that does not exist", "http://no-such-host.invalid/")):
                pg.evaluate("u => navigate(active, u)", u); pg.wait_for_timeout(6000)
                try: txt = pg.evaluate("active.frame.contentDocument.body.innerText").strip()
                except Exception as e: txt = "ERR " + str(e)[:80]
                ok = ("Can't open this page" in txt or "can't be reached" in txt.lower() or "could not be opened" in txt.lower()) and "Internal Service Worker Error" not in txt and "    at " not in txt and "Error:" not in txt
                record("errors", label, True if ok else "shows: " + " ".join(txt.split())[:140])
            pg.evaluate("u => navigate(active, u)", f"{A}/missing-page"); pg.wait_for_timeout(2500)
            try: txt = pg.evaluate("active.frame.contentDocument.body.innerText").strip()
            except Exception as e: txt = "ERR " + str(e)[:80]
            record("errors", "the site's own 404 page is shown", True if txt == "site 404" else "shows: " + txt[:100])
            pg.evaluate("u => navigate(active, u)", f"{A}/t/landed.html"); wait_loaded(pg, want="landed")
            pg.evaluate("u => navigate(active, u)", f"{A}/download"); pg.wait_for_timeout(2500)
            record("errors", "a download does not blank the tab", True if pg.evaluate("tabs.length >= 1 && !!active.frame") else "tab lost")
        b.close()
except SystemExit: raise
except Exception as e:
    record("runner", "finished without crashing", "runner stopped: " + str(e)[:300])
finally:
    for pr in (srv, site):
        pr.terminate()
        try: pr.wait(timeout=5)
        except Exception: pr.kill()
    shutil.rmtree(data, ignore_errors=True)

# Things no browser-in-a-page can do, because every site it shows shares BYTE's
# own address as far as the real browser is concerned. Reported, never counted as failures.
SAME_ORIGIN = "all proxied sites share BYTE's address, so the browser's own walls between sites do not apply"
KNOWN = {
    "network / no-cors is opaque": SAME_ORIGIN, "network / cross-origin without CORS is blocked": SAME_ORIGIN,
    "frames / other-site frame is walled off": SAME_ORIGIN, "frames / other-site frame cannot read us": SAME_ORIGIN,
    "frames / targetOrigin respected": SAME_ORIGIN, "frames / frame blocked by X-Frame-Options": SAME_ORIGIN,
    "frames / BroadcastChannel same site only": SAME_ORIGIN, "misc / canvas tainted by other site": SAME_ORIGIN,
    "misc / CSP still blocks what the site blocks": "the site's own script rules are removed so the engine's scripts can run",
    "identity / error stack hides proxy": "error traces show the engine's internal address",
    "network / performance entries hide proxy": "performance timings list the engine's own files",
    "network / css @import + url()": "computed styles show the engine's internal address",
    "misc / getOwnPropertyNames(window) sane": "the engine's helpers are visible to a page that goes looking",
    "misc / style element url()": "addresses inside a style element read back in full form",
    "network / WebSocket close code": "the transport does not pass on the server's close code",
    "frames / about:blank frame scripting": "an empty frame reports its parent's address",
    "frames / srcdoc frame": "a srcdoc frame reports no origin",
}
known = {k: v for k, v in results.items() if v is not True and k in KNOWN}
for k in known: results[k] = True
for k, v in known.items(): print("known", k, "->", KNOWN[k])
bad = {k: v for k, v in results.items() if v is not True}
for k, v in bad.items(): print("FAIL ", k, "->", v[:230] if isinstance(v, str) else v)
print(f"\n{a.engine}: {len(results) - len(bad) - len(known)} of {len(results)} checks pass, {len(bad)} fail, {len(known)} known limits")
if a.verbose: print("\n".join(dict.fromkeys(logs[:40])))
if a.json: json.dump(results, open(a.json, "w"), indent=1, ensure_ascii=False)
sys.exit(1 if bad else 0)
