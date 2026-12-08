"""Check BYTE's two modes. Add --geforce to also open the signed-out NVIDIA app."""
import re
import sys
from pathlib import Path
from time import monotonic
from playwright.sync_api import Error as PlaywrightError, sync_playwright

base = sys.argv[1]


def engine_requests(urls):
    return [u for u in urls if '/scram/scramjet.js' in u or '/sjc/controller.api.js' in u]


def check_geforce(page):
    address = page.locator('#addr')
    address.fill('https://play.geforcenow.com/')
    address.press('Enter')
    # GeForce NOW stays in the selected mode: a Server rewrite tab, no Full engine.
    page.wait_for_function("active.geforceSession && active.kind === 'lite' && engine === 'lite'", timeout=35000)
    frame = page.frame_locator('#views > iframe:not([hidden])')
    print('In the Chrome window, review any NVIDIA consent prompt. The check clicks Get In '
          'when it finds the button. You can also click it yourself. Leave the sign-in fields empty.', flush=True)

    # Follow the visible BYTE tab, including a new sign-in popup. Use the
    # actual document's upstream host, rather than the address bar mid-navigation.
    state_of_tab = r"""() => {
        const t = active, doc = t.frame?.contentDocument;
        const url = t.kind === 'full' ? unwrap(fullUrl(t)) : t.kind === 'lite' ? realOf(t.frame.contentWindow) : '';
        return {host: hostOf(url), kind: t.kind, geforce: !!t.geforceSession,
                unsupported: /^https:\/\/(?:www\.)?nvidia\.com\/(?:[a-z-]+\/)?geforce-now\/unsupported-device\b/i.test(url),
                proxyError: doc?.title === "Can't open page",
                ready: doc?.readyState || 'pending', bodySize: doc?.body?.innerText?.length || 0};
    }"""
    login_hosts = {'login.nvidia.com', 'accounts.nvgs.nvidia.com', 'login.nvgs.nvidia.com'}
    invalid = frame.get_by_text(re.compile(r'invalid[ _]+redirect(?:[ _]+uri)?|redirect[ _]+uri mismatch', re.I))
    username = frame.locator('input[type="email"]:visible, input[autocomplete="username"]:visible, '
                             'input[type="text"][name*="email" i]:visible, input[placeholder*="email" i]:visible')
    provider = frame.get_by_role('button', name=re.compile(r'^(?:log|sign|continue) (?:in )?with (?:Google|Apple|Discord|NVIDIA)', re.I))
    get_in = frame.get_by_role('button', name=re.compile(r'^get in$', re.I)).first
    clicked = False
    deadline = monotonic() + 150
    problem = 'The sign-in form did not appear within 150 seconds.'
    while monotonic() < deadline:
        state = page.evaluate(state_of_tab)
        if state['proxyError']:
            problem = 'BYTE displayed a connection error while opening the site.'
            break
        if state['unsupported']:
            problem = 'NVIDIA directed this browser to its unsupported-device page.'
            break
        if state['host'] == 'play.geforcenow.com' and not clicked and get_in.is_visible():
            try:
                get_in.click(timeout=700)
                clicked = True
            except PlaywrightError:
                pass  # A consent dialog can cover the button.
        if state['host'] in login_hosts:
            if invalid.first.is_visible():
                problem = 'NVIDIA returned invalid redirect during Get In.'
                break
            if state['kind'] == 'lite' and state['geforce'] and (username.first.is_visible() or provider.first.is_visible()):
                print('PASS: Get In reached NVIDIA’s sign-in form in a Server rewrite tab', flush=True)
                problem = None
                break
        page.wait_for_timeout(400)
    else:
        state = page.evaluate(state_of_tab)

    if problem:
        print(f"BYTE tab: engine={state['kind']}, host={state['host'] or '(no upstream document)'}, "
              f"document={state['ready']}, visible text length={state['bodySize']}", flush=True)
        if state['host'] == 'play.geforcenow.com':
            # Only the signed-out app frame; keep BYTE's address bar and auth pages out of the image.
            capture = Path(__file__).resolve().parents[1] / '.work' / 'geforce-check.png'
            capture.parent.mkdir(exist_ok=True)
            try:
                page.locator('#views > iframe:not([hidden])').screenshot(path=capture, timeout=5000)
                print(f'Signed-out app screenshot saved to {capture}', flush=True)
            except PlaywrightError:
                print('The GeForce NOW frame was unavailable for a screenshot.', flush=True)
        raise SystemExit(f'GeForce NOW check stopped. {problem}')

    address.fill('https://example.com/')
    address.press('Enter')
    page.wait_for_function("active.kind === 'lite' && active.frame?.contentDocument?.title === 'Example Domain'", timeout=30000)
    print('PASS: Leaving GeForce NOW in the same tab stays in Server rewrite')


with sync_playwright() as playwright:
    browser = playwright.chromium.launch(channel='chrome', headless='--geforce' not in sys.argv[2:], args=['--mute-audio'])
    for mode in ('server', 'full'):
        context = browser.new_context()
        context.add_init_script(f"localStorage.setItem('byte:settings', JSON.stringify({{browseMode:'{mode}', background:'static'}}));")
        page = context.new_page()
        requests = []
        page.on('request', lambda request: requests.append(request.url))
        page.goto(base + '/browse', wait_until='domcontentloaded')
        page.wait_for_selector('#homeAddr')
        assert not engine_requests(requests), f'{mode}: engine files loaded on the home page'
        assert page.evaluate('engine') == ('lite' if mode == 'server' else 'full')

        page.evaluate("newTab('https://example.com/')")
        if mode == 'server':
            page.wait_for_function("active && active.kind === 'lite' && active.frame", timeout=15000)
            page.wait_for_function("active.frame.contentDocument && active.frame.contentDocument.title === 'Example Domain'", timeout=30000)
            assert not engine_requests(requests), 'Server mode downloaded a Full engine file'
            print('PASS: Server mode opens example.com without either Full engine file')
            if '--geforce' in sys.argv[2:]:
                check_geforce(page)
                assert not engine_requests(requests), 'GeForce NOW downloaded a Full engine file in Server mode'
                print('PASS: GeForce NOW sign-in used neither Full engine file')
        else:
            page.wait_for_function('window.$scramjet && window.$scramjetController && scramjet', timeout=30000)
            page.wait_for_function("active && active.kind === 'full' && active.frame && active.frame.contentDocument && active.frame.contentDocument.title === 'Example Domain'", timeout=30000)
            loaded = engine_requests(requests)
            assert any('/scram/scramjet.js' in u for u in loaded), loaded
            assert any('/sjc/controller.api.js' in u for u in loaded), loaded
            print('PASS: Full mode loads both files on the first web navigation and opens example.com')
        context.close()
    browser.close()
