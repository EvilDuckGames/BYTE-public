#!/usr/bin/env python3
"""Games reaching other servers through a wisp server (GAMES_WISP). Needs nothing running:
   python3 scripts/check-game-wisp.py
Starts scripts/game-wisp-rig.js itself. The browser is forbidden from contacting the "outside"
server directly, so every answer below can only have come through wisp."""
import json, os, subprocess, sys
from playwright.sync_api import sync_playwright
HERE=os.path.dirname(os.path.abspath(__file__)); NODE=os.path.expanduser('~/.local/node/bin/node')
if not os.path.exists(NODE): NODE='node'
ok=0; bad=0
def check(name, cond, info=''):
    global ok,bad
    print(('PASS: ' if cond else 'FAIL: ')+name+('' if cond else '  ['+str(info)[:400]+']'))
    if cond: ok+=1
    else: bad+=1
def rig(dead=False):
    env=dict(os.environ)
    if dead: env['RIG_DEAD_WISP']='1'
    pr=subprocess.Popen([NODE, os.path.join(HERE,'game-wisp-rig.js')], stdout=subprocess.PIPE, env=env, text=True)
    return pr, json.loads(pr.stdout.readline())
def game(pg, port):
    pg.goto('http://127.0.0.1:%d/' % port)
    for _ in range(100):
        f=next((f for f in pg.frames if f.url.endswith('/game.html')),None)
        if f and f.evaluate("!!window.__byteGame"): return f
        pg.wait_for_timeout(100)
    raise RuntimeError('game frame did not load')
XHR="""([url, kind, method, body]) => new Promise(done => { const x = new XMLHttpRequest(), ev = []; x.open(method || 'GET', url); if (kind) x.responseType = kind; x.setRequestHeader('X-Game', 'xhr');
  for (const t of ['loadstart','progress','load','error','abort','timeout','loadend']) x.addEventListener(t, () => ev.push(t)); let states = []; x.onreadystatechange = () => states.push(x.readyState);
  x.onloadend = () => done({ status: x.status, ev, states, url: x.responseURL, type: x.getResponseHeader('content-type'), all: x.getAllResponseHeaders(), isX: x instanceof XMLHttpRequest,
    out: kind === 'arraybuffer' ? x.response && x.response.byteLength : kind === 'blob' ? x.response && x.response.size : kind === 'json' ? x.response : x.responseText });
  x.send(body); })"""
WS="""([url, proto]) => new Promise(done => { const s = proto ? new WebSocket(url, proto) : new WebSocket(url), got = []; let opened = false; s.binaryType = 'arraybuffer';
  const t = setTimeout(() => done({ timeout: true, got, state: s.readyState }), 15000);
  s.onopen = () => { opened = true; s.send('hi'); s.send(new Uint8Array([1,2,3])); };
  s.addEventListener('message', e => { got.push(typeof e.data === 'string' ? e.data : 'bin' + new Uint8Array(e.data).join('')); if (got.length === 3) s.close(1000, 'bye'); });
  s.onclose = e => { clearTimeout(t); done({ opened, got, code: e.code, isWS: s instanceof WebSocket, proto: s.protocol, state: s.readyState, consts: s.OPEN === 1 && WebSocket.OPEN === 1 }); }; })"""
with sync_playwright() as p:
    b=p.chromium.launch(channel='chrome',headless=True)
    pr,r=rig(); O='http://'+r['outside']
    try:
        c=b.new_context(); direct=[]
        c.route('**/*', lambda rt: (direct.append(rt.request.url), rt.abort()) if (r['outside'] in rt.request.url or r['ws'] in rt.request.url) else rt.continue_())
        if hasattr(c,'route_web_socket'): c.route_web_socket(lambda u: r['ws'] in u, lambda ws: (direct.append(ws.url), ws.close()))
        pg=c.new_page(); errs=[]; pg.on('pageerror',lambda e:errs.append(str(e)))
        f=game(pg, r['page'])
        check('fetch to another server arrives (through wisp, no CORS needed)', f.evaluate("u => fetch(u).then(r => r.text())", O+'/hello')=='hello from outside')
        v=f.evaluate("u => fetch(u, {method:'POST', body: JSON.stringify({a:1}), headers: {'content-type':'application/json','x-game':'yes'}}).then(async r => ({s: r.status, x: r.headers.get('x-extra'), hid: [r.headers.get('x-hidden'), r.headers.get('server')], ct: r.headers.get('content-type'), j: await r.json(), ok: r.ok}))", O+'/echo')
        check('answer headers: only the ones a browser would show a page (plain ones and those the server exposes)', v['hid']==[None,None] and v['ct']=='application/json' and v['x']=='yes', v)
        check('POST: method, body and headers are passed on; status and headers come back', v['s']==201 and v['x']=='yes' and v['j']['body']=='{"a":1}' and v['j']['type']=='application/json' and v['j']['custom']=='yes' and v['j']['method']=='POST', v)
        check('the far server sees a browser name and where the game is from', 'Mozilla' in v['j']['ua'] and v['j']['origin'].startswith('http://127.0.0.1'), v['j'])
        v=f.evaluate("u => fetch(u).then(async r => ({t: await r.text(), url: r.url, red: r.redirected}))", O+'/redirect')
        check('redirects are followed', v['t']=='hello from outside' and v['url'].endswith('/hello?after=redirect') and v['red'], v)
        v=f.evaluate("u => fetch(u).then(async r => r.status + ':' + await r.text())", O+'/busy')
        check('"too many requests" through wisp, and a direct request is not possible: the answer is passed on as it is', v=='429:slow down', v)
        direct.clear()
        check('redirect: "manual" hands back the redirect itself', f.evaluate("u => fetch(u, {redirect:'manual'}).then(r => r.status)", O+'/redirect')==302)
        check('packed (gzip) answers are unpacked', f.evaluate("u => fetch(u).then(r => r.json()).then(j => j.packed)", O+'/gz')==True)
        check('an answer without a body works', f.evaluate("u => fetch(u).then(async r => r.status + ':' + (await r.text()).length)", O+'/none')=='204:0')
        check('a Request object works too', f.evaluate("u => fetch(new Request(u, {method:'PUT', body:'abc'})).then(r => r.json()).then(j => j.method + j.body)", O+'/echo')=='PUTabc')
        check('abort stops a request with AbortError', f.evaluate("u => { const a = new AbortController(); setTimeout(() => a.abort(), 300); return fetch(u, {signal: a.signal}).then(() => 'answered', e => e.name); }", O+'/slow')=='AbortError')
        check('the game\'s own files are still fetched the normal way', f.evaluate("fetch('/own.txt').then(r => r.text())")=='own file')
        v=f.evaluate(XHR, [O+'/echo','json','POST','data'])
        check('XMLHttpRequest: POST with json answer', v['status']==201 and v['out'] and v['out']['body']=='data' and v['out']['custom']=='xhr' and v['isX'] and 'x-extra: yes' in v['all'], v)
        check('XMLHttpRequest: events in the usual order', v['ev'][0]=='loadstart' and v['ev'][-2:]==['load','loadend'] and v['states'][0]==2 and v['states'][-1]==4, v)
        v=f.evaluate(XHR, [O+'/hello','',None,None]); check('XMLHttpRequest: text', v['out']=='hello from outside' and v['url']==O+'/hello', v)
        v=f.evaluate(XHR, [O+'/gz','arraybuffer',None,None]); check('XMLHttpRequest: arraybuffer', v['status']==200 and v['out']>5000, v)
        v=f.evaluate(XHR, [O+'/hello','blob',None,None]); check('XMLHttpRequest: blob', v['out']==18, v)
        v=f.evaluate("u => new Promise(d => { const x = new XMLHttpRequest(); x.open('GET', u); x.timeout = 400; x.ontimeout = () => d('timeout:' + x.status); x.onload = () => d('load'); x.send(); })", O+'/slow')
        check('XMLHttpRequest: timeout', v=='timeout:0', v)
        v=f.evaluate("new Promise(d => { const x = new XMLHttpRequest(); x.open('GET', '/own.txt'); x.onload = () => d(x.responseText); x.send(); })")
        check('XMLHttpRequest: own files the normal way', v=='own file', v)
        v=f.evaluate(WS, ['ws://'+r['ws']+'/ws', None])
        check('WebSocket: opens, text and binary both ways, closes', v.get('opened') and v.get('got')==['welcome none','echo:hi','bin123'] and v.get('code')==1000 and v.get('isWS') and v.get('consts') and v.get('state')==3, v)
        v=f.evaluate(WS, ['ws://'+r['ws']+'/ws', ['game.v1']])
        check('WebSocket: sub-protocol is sent', v.get('got',[None])[0]=='welcome game.v1' and v.get('proto')=='game.v1', v)
        v=f.evaluate("u => new Promise(d => { const s = new WebSocket(u); let e = 0; s.onerror = () => e++; s.onclose = c => d(e + ':' + c.code + ':' + s.readyState); })", 'ws://'+r['outside'].split(':')[0]+':9/ws')
        check('WebSocket: a server that is not there gives error then close', v=='1:1006:3', v)
        seen=json.loads(pg.request.get('http://127.0.0.1:%s/seen' % r['outside'].split(':')[1]).text())
        check('the browser itself never contacted the other server', not direct, direct)
        check('the wisp server carried it', seen['wisp']>=1 and seen['ws']==2, seen)
        check('no script errors', not errs, errs); c.close()
    finally: pr.kill()
    pr,r=rig(); O='http://'+r['outside']
    try:
        c=b.new_context(); pg=c.new_page(); f=game(pg, r['page'])
        v=f.evaluate("u => fetch(u, {method:'POST', body:'a=1'}).then(async r => r.status + ':' + await r.text())", O+'/busy')
        check('"too many requests" through wisp: asked once more from the visitor\'s own connection', v=='200:direct ok', v)
        v=f.evaluate(XHR, [O+'/busy','',None,None]); check('the same for XMLHttpRequest', v['status']==200 and v['out']=='direct ok', v)
        check('other requests still go through wisp', f.evaluate("u => fetch(u).then(r => r.text())", O+'/hello')=='hello from outside')
        c.close()
    finally: pr.kill()
    # wisp server that does not answer: games work as before (direct)
    pr,r=rig(dead=True); O='http://'+r['outside']
    try:
        c=b.new_context(); pg=c.new_page(); f=game(pg, r['page'])
        check('wisp down: fetch falls back to a direct request', f.evaluate("u => fetch(u).then(r => r.text())", O+'/cors')=='direct ok')
        v=f.evaluate(WS, ['ws://'+r['ws']+'/ws', None])
        check('wisp down: WebSocket falls back to a direct one', v.get('got')==['welcome none','echo:hi','bin123'], v)
        v=f.evaluate(XHR, [O+'/cors','',None,None]); check('wisp down: XMLHttpRequest still works', v['out']=='direct ok', v)
        c.close()
    finally: pr.kill()
    b.close()
print('\n%d passed, %d failed' % (ok,bad)); sys.exit(1 if bad else 0)
