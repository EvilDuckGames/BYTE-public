"""Settings > Browser tab: custom tab title, custom tab icon, about:blank mode.

  python3 scripts/check-tab-settings.py [BYTE address, default http://127.0.0.1:8900]

Headless Chrome. Opens example.com through BYTE; changes nothing on the server.
"""
import base64, os, sys, tempfile
from playwright.sync_api import sync_playwright

B = (sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:8900').rstrip('/')
SHOTS = os.environ.get('SHOTS')
failed = []
PNG = base64.b64decode('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==')


def check(name, ok, detail=''):
    print(('PASS: ' if ok else 'FAIL: ') + name + (f'  [{detail}]' if detail and not ok else ''), flush=True)
    if not ok: failed.append(name)


def settings(pg):
    pg.evaluate("navigate(active, 'byte://settings')")
    pg.wait_for_selector('input[data-set=tabTitle]', state='visible', timeout=10000)
    pg.wait_for_timeout(700)


ICON = "document.querySelector('link[rel~=icon]').getAttribute('href')"

with sync_playwright() as p:
    browser = p.chromium.launch(channel='chrome', headless=True, args=['--mute-audio'])
    for mode, size in (('server', {'width': 1366, 'height': 768}), ('full', {'width': 1280, 'height': 800})):
        print(f'--- {mode} mode, {size["width"]}x{size["height"]}')
        ctx = browser.new_context(viewport=size)
        ctx.add_init_script("if (location.pathname === '/browse' && !localStorage.getItem('byte:settings')) localStorage.setItem('byte:settings', JSON.stringify({browseMode:'%s', background:'static'}));" % mode)
        pg = ctx.new_page(); errors = []
        pg.on('pageerror', lambda e: errors.append(str(e)))
        pg.goto(B + '/browse'); pg.wait_for_selector('#homeAddr')
        default_icon = pg.evaluate(ICON)
        check('starts with BYTE’s own title and icon', pg.title() == 'BYTE' and 'svg' in default_icon, pg.title())

        # 1. title
        settings(pg)
        pg.fill('input[data-set=tabTitle]', 'My Notes')
        check('typed title becomes the tab title', pg.title() == 'My Notes', pg.title())
        pg.evaluate("navigate(active, 'https://example.com/')")
        pg.wait_for_function("active.title === 'Example Domain'", timeout=40000)
        check('the chosen title stays while browsing', pg.title() == 'My Notes', pg.title())
        pg.reload(); pg.wait_for_selector('#homeAddr', state='attached'); pg.wait_for_function("typeof tabs !== 'undefined' && !!active && !document.getElementById('intro')")
        check('the title is kept after reopening', pg.title() == 'My Notes', pg.title())

        # 2. icon
        settings(pg)
        pg.click('.ico-pick[title=Globe]')
        globe = pg.evaluate(ICON)
        check('picking an icon changes the tab icon', globe != default_icon and globe.startswith('data:image/svg+xml'))
        f = os.path.join(tempfile.mkdtemp(), 'icon.png'); open(f, 'wb').write(PNG)
        pg.set_input_files('input[data-set=tabIcon]', f)
        pg.wait_for_function(ICON + ".startsWith('data:image/png')", timeout=5000)
        up = pg.evaluate(ICON)
        check('an uploaded picture becomes the tab icon (64 px PNG)', up.startswith('data:image/png') and len(up) < 20000, str(len(up)))
        t = os.path.join(tempfile.mkdtemp(), 'not.txt'); open(t, 'w').write('hello')
        pg.set_input_files('input[data-set=tabIcon]', t); pg.wait_for_timeout(600)
        check('a file that is not a picture is refused and the icon stays', pg.evaluate(ICON) == up)
        pg.reload(); pg.wait_for_selector('#homeAddr', state='attached'); pg.wait_for_function("typeof tabs !== 'undefined' && !!active && !document.getElementById('intro')")
        check('the icon is kept after reopening', pg.evaluate(ICON) == up)
        if SHOTS and mode == 'server':
            settings(pg); pg.evaluate("document.querySelector('input[data-set=tabTitle]').scrollIntoView({block:'center'})"); pg.wait_for_timeout(500); pg.screenshot(path=os.path.join(SHOTS, 'tab-settings.png'))

        # 3. about:blank
        settings(pg)
        pg.evaluate("window.__open = window.open; window.open = () => null; 0")
        pg.click('button[data-act=aboutBlank]'); pg.wait_for_timeout(600)
        check('a blocked pop-up gives a message instead of an error', 'blocked' in pg.evaluate("document.getElementById('toast').textContent") and not errors, str(errors))
        pg.evaluate("window.open = window.__open; 0")
        with ctx.expect_page() as np: pg.click('button[data-act=aboutBlank]')
        out = np.value; out.wait_for_timeout(500)
        out.on('pageerror', lambda e: errors.append('blank: ' + str(e)))
        check('the new tab’s address is about:blank', out.url == 'about:blank', out.url)
        inner = out.frame_locator('iframe')
        inner.locator('#homeAddr').wait_for(state='attached', timeout=15000)      # (it brings the open tabs along, so the new tab page may not be showing)
        fr = [x for x in out.frames if x.url.startswith(B + '/browse')][0]
        fr.wait_for_function("typeof tabs !== 'undefined' && !!active && !document.getElementById('intro')")
        check('BYTE runs inside it, once', len(out.frames) >= 2 and fr.evaluate('tabs.length') == 1)
        check('the about:blank tab shows the chosen title and icon', out.title() == 'My Notes' and out.evaluate("(document.querySelector('link[rel=icon]') || {}).href || ''") == up, out.title())
        fr.evaluate("navigate(active, 'https://example.com/')")
        fr.wait_for_function("active.title === 'Example Domain' && active.kind === '%s'" % ('lite' if mode == 'server' else 'full'), timeout=40000)
        body = [x for x in out.frames if x != fr and x != out.main_frame and 'Example Domain' in (x.title() or '')]
        check(f'a web page opens inside it ({mode})', bool(body))
        check('the address still reads about:blank while browsing', out.url == 'about:blank')
        fr.evaluate("navigate(active, 'byte://games')"); out.wait_for_timeout(2500)
        check('games list opens inside it', any('/__byte/page/games' in x.url for x in out.frames))
        check('the first BYTE tab is untouched', pg.evaluate('tabs.length') >= 1 and pg.title() == 'My Notes' and pg.url.startswith(B + '/browse'))
        if SHOTS and mode == 'server':
            fr.evaluate("navigate(active, 'byte://settings')"); out.wait_for_timeout(1500)
            fr.evaluate("document.querySelector('button[data-act=aboutBlank]').scrollIntoView({block:'center'})"); out.wait_for_timeout(500); out.screenshot(path=os.path.join(SHOTS, 'tab-blank.png'))
        # reset inside the blank tab, then leave it
        fr.evaluate("navigate(active, 'byte://settings')")
        inner.locator('button[data-reset=tabTitle]').click(); inner.locator('button[data-reset=tabIcon]').click(); out.wait_for_timeout(400)
        check('reset gives the about:blank tab its plain look back', out.title() == '' and out.evaluate("!document.querySelector('link[rel=icon]')"), out.title())
        check('reset restores BYTE’s own title and icon', fr.evaluate('document.title').endswith('BYTE') and fr.evaluate('document.title') != 'My Notes' and fr.evaluate(ICON) == default_icon, fr.evaluate('document.title'))
        label = inner.locator('button[data-act=aboutBlank]').text_content()
        inner.locator('button[data-act=aboutBlank]').click()
        out.wait_for_url(B + '/browse', timeout=15000); out.wait_for_selector('#homeAddr', state='attached'); out.wait_for_function("typeof tabs !== 'undefined' && !!active")
        check('“Open BYTE normally” turns the tab back into ordinary BYTE', label == 'Open BYTE normally' and out.evaluate('parent === window') and out.title().endswith('BYTE'), label)
        check('no script errors', not errors, str(errors[:3]))
        ctx.close()
    browser.close()
print(f"\n{'FAILED: ' + ', '.join(failed) if failed else 'All checks passed.'}")
sys.exit(1 if failed else 0)
