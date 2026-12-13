import sys, os, json, shutil, threading, functools, http.server, socketserver, re
from playwright.sync_api import sync_playwright
ROOT = os.path.dirname(os.path.abspath(__file__))
DIST = os.path.join(ROOT, '..', '..', '..', 'source', 'kaixi-tauri', 'dist')
OUT = sys.argv[1] if len(sys.argv) > 1 else ROOT + '/out'
ONLY = sys.argv[2] if len(sys.argv) > 2 else ''
os.makedirs(OUT, exist_ok=True)
app = ROOT + '/app'
shutil.rmtree(app, ignore_errors=True); shutil.copytree(DIST, app)
shutil.copy(ROOT + '/mock.js', app + '/mock.js')
html = open(app + '/index.html', encoding='utf-8').read()
html = html.replace('<script src="theme.js"></script>', '<script src="mock.js"></script>\n<script src="theme.js"></script>')
open(app + '/index.html', 'w', encoding='utf-8').write(html)

class Q(http.server.SimpleHTTPRequestHandler):
    def log_message(self, *a): pass
Handler = functools.partial(Q, directory=app)
srv = socketserver.TCPServer(('127.0.0.1', 0), Handler); port = srv.server_address[1]
threading.Thread(target=srv.serve_forever, daemon=True).start()
URL = f'http://127.0.0.1:{port}/index.html'

HISTORY = [
  {"role": "user", "content": "این گزارش رو بخون و خلاصه کن [پیوست: report.html]"},
  {"role": "assistant", "content": "حتماً! خلاصهٔ **گزارش هفتگی**:\n\n- فروش ۱۲٪ رشد داشته\n- دو باگ بحرانی بسته شد\n- انتشار نسخهٔ ۳ برای *جمعه* برنامه‌ریزی شده\n\n| شاخص | مقدار |\n|---|---|\n| کاربر فعال | ۱٬۲۴۰ |\n| رضایت | ۹۴٪ |"},
  {"role": "user", "content": "یه اسکریپت کوچیک بنویس که فایل‌های csv رو بشماره"},
  {"role": "assistant", "content": "این اسکریپت پایتون همهٔ فایل‌های `csv` پوشه را می‌شمارد:\n\n```python\nfrom pathlib import Path\n\nfiles = list(Path('.').glob('*.csv'))\nprint(f'{len(files)} csv files')\n```\n\nبرای اجرا: `python count.py`"},
]
TRACE = [
  {"name": "search", "ok": True, "summary": "۵ نتیجه برای «هوای تهران فردا» — منبع: هواشناسی", "step": 1},
  {"name": "fetch", "ok": False, "summary": "صفحه در ۸ ثانیه پاسخ نداد (timeout)", "step": 2},
  {"name": "workspace_write", "ok": True, "summary": "weather.md ذخیره شد (۴۸۰ بایت)", "step": 3},
]
REPLY = "فردا در **تهران** هوا آفتابی است 🌤\n\n1. دمای بیشینه: ۱۴ درجه\n2. کمینه: ۳ درجه\n3. باد ملایم از غرب\n\nخلاصه را در `weather.md` ورک‌اسپیس هم ذخیره کردم."

errors = []
def run(p, theme, vw, vh, tag):
    b = p.chromium.launch()
    ctx = b.new_context(viewport={'width': vw, 'height': vh}, device_scale_factor=2, color_scheme='dark' if theme == 'dark' else 'light', locale='fa-IR')
    page = ctx.new_page()
    def onmsg(m):
        if m.type == 'error': errors.append(f'[{tag}] console: {m.text}')
    page.on('console', onmsg)
    page.on('pageerror', lambda e: errors.append(f'[{tag}] pageerror: {e}'))
    def shot(name):
        if ONLY and ONLY not in name: return
        page.wait_for_timeout(450)
        page.screenshot(path=f'{OUT}/{tag}-{name}.png')
    # onboarding (first run)
    page.add_init_script(f"try{{localStorage.setItem('kaixi.theme','{theme}')}}catch(e){{}}")
    page.goto(URL); page.wait_for_timeout(900)
    shot('00-onboarding')
    page.click('#onb-next'); page.wait_for_timeout(600); shot('01-onboarding-2')
    page.click('#onb-skip'); page.wait_for_timeout(500)
    shot('02-chat-empty')
    # conversation
    page.evaluate("h => { window.__MOCK.history = h; }", HISTORY)
    page.evaluate("loadHistory(true)"); page.wait_for_timeout(700)
    page.evaluate("([t,r]) => { window.__AGENT_TRACE = t; window.__AGENT_REPLY = r; }", [TRACE, REPLY])
    page.evaluate("window.__MOCK_DELAY = 900")
    page.fill('#chat-input', 'فردا هوای تهران چطوره؟ خلاصه رو ذخیره کن')
    page.click('#btn-send'); page.wait_for_timeout(350)
    shot('03-chat-typing')
    page.wait_for_timeout(2600)
    page.evaluate("window.__MOCK_DELAY = 150")
    page.evaluate("document.querySelectorAll('.steps').forEach(s => s.open = true)")
    page.evaluate("KaixiAgent.addFiles([{name:'photo.png',mime:'image/png',size:24500,content_b64:window.__PNG},{name:'landing.html',mime:'text/html',size:4821,content_b64:btoa('<h1>hi</h1>')}])")
    page.fill('#chat-input', 'این دو فایل رو بررسی کن')
    page.evaluate("autoGrow()")
    page.evaluate("scrollToBottom(false)")
    shot('04-chat-agent')
    page.evaluate("messagesEl.scrollTop = 0"); page.wait_for_timeout(300)
    shot('05-chat-history')
    # image mode
    page.evaluate("() => { let b; while ((b = document.querySelector('#att-chips .ax'))) b.click(); }")
    page.click('#btn-image'); page.fill('#chat-input', 'یک گربهٔ فضانورد روی ماه'); page.click('#btn-send'); page.wait_for_timeout(1600)
    page.evaluate("scrollToBottom(false)")
    shot('06-chat-image')
    page.click('#btn-image')
    # confirm modal (SMS)
    page.evaluate("() => { UI.confirm('ارسال پیامک', 'گیرنده: <b dir=\"ltr\">+98912xxxxxxx</b><pre class=\"viewer-pre\" dir=\"auto\">سلام! جلسه ساعت ۵ عصر است.</pre>', 'ارسال پیامک', true, 'sms'); }")
    shot('07-confirm-sms')
    page.evaluate("UI.close(false)"); page.wait_for_timeout(300)
    # viewer
    page.evaluate("KaixiAgent.openViewer({name:'landing.html',mime:'text/html',size:4821,text:'<h1 style=\"font-family:sans-serif;color:#5845E0\">سلام از کیکسی</h1><p style=\"font-family:sans-serif\">پیش‌نمایش HTML داخل iframe sandbox</p>'})")
    shot('08-viewer-html')
    page.evaluate("UI.close(false)"); page.wait_for_timeout(300)
    # tabs
    for tab in ['tools', 'memory', 'skills', 'providers', 'tasks', 'workspace', 'settings']:
        page.evaluate(f"switchTab('{tab}')"); page.wait_for_timeout(700)
        shot(f'1-{tab}')
    # skeleton (slow load)
    page.evaluate("window.__MOCK_DELAY = 5000; skillsLoaded=false; switchTab('skills')"); page.wait_for_timeout(150)
    shot('2-skeleton')
    page.evaluate("window.__MOCK_DELAY = 100"); page.wait_for_timeout(5200)
    # forms / sheets
    page.evaluate("switchTab('tasks')"); page.wait_for_timeout(500)
    page.click('#tasks-add'); shot('3-task-form')
    page.evaluate("UI.close(false)"); page.wait_for_timeout(300)
    if vw < 900:
        page.click('#nav-more'); shot('3-more-sheet'); page.evaluate("UI.close(false)"); page.wait_for_timeout(300)
    page.evaluate("switchTab('tools')"); page.wait_for_timeout(400)
    page.click('#dev-info'); shot('3-device-info'); page.evaluate("UI.close(false)"); page.wait_for_timeout(300)
    page.evaluate("switchTab('workspace')"); page.wait_for_timeout(500)
    page.evaluate("toast('فایل ذخیره شد', 'ok')"); shot('3-toast')
    # overflow check: elements wider than viewport
    ov = page.evaluate("""() => { const out=[]; const W=innerWidth; document.querySelectorAll('.screen.on *').forEach(e=>{const r=e.getBoundingClientRect(); if(r.width>0 && (r.right>W+1 || r.left<-1) && getComputedStyle(e).position!=='fixed') out.push(e.className||e.tagName)}); return out.slice(0,10); }""")
    if ov: errors.append(f'[{tag}] overflow in workspace: {ov}')
    b.close()

CFG = sys.argv[3] if len(sys.argv) > 3 else 'm-dark'
with sync_playwright() as p:
    theme = CFG.split('-')[1]
    if CFG.startswith('m'): run(p, theme, 390, 844, CFG)
    else: run(p, theme, 1280, 800, CFG)
srv.shutdown()
print('ERRORS:', json.dumps(errors, ensure_ascii=False, indent=1))
print(len(os.listdir(OUT)), 'shots')
