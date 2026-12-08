"""Community features in a real browser: bug reporter, favorites, session recovery, shortcuts,
update notice, changelog, status page, custom-domain page.

  python3 scripts/check-community.py [part ...]     parts: report favorites session keys updates status domains

Starts a throwaway BYTE with its own empty data folder (nothing touches the real one), plus a
small pretend website, and drives headless Chrome. No real accounts, DNS or Discord.
"""
import json, os, subprocess, sys, tempfile, threading, time, urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
NODE = os.path.expanduser('~/.local/node/bin/node')
PORT, SITE_PORT = 18930, 18934
B, ADMIN, SITE = f'http://127.0.0.1:{PORT}', f'http://127.0.0.1:{PORT + 1}', f'http://127.0.0.1:{SITE_PORT}'
PW = 'check-owner-password-1'
SHOTS = os.environ.get('SHOTS')
PARTS = [a for a in sys.argv[1:] if not a.startswith('-')]
failed, ran = [], []


def check(name, ok, detail=''):
    print(('PASS: ' if ok else 'FAIL: ') + name + (f'  [{detail}]' if detail and not ok else ''), flush=True)
    ran.append(name)
    if not ok: failed.append(name)


def want(part): return not PARTS or part in PARTS


class Site(BaseHTTPRequestHandler):
    loads = {}
    down = set()

    def log_message(self, *a): pass

    def do_GET(self):
        n = self.path.strip('/').split('?')[0] or 'home'
        if n == 'launcher':
            html = open(os.path.join(ROOT, 'unpkg', 'index.html')).read().replace('https://byte.example.com', B)
            self.send_response(200); self.send_header('content-type', 'text/html; charset=utf-8'); self.end_headers(); self.wfile.write(html.encode()); return
        if n in Site.down:
            self.send_response(503); self.end_headers(); return
        self.send_response(200); self.send_header('content-type', 'text/html; charset=utf-8'); self.end_headers()
        Site.loads[n] = Site.loads.get(n, 0) + 1
        extra = '<script>addEventListener("keydown", e => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "r") { e.preventDefault(); document.title = "site game used the key"; } })</script>' if n == 'game' else ''
        self.wfile.write(f'<!doctype html><title>site {n}</title><h1>site {n}</h1><input id=box><a href="/next">next</a>{extra}'.encode())


def shot(pg, name):
    if SHOTS: pg.screenshot(path=os.path.join(SHOTS, name + '.png'))


def frame_of(pg, part, timeout=15000):
    end = time.time() + timeout / 1000
    while time.time() < end:
        for f in pg.frames:
            if part in f.url: return f
        pg.wait_for_timeout(100)
    raise RuntimeError('no frame with ' + part)


def new_ctx(browser, mode='server', size=None, extra=None):
    ctx = browser.new_context(viewport=size or {'width': 1366, 'height': 768})
    s = {'browseMode': mode, 'background': 'static'}; s.update(extra or {})
    ctx.add_init_script("if (location.pathname === '/browse' && !localStorage.getItem('byte:settings')) localStorage.setItem('byte:settings', JSON.stringify(%s));" % json.dumps(s))
    return ctx


def open_byte(ctx, errors=None):
    pg = ctx.new_page()
    if errors is not None: pg.on('pageerror', lambda e: errors.append(str(e)))
    pg.goto(B + '/browse'); ready(pg)
    return pg


def ready(pg):
    # BYTE is usable once its opening animation is gone (until then the animation takes the clicks).
    pg.wait_for_selector('#homeAddr', state='attached')
    pg.wait_for_function("typeof tabs !== 'undefined' && !!active && !document.getElementById('intro')", timeout=20000)


def owner_token():
    r = urllib.request.Request(ADMIN + '/admin/api/login', data=json.dumps({'password': PW}).encode(), headers={'x-byte-admin': '1'}, method='POST')
    return json.load(urllib.request.urlopen(r))['token']


def admin_get(token, path):
    r = urllib.request.Request(ADMIN + '/admin/api' + path, headers={'x-byte-admin': '1', 'authorization': 'Bearer ' + token})
    return json.load(urllib.request.urlopen(r))


# ------------------------------------------------------------------ parts
def part_report(browser):
    errors = []
    ctx = new_ctx(browser); pg = open_byte(ctx, errors)
    pg.evaluate(f"navigate(active, '{SITE}/broken?token=SECRET#x')")
    pg.wait_for_function("active.title === 'site broken'", timeout=20000)
    pg.click('#menuBtn'); pg.click('#menu >> text=Report a bug')
    fr = frame_of(pg, '/__byte/page/report')
    fr.wait_for_selector('#kinds button')
    check('Report a bug is in the main menu and opens a BYTE page', pg.evaluate("active.url") == 'byte://report')
    check('the form starts from the page that was open, without what follows "?"', fr.input_value('#url') == SITE + '/broken' and fr.get_attribute('[data-kind=site]', 'aria-checked') == 'true', fr.input_value('#url'))
    kinds = fr.evaluate("[...document.querySelectorAll('#kinds button')].map(b => b.dataset.kind)")
    check('four kinds of problem can be chosen', kinds == ['site', 'game', 'ui', 'other'], str(kinds))
    diag = fr.inner_text('#diag')
    check('the form shows what is sent along (version, engine, browser, type)', all(w in diag for w in ['BYTE version', 'Server rewrite', 'Chrome', 'A website']), diag)
    fr.click('#send')
    check('an empty report is not sent', 'describe' in fr.inner_text('#msg'))
    fr.fill('#text', 'The page stays white after loading.'); fr.fill('#steps', '1. open the page\n2. wait')
    shot(pg, 'report')
    pg.wait_for_timeout(1200)
    fr.click('#send'); fr.wait_for_selector('#done:not([hidden])', timeout=10000)
    check('the report is sent and confirmed', 'Reference' in fr.inner_text('#doneText'))
    token = owner_token(); got = admin_get(token, '/reports')['reports']
    r = got[0] if got else {}
    check('the owner sees it with safe details only', len(got) == 1 and r['url'] == SITE + '/broken' and r['kind'] == 'site' and r['diag']['engine'] == 'server' and 'SECRET' not in json.dumps(r), json.dumps(r)[:300])
    # the owner's review page
    ad = ctx.new_page(); ad.goto(ADMIN + '/admin/community')
    ad.wait_for_selector('#login:not([hidden])')
    check('the review page asks for sign-in first', ad.is_hidden('#app'))
    ad.evaluate(f"sessionStorage.setItem('byte:owner', '{token}')"); ad.reload(); ad.wait_for_selector('.rep')
    check('the review page lists the report', 'stays white' in ad.inner_text('#rList'))
    shot(ad, 'admin-reports')
    ad.click('.rep >> text=Mark resolved'); ad.wait_for_selector('#rNone:not([hidden])')
    check('a report can be marked resolved', admin_get(token, '/reports')['open'] == 0)
    ad.select_option('#rFilter', 'all'); ad.once('dialog', lambda d: d.accept()); ad.click('.rep >> text=Delete')
    ad.wait_for_selector('.rep', state='detached')
    check('and deleted', len(admin_get(token, '/reports')['reports']) == 0)
    # phone width, glass off
    ph = new_ctx(browser, size={'width': 390, 'height': 780}, extra={'glass': False}); p2 = open_byte(ph, errors)
    p2.evaluate("newTab('byte://report')"); f2 = frame_of(p2, '/__byte/page/report'); f2.wait_for_selector('#kinds button')
    wide = f2.evaluate("document.documentElement.scrollWidth > innerWidth + 1")
    shot(p2, 'report-phone')
    check('fits a phone screen with Liquid Glass off', not wide and p2.evaluate("document.documentElement.dataset.glass") == 'off')
    check('report: no script errors', not errors, str(errors[:3]))
    ph.close(); ctx.close()


def admin_call(token, method, path, body=None, raw=None):
    data = raw if raw is not None else (json.dumps(body).encode() if body is not None else None)
    r = urllib.request.Request(ADMIN + '/admin/api' + path, data=data, method=method, headers={'x-byte-admin': '1', 'authorization': 'Bearer ' + token, 'content-type': 'application/octet-stream' if raw is not None else 'application/json'})
    return json.load(urllib.request.urlopen(r))


def add_game(token, title):
    html = f'<!doctype html><title>{title}</title><body style="background:#123;color:#fff"><h1>{title}</h1><script>document.body.dataset.ok=1</script>'
    g = admin_call(token, 'POST', f'/games/upload?filename={title.replace(" ", "_")}.html', raw=html.encode())['game']
    admin_call(token, 'PATCH', '/games/' + g['id'], {'published': True})
    return g['id']


def heart(fr, gid, tap=False):
    # Bring the card to the middle first: BYTE's own settings button floats over the corner of the page.
    fr.evaluate("id => document.querySelector(`.card[data-id=\"${id}\"]`).scrollIntoView({ block: 'center' })", gid)
    sel = f'.card[data-id="{gid}"] .heart'
    fr.tap(sel) if tap else fr.click(sel)


def part_favorites(browser):
    errors = []
    token = owner_token()
    ids = [add_game(token, t) for t in ('Alpha Run', 'Beta Jump', 'Gamma Dash')]
    a, b, c = ids
    ctx = new_ctx(browser)
    # what an older or damaged browser store can look like: the same game twice, another shape, junk, a game that no longer exists
    messy = [a, a, {'id': b}, 42, None, 'BAD ID!', 'gone-game-1']
    ctx.add_init_script("if (!localStorage.getItem('seeded')) { localStorage.setItem('seeded', '1'); localStorage.setItem('byte:games:fav', %s); }" % json.dumps(json.dumps(messy)))
    pg = open_byte(ctx, errors)
    pg.evaluate("navigate(active, 'byte://games')"); fr = frame_of(pg, '/__byte/page/games'); fr.wait_for_selector('.card:not(.skel)')
    favs = lambda: fr.evaluate("JSON.parse(localStorage.getItem('byte:games:fav'))")
    row = lambda: fr.evaluate("[...document.querySelectorAll('#favRow .mini')].map(b => b.dataset.id)")
    check('older and damaged saved favorites still load, each game once', favs() == [a, b, 'gone-game-1'], str(favs()))
    check('a Favorites section shows them, newest first', fr.is_visible('#favSec') and row() == [b, a], str(row()))
    heart(fr, c)
    check('a game can be made a favorite', row() == [c, b, a] and fr.get_attribute(f'.card[data-id="{c}"] .heart', 'aria-pressed') == 'true', str(row()))
    heart(fr, c); heart(fr, c)
    check('tapping again and again never makes a duplicate', favs().count(c) == 1 and len(favs()) == 4, str(favs()))
    pg.reload(); ready(pg); pg.evaluate("navigate(active, 'byte://games')"); fr = frame_of(pg, '/__byte/page/games'); fr.wait_for_selector('.card:not(.skel)')
    check('favorites are kept after a reload', row() == [c, b, a], str(row()))
    heart(fr, b)
    check('a favorite can be removed', row() == [c, a] and b not in favs(), str(row()))
    shot(pg, 'favorites')
    # the Favorites view, and a game that is gone
    pg.evaluate("navigate(active, 'byte://favorites')"); fr = frame_of(pg, 'show=fav'); fr.wait_for_selector('.card:not(.skel)')
    cards = fr.evaluate("[...document.querySelectorAll('#grid .card')].map(c => c.dataset.id)")
    check('byte://favorites opens the Favorites view', pg.evaluate('active.url') == 'byte://favorites' and cards == [c, a] and fr.text_content('#allTitle') == 'Favorites', str(cards) + pg.evaluate('active.url'))
    check('a favorite that was removed from the library is skipped, with a note', '1 of your favorites is not in the library' in fr.inner_text('#favNote'))
    fr.click('#favClean')
    check('and can be cleared', favs() == [a, c] and fr.is_hidden('#favNote'), str(favs()))
    admin_call(token, 'PATCH', '/games/' + a, {'published': False})
    pg.evaluate("navigate(active, 'byte://games')"); fr = frame_of(pg, '/__byte/page/games'); fr.wait_for_selector('.card:not(.skel)')
    check('a favorite game taken down later does not break the page', row() == [c] and favs() == [a, c] and not errors, str(row()) + str(errors))
    admin_call(token, 'PATCH', '/games/' + a, {'published': True})
    # this browser refuses to store anything
    fr.evaluate("Storage.prototype.setItem = function () { throw new DOMException('full', 'QuotaExceededError'); }; 0")
    heart(fr, b)
    check('when the browser cannot save, the favorite still shows and BYTE says it will not last', b in row() and 'not saving favorites' in fr.inner_text('#favNote'), fr.inner_text('#favNote'))
    # touch screen, phone size
    ph = browser.new_context(viewport={'width': 390, 'height': 780}, has_touch=True, is_mobile=True)
    ph.add_init_script("if (location.pathname === '/browse' && !localStorage.getItem('byte:settings')) localStorage.setItem('byte:settings', JSON.stringify({browseMode:'server', background:'static'}));")
    p2 = open_byte(ph, errors); p2.evaluate("navigate(active, 'byte://games')"); f2 = frame_of(p2, '/__byte/page/games'); f2.wait_for_selector('.card:not(.skel)')
    op = f2.evaluate("getComputedStyle(document.querySelector('.card .heart')).opacity")
    heart(f2, c, True)
    shot(p2, 'favorites-phone')
    check('on a touch screen the heart is always visible and a tap works', op == '1' and f2.evaluate("JSON.parse(localStorage.getItem('byte:games:fav'))") == [c] and f2.is_visible('#favSec'), op)
    check('favorites: no script errors', not errors, str(errors[:3]))
    for g in ids: admin_call(token, 'DELETE', '/games/' + g)
    ph.close(); ctx.close()


def tab_list(pg): return pg.evaluate("tabs.map(t => [t.url, !!t.frame, !!t.asleep])")


def part_session(browser):
    errors = []
    ctx = new_ctx(browser); pg = open_byte(ctx, errors)
    # things that must survive: a bookmark, a favorite game, a setting
    pg.evaluate("localStorage.setItem('byte:games:fav', JSON.stringify(['kept-game-1']))")
    pg.evaluate(f"navigate(active, '{SITE}/one')"); pg.wait_for_function("active.title === 'site one'", timeout=20000)
    pg.evaluate("starClick()"); pg.wait_for_timeout(300); pg.keyboard.press('Escape')
    marks = pg.evaluate("localStorage.getItem('byte:bookmarks') || JSON.stringify(BM.items)")
    pg.evaluate(f"newTab('{SITE}/two?token=SECRET123&x=1')"); pg.wait_for_function("active.title === 'site two'", timeout=20000)
    pg.evaluate("newTab('byte://games')"); frame_of(pg, '/__byte/page/games')
    pg.evaluate(f"newTab('{SITE}/three?q=hello')"); pg.wait_for_function("active.title === 'site three'", timeout=20000)
    pg.evaluate("newTab()")
    pg.evaluate("show(tabs[1])"); pg.wait_for_timeout(1000)
    saved = pg.evaluate("JSON.parse(localStorage.getItem('byte:session'))")
    urls = [t['url'] for t in saved['tabs']]
    check('open tabs are saved as addresses and titles only', urls == [SITE + '/one', SITE + '/two', 'byte://games', SITE + '/three?q=hello', ''] and saved['active'] == 1 and set(saved['tabs'][0]) == {'url', 'title'}, json.dumps(saved)[:300])
    check('an address carrying a sign-in code is cut down to the page', 'SECRET123' not in json.dumps(saved))
    check('nothing about cookies or sign-ins is in the saved session', not any(w in json.dumps(saved).lower() for w in ['cookie', 'pxsid', 'password']))
    pg.reload(); ready(pg)
    pg.wait_for_function("active.title === 'site two'", timeout=20000)
    tl = tab_list(pg)
    check('after a reload the same tabs are back, in order', [t[0] for t in tl] == [SITE + '/one', SITE + '/two', 'byte://games', SITE + '/three?q=hello', ''], str(tl))
    check('the tab that was showing is showing again', pg.evaluate("tabs.indexOf(active)") == 1)
    check('only the showing tab loads; the others wait until opened', [t[1] for t in tl] == [False, True, False, False, False] and [t[2] for t in tl] == [True, False, True, True, False], str(tl))
    shot(pg, 'session')
    pg.evaluate("show(tabs[3])"); pg.wait_for_function("active.title === 'site three' && !!active.frame", timeout=20000)
    check('a waiting tab loads when it is opened', pg.evaluate("active.url") == SITE + '/three?q=hello')
    pg.evaluate("show(tabs[2])"); frame_of(pg, '/__byte/page/games')
    check('BYTE pages come back too', pg.evaluate("active.url") == 'byte://games')
    check('bookmarks, favorites and settings are untouched', pg.evaluate("localStorage.getItem('byte:bookmarks') || JSON.stringify(BM.items)") == marks and SITE + '/one' in marks and pg.evaluate("localStorage.getItem('byte:games:fav')") == '["kept-game-1"]' and pg.evaluate("Settings.get('browseMode')") == 'server')
    # closing the browser tab and opening BYTE again
    pg.evaluate("show(tabs[0])"); pg.wait_for_function("active.title === 'site one'", timeout=20000); pg.wait_for_timeout(900)
    pg.close(); pg = open_byte(ctx, errors); pg.wait_for_function("active.title === 'site one'", timeout=20000)
    check('reopening BYTE brings the tabs back as well', len(tab_list(pg)) == 5 and pg.evaluate("tabs.indexOf(active)") == 0)
    # reopen a closed tab
    pg.evaluate("closeTab(tabs[3])"); pg.wait_for_timeout(200)
    pg.click('#menuBtn'); pg.click('#menu >> text=Reopen closed tab')
    pg.wait_for_function("active.title === 'site three'", timeout=20000)
    check('a closed tab can be reopened in its old place', pg.evaluate("tabs.indexOf(active)") == 3 and len(tab_list(pg)) == 5)
    # a start that keeps failing: stop restoring by itself, ask instead
    pg.wait_for_timeout(900)
    pg.evaluate("localStorage.setItem('byte:session:starts', JSON.stringify({ n: 3 }))")
    pg.reload(); ready(pg); pg.wait_for_selector('#toast:not([hidden]) >> text=Reopen tabs', timeout=8000)
    check('after three starts that did not stay up, tabs are not reopened automatically', len(tab_list(pg)) == 1 and 'not reopened' in pg.inner_text('#toast'), str(tab_list(pg)))
    pg.click('#toast >> text=Reopen tabs'); pg.wait_for_function("tabs.length === 5")
    check('but one click brings them back', pg.evaluate("tabs.filter(t => t.url).length") == 4)
    pg.wait_for_timeout(3500)
    check('a start that stays up clears the count', pg.evaluate("JSON.parse(localStorage.getItem('byte:session:starts')).n") == 0)
    # the setting
    pg.evaluate("Settings.set('restoreTabs', false)"); pg.wait_for_timeout(200)
    check('with "Reopen my tabs" off nothing is kept', pg.evaluate("localStorage.getItem('byte:session')") is None)
    pg.reload(); ready(pg)
    check('and BYTE starts with one new tab', tab_list(pg) == [['', False, False]], str(tab_list(pg)))
    check('session: no script errors', not errors, str(errors[:3]))
    ctx.close()

    # the Full engine cannot start: BYTE says so, keeps working, offers Retry
    errors = []
    ctx = new_ctx(browser, mode='full')
    blocked = {'on': True}
    ctx.route('**/scram/scramjet.js*', lambda r: r.abort() if blocked['on'] else r.continue_())
    pg = open_byte(ctx, errors)
    pg.evaluate(f"navigate(active, '{SITE}/four')")
    pg.wait_for_selector('#toast:not([hidden]) >> text=Retry', timeout=40000)
    said = pg.inner_text('#toast')
    pg.wait_for_function("active.title === 'site four'", timeout=30000)
    check('when the Full engine cannot start, BYTE says it switched to Basic', 'Full engine could not start' in said and 'Basic engine' in said, said)
    check('the page still opens, on the Basic engine', pg.evaluate("active.kind") == 'lite')
    check('a toolbar button stays as a reminder', pg.is_visible('#engineBtn'))
    shot(pg, 'engine-fell')
    blocked['on'] = False
    pg.click('#engineBtn'); pg.click('#toast >> text=Retry')
    pg.wait_for_function("active.kind === 'full' && active.title === 'site four'", timeout=60000)
    check('Retry starts the Full engine and reloads the page on it', pg.is_hidden('#engineBtn') and pg.evaluate("engine") == 'full')
    check('engine recovery: no script errors', not errors, str(errors[:3]))
    ctx.close()


def page_frame(pg, title):
    for f in pg.frames:
        try:
            if f != pg.main_frame and f.title() == title: return f
        except Exception: pass
    raise RuntimeError('no frame titled ' + title)


def part_keys(browser):
    for mode in ('server', 'full'):
        errors = []
        ctx = new_ctx(browser, mode=mode); pg = open_byte(ctx, errors)
        kind = 'lite' if mode == 'server' else 'full'
        n = lambda: pg.evaluate("tabs.length")
        idx = lambda: pg.evaluate("tabs.indexOf(active)")
        pg.evaluate("window.__same = 1")
        pg.evaluate(f"navigate(active, '{SITE}/k1')"); pg.wait_for_function(f"active.title === 'site k1' && active.kind === '{kind}'", timeout=60000)
        pg.evaluate(f"newTab('{SITE}/k2')"); pg.wait_for_function("active.title === 'site k2'", timeout=30000)
        pg.focus('#addr'); pg.evaluate("document.getElementById('addr').blur(); document.body.focus()")
        pg.keyboard.press('Control+l')
        check(f'[{mode}] Ctrl+L focuses the address bar', pg.evaluate("document.activeElement.id") == 'addr')
        pg.keyboard.press('Control+t')
        check(f'[{mode}] Ctrl+T opens a new BYTE tab', n() == 3 and idx() == 2 and pg.evaluate("active.url") == '')
        pg.keyboard.press('Control+w')
        check(f'[{mode}] Ctrl+W closes the BYTE tab', n() == 2)
        pg.keyboard.press('Control+Tab'); a1 = idx(); pg.keyboard.press('Control+Tab'); a2 = idx(); pg.keyboard.press('Control+Shift+Tab'); a3 = idx()
        check(f'[{mode}] Ctrl+Tab goes to the next tab and around, Ctrl+Shift+Tab back', (a1, a2, a3) == (0, 1, 0), str((a1, a2, a3)))
        pg.keyboard.press('Alt+]'); b1 = idx(); pg.keyboard.press('Alt+1'); b2 = idx(); pg.keyboard.press('Alt+2'); b3 = idx()
        check(f'[{mode}] Alt+] and Alt+number switch tabs too', (b1, b2, b3) == (1, 0, 1), str((b1, b2, b3)))
        pg.keyboard.press('Control+w'); pg.keyboard.press('Control+Shift+T')
        pg.wait_for_function("tabs.length === 2 && active.title === 'site k2'", timeout=30000)
        check(f'[{mode}] Ctrl+Shift+T reopens the closed tab', idx() == 1)
        # with the keyboard inside the web page
        fr = page_frame(pg, 'site k2'); fr.click('h1')
        before = Site.loads.get('k2', 0)
        pg.keyboard.press('Control+r')
        pg.wait_for_function("!active.loading", timeout=30000); pg.wait_for_timeout(700)
        check(f'[{mode}] Ctrl+R reloads the page in the BYTE tab, not BYTE itself', Site.loads.get('k2', 0) == before + 1 and pg.evaluate("window.__same") == 1, f"{before} -> {Site.loads.get('k2', 0)}")
        fr = page_frame(pg, 'site k2'); fr.click('#box'); pg.keyboard.type('two words rtl')
        check(f'[{mode}] typing in a page’s text box is left alone', fr.input_value('#box') == 'two words rtl' and n() == 2)
        pg.keyboard.press('Control+t'); pg.wait_for_function("tabs.length === 3", timeout=3000)
        check(f'[{mode}] Ctrl+T works while a web page has the keyboard', n() == 3)
        pg.keyboard.press('Control+w'); pg.wait_for_timeout(500)
        fr = page_frame(pg, 'site k2'); fr.click('h1'); pg.keyboard.press('Control+l'); pg.wait_for_timeout(400)
        check(f'[{mode}] Ctrl+L from inside a page reaches the address bar', pg.evaluate("document.activeElement.id") == 'addr')
        # a page (a game, say) that uses the key itself keeps it
        pg.evaluate(f"navigate(active, '{SITE}/game')"); pg.wait_for_function("active.title === 'site game'", timeout=30000)
        fr = page_frame(pg, 'site game'); fr.click('h1'); before = Site.loads.get('game', 0)
        pg.keyboard.press('Control+r'); pg.wait_for_timeout(1200)
        check(f'[{mode}] a page that handles Ctrl+R itself is not reloaded', Site.loads.get('game', 0) == before and fr.title() == 'site game used the key', fr.title())
        check(f'[{mode}] keys: no script errors', not errors, str(errors[:3]))
        if mode == 'server':
            # BYTE's own pages: typing in a search box, and Alt shortcuts not firing inside it
            pg.evaluate("newTab('byte://games')"); gf = frame_of(pg, '/__byte/page/games'); gf.wait_for_selector('#q')
            c0 = n(); gf.click('#q'); pg.keyboard.type('twr'); pg.keyboard.press('Alt+t')
            pg.wait_for_timeout(300); typed = gf.input_value('#q'); same = n() == c0
            pg.keyboard.press('Control+t'); pg.wait_for_timeout(400)
            check('typing in the games search box stays typing, also with Alt', typed.startswith('twr') and same, typed)
            check('Ctrl+T works from a BYTE page', n() == c0 + 1)
            # full screen for the page
            pg.evaluate(f"navigate(active, '{SITE}/big')"); pg.wait_for_function("active.title === 'site big'", timeout=30000)
            pg.wait_for_timeout(900)
            pg.click('#fsBtn'); pg.wait_for_function("document.fullscreenElement && document.fullscreenElement.id === 'views'", timeout=5000)
            pg.wait_for_timeout(600)
            box = pg.evaluate("(() => { const r = active.frame.getBoundingClientRect(); return [Math.round(r.x), Math.round(r.y), Math.round(r.width), Math.round(r.height), innerWidth, innerHeight]; })()")
            shot(pg, 'fullscreen')
            check('the full screen button makes the web page fill the screen', box[0] == 0 and box[1] == 0 and box[2] == box[4] and box[3] == box[5], str(box))
            pg.keyboard.press('Escape'); pg.wait_for_timeout(400)
            if pg.evaluate("!!document.fullscreenElement"): pg.evaluate("toggleFullscreen()")
            pg.wait_for_function("!document.fullscreenElement", timeout=5000)
            pg.wait_for_timeout(300)
            check('leaving full screen brings BYTE’s toolbar back', pg.is_visible('#fsBtn') and pg.get_attribute('#fsBtn', 'aria-pressed') == 'false', str(pg.get_attribute('#fsBtn', 'aria-pressed')) + str(pg.is_visible('#fsBtn')))
            # Mac: Cmd instead of Ctrl
            pairs = pg.evaluate("""(() => { const f = (o) => shortcutOf(Object.assign({ ctrlKey: false, metaKey: false, altKey: false, shiftKey: false }, o));
              return [f({ key: 't', code: 'KeyT', ctrlKey: true }), f({ key: 't', code: 'KeyT', metaKey: true }), f({ key: 'Tab', code: 'Tab', ctrlKey: true }), f({ key: 'x', code: 'KeyX', ctrlKey: true }), f({ key: 'T', code: 'KeyT', ctrlKey: true, shiftKey: true }), f({ key: 'c', code: 'KeyC', ctrlKey: true })]; })()""")
            check('other keys (Ctrl+C, Ctrl+X…) are never taken', pairs == ['new', None, 'next', None, 'reopen', None], str(pairs))
        ctx.close()
    mac = new_ctx(browser)
    mac.add_init_script("Object.defineProperty(Navigator.prototype, 'platform', { get: () => 'MacIntel' })")
    pg = open_byte(mac)
    pairs = pg.evaluate("""(() => { const f = (o) => shortcutOf(Object.assign({ ctrlKey: false, metaKey: false, altKey: false, shiftKey: false }, o));
      return [f({ key: 't', code: 'KeyT', metaKey: true }), f({ key: 'w', code: 'KeyW', metaKey: true }), f({ key: 'l', code: 'KeyL', metaKey: true }), f({ key: 'r', code: 'KeyR', metaKey: true }), f({ key: 'T', code: 'KeyT', metaKey: true, shiftKey: true }), f({ key: 'Tab', code: 'Tab', ctrlKey: true }), f({ key: 't', code: 'KeyT', ctrlKey: true }), f({ key: '†', code: 'KeyT', altKey: true })]; })()""")
    check('on a Mac the same shortcuts use Cmd (Ctrl+Tab stays)', pairs == ['new', 'close', 'address', 'reload', 'reopen', 'next', None, 'new'], str(pairs))
    pg.focus('#homeAddr'); pg.keyboard.press('Alt+t')
    check('on a Mac, Option + letter in a text box is left for typing', pg.evaluate("tabs.length") == 1)
    mac.close()


def part_updates(browser):
    errors = []
    latest = json.load(urllib.request.urlopen(B + '/__byte/releases'))['releases']
    cur, older = latest[0]['version'], latest[1]['version']
    card = "document.getElementById('whatsNew')"
    shown = lambda pg: pg.evaluate(f"!{card}.hidden && {card}.classList.contains('open')")
    # first visit: nothing to catch up on
    fresh = browser.new_context(viewport={'width': 1366, 'height': 768}); pg = open_byte(fresh, errors)
    pg.wait_for_function("localStorage.getItem('byte:seenVersion') !== null", timeout=8000)
    check('a first-time visitor gets no update notice', not shown(pg) and pg.evaluate("localStorage.getItem('byte:seenVersion')") == cur)
    fresh.close()
    # someone who last saw the previous version
    ctx = new_ctx(browser)
    ctx.add_init_script("if (location.pathname === '/browse' && !localStorage.getItem('seededV')) { localStorage.setItem('seededV', '1'); localStorage.setItem('byte:seenVersion', '%s'); }" % older)
    pg = open_byte(ctx, errors)
    pg.wait_for_function(f"!{card}.hidden && {card}.classList.contains('open')", timeout=8000)
    text = pg.inner_text('#whatsNew')
    check('after an update a small notice says what is new', f'BYTE was updated to {cur}' in text and 1 <= pg.evaluate("document.querySelectorAll('#whatsNew li').length") <= 3, text)
    box = pg.evaluate(f"(() => {{ const r = {card}.getBoundingClientRect(); return [r.width, r.height, innerWidth, innerHeight]; }})()")
    check('it is small and out of the way', box[0] <= 340 and box[1] < box[3] / 2, str(box))
    shot(pg, 'whatsnew')
    pg.evaluate(f"navigate(active, '{SITE}/u1')"); pg.wait_for_function("active.title === 'site u1'", timeout=20000); pg.wait_for_timeout(500)
    check('it is not shown over a website', not shown(pg))
    token = owner_token(); gid = add_game(token, 'Update Game')
    pg.evaluate(f"navigate(active, 'byte://play/{gid}')"); frame_of(pg, '/__byte/page/play'); pg.wait_for_timeout(700)
    check('or over a game', not shown(pg))
    pg.evaluate("newTab()"); pg.wait_for_function(f"{card}.classList.contains('open')", timeout=5000)
    check('it comes back on the new tab page', shown(pg))
    pg.reload(); ready(pg); pg.evaluate("newTab()"); pg.wait_for_function(f"{card}.classList.contains('open')", timeout=8000)
    check('and again after a reload, until it is dismissed', shown(pg))
    pg.click('#whatsNew .wn-x'); pg.wait_for_function(f"{card}.hidden", timeout=5000)
    check('dismissing it remembers the version', pg.evaluate("localStorage.getItem('byte:seenVersion')") == cur)
    pg.reload(); ready(pg); pg.evaluate("newTab()"); pg.wait_for_timeout(1500)
    check('the same notice is not shown again', not shown(pg))
    # the button opens the changelog
    pg.evaluate(f"localStorage.setItem('byte:seenVersion', '{older}')"); pg.reload(); ready(pg); pg.evaluate("newTab()")
    pg.wait_for_function(f"{card}.classList.contains('open')", timeout=8000)
    pg.click('#whatsNew .wn-go'); fr = frame_of(pg, '/__byte/page/changelog'); fr.wait_for_selector('.rel')
    vers = fr.evaluate("[...document.querySelectorAll('.rel')].map(r => r.dataset.version)")
    check('"See what’s new" opens byte://changelog with every version, newest first', pg.evaluate("active.url") == 'byte://changelog' and vers == [r['version'] for r in latest], str(vers))
    first = fr.inner_text('.rel')
    check('each release shows its version, date and sections', cur in first and 'Current' in first and 'NEW' in first.upper() and 'FIXED' in first.upper() and fr.evaluate("document.querySelectorAll('.rel .date').length") == len(latest), first[:200])
    check('known issues are listed where a release has them', 'KNOWN ISSUES' in fr.inner_text('#list').upper())
    check('the changelog names the current version', cur in fr.inner_text('#now') and not shown(pg) and pg.evaluate("localStorage.getItem('byte:seenVersion')") == cur)
    shot(pg, 'changelog')
    # opening the changelog yourself also counts as seen
    pg.evaluate("for (const t of [...tabs]) closeTab(t)"); pg.wait_for_timeout(900)      # (the restored changelog tab would count as "seen" straight away)
    pg.evaluate(f"localStorage.setItem('byte:seenVersion', '{older}')"); pg.reload(); ready(pg)
    pg.wait_for_function(f"{card}.classList.contains('open')", timeout=8000)
    pg.evaluate("navigate(active, 'byte://changelog')"); pg.wait_for_function(f"{card}.hidden", timeout=8000)
    check('opening the changelog from the menu clears the notice too', pg.evaluate("localStorage.getItem('byte:seenVersion')") == cur)
    pg.click('#menuBtn'); menu = pg.inner_text('#menu'); pg.keyboard.press('Escape')
    check('the menu shows the current version', f'What’s new · {cur}' in menu, menu)
    pg.evaluate("navigate(active, 'byte://about')"); af = frame_of(pg, '/__byte/page/about'); af.wait_for_function("document.getElementById('aVersion').textContent.includes('BYTE')")
    check('About shows the version', cur in af.inner_text('#aVersion'))
    # BYTE is updated on the server while this window is open
    newer = dict(latest[0], version='99.0.0', title='Pretend update')
    ctx.route('**/__byte/releases', lambda r: r.fulfill(status=200, content_type='application/json', body=json.dumps({'releases': [newer] + latest})))
    pg.evaluate("newTab(); Updates.checkedAt = 0; Updates.recheck()")
    pg.wait_for_function(f"{card}.classList.contains('open')", timeout=8000)
    text = pg.inner_text('#whatsNew')
    check('an update that arrives while BYTE is open offers a reload', 'BYTE 99.0.0 is ready' in text and 'Reload now' in text, text)
    pg.click('#whatsNew .wn-x'); pg.wait_for_function(f"{card}.hidden", timeout=5000)
    check('that notice can be dismissed as well', not shown(pg))
    ctx.unroute('**/__byte/releases')
    admin_call(token, 'DELETE', '/games/' + gid)
    # phone, glass off
    ph = new_ctx(browser, size={'width': 390, 'height': 780}, extra={'glass': False})
    ph.add_init_script("if (location.pathname === '/browse' && !localStorage.getItem('seededV')) { localStorage.setItem('seededV', '1'); localStorage.setItem('byte:seenVersion', '%s'); }" % older)
    p2 = open_byte(ph, errors); p2.wait_for_function(f"{card}.classList.contains('open')", timeout=8000)
    r = p2.evaluate(f"(() => {{ const r = {card}.getBoundingClientRect(); return [r.left, r.right, innerWidth]; }})()")
    shot(p2, 'whatsnew-phone')
    check('the notice fits a phone screen with Liquid Glass off', r[0] >= 0 and r[1] <= r[2], str(r))
    check('updates: no script errors', not errors, str(errors[:3]))
    ph.close(); ctx.close()


def part_status(browser):
    errors = []
    ctx = new_ctx(browser); pg = open_byte(ctx, errors)
    def rows(fr):
        fr.wait_for_function("!document.getElementById('refresh').disabled && document.querySelectorAll('#rows .stat').length >= 5", timeout=40000)
        return fr.evaluate("Object.fromEntries([...document.querySelectorAll('#rows .stat')].map(b => [b.dataset.id, [b.dataset.state, b.querySelector('.state').textContent, b.querySelector('p').textContent, b.querySelector('.hint').textContent]]))")
    pg.evaluate("navigate(active, 'byte://status')"); fr = frame_of(pg, '/__byte/page/status'); r = rows(fr)
    check('byte://status lists BYTE, both engines, games and bug reports', list(r)[:5] == ['app', 'full', 'basic', 'games', 'reports'], str(list(r)))
    check('with everything up, every line says Operational', all(v[0] == 'ok' and v[1] == 'Operational' for v in r.values()) and fr.inner_text('#sum') == 'Everything is working.', str(r))
    check('each line shows when it was last seen working', all('Last seen working: just now' in v[3] for v in r.values()))
    check('the time of the check is shown', fr.inner_text('#when').startswith('Checked '))
    shot(pg, 'status')
    # one test site stops answering: the server reaches some of the web, not all
    Site.down.add('st2'); fr.click('#refresh'); r = rows(fr)
    check('Check again repeats the checks: a partly reachable web shows Degraded', r['basic'][0] == 'degraded' and r['basic'][1] == 'Degraded' and r['full'][0] == 'ok', str(r['basic']))
    Site.down.add('st1'); fr.click('#refresh'); r = rows(fr)
    check('when the server cannot reach the web, the Basic engine shows Unavailable', r['basic'][0] == 'down' and r['basic'][1] == 'Unavailable' and 'Basic engine' in fr.inner_text('#sum'), str(r['basic']) + fr.inner_text('#sum'))
    check('and still shows when it last worked', 'Last seen working:' in r['basic'][3] and 'not seen' not in r['basic'][3], r['basic'][3])
    Site.down.clear()
    # this browser cannot open the Full engine's connection (a network filter, say)
    pg.evaluate("for (const f of document.querySelectorAll('iframe')) { try { if (f.contentWindow.location.pathname === '/__byte/page/status') { f.contentWindow.__ws = f.contentWindow.WebSocket; f.contentWindow.WebSocket = function () { throw new Error('blocked'); }; } } catch {} }; 0")
    fr.click('#refresh'); r = rows(fr)
    check('a blocked engine connection shows the Full engine as Unavailable for this browser', r['full'][0] == 'down' and 'connection' in r['full'][2] and r['basic'][0] == 'ok', str(r['full']))
    # the server stops answering
    ctx.route('**/__byte/status', lambda rt: rt.abort())
    fr.click('#refresh'); r = rows(fr)
    check('if the server does not answer: BYTE Unavailable, the rest Unknown (never a guess)', r['app'][0] == 'down' and all(r[k][1] == 'Unknown' for k in ('full', 'basic', 'games', 'reports')), str({k: v[1] for k, v in r.items()}))
    shot(pg, 'status-down')
    ctx.unroute('**/__byte/status')
    fr.evaluate("window.WebSocket = window.__ws; 0")
    fr.click('#refresh'); r = rows(fr)
    check('and it recovers on the next check', all(v[0] == 'ok' for v in r.values()), str({k: v[1] for k, v in r.items()}))
    page_text = fr.inner_text('body') + json.dumps(json.load(urllib.request.urlopen(B + '/__byte/status')))
    page_text = page_text.replace(SITE, '')
    check('nothing private is shown (no addresses, ports or folders)', not any(x in page_text for x in ('127.0.0.1', '10.0.0.', '/home/', '/srv/', str(PORT + 1), 'ECONN')), page_text[:300])
    pg.click('#menuBtn'); pg.click('#menu >> text=Service status'); pg.wait_for_function("active.url === 'byte://status'")
    check('the menu opens the status page', True)
    ph = new_ctx(browser, size={'width': 390, 'height': 780}, extra={'glass': False}); p2 = open_byte(ph, errors)
    p2.evaluate("navigate(active, 'byte://status')"); f2 = frame_of(p2, '/__byte/page/status'); rows(f2)
    shot(p2, 'status-phone')
    check('the status page fits a phone screen', f2.evaluate("document.documentElement.scrollWidth <= innerWidth + 1"))
    check('status: no script errors', not errors, str(errors[:3]))
    ph.close(); ctx.close()


def part_embed(browser):
    # The unpkg launcher: its page lives on another site ("localhost" here, BYTE on 127.0.0.1) and frames BYTE.
    errors = []; cookies = []
    ctx = new_ctx(browser)
    pg = ctx.new_page(); pg.on('pageerror', lambda e: errors.append(str(e)))
    pg.on('response', lambda r: cookies.append(r.headers.get('set-cookie')) if r.url.startswith(B) and r.headers.get('set-cookie') else None)
    pg.goto(f'http://localhost:{SITE_PORT}/launcher')
    pg.wait_for_timeout(1500)
    black = pg.evaluate("(() => { const c = document.getElementById('cover'), r = c.getBoundingClientRect(); return [document.title.replace(/\u200e/g, ''), document.getElementById('icon').href.includes('rect'), getComputedStyle(c).backgroundColor, r.width === innerWidth && r.height === innerHeight, c.textContent, document.querySelectorAll('iframe').length]; })()")
    check('the launcher opens as a plain black page: no text, nothing loaded yet', black == ['', False, 'rgb(0, 0, 0)', True, '', 0], str(black))
    shot = pg.screenshot(); from io import BytesIO
    try:
        from PIL import Image
        check('every pixel is black before the click', Image.open(BytesIO(shot)).convert('RGB').getextrema() == ((0, 0), (0, 0), (0, 0)))
    except ImportError: pass
    pg.mouse.click(300, 300)
    hm = frame_of(pg, '/__byte/home'); hm.wait_for_selector('a[href="/browse"]')
    check('one click shows the home page, still without opening BYTE', 'Browse from this server' in hm.inner_text('h1') and pg.evaluate("document.querySelectorAll('iframe').length") == 1)
    hm.click('a[href="/browse"]'); pg.wait_for_selector('#cover:not([hidden])')
    again = pg.evaluate("[document.querySelectorAll('iframe').length, document.title.replace(/\u200e/g, ''), document.getElementById('icon').href.includes('rect')]")
    check('pressing “Open another application” goes black again first (nothing loaded, blank tab)', again == [0, '', False], str(again))
    pg.mouse.click(300, 300); frame_of(pg, B + '/browse')
    check('the next click opens BYTE in the same page (the address does not change)', pg.url.endswith('/launcher') and pg.evaluate("[...document.querySelectorAll('iframe')].map(f => f.title).join()") == 'BYTE', pg.url)
    check('once clicked, the tab has its name and icon', pg.title() == 'BYTE' and 'rect' in pg.evaluate("document.getElementById('icon').href"))
    pg.go_back(); pg.wait_for_selector('#cover:not([hidden])')
    back = pg.evaluate("[document.querySelectorAll('iframe').length, document.title.trim().replace(/\u200e/g, ''), document.getElementById('icon').href.includes('rect')]")
    check('Back closes the app and the page is black again, with a blank tab name and icon', back == [0, '', False], str(back))
    pg.mouse.click(300, 300); hm = frame_of(pg, '/__byte/home'); hm.click('a[href="/browse"]'); pg.wait_for_selector('#cover:not([hidden])'); pg.mouse.click(300, 300)
    fr = frame_of(pg, B + '/browse'); fr.wait_for_function("typeof tabs !== 'undefined' && !!active && !document.getElementById('intro')", timeout=30000)
    box = pg.evaluate("(() => { const r = document.querySelector('iframe').getBoundingClientRect(); return [r.x, r.y, r.width, r.height, innerWidth, innerHeight]; })()")
    check('the launcher page shows BYTE filling the window', box[:2] == [0, 0] and box[2] == box[4] and box[3] == box[5] and pg.title() == 'BYTE', str(box))
    check('the fallback message stays hidden when BYTE loads', pg.evaluate("getComputedStyle(document.getElementById('msg')).display") == 'none')
    fr.evaluate(f"navigate(active, '{SITE}/e1')"); fr.wait_for_function("active.title === 'site e1'", timeout=30000)
    fr.evaluate(f"navigate(active, '{SITE}/e2')"); fr.wait_for_function("active.title === 'site e2'", timeout=30000)
    fr.evaluate("navigate(active, 'byte://games')"); frame_of(pg, '/__byte/page/games')
    check('websites and BYTE pages open inside it', fr.evaluate("active.url") == 'byte://games')
    jar = lambda: [c for c in ctx.cookies() if c['name'] == 'pxsidp']
    first = jar()
    check('BYTE keeps one session inside the frame (one cookie, marked for embedding)', len(first) == 1 and first[0]['sameSite'] == 'None' and first[0]['secure'], str(first)[:300])
    pg.reload(); pg.mouse.click(300, 300); hm = frame_of(pg, '/__byte/home'); hm.click('a[href="/browse"]'); pg.wait_for_selector('#cover:not([hidden])'); pg.mouse.click(300, 300); fr = frame_of(pg, B + '/browse'); fr.wait_for_function("typeof tabs !== 'undefined' && !!active && !document.getElementById('intro')", timeout=30000)
    again = jar()
    check('after a reload the same session and the open tab are back', len(again) == 1 and again[0]['value'] == first[0]['value'] and fr.evaluate("active.url") == 'byte://games', str(again)[:200])
    # opened the normal way, the cookie is the ordinary one
    c2 = browser.new_context(); p2 = c2.new_page(); p2.goto(B + '/browse')
    own = [c for c in c2.cookies() if c['name'] == 'pxsid']
    check('at BYTE’s own address the cookie is unchanged (SameSite=Lax)', len(own) == 1 and own[0]['sameSite'] == 'Lax' and not own[0]['secure'], str(own))
    c2.close()
    check('embed: no script errors', not errors, str(errors[:3]))
    ctx.close()


BOT_SECRET = 'browser-check-bot-secret'
WORLD = os.path.join(tempfile.mkdtemp(prefix='byte-world-'), 'world.json')
TARGET_IP = '203.0.113.10'


def world(**kw):
    w = {'txt': {}, 'addrs': {'byte.example.test': [TARGET_IP]}, 'cname': {}, 'probe': {'ok': True, 'validTo': 1900000000000}}
    w.update(kw)
    with open(WORLD, 'w') as f: json.dump(w, f)
    return w


def bot_call(method, path, body=None):
    r = urllib.request.Request(ADMIN + '/byod-bot/' + path, data=json.dumps(body or {}).encode() if method == 'POST' else None, method=method, headers={'authorization': 'Bearer ' + BOT_SECRET, 'content-type': 'application/json'})
    return json.load(urllib.request.urlopen(r))


def part_domains(browser):
    errors = []
    w = world()
    ctx = new_ctx(browser); pg = open_byte(ctx, errors)
    pg.evaluate("navigate(active, 'byte://domains')"); fr = frame_of(pg, '/__byte/page/domains'); fr.wait_for_selector('#on:not([hidden])')
    check('byte://domains opens (also as byte://byod)', pg.evaluate("active.url") == 'byte://domains' and pg.evaluate("byteUrl('byte://byod')") is not None)
    text = fr.inner_text('#discordBox')
    check('the Discord announcement section and its wording are there', 'Discord Announcement' in text and 'Once your BYOD domain is successfully activated, its link can be automatically shared in the BYTE Discord server.' in text
          and 'Announce my BYOD link in the BYTE Discord server' in text and "When your domain is activated, the BYTE Discord bot will automatically share your BYOD link in the community's designated channel. Turn this off if you prefer not to announce it." in text, text)
    check('announcements are on by default', fr.is_checked('#announce'))
    shot(pg, 'domains-empty')
    # bad names are explained
    for bad, want in (('https://evil.com/x', 'without https://'), ('10.0.0.9', 'IP address'), ('localhost', 'full domain name'), ('byte.example.test', 'belongs to BYTE')):
        fr.fill('#host', bad); fr.click('#add'); fr.wait_for_function("document.getElementById('msg').classList.contains('bad')")
        check(f'"{bad}" is refused with a reason', want in fr.inner_text('#msg'), fr.inner_text('#msg'))
        fr.evaluate("document.getElementById('msg').className = 'msg'; 0")
    check('nothing was added', fr.evaluate("document.querySelectorAll('#mine .box').length") == 0)
    # add a real one
    fr.fill('#host', 'Play.Kid.TEST'); fr.click('#add'); fr.wait_for_selector('#mine .box[data-state="pending"]')
    card = '#mine .box'
    t = fr.inner_text(card)
    check('the new domain shows the three steps with the records to add', 'play.kid.test' in t and '_byte-verify.play.kid.test' in t and 'byte-verify=' in t and 'CNAME' in t and 'byte.example.test' in t and 'Press Check' in t, t[:400])
    shot(pg, 'domains-steps')
    txt_value = fr.evaluate("[...document.querySelectorAll('#mine code')].map(c => c.textContent).find(x => x.startsWith('byte-verify='))")
    stored = pg.evaluate("JSON.parse(localStorage.getItem('byte:byod'))")
    check('its manage key is kept in this browser', len(stored) == 1 and stored[0]['host'] == 'play.kid.test' and len(stored[0]['key']) >= 30)
    fr.click(card + ' [data-role=check]'); fr.wait_for_selector(card + ' [data-role=problem]')
    check('Check without the TXT record says what is missing', 'TXT record was not found' in fr.inner_text(card + ' [data-role=problem]') and fr.get_attribute(card, 'data-state') == 'pending')
    w['txt']['_byte-verify.play.kid.test'] = [txt_value]; world(**w)
    fr.click(card + ' [data-role=check]'); fr.wait_for_selector(card + '[data-state="verified"]')
    check('with the TXT record: ownership confirmed, next step explained', 'Ownership confirmed' in fr.inner_text(card) and 'does not point anywhere yet' in fr.inner_text(card + ' [data-role=problem]'))
    w['addrs']['play.kid.test'] = [TARGET_IP]; w['probe'] = {'ok': False, 'error': 'cert'}; world(**w)
    fr.click(card + ' [data-role=check]'); fr.wait_for_function("document.querySelector('#mine .box [data-role=problem]').textContent.includes('certificate')")
    check('HTTPS not ready yet: not active, and it says so', fr.get_attribute(card, 'data-state') == 'verified')
    # the Discord choice can still be changed now
    fr.uncheck(card + ' [data-role=announce]'); fr.wait_for_function("!document.querySelector('#mine .box [data-role=announce]').checked && !document.querySelector('#mine .box [data-role=announce]').disabled")
    fr.check(card + ' [data-role=announce]'); fr.wait_for_function("document.querySelector('#mine .box [data-role=announce]').checked && !document.querySelector('#mine .box [data-role=announce]').disabled")
    check('the announcement choice can be changed before activation', True)
    w['probe'] = {'ok': True, 'validTo': 1900000000000}; world(**w)
    fr.click(card + ' [data-role=check]'); fr.wait_for_selector(card + '[data-state="active"]')
    note = fr.inner_text(card + ' [data-role=note]')
    check('active, with the bot not connected: says the announcement is waiting (not posted)', note == 'Your domain is active. The Discord announcement is waiting for the bot to reconnect.', note)
    # a (pretend) bot connects, an admin has set a channel
    bot_call('POST', 'hello', {'ready': True}); bot_call('POST', 'channel', {'channelId': '222222222222222222', 'guildId': '111111111111111111'})
    pg.reload(); ready(pg); fr = frame_of(pg, '/__byte/page/domains'); fr.wait_for_selector(card + '[data-state="active"]')
    note = fr.inner_text(card + ' [data-role=note]')
    check('after a reload the domain is still listed; with the bot connected: "queued"', note == 'Your domain is active. A Discord announcement is queued.', note)
    shot(pg, 'domains-active')
    jobs = bot_call('POST', 'claim', {'max': 5})['jobs']
    check('the bot is handed exactly the public link, nothing else', len(jobs) == 1 and jobs[0]['url'] == 'https://play.kid.test/' and set(jobs[0]) == {'id', 'type', 'host', 'url', 'channelId', 'nonce'}, str(jobs))
    note = fr.inner_text(card + ' [data-role=note]')
    check('still not called "posted" before Discord confirmed', 'posted' not in note, note)
    bot_call('POST', 'result', {'id': jobs[0]['id'], 'ok': True, 'messageId': '333333333333333333', 'channelId': '222222222222222222'})
    fr.click(card + ' [data-role=check]'); fr.wait_for_function("document.querySelector('#mine .box [data-role=note]').textContent.includes('was posted')", timeout=10000)
    check('once Discord confirmed: "posted"', True)
    # a second one with announcements off
    fr.fill('#host', 'quiet.kid.test'); fr.uncheck('#announce'); fr.click('#add'); fr.wait_for_selector('#mine .box[data-state="pending"]')
    q = '#mine .box[data-state="pending"]'
    v2 = fr.evaluate("[...document.querySelectorAll('#mine .box[data-state=pending] code')].map(c => c.textContent).find(x => x.startsWith('byte-verify='))")
    w['txt']['_byte-verify.quiet.kid.test'] = [v2]; w['addrs']['quiet.kid.test'] = [TARGET_IP]; world(**w)
    fr.click(q + ' [data-role=check]'); fr.wait_for_function("document.querySelectorAll('#mine .box[data-state=active]').length === 2")
    notes = fr.evaluate("[...document.querySelectorAll('#mine [data-role=note]')].map(n => n.textContent)")
    check('with the toggle off: active, announcements disabled', 'Your domain is active. Discord announcements are disabled for this domain.' in notes, str(notes))
    check('and nothing is queued for it', bot_call('POST', 'claim', {'max': 5})['jobs'] == [])
    # the owner's page
    token = owner_token()
    ad = ctx.new_page(); ad.goto(ADMIN + '/admin/community'); ad.evaluate(f"sessionStorage.setItem('byte:owner', '{token}')"); ad.reload()
    ad.wait_for_selector('#tabDomains:not([hidden])'); ad.click('#tabDomains'); ad.wait_for_selector('#domains:not([hidden])')
    ad.wait_for_selector('#dList > :nth-child(2)')
    t = ad.inner_text('#domains')
    check('the owner page lists the domains, their state and the announcements', 'play.kid.test' in t and 'quiet.kid.test' in t and '333333333333333333' in t, t[:500])
    shot(ad, 'admin-domains')
    ad.click('#dList >> text=Disable >> nth=0'); ad.wait_for_selector('#dList >> text=Allow again')
    dash = admin_get(token, '/byod')
    off = [d for d in dash['domains'] if d['state'] == 'disabled']
    check('the owner can disable a domain; the action is logged', len(off) == 1 and any('owner: disabled' in l['text'] for l in dash['log']), str(dash['log'][:3]))
    fr.click(f'#mine .box[data-id="{off[0]["id"]}"] [data-role=check]') if fr.query_selector(f'#mine .box[data-id="{off[0]["id"]}"] [data-role=check]') else None
    pg.reload(); ready(pg); fr = frame_of(pg, '/__byte/page/domains'); fr.wait_for_selector('#mine .box[data-state="disabled"]')
    check('its owner sees it was switched off', 'switched off by the BYTE team' in fr.inner_text('#mine .box[data-state="disabled"]'))
    # a switched-off domain cannot be removed by its owner (that would let it be added again)
    check('a switched-off domain has no Remove button', fr.query_selector('#mine .box[data-state="disabled"] [data-role=remove]') is None)
    # remove (asks twice)
    b = '#mine .box:not([data-state="disabled"]) [data-role=remove]'
    fr.click(b); check('Remove asks first', 'Really remove' in fr.inner_text(b)); fr.click(b)
    fr.wait_for_function("document.querySelectorAll('#mine .box').length === 1")
    check('removing takes it off the list and off the server', len(pg.evaluate("JSON.parse(localStorage.getItem('byte:byod'))")) == 1 and len(admin_get(token, '/byod')['domains']) == 1)
    left = pg.evaluate("JSON.parse(localStorage.getItem('byte:byod'))")
    # the owner of BYTE deletes the other one: the page says so, and only then offers to forget it
    admin_call(token, 'DELETE', f'/byod/domains/{off[0]["id"]}')
    pg.reload(); ready(pg); fr = frame_of(pg, '/__byte/page/domains'); fr.wait_for_selector('#mine .box[data-state="lost"]')
    check('a domain BYTE no longer has is shown as not found', 'no longer has this domain' in fr.inner_text('#mine .box[data-state="lost"]'))
    fr.click('#mine .box[data-state="lost"] button'); fr.wait_for_function("document.querySelectorAll('#mine .box').length === 0")
    check('and can be taken off the list', pg.evaluate("JSON.parse(localStorage.getItem('byte:byod'))") == [])
    # BYTE cannot be asked (offline): the saved domain is kept, with "Try again", never "Remove from this list"
    pg.evaluate("localStorage.setItem('byte:byod', JSON.stringify([{ id: 'aaaaaaaaaaaa', host: 'kept.mine.test', key: 'k'.repeat(32) }]))")
    pg.route('**/__byte/byod/domains/aaaaaaaaaaaa', lambda r: r.fulfill(status=500, body='{}'))
    pg.wait_for_timeout(3500)          # several reloads in a row look like a crash loop to BYTE
    pg.reload(); ready(pg); fr = frame_of(pg, '/__byte/page/domains'); fr.wait_for_selector('#mine .box', state='attached')
    check('a lookup that failed keeps the domain and offers to try again', fr.inner_text('#mine .box button') == 'Try again' and 'could not look' in fr.inner_text('#mine .box'))
    pg.unroute('**/__byte/byod/domains/aaaaaaaaaaaa'); pg.evaluate("localStorage.setItem('byte:byod', '[]')")
    # another browser knows nothing about these domains
    other = new_ctx(browser); p3 = open_byte(other, errors)
    p3.evaluate("navigate(active, 'byte://domains')"); f3 = frame_of(p3, '/__byte/page/domains'); f3.wait_for_selector('#on:not([hidden])')
    check('someone else’s browser shows none of them', f3.evaluate("document.querySelectorAll('#mine .box').length") == 0)
    other.close()
    # phone, glass off
    ph = new_ctx(browser, size={'width': 390, 'height': 780}, extra={'glass': False})
    ph.add_init_script("if (location.pathname === '/browse' && !localStorage.getItem('byte:byod')) localStorage.setItem('byte:byod', %s);" % json.dumps(json.dumps(left)))
    p2 = open_byte(ph, errors); p2.evaluate("navigate(active, 'byte://domains')"); f2 = frame_of(p2, '/__byte/page/domains'); f2.wait_for_selector('#mine .box')
    shot(p2, 'domains-phone')
    check('the page fits a phone screen', f2.evaluate("document.documentElement.scrollWidth <= innerWidth + 1"))
    check('domains: no script errors', not errors, str(errors[:3]))
    ph.close(); ad.close(); ctx.close()


def main():
    site = ThreadingHTTPServer(('127.0.0.1', SITE_PORT), Site)
    threading.Thread(target=site.serve_forever, daemon=True).start()
    data = tempfile.mkdtemp(prefix='byte-check-')
    env = dict(os.environ, PORT=str(PORT), ALLOW_PRIVATE='1', BYTE_DATA=data, NODE_ENV='test', BYTE_OWNER_PASSWORD=PW, BYOD='public', BYOD_TARGET='byte.example.test', BYOD_BOT_SECRET=BOT_SECRET, BYOD_TEST_WORLD=WORLD, BYTE_STATUS_TARGETS=f'{SITE}/st1,{SITE}/st2', BYTE_STATUS_KEEP='0')
    byte = subprocess.Popen([NODE, 'server.js'], cwd=ROOT, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        for _ in range(50):
            try: urllib.request.urlopen(B + '/browse', timeout=1); break
            except Exception: time.sleep(0.2)
        with sync_playwright() as p:
            browser = p.chromium.launch(channel='chrome', headless=True, args=['--mute-audio'])
            for name, fn in list(globals().items()):
                if name.startswith('part_') and want(name[5:]):
                    print('--- ' + name[5:], flush=True)
                    try: fn(browser)
                    except Exception as e: check(name[5:] + ': ran to the end', False, repr(e)[:400])
            browser.close()
    finally:
        byte.terminate(); site.shutdown()
    print(f"\n{len(ran) - len(failed)} of {len(ran)} passed." + (' FAILED: ' + '; '.join(failed) if failed else ''))
    sys.exit(1 if failed else 0)


if __name__ == '__main__':
    main()
