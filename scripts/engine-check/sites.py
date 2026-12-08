#!/usr/bin/env python3
"""Loads a short list of real sites once each through a private copy of BYTE and reports what happened.

Usage: sites.py [--root DIR] [--engine full|lite] [--json FILE] [--shots DIR] [url ...]
One visit per site, a pause between sites: this is a spot check, not a load test. Audio is muted.
"""
import argparse, json, os, shutil, subprocess, sys, tempfile, time
from playwright.sync_api import sync_playwright
ap = argparse.ArgumentParser(); ap.add_argument("--root", default=os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
ap.add_argument("--engine", default="full"); ap.add_argument("--json", default=""); ap.add_argument("--shots", default=""); ap.add_argument("--port", type=int, default=8975); ap.add_argument("urls", nargs="*")
a = ap.parse_args()
SITES = a.urls or ["https://example.com/", "https://en.wikipedia.org/wiki/Cat", "https://duckduckgo.com/?q=weather", "https://www.google.com/search?q=cats", "https://www.bing.com/search?q=cats",
    "https://github.com/torvalds/linux", "https://www.reddit.com/r/aww/", "https://www.youtube.com/", "https://discord.com/login", "https://play.geforcenow.com/",
    "https://www.twitch.tv/", "https://www.crazygames.com/", "https://news.ycombinator.com/", "https://www.npmjs.com/package/react", "https://stackoverflow.com/questions"]
NODE = os.path.expanduser("~/.local/node/bin/node"); data = tempfile.mkdtemp(prefix="byte-sites-")
srv = subprocess.Popen([NODE, "server.js"], cwd=a.root, env=dict(os.environ, PORT=str(a.port), ADMIN_PORT=str(a.port + 1), GAMES_PORT=str(a.port + 2), BYTE_DATA=data, PROXY_PASSWORD=""), stdout=subprocess.DEVNULL, stderr=subprocess.STDOUT); time.sleep(1.8)
out = []
try:
    with sync_playwright() as p:
        b = p.chromium.launch(channel="chrome", headless=True, args=["--mute-audio", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"])
        ctx = b.new_context(viewport={"width": 1366, "height": 860}); pg = ctx.new_page(); logs = []; extra = []
        ctx.on("page", lambda q: extra.append(q.url))
        pg.on("pageerror", lambda e: logs.append("PAGEERROR " + str(e)[:200])); pg.on("console", lambda m: logs.append(m.text[:200]) if m.type == "error" else None)
        pg.goto(f"http://127.0.0.1:{a.port}/browse"); pg.wait_for_timeout(3500)
        if a.engine == "lite": pg.evaluate("engine = 'lite'")
        else: pg.evaluate("startFull().catch(() => {})"); pg.wait_for_timeout(500)
        print("engine:", pg.evaluate("engine"), pg.evaluate("fullError"))
        for i, u in enumerate(SITES):
            logs.clear(); t0 = time.time(); pg.evaluate("u => navigate(active, u)", u)
            for _ in range(100):
                pg.wait_for_timeout(250)
                if not pg.evaluate("active.loading") and time.time() - t0 > 1.5: break
            loaded = time.time() - t0; pg.wait_for_timeout(4000)
            try: info = pg.evaluate("""(() => { const d = active.frame.contentDocument, w = active.frame.contentWindow; const imgs = [...d.images]; return { kind: active.kind, shown: active.url, title: d.title.slice(0, 60), text: d.body ? d.body.innerText.length : 0, imgs: imgs.filter(i => i.complete && i.naturalWidth > 0).length, imgsTotal: imgs.length, broken: imgs.filter(i => i.complete && !i.naturalWidth && i.currentSrc).length, els: d.getElementsByTagName('*').length, frames: d.getElementsByTagName('iframe').length, head: d.body ? d.body.innerText.replace(/\\s+/g, ' ').slice(0, 90) : '' }; })()""")
            except Exception as e: info = {"error": str(e)[:160]}
            errs = [l for l in dict.fromkeys(logs) if "404 (Not Found)" not in l and "favicon" not in l]
            info.update(url=u, seconds=round(loaded, 1), errors=len(errs), pageerrors=[l for l in errs if l.startswith("PAGEERROR")][:3], sample=errs[:3], escaped=list(extra)); extra.clear(); out.append(info)
            print(f"{u}\n   {info.get('seconds')}s kind={info.get('kind')} title={info.get('title')!r} text={info.get('text')} imgs={info.get('imgs')}/{info.get('imgsTotal')} broken={info.get('broken')} els={info.get('els')} errors={info.get('errors')} shown={str(info.get('shown'))[:70]}\n   says: {info.get('head')!r}" + (f"\n   ERROR {info['error']}" if info.get("error") else "") + "".join(f"\n   ! {e[:170]}" for e in info["pageerrors"]), flush=True)
            if a.shots: os.makedirs(a.shots, exist_ok=True); pg.screenshot(path=os.path.join(a.shots, f"{i:02d}.png"))
            pg.wait_for_timeout(1500)
        b.close()
finally:
    srv.terminate()
    try: srv.wait(timeout=5)
    except Exception: srv.kill()
    shutil.rmtree(data, ignore_errors=True)
if a.json: json.dump(out, open(a.json, "w"), indent=1)
