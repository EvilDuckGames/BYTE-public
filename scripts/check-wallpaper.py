"""Settings > Background picture: simple built-in pictures and the visitor's own image.

  python3 scripts/check-wallpaper.py [BYTE address, default http://127.0.0.1:8900]

Headless Chrome, muted. Changes nothing on the server.
"""
import os, sys, tempfile, struct, zlib
from playwright.sync_api import sync_playwright

B = (sys.argv[1] if len(sys.argv) > 1 else 'http://127.0.0.1:8900').rstrip('/')
SHOTS = os.environ.get('SHOTS')
failed = []


def check(name, ok, detail=''):
    print(('PASS: ' if ok else 'FAIL: ') + name + (f'  [{detail}]' if detail and not ok else ''), flush=True)
    if not ok: failed.append(name)


def png(w, h):       # a plain red picture, w x h
    row = b'\x00' + b'\xd0\x20\x20' * w
    chunk = lambda t, d: struct.pack('>I', len(d)) + t + d + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)
    return b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', w, h, 8, 2, 0, 0, 0)) + chunk(b'IDAT', zlib.compress(row * h)) + chunk(b'IEND', b'')


def settings(pg):
    pg.evaluate("navigate(active, 'byte://settings')")
    pg.wait_for_selector('.wall-pick', state='visible', timeout=10000)
    pg.wait_for_timeout(700)


WALL = "(() => { const e = document.getElementById('wallpaper'); return { hidden: e.hidden, bg: e.style.background.slice(0, 60), shown: getComputedStyle(e).display !== 'none', flag: document.documentElement.dataset.wall, set: Settings.get('wallpaper'), video: document.querySelectorAll('#backdrop video').length }; })()"

with sync_playwright() as p:
    browser = p.chromium.launch(channel='chrome', headless=True, args=['--mute-audio'])
    for label, size, bg in (('desktop', {'width': 1366, 'height': 768}, 'video'), ('phone width', {'width': 390, 'height': 780}, 'static')):
        print(f'--- {label}, {size["width"]}x{size["height"]}')
        ctx = browser.new_context(viewport=size)
        ctx.add_init_script("if (location.pathname === '/browse' && !localStorage.getItem('byte:settings')) localStorage.setItem('byte:settings', JSON.stringify({browseMode:'server', background:'%s'}));" % bg)
        pg = ctx.new_page(); errors = []
        pg.on('pageerror', lambda e: errors.append(str(e)))
        pg.goto(B + '/browse'); pg.wait_for_selector('#homeAddr'); pg.wait_for_timeout(1500)
        v = pg.evaluate(WALL)
        check('starts with the theme background, no picture', v['hidden'] and not v['shown'] and v['set'] == '' and not v['flag'], v)
        settings(pg)
        n = pg.evaluate("document.querySelectorAll('.wall-pick:not([hidden])').length")
        check('picker shows Theme and 12 simple pictures; "Your image" hidden until one is uploaded', n == 13, n)
        pg.click('.wall-pick[data-v=sunset]'); pg.wait_for_timeout(400)
        v = pg.evaluate(WALL)
        check('picking a simple picture shows it', v['shown'] and 'gradient' in v['bg'] and v['set'] == 'sunset' and v['flag'] == '1', v)
        check('no background video plays under a picture', v['video'] == 0, v)
        check('the picked one is marked', pg.evaluate("document.querySelector('.wall-pick[aria-checked=true]').dataset.v") == 'sunset')
        if SHOTS: pg.screenshot(path=os.path.join(SHOTS, f'wall-{size["width"]}-settings.png'))
        for w in ('grid', 'aurora', 'black'):
            pg.click(f'.wall-pick[data-v={w}]'); pg.wait_for_timeout(150)
            v = pg.evaluate(WALL); check(f'{w} shows', v['shown'] and v['set'] == w and v['bg'] != '', v)
        # upload
        d = tempfile.mkdtemp(); big = os.path.join(d, 'big.png'); bad = os.path.join(d, 'notes.txt')
        open(big, 'wb').write(png(3000, 1500)); open(bad, 'w').write('not a picture')
        pg.set_input_files('input[data-set=wallpaper]', big); pg.wait_for_timeout(1500)
        v = pg.evaluate(WALL)
        check('uploading an image shows it', v['shown'] and v['set'] == 'own' and 'url(' in v['bg'], v)
        dim = pg.evaluate("new Promise(r => { const i = new Image(); i.onload = () => r([i.naturalWidth, i.naturalHeight, localStorage.getItem('byte:wallpaper').length]); i.src = localStorage.getItem('byte:wallpaper'); })")
        check('a large image is shrunk (3000x1500 -> 1920x960) and kept as a small JPEG', dim[0] == 1920 and dim[1] == 960 and dim[2] < 1400000, dim)
        check('"Your image" appears in the picker, marked', pg.evaluate("(() => { const b = document.querySelector('.wall-pick[data-v=own]'); return !b.hidden && b.getAttribute('aria-checked') === 'true'; })()"))
        pg.set_input_files('input[data-set=wallpaper]', bad); pg.wait_for_timeout(600)
        v = pg.evaluate(WALL)
        check('a file that is not an image is refused and the picture stays', v['set'] == 'own' and v['shown'], v)
        pg.click('.wall-pick[data-v=ocean]'); pg.wait_for_timeout(200)
        pg.click('.wall-pick[data-v=own]'); pg.wait_for_timeout(200)
        check('can switch to a simple picture and back to the uploaded one', pg.evaluate(WALL)['set'] == 'own')
        pg.reload(); pg.wait_for_selector('#homeAddr'); pg.wait_for_timeout(1200)
        v = pg.evaluate(WALL)
        check('the uploaded picture is still there after a reload', v['shown'] and v['set'] == 'own' and 'url(' in v['bg'], v)
        if SHOTS: pg.wait_for_timeout(3500); pg.screenshot(path=os.path.join(SHOTS, f'wall-{size["width"]}-own.png'))
        settings(pg)
        pg.click('button[data-reset=wallpaper]'); pg.wait_for_timeout(400)
        v = pg.evaluate(WALL)
        check('Remove my image: back to the theme background, image gone from this browser', v['hidden'] and v['set'] == '' and pg.evaluate("localStorage.getItem('byte:wallpaper')") is None, v)
        pg.click('.wall-pick[data-v=midnight]'); pg.wait_for_timeout(200)
        pg.click('.wall-pick[data-v=""]'); pg.wait_for_timeout(600)
        v = pg.evaluate(WALL)
        check('Theme: the picture goes away', v['hidden'] and v['set'] == '', v)
        check('no script errors', not errors, errors[:3])
        ctx.close()
    browser.close()
print(f'\n{len(failed)} failed' if failed else '\nall passed'); sys.exit(1 if failed else 0)
