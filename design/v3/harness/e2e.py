"""End-to-end check of the v3 UI with a mocked window.__TAURI__ (mock.js).

    python3 e2e.py OUT_DIR [config ...]      configs: m-dark m-light d-dark d-light legacy

Exercises streaming, stop, ripple, conversations, message actions, image mode,
SMS confirmation, settings sync and every tab; fails on any console error.
"""
import sys, os, shutil, threading, functools, http.server, socketserver, json
from playwright.sync_api import sync_playwright

ROOT = os.path.dirname(os.path.abspath(__file__))
DIST = os.path.join(ROOT, '..', '..', '..', 'source', 'kaixi-tauri', 'dist')
OUT = sys.argv[1] if len(sys.argv) > 1 else ROOT + '/out'
CONFIGS = sys.argv[2:] or ['m-dark', 'm-light', 'd-dark', 'd-light', 'legacy']
os.makedirs(OUT, exist_ok=True)
app = ROOT + '/app'
shutil.rmtree(app, ignore_errors=True)
shutil.copytree(DIST, app)
shutil.copy(ROOT + '/mock.js', app + '/mock.js')
html = open(app + '/index.html', encoding='utf-8').read()
html = html.replace('<script src="theme.js"></script>', '<script src="mock.js"></script>\n<script src="theme.js"></script>')
open(app + '/index.html', 'w', encoding='utf-8').write(html)


class Q(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a):
        pass


srv = socketserver.TCPServer(('127.0.0.1', 0), functools.partial(Q, directory=app))
threading.Thread(target=srv.serve_forever, daemon=True).start()
URL = f'http://127.0.0.1:{srv.server_address[1]}/index.html'

TRACE = [
    {"name": "search", "ok": True, "summary": "۵ نتیجه برای «هوای تهران فردا» — منبع: هواشناسی", "step": 1},
    {"name": "workspace_write", "ok": True, "summary": "weather.md ذخیره شد (۴۸۰ بایت)", "step": 2},
]
REPLY = ("فردا در **تهران** هوا آفتابی است 🌤\n\n1. دمای بیشینه: ۱۴ درجه\n2. کمینه: ۳ درجه\n3. باد ملایم از غرب\n\n"
         "| ساعت | دما |\n|---|---|\n| ۹ صبح | ۸° |\n| ۳ عصر | ۱۴° |\n\nخلاصه را در `weather.md` ورک‌اسپیس هم ذخیره کردم.")

failures, errors = [], []


def check(cond, msg):
    if not cond:
        failures.append(msg)
        print('  FAIL', msg)
    else:
        print('  ok  ', msg)


def run(p, tag):
    theme = 'light' if 'light' in tag else 'dark'
    wide = tag.startswith('d-')
    vw, vh = (1280, 800) if wide else (390, 844)
    b = p.chromium.launch()
    ctx = b.new_context(viewport={'width': vw, 'height': vh}, device_scale_factor=2,
                        color_scheme=theme, locale='fa-IR', has_touch=not wide)
    page = ctx.new_page()
    page.on('console', lambda m: m.type == 'error' and errors.append(f'[{tag}] console: {m.text}'))
    page.on('pageerror', lambda e: errors.append(f'[{tag}] pageerror: {e}'))

    def shot(name, full=False):
        page.screenshot(path=f'{OUT}/{tag}-{name}.png', full_page=full)

    init = f"try{{localStorage.setItem('kaixi.theme','{theme}')}}catch(e){{}}"
    if tag == 'legacy':
        init += ";window.__LEGACY=true;try{localStorage.setItem('kaixi.onboarded','1')}catch(e){}"
    page.add_init_script(init)
    page.goto(URL)
    page.wait_for_timeout(900)
    print(f'[{tag}]')

    if tag == 'legacy':
        page.evaluate("([t,r]) => { window.__AGENT_TRACE=t; window.__AGENT_REPLY=r; }", [TRACE, REPLY])
        page.fill('#chat-input', 'سلام')
        page.click('#btn-send')
        page.wait_for_timeout(1500)
        check(page.locator('.msg.in .bub.md').count() == 1, 'legacy server: reply via action=agent fallback')
        check(not any(c['action'] == 'agent_stream' for c in page.evaluate('__MOCK.calls')), 'legacy: no streaming call issued after probe')
        page.click('#btn-convs')
        page.wait_for_timeout(400)
        check(page.locator('.mcard .emptybox').count() == 1, 'legacy: conversation list explains v3 requirement')
        b.close()
        return

    # ---- onboarding with aurora + name ----
    check(page.locator('#onboarding').is_visible(), 'onboarding visible on first run')
    shot('00-onboarding')
    page.click('#onb-next'); page.wait_for_timeout(450)
    page.click('#onb-next'); page.wait_for_timeout(450)
    page.fill('#onb-name-in', 'کامیاب')
    page.click('#onb-next'); page.wait_for_timeout(600)
    check(page.evaluate("Prefs.get().name") == 'کامیاب', 'onboarding name saved to prefs')
    check('کامیاب' in page.inner_text('#empty-greet'), 'greeting uses the name')

    # ---- ripple mid-animation on a suggestion card ----
    box = page.locator('#sugg .sg').nth(1).bounding_box()
    page.mouse.move(box['x'] + box['width'] * 0.3, box['y'] + box['height'] * 0.5)
    page.mouse.down()
    page.wait_for_timeout(60)
    check(page.locator('#sugg .sg .rpl').count() >= 1, 'ripple element spawned at pointer')
    # freeze the wave at ~22% of its animation so the screenshot shows it mid-flight
    page.evaluate("document.getAnimations().forEach(a => { if (a.animationName === 'rpl-grow') { a.pause(); a.currentTime = a.effect.getTiming().duration * 0.22; } })")
    shot('01-ripple')
    page.evaluate("document.getAnimations().forEach(a => { if (a.animationName === 'rpl-grow') a.play(); })")
    page.mouse.up()
    page.wait_for_timeout(900)
    check(page.locator('.rpl').count() == 0, 'ripple cleaned up after release')
    page.fill('#chat-input', '')

    # ---- streaming agent turn ----
    page.evaluate("([t,r]) => { window.__AGENT_TRACE=t; window.__AGENT_REPLY=r; window.__STREAM_DELAY=70; window.__STEP_DELAY=300; }", [TRACE, REPLY])
    page.fill('#chat-input', 'فردا هوای تهران چطوره؟ خلاصه رو ذخیره کن')
    page.click('#btn-send')
    page.wait_for_timeout(250)
    check(page.locator('#btn-send.stop').count() == 1, 'send button morphs into stop while busy')
    check(page.locator('.think-wave').count() >= 1, 'thinking wave shown before first token')
    page.wait_for_selector('.bub.streaming', timeout=5000)
    page.wait_for_timeout(700)
    check(page.evaluate("document.documentElement.classList.contains('streaming')"), 'header waveform in streaming mode')
    check(page.locator('.steps .st').count() >= 2, 'live agent steps rendered from SSE')
    shot('02-streaming')
    page.wait_for_selector('#btn-send:not(.stop)', timeout=15000)
    page.wait_for_timeout(500)
    last = page.locator('.msg.in').last
    check('آفتابی' in last.inner_text() and last.locator('table').count() == 1, 'final markdown reply rendered')
    check(last.get_attribute('data-id') is not None, 'assistant message got a server id')
    check(page.locator('.msg.out').last.get_attribute('data-id') is not None, 'user message got a server id')
    check(page.inner_text('#chat-title') == 'هوای فردای تهران', 'auto title event updates the header')
    calls = [c['action'] for c in page.evaluate('__MOCK.calls')]
    check('agent_stream' in calls, 'used action=agent_stream')

    # ---- feedback + regenerate ----
    last.locator('[data-act=like]').click()
    page.wait_for_timeout(400)
    check(last.locator('[data-act=like]').get_attribute('aria-pressed') == 'true', 'like toggles on')
    check(page.evaluate("__MOCK.messages.filter(m=>m.role==='assistant').pop().feedback") == 1, 'feedback stored on server')
    page.evaluate("window.__AGENT_REPLY='پاسخ تازه: هوا فردا صاف و خنک است.'; window.__AGENT_TRACE=[]; window.__STREAM_DELAY=20")
    last.locator('[data-act=regenerate]').click()
    page.wait_for_selector('#btn-send:not(.stop)', timeout=10000)
    page.wait_for_timeout(500)
    check('پاسخ تازه' in page.locator('.msg.in').last.inner_text(), 'regenerate replaced the answer')
    check(page.locator('.msg').count() == 2, 'regenerate kept one user + one assistant message')

    # ---- stop mid-stream ----
    page.evaluate("window.__AGENT_REPLY='یک دو سه چهار پنج شش هفت هشت نه ده یازده دوازده سیزده چهارده پانزده'; window.__STREAM_DELAY=120")
    page.fill('#chat-input', 'تا پانزده بشمار')
    page.click('#btn-send')
    page.wait_for_selector('.bub.streaming', timeout=5000)
    page.wait_for_timeout(500)
    page.click('#btn-send')  # stop
    page.wait_for_timeout(300)
    stopped = page.locator('.msg.in').last
    txt = stopped.inner_text()
    check(page.locator('#btn-send.stop').count() == 0, 'stop returns the composer to idle')
    check('یک' in txt and 'پانزده' not in txt, 'partial streamed text kept after stop')
    check(stopped.locator('.stop-tag').count() == 1, 'stopped tag shown')
    page.wait_for_timeout(1200)
    check(any(c['action'] == 'agent_cancel' for c in page.evaluate('__MOCK.calls')), 'agent_cancel sent to server')
    shot('03-stopped')

    # ---- edit a user message ----
    page.evaluate("window.__AGENT_REPLY='جواب ویرایش‌شده'; window.__STREAM_DELAY=15")
    first_user = page.locator('.msg.out').first
    first_user.locator('[data-act=edit]').click()
    page.wait_for_selector('#ff-text')
    page.fill('#ff-text', 'پس‌فردا هوای تهران چطوره؟')
    page.click('.mcard [type=submit]')
    page.wait_for_selector('#btn-send:not(.stop)', timeout=10000)
    page.wait_for_timeout(500)
    check(page.locator('.msg').count() == 2, 'edit truncated the later messages')
    check('پس‌فردا' in page.locator('.msg.out').first.inner_text(), 'edited text shown')
    check(any(c['action'] == 'agent_stream' and c['b'].get('edit_message_id') for c in page.evaluate('__MOCK.calls')), 'edit sent edit_message_id')

    # ---- delete a message ----
    page.locator('.msg.in').last.locator('[data-act=delete]').click()
    page.wait_for_selector('.mcard [data-ok]')
    page.click('.mcard [data-ok]')
    page.wait_for_timeout(700)
    check(page.locator('.msg').count() == 1, 'delete removed the message after confirm')

    # ---- local tool with SMS confirmation ----
    page.evaluate("window.__AGENT_MODE='local'; window.__STREAM_DELAY=20")
    page.fill('#chat-input', 'به مهسا پیامک بده جلسه ساعت ۵ است')
    page.click('#btn-send')
    page.wait_for_selector('.mcard.confirm [data-ok]', timeout=5000)
    page.wait_for_timeout(350)
    shot('04-sms-confirm')
    page.click('.mcard.confirm [data-ok]')
    page.wait_for_selector('#btn-send:not(.stop)', timeout=10000)
    page.wait_for_timeout(400)
    check('مهسا' in page.locator('.msg.in').last.inner_text(), 'agent_step_stream finished after local tool')
    page.evaluate("window.__AGENT_MODE=''")

    # ---- image mode inside the conversation ----
    page.click('#btn-image')
    page.fill('#chat-input', 'یک گربهٔ فضانورد')
    page.click('#btn-send')
    page.wait_for_selector('.imgcard img', timeout=5000)
    page.wait_for_timeout(300)
    check(page.locator('.msg.in').last.get_attribute('data-id') is not None, 'image message saved in the conversation')
    page.click('#btn-image')

    # ---- conversation list: new chat, search, rename, pin, export ----
    conv1 = page.evaluate("Conv.current && Conv.current.id")
    page.evaluate("__seedConversation('سفر شیراز', [{role:'user',content:'جاهای دیدنی شیراز؟'},{role:'assistant',content:'حافظیه، سعدیه و باغ ارم.'}])")
    page.click('#btn-newchat')
    page.wait_for_timeout(400)
    check(page.locator('.msg').count() == 0 and page.evaluate("Conv.current") is None, 'new chat starts empty')
    page.click('#btn-convs')
    page.wait_for_selector('.conv', timeout=4000)
    page.fill('.mcard [data-q]', 'شیراز')
    page.wait_for_selector('.hit', timeout=4000)
    page.wait_for_timeout(300)
    shot('05-conversations-search')
    check(page.locator('.conv').count() >= 1 and page.locator('.hit').count() >= 1, 'search shows titles and message hits')
    page.locator('.hit').first.click()
    page.wait_for_timeout(900)
    check('حافظیه' in page.inner_text('#messages'), 'search hit opens the conversation')
    page.click('#btn-history')
    page.wait_for_selector('.menu [data-a=rename]')
    page.click('.menu [data-a=rename]')
    page.wait_for_selector('#cv-title')
    page.fill('#cv-title', 'برنامهٔ سفر شیراز')
    page.click('.mcard [type=submit]')
    page.wait_for_timeout(500)
    check(page.inner_text('#chat-title') == 'برنامهٔ سفر شیراز', 'rename updates header')
    page.click('#btn-history')
    page.wait_for_selector('.menu [data-a=pin]')
    page.click('.menu [data-a=pin]')
    page.wait_for_timeout(500)
    check(page.evaluate("__MOCK.conversations.find(c=>c.title==='برنامهٔ سفر شیراز').pinned") is True, 'pin stored')
    page.click('#btn-history')
    page.wait_for_selector('.menu [data-a=export]')
    page.click('.menu [data-a=export]')
    page.wait_for_selector('.mcard [data-save]')
    page.click('.mcard [data-save]')
    page.wait_for_timeout(500)
    check(any(k.startswith('exports/') for k in page.evaluate('Object.keys(__MOCK.written)')), 'export saved into workspace/exports')
    page.evaluate(f"Conv.open('{conv1}')")
    page.wait_for_timeout(900)
    check(page.locator('.msg').count() >= 3 and page.locator('.imgcard img').count() == 1, 'reopening a conversation restores messages and images')

    # ---- settings ----
    page.evaluate("switchTab('settings')")
    page.wait_for_timeout(500)
    page.click('#set-persona [data-v=coder]')
    page.wait_for_timeout(400)
    check(page.evaluate("__MOCK.settings.persona") == 'coder', 'persona synced to server')
    page.click('#set-mode [data-v=chat]')
    page.click('#set-stream')
    page.wait_for_timeout(800)
    check(page.evaluate("__MOCK.settings.prefs.mode") == 'chat' and page.evaluate("__MOCK.settings.prefs.stream") is False, 'mode + stream prefs synced')
    shot('06-settings', full=False)
    page.evaluate("switchTab('chat')")
    page.wait_for_timeout(300)
    page.evaluate("window.__AGENT_REPLY='پاسخ ساده بدون استریم'")
    page.fill('#chat-input', 'سلام')
    page.click('#btn-send')
    page.wait_for_selector('#btn-send:not(.stop)', timeout=8000)
    page.wait_for_timeout(300)
    check(page.evaluate("__MOCK.calls.filter(c=>c.action==='chat').length") >= 1, 'chat mode without streaming uses action=chat')
    page.evaluate("Prefs.set({mode:'agent', stream:true})")

    # ---- every tab ----
    for t in ['workspace', 'tasks', 'tools', 'memory', 'skills', 'providers', 'settings', 'chat']:
        page.evaluate(f"switchTab('{t}')")
        page.wait_for_timeout(450)
    check(page.locator('#screen-chat.on').count() == 1, 'tab switching works')
    if wide:
        shot('07-desktop-chat')
    b.close()


with sync_playwright() as p:
    for cfg in CONFIGS:
        try:
            run(p, cfg)
        except Exception as e:  # keep going with the other configs
            failures.append(f'[{cfg}] exception: {e}')
            print('  EXC', e)

print('\nconsole errors:', len(errors))
for e in errors:
    print(' ', e)
print('failures:', len(failures))
for f in failures:
    print(' ', f)
sys.exit(1 if failures or errors else 0)
