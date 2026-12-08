#!/usr/bin/env python3
"""Regression checks for bugs found in the November 2026 review (run against the local BYTE on 127.0.0.1:8900):
   python3 scripts/check-fixes.py
The launcher is opened under a public-looking name (byte.localtest, pointed at this machine by a browser flag),
because on 127.0.0.1 itself /browse is not sent to the home page."""
import sys
import json
from playwright.sync_api import sync_playwright
B='http://127.0.0.1:8900'; L='http://byte.localtest:8900'
READY="typeof tabs !== 'undefined' && !!active && !document.getElementById('intro')"
ok=0; bad=0
def check(name, cond, info=''):
    global ok,bad
    print(('PASS: ' if cond else 'FAIL: ')+name+('' if cond else '  ['+str(info)[:300]+']'))
    if cond: ok+=1
    else: bad+=1
def fr(pg, part, t=15000):
    for _ in range(t//100):
        f=next((f for f in pg.frames if part in f.url),None)
        if f: return f
        pg.wait_for_timeout(100)
    raise RuntimeError('no frame '+part)
with sync_playwright() as p:
    b=p.chromium.launch(channel='chrome',headless=True,args=['--host-resolver-rules=MAP byte.localtest 127.0.0.1','--unsafely-treat-insecure-origin-as-secure=http://byte.localtest:8900'])
    # 1. BYTE's Back arrow inside the launcher, on a tab with nothing to go back to
    c=b.new_context(); pg=c.new_page(); errs=[]; pg.on('pageerror',lambda e:errs.append(str(e)))
    pg.goto(L+'/'); pg.mouse.click(200,200); fr(pg,'/__byte/home').click('a[href="/browse"]'); pg.wait_for_selector('#cover:not([hidden])'); pg.mouse.click(200,200)
    f=fr(pg,L+'/browse'); f.wait_for_function(READY, timeout=30000)
    f.evaluate("navigate(active, 'byte://about')"); fr(pg,'/__byte/page/about'); pg.wait_for_timeout(600)
    f.click('#back'); pg.wait_for_timeout(700)
    check('Back in BYTE with nothing to go back to does not close BYTE in the launcher', pg.evaluate("document.getElementById('cover').hidden && document.querySelectorAll('iframe').length === 1"))
    f.evaluate("navigate(active, 'byte://changelog')"); fr(pg,'/__byte/page/changelog'); pg.wait_for_timeout(600)
    f.click('#back'); 
    for _ in range(40):
        if f.evaluate("active.url")=='byte://about': break
        pg.wait_for_timeout(100)
    check('Back still goes back inside the tab when it can', f.evaluate("active.url")=='byte://about' and pg.evaluate("document.getElementById('cover').hidden"), f.evaluate("active.url"))
    check('launcher: no script errors', not errs, errs); c.close()
    # 3. crash guard keeps the held-back tabs
    c=b.new_context(); pg=c.new_page(); errs=[]; pg.on('pageerror',lambda e:errs.append(str(e)))
    sess=json.dumps({'v':1,'at':1,'active':0,'tabs':[{'url':'byte://about','title':'About'},{'url':'byte://changelog','title':'What is new'}]})
    pg.add_init_script("if (!sessionStorage.getItem('seeded')) { sessionStorage.setItem('seeded','1'); localStorage.setItem('byte:session', %s); localStorage.setItem('byte:session:starts', '{\"n\":3}'); }" % json.dumps(sess))
    pg.goto(B+'/browse'); pg.wait_for_function(READY, timeout=30000); pg.wait_for_timeout(1500)
    check('after bad starts the tabs are held back, not thrown away', len(json.loads(pg.evaluate("localStorage.getItem('byte:session')"))['tabs'])==2)
    pg.wait_for_timeout(3200); pg.reload(); pg.wait_for_function(READY, timeout=30000); pg.wait_for_timeout(1200)
    check('and they come back on the next start', pg.evaluate("tabs.map(t => t.url).join()")=='byte://about,byte://changelog', pg.evaluate("tabs.map(t => t.url).join()"))
    check('guard: no script errors', not errs, errs); c.close()
    # 4. ?url= opens once
    c=b.new_context(); pg=c.new_page()
    pg.goto(B+'/browse?url=byte%3A%2F%2Fabout'); pg.wait_for_function(READY, timeout=30000); pg.wait_for_timeout(1200)
    check('the ?url= part is taken out of the address', pg.url==B+'/browse', pg.url)
    pg.wait_for_timeout(3200); pg.reload(); pg.wait_for_function(READY, timeout=30000); pg.wait_for_timeout(1000)
    check('a reload does not open it a second time', pg.evaluate("tabs.filter(t => t.url === 'byte://about').length")==1, pg.evaluate("tabs.map(t => t.url).join()")); c.close()
    # 9. damaged storage
    for name, key, val in [('favicons','byte:nofav','null'),('bookmarks','byte:bookmarks','[{"id":"x","type":"folder"},{"id":"y","type":"link"},{"id":"z","type":"folder","children":[null,{"id":"q","type":"link","url":"https://a.test/"}]}]'),('history','byte:history','[{"url":5,"at":1},{"url":"https://a.test/","at":2}]')]:
        c=b.new_context(); pg=c.new_page(); errs=[]; pg.on('pageerror',lambda e:errs.append(str(e)))
        pg.add_init_script("localStorage.setItem(%s, %s)" % (json.dumps(key), json.dumps(val)))
        pg.goto(B+'/browse'); pg.wait_for_function(READY, timeout=30000)
        for u in ['byte://bookmarks','byte://history']:
            pg.evaluate("navigate(active, '%s')" % u); pg.wait_for_timeout(700)
        check(f'damaged saved {name}: BYTE starts and its panels open', not errs and pg.evaluate("tabs.length")>=1, errs); c.close()
    # 10/11 phone widths
    c=b.new_context(viewport={'width':340,'height':700}); pg=c.new_page()
    pg.goto(B+'/browse'); pg.wait_for_function(READY, timeout=30000)
    pg.evaluate("navigate(active, 'byte://about')"); f=fr(pg,'/__byte/page/about'); f.wait_for_selector('dl'); pg.wait_for_timeout(500)
    check('About fits a 340px phone (shortcut list readable)', f.evaluate("document.documentElement.scrollWidth <= innerWidth + 1"), f.evaluate("[document.documentElement.scrollWidth, innerWidth]")); c.close()
    # Alt+H: hide BYTE behind a black screen
    c=b.new_context(); pg=c.new_page(); errs=[]; pg.on('pageerror',lambda e:errs.append(str(e)))
    pg.goto(B+'/browse'); pg.wait_for_function(READY, timeout=30000)
    pg.evaluate("navigate(active, 'byte://about')"); f=fr(pg,'/__byte/page/about'); f.wait_for_selector('h1'); pg.wait_for_timeout(400)
    title=pg.title(); pg.locator('#tabs').click(position={'x':5,'y':5}, force=True) if pg.query_selector('#tabs') else None
    pg.keyboard.press('Alt+KeyH'); pg.wait_for_selector('#hideCover')
    st=pg.evaluate("(() => { const r = document.getElementById('hideCover').getBoundingClientRect(); return [r.width === innerWidth && r.height === innerHeight, getComputedStyle(document.getElementById('hideCover')).backgroundColor, document.title.replace(/\\u200e/g, ''), document.querySelector('link[rel~=icon]').getAttribute('href').includes('circle')]; })()")
    check('Alt+H covers BYTE in black and blanks the tab name and icon', st==[True,'rgb(0, 0, 0)','',False], st)
    pg.keyboard.press('KeyA'); pg.wait_for_selector('#hideCover', state='detached')
    check('any key brings BYTE back as it was', pg.title()==title and pg.evaluate("active.url")=='byte://about', pg.title())
    f.locator('h1').click(); pg.keyboard.press('Alt+KeyH'); pg.wait_for_selector('#hideCover')
    check('it works while a BYTE page has the keyboard', pg.evaluate("Hide.active"))
    pg.mouse.click(300,300); pg.wait_for_selector('#hideCover', state='detached')
    check('a click brings it back too', pg.evaluate("!Hide.active"))
    check('hide: no script errors', not errs, errs); c.close()
    # the same inside the launcher: the launcher's tab goes blank as well
    c=b.new_context(); pg=c.new_page()
    pg.goto(L+'/'); pg.mouse.click(200,200); fr(pg,'/__byte/home').click('a[href="/browse"]'); pg.wait_for_selector('#cover:not([hidden])'); pg.mouse.click(200,200)
    f=fr(pg,L+'/browse'); f.wait_for_function(READY, timeout=30000); pg.wait_for_timeout(500)
    f.evaluate("Hide.on()"); pg.wait_for_function("document.title.replace(/\\u200e/g, '') === ''")
    check('hidden inside the launcher: the browser tab is blank too', 'rect' not in pg.evaluate("document.getElementById('icon').href"))
    f.evaluate("Hide.off()"); pg.wait_for_function("document.title === 'BYTE'")
    check('and comes back', 'rect' in pg.evaluate("document.getElementById('icon').href")); c.close()
    b.close()
print(f'\n{ok} of {ok+bad} passed.')
sys.exit(1 if bad else 0)
