#!/usr/bin/env python3
"""Checks that a YouTube video actually plays through a private copy of BYTE. One visit, muted.
Usage: video.py [--root DIR] [--transport libcurl|epoxy] [--url URL]"""
import argparse, os, shutil, subprocess, tempfile, time
from playwright.sync_api import sync_playwright
ap = argparse.ArgumentParser(); ap.add_argument("--root", default=os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))
ap.add_argument("--transport", default="libcurl"); ap.add_argument("--url", default="https://www.youtube.com/watch?v=jNQXAC9IVRw"); ap.add_argument("--port", type=int, default=8978); ap.add_argument("--shot", default="")
a = ap.parse_args(); NODE = os.path.expanduser("~/.local/node/bin/node"); data = tempfile.mkdtemp(prefix="byte-video-")
srv = subprocess.Popen([NODE, "server.js"], cwd=a.root, env=dict(os.environ, PORT=str(a.port), ADMIN_PORT=str(a.port + 1), GAMES_PORT=str(a.port + 2), BYTE_DATA=data, PROXY_PASSWORD=""), stdout=subprocess.DEVNULL, stderr=subprocess.STDOUT); time.sleep(1.8)
try:
    with sync_playwright() as p:
        b = p.chromium.launch(channel="chrome", headless=True, args=["--mute-audio", "--autoplay-policy=no-user-gesture-required", "--use-gl=swiftshader", "--enable-unsafe-swiftshader"])
        pg = b.new_page(viewport={"width": 1366, "height": 860}); logs = []
        pg.on("console", lambda m: logs.append(m.text[:170].replace("\n", " ")) if m.type == "error" else None)
        pg.goto(f"http://127.0.0.1:{a.port}/browse"); pg.wait_for_timeout(1500)
        pg.evaluate("t => { try { localStorage.setItem('byte:transport', JSON.stringify(t)); localStorage.setItem('lb:transport', JSON.stringify(t)); } catch (e) {} if (window.store && store.set) store.set('transport', t); }", a.transport)
        pg.reload(); pg.wait_for_timeout(3500)
        print("engine:", pg.evaluate("engine"), "| transport:", pg.evaluate("typeof transportKind === 'string' ? transportKind : (window.store ? store.get('transport') : '?')"))
        pg.evaluate("u => navigate(active, u)", a.url); best = {}
        for i in range(14):
            pg.wait_for_timeout(2500)
            try: st = pg.evaluate("(() => { const d = active.frame.contentDocument, v = d.querySelector('video'); if (v && v.paused && v.readyState > 1) { v.muted = true; v.play().catch(() => {}); } return v ? { t: +v.currentTime.toFixed(1), ready: v.readyState, paused: v.paused, w: v.videoWidth, err: v.error ? v.error.code : 0, title: d.title.slice(0, 40) } : { novideo: d.title.slice(0, 40), text: d.body ? d.body.innerText.slice(0, 80) : '' }; })()")
            except Exception as e: st = {"error": str(e)[:100]}
            print(f"  {2.5 * (i + 1):>4.1f}s {st}", flush=True)
            if st.get("t", 0) > best.get("t", 0): best = st
            if st.get("t", 0) >= 4: break
        print("PLAYS" if best.get("t", 0) >= 2 else "DOES NOT PLAY", best)
        errs = [l for l in dict.fromkeys(logs) if "404" not in l]; print(f"{len(errs)} distinct errors"); [print("   !", e) for e in errs[:6]]
        if a.shot: pg.screenshot(path=a.shot)
        b.close()
finally:
    srv.terminate()
    try: srv.wait(timeout=5)
    except Exception: srv.kill()
    shutil.rmtree(data, ignore_errors=True)
