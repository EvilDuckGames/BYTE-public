"""Server rewrite: sign-in plumbing checked against a pretend site (no real accounts).

Starts a throwaway BYTE and a small local site, then in headless Chrome with
Server rewrite selected checks: a sign-in request carries the site's own
address (not BYTE's), pop-ups become BYTE tabs that can talk to the page that
opened them, messages are checked against the real sites, "open in this window"
stays in the tab, and neither Full engine file is requested.

  python3 scripts/check-server-rewrite.py [--geforce]

--geforce also opens the signed-out GeForce NOW app, presses Get In and expects
NVIDIA's sign-in form. Nothing is typed, no consent prompt is answered.
"""
import os, subprocess, sys, tempfile, threading, time, urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
NODE = os.path.expanduser('~/.local/node/bin/node')
PORT, SITE_PORT = 18920, 18921
B, SITE = f'http://127.0.0.1:{PORT}', f'http://127.0.0.1:{SITE_PORT}'
seen = []

PAGES = {
    '/': """<!doctype html><title>start</title>
<button id=pop onclick="w=window.open('/popup.html','signin','width=400,height=500')">pop</button>
<button id=blank onclick="w=window.open('','_blank');w.location.href=SITE+'/popup.html'">blank</button>
<button id=self onclick="window.open('/landed.html','_self')">self</button>
<button id=auth onclick="location.href='/authorize?client_id=abc&redirect_uri='+encodeURIComponent(location.origin+'/callback.html')">auth</button>
<a id=newtab href="/landed.html" target="_blank">new tab</a>
<script>var SITE='__SITE__', w=null, got=[];
addEventListener('message',e=>{ if(e.data&&e.data.from==='popup'){ got.push({origin:e.origin, sameWin:e.source===w, data:e.data}); document.title='got '+got.length; } });</script>""",
    '/popup.html': """<!doctype html><title>popup</title><script>var SITE='__SITE__';
var info={from:'popup', hasOpener:!!window.opener, referrer:document.referrer, framed:window.frameElement!==null, parentIsSelf:window.parent===window};
if(window.opener){ opener.postMessage({from:'popup', wrong:true}, 'https://wrong.example'); opener.postMessage(info, SITE); }
addEventListener('message',e=>{ if(e.data==='close') window.close(); });
if(window.opener) opener.postMessage({from:'popup', ready:true}, '*');</script>popup""",
    '/landed.html': "<!doctype html><title>landed</title>landed",
    '/callback.html': "<!doctype html><title>callback</title><script>document.title='callback '+new URL(location.href).searchParams.get('code')</script>",
}


class Site(BaseHTTPRequestHandler):
    def log_message(self, *a): pass

    def do_GET(self):
        seen.append(self.path)
        path = self.path.split('?')[0]
        if path == '/authorize':
            # Like a sign-in server: only the registered address is accepted.
            from urllib.parse import parse_qs, urlsplit
            uri = parse_qs(urlsplit(self.path).query).get('redirect_uri', [''])[0]
            if uri != SITE + '/callback.html':
                self.send_response(400); self.send_header('content-type', 'application/json'); self.end_headers()
                return self.wfile.write(b'{"error":"invalid_request","error_description":"invalid redirect_uri"}')
            self.send_response(302); self.send_header('location', uri + '?code=c123'); self.end_headers(); return
        body = PAGES.get(path)
        if body is None:
            self.send_response(404); self.end_headers(); return
        self.send_response(200); self.send_header('content-type', 'text/html; charset=utf-8'); self.end_headers()
        self.wfile.write(body.replace('__SITE__', SITE).encode())


def main():
    site = ThreadingHTTPServer(('127.0.0.1', SITE_PORT), Site)
    threading.Thread(target=site.serve_forever, daemon=True).start()
    env = dict(os.environ, PORT=str(PORT), ADMIN_PORT='0', GAMES_PORT='0', ALLOW_PRIVATE='1', BYTE_DATA=tempfile.mkdtemp(prefix='byte-check-'))
    byte = subprocess.Popen([NODE, 'server.js'], cwd=ROOT, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    failed = []

    def check(name, ok, detail=''):
        print(('PASS: ' if ok else 'FAIL: ') + name + (f'  [{detail}]' if detail and not ok else ''), flush=True)
        if not ok: failed.append(name)

    try:
        for _ in range(50):
            try: urllib.request.urlopen(B + '/browse', timeout=1); break
            except Exception: time.sleep(0.2)
        with sync_playwright() as p:
            browser = p.chromium.launch(channel='chrome', headless=True, args=['--mute-audio'])
            ctx = browser.new_context(viewport={'width': 1280, 'height': 800})
            ctx.add_init_script("if (location.pathname === '/browse') localStorage.setItem('byte:settings', JSON.stringify({browseMode:'server', background:'static'}));")
            pg = ctx.new_page(); reqs = []; outside = []
            ctx.on('request', lambda r: reqs.append(r.url))
            ctx.on('page', lambda q: outside.append(q.url))
            pg.goto(B + '/browse'); pg.wait_for_selector('#homeAddr')
            doc = "active.frame.contentDocument"

            def open_site():
                pg.evaluate(f"navigate(active, '{SITE}/')")
                pg.wait_for_function(f"active.kind === 'lite' && active.frame && {doc} && {doc}.title === 'start'", timeout=15000)
                pg.wait_for_timeout(2000)     # the tab’s reveal animation: a click lands on the page only after it

            def click(sel):               # a real click, so the page has the "someone clicked" permission pop-ups need
                box = pg.evaluate(f"(() => {{ const f = active.frame.getBoundingClientRect(), r = {doc}.querySelector('{sel}').getBoundingClientRect(); return [f.x + r.x + r.width / 2, f.y + r.y + r.height / 2]; }})()")
                pg.mouse.click(box[0], box[1])

            # 1. sign-in request: the site receives its own address, and the way back works
            open_site(); click('#auth')
            pg.wait_for_function(f"{doc} && /^callback /.test({doc}.title)", timeout=15000)
            auth = [u for u in seen if u.startswith('/authorize')]
            check('sign-in request carries the site’s own return address', bool(auth) and ('redirect_uri=' + SITE.replace(':', '%3A').replace('/', '%2F')) in auth[-1], str(auth))
            check('the return page loads in the same tab with the code', pg.evaluate(f"{doc}.title") == 'callback c123' and pg.evaluate('tabs.length') == 1)

            # 2. pop-up: a BYTE tab, opener both ways, origin checks on the real sites
            open_site(); first = pg.evaluate('active.id'); click('#pop')
            pg.wait_for_function('tabs.length === 2', timeout=10000)
            pg.wait_for_function(f"tabs.find(t => t.id === {first}).frame.contentWindow.got.length >= 2", timeout=15000)
            got = pg.evaluate(f"tabs.find(t => t.id === {first}).frame.contentWindow.got")
            info = next((g for g in got if 'hasOpener' in g['data']), None)
            check('pop-up opens as a BYTE tab and knows who opened it', bool(info) and info['data']['hasOpener'])
            check('the opening page gets the pop-up’s window back', bool(info) and info['sameWin'])
            check('messages show the sender’s real site', all(g['origin'] == SITE for g in got), str([g['origin'] for g in got]))
            check('a message addressed to another site is not delivered', not any(g['data'].get('wrong') for g in got))
            check('pop-up sees the real page as its referrer, and no frame around it', bool(info) and info['data']['referrer'].startswith(SITE) and not info['data']['framed'] and info['data']['parentIsSelf'], str(info))
            pg.evaluate(f"tabs.find(t => t.id === {first}).frame.contentWindow.w.postMessage('close', '{SITE}')")
            pg.wait_for_function('tabs.length === 1', timeout=10000)
            check('the pop-up can be closed by its page', True)

            # 3. an empty window that the page fills in afterwards
            click('#blank')
            pg.wait_for_function('tabs.length === 2', timeout=10000)
            pg.wait_for_function(f"tabs.find(t => t.id === {first}).frame.contentWindow.got.length >= 4", timeout=15000)
            check('an empty pop-up filled in later stays inside BYTE', pg.evaluate("active.kind === 'lite' && /popup\\.html$/.test(active.url)"), pg.evaluate('active.url'))
            pg.evaluate('closeTab(active)')

            # 4. "open in this window" and a new-tab link
            open_site(); click('#self')
            pg.wait_for_function(f"{doc} && {doc}.title === 'landed'", timeout=10000)
            check('window.open(…, "_self") navigates the same tab', pg.evaluate('tabs.length') == 1)
            open_site(); click('#newtab')
            pg.wait_for_function("tabs.length === 2 && active.frame && active.frame.contentDocument && active.frame.contentDocument.title === 'landed'", timeout=10000)
            check('a link meant for a new tab opens a BYTE tab', True)
            pg.evaluate('closeTab(active)')

            # 5. ordinary site, and nothing from the Full engine
            pg.evaluate("navigate(active, 'https://example.com/')")
            pg.wait_for_function(f"active.kind === 'lite' && {doc} && {doc}.title === 'Example Domain'", timeout=30000)
            check('example.com opens', True)

            if '--geforce' in sys.argv[1:]:
                pg.evaluate("navigate(active, 'https://play.geforcenow.com/')")
                pg.wait_for_function(f"active.kind === 'lite' && {doc} && !!{doc}.querySelector('#getInButton')", timeout=45000)
                pg.wait_for_timeout(4000)
                pg.evaluate(f"{doc}.querySelector('#getInButton').click()")
                try:
                    pg.wait_for_function(f"/^https:\\/\\/login\\.nvgs\\.nvidia\\.com\\//.test(active.url) && !!{doc}.querySelector('input[type=email], input[name*=email i]')", timeout=45000)
                    ok = True
                except Exception:
                    ok = False
                text = pg.evaluate(f"{doc}.body ? {doc}.body.innerText.slice(0, 200) : ''")
                check('GeForce NOW: Get In reaches NVIDIA’s sign-in form in a Server rewrite tab', ok and pg.evaluate("active.kind") == 'lite' and pg.evaluate('tabs.length') == 1, pg.evaluate('active.url')[:120] + ' | ' + text)
                check('GeForce NOW: no “invalid redirect” answer', 'invalid redirect' not in text.lower())

            engine = [u for u in reqs if '/scram/' in u or '/sjc/' in u or '/wisp/' in u]
            direct = [u for u in reqs if not u.startswith(B) and not u.startswith(('data:', 'blob:', 'about:'))]
            check('neither Full engine file was requested', not engine, str(engine[:3]))
            check('every request went through BYTE', not direct, str(direct[:3]))
            check('no browser window opened outside BYTE', len(outside) <= 1, str(outside))
            browser.close()
    finally:
        byte.terminate(); site.shutdown()
    print(f"\n{'FAILED: ' + ', '.join(failed) if failed else 'All checks passed.'}")
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
