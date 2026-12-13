/* Kaixi v3 — app shell, UI kit, chat rendering, and the management screens.
 * Plain JS, no framework, no build step. Loaded after net.js, before agent.js / convo.js / fx.js.
 * Globals intentionally shared with the other files: g, call, toast, errMsg, fa, esc, icon,
 * messagesEl, renderMsg, UI, Chat, TOOL_LABEL, TOOL_ICON, beginRun, endRun, setBusy,
 * switchTab, syncThemeUI, chatInput, loadHistory, clearMessages, updateEmpty. */
const g = window.__TAURI__;

/* =====================================================================
 *  Core helpers
 * ===================================================================== */
/** Single API gateway: {BASE}/api/app?action=<action> through the Rust `api` command (adds X-App-Token).
 *  opts: {id} makes it cancellable (Stop), {query} adds URL parameters for GET actions. */
function call(action, method = 'GET', body = null, opts = {}) {
  return Net.call(action, method, body, opts);
}

function errMsg(e) {
  if (e && e.__net) return String(e.message || 'خطا').slice(0, 220);
  return String((e && e.message) || e || 'خطای ناشناخته').replace(/^.*?(".*?").*$/, '$1').slice(0, 180);
}
function fa(n) { return String(n).replace(/\d/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[d]); }
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}
/** Inline SVG icon from the sprite in index.html. */
function icon(name, size = 20, cls = '') {
  return `<svg class="ic ${cls}" width="${size}" height="${size}" aria-hidden="true"><use href="#i-${name}"/></svg>`;
}
const $ = (id) => document.getElementById(id);
const isWide = () => window.matchMedia && window.matchMedia('(min-width: 900px)').matches;
const reduceMotion = () => window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;

let toastTimer = null;
/** Toast: type = '' | 'ok' | 'error' | 'info'. */
function toast(msg, type = '') {
  const t = $('toast');
  const ic = type === 'ok' ? 'check' : type === 'error' ? 'alert' : 'info';
  t.innerHTML = `<span class="tic">${icon(ic, 14)}</span><span>${esc(msg)}</span>`;
  t.className = type || 'info';
  void t.offsetWidth; /* restart the spring animation when toasts follow each other */
  t.className = 'show ' + (type || 'info');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.className = type || 'info'), 2800);
}

async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch (_) { /* fall through */ }
  try { await g.core.invoke('device', { method: 'clipboardWrite', args: { text } }); return true; } catch (_) { /* fall through */ }
  try {
    const ta = document.createElement('textarea');
    ta.value = text; ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    const ok = document.execCommand('copy'); ta.remove(); return ok;
  } catch (_) { return false; }
}

/** Long-press helper (pointer based). Returns nothing; calls onLong after `ms`, onTap otherwise. */
function onPress(el, { onTap, onLong, ms = 600, pressClass = 'pressing' }) {
  let t = null, long = false, sx = 0, sy = 0;
  el.addEventListener('pointerdown', (e) => {
    if (e.button && e.button !== 0) return;
    long = false; sx = e.clientX; sy = e.clientY;
    if (onLong) {
      el.classList.add(pressClass);
      t = setTimeout(() => { long = true; el.classList.remove(pressClass); onLong(e); }, ms);
    }
  });
  const cancel = () => { clearTimeout(t); el.classList.remove(pressClass); };
  el.addEventListener('pointermove', (e) => { if (Math.abs(e.clientX - sx) > 10 || Math.abs(e.clientY - sy) > 10) cancel(); });
  el.addEventListener('pointerleave', cancel);
  el.addEventListener('pointercancel', cancel);
  el.addEventListener('pointerup', (e) => { cancel(); if (!long && onTap) onTap(e); });
  el.addEventListener('contextmenu', (e) => { if (onLong) e.preventDefault(); });
  el.addEventListener('keydown', (e) => {
    if ((e.key === 'Enter' || e.key === ' ') && e.target === el) { e.preventDefault(); if (onTap) onTap(e); }
    if ((e.key === 'Delete' || (e.shiftKey && e.key === 'F10')) && onLong) { e.preventDefault(); onLong(e); }
  });
}

/* =====================================================================
 *  UI kit: bottom sheet / dialog, confirm, form
 * ===================================================================== */
const UI = (function () {
  const modal = $('modal');
  const card = $('modal-card');
  let onClose = null, lastFocus = null, closing = false;

  function close(value) {
    if (modal.hidden || closing) return;
    const fn = onClose; onClose = null;
    const done = () => {
      closing = false;
      modal.hidden = true; modal.classList.remove('closing');
      card.innerHTML = ''; card.removeAttribute('aria-label'); card.className = 'mcard';
      if (lastFocus && document.contains(lastFocus)) { try { lastFocus.focus({ preventScroll: true }); } catch (_) { /* ignore */ } }
    };
    if (reduceMotion()) done();
    else { closing = true; modal.classList.add('closing'); setTimeout(done, 190); }
    if (fn) fn(value);
  }

  /** Opens the sheet with HTML; returns the card element. */
  function open(html, opts = {}) {
    if (!modal.hidden) {
      const fn = onClose; onClose = null;
      if (fn) fn(false);
    }
    closing = false;
    modal.classList.remove('closing');
    lastFocus = document.activeElement;
    card.className = 'mcard' + (opts.cls ? ' ' + opts.cls : '');
    card.innerHTML = html;
    if (opts.label) card.setAttribute('aria-label', opts.label);
    modal.hidden = false;
    onClose = opts.onClose || null;
    card.querySelectorAll('[data-x]').forEach((b) => b.addEventListener('click', () => close(false)));
    requestAnimationFrame(() => {
      /* phones: do not pop the keyboard unless the field asks for it */
      const f = card.querySelector('[autofocus]') || (isWide() ? card.querySelector('input, textarea') : null) || card.querySelector('[data-ok], button');
      if (f) try { f.focus({ preventScroll: true }); } catch (_) { /* ignore */ }
    });
    return card;
  }

  modal.addEventListener('click', (e) => { if (e.target === modal) close(false); });
  document.addEventListener('keydown', (e) => {
    if (modal.hidden) return;
    if (e.key === 'Escape') { e.preventDefault(); close(false); }
    if (e.key === 'Tab') {
      /* simple focus trap */
      const f = [...card.querySelectorAll('button, [href], input, textarea, select, iframe, [tabindex]:not([tabindex="-1"])')].filter((x) => !x.disabled && x.offsetParent !== null);
      if (!f.length) return;
      const first = f[0], last = f[f.length - 1];
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    }
  });

  const head = (title, ic) => `<div class="mh"><h2>${ic ? icon(ic, 20) : ''}<span>${esc(title)}</span></h2><button type="button" class="ib" data-x aria-label="بستن">${icon('x', 18)}</button></div>`;

  /** Explicit confirmation (delete / SMS / location). Resolves true/false. */
  function confirm(title, bodyHtml, okLabel, danger, ic) {
    return new Promise((resolve) => {
      const c = open(`
        <div class="mic" style="--c:${danger ? 'var(--danger)' : 'var(--primary)'}">${icon(ic || (danger ? 'alert' : 'shield'), 26)}</div>
        <div class="mh"><h2>${esc(title)}</h2></div>
        <div class="mb">${bodyHtml}</div>
        <div class="btns">
          <button type="button" class="pbtn${danger ? ' danger' : ''}" data-ok>${esc(okLabel || 'تأیید')}</button>
          <button type="button" class="gbtn" data-no>لغو</button>
        </div>`, { cls: 'confirm', label: title, onClose: resolve });
      c.querySelector('[data-ok]').addEventListener('click', () => close(true));
      c.querySelector('[data-no]').addEventListener('click', () => close(false));
    });
  }

  /** Form sheet. fields: [{id,label,value,type:'text'|'textarea',dir,placeholder,required,help}] → values | null */
  function form(title, fields, okLabel, ic) {
    return new Promise((resolve) => {
      const body = fields.map((f) => `
        <div class="fin">
          <label for="ff-${f.id}">${esc(f.label)}</label>
          ${f.type === 'textarea'
            ? `<textarea id="ff-${f.id}" dir="${f.dir || 'auto'}" placeholder="${esc(f.placeholder || '')}" spellcheck="false">${esc(f.value || '')}</textarea>`
            : `<div><input id="ff-${f.id}" dir="${f.dir || 'auto'}" value="${esc(f.value || '')}" placeholder="${esc(f.placeholder || '')}"></div>`}
          ${f.help ? `<div class="help">${esc(f.help)}</div>` : ''}
        </div>`).join('');
      const c = open(`${head(title, ic)}<form class="stack" data-form>${body}
        <div class="btns"><button type="submit" class="pbtn">${esc(okLabel || 'ذخیره')}</button><button type="button" class="gbtn" data-x>لغو</button></div></form>`,
      { label: title, onClose: (v) => resolve(v || null) });
      c.querySelector('[data-form]').addEventListener('submit', (e) => {
        e.preventDefault();
        const out = {};
        for (const f of fields) {
          const el = c.querySelector('#ff-' + f.id);
          out[f.id] = el.value;
          if (f.required && !el.value.trim()) {
            el.closest('.fin').classList.add('nudge');
            setTimeout(() => el.closest('.fin').classList.remove('nudge'), 320);
            el.focus(); toast(`«${f.label}» لازم است`, 'error'); return;
          }
        }
        close(out);
      });
    });
  }

  /** Read-only result sheet. */
  function result(title, text, ic) {
    open(`${head(title, ic)}<pre class="viewer-pre" dir="auto">${esc(text)}</pre>`, { label: title });
  }

  return { open, close, confirm, form, result, head, get card() { return card; }, isOpen: () => !modal.hidden };
})();

/* =====================================================================
 *  Theme
 * ===================================================================== */
function syncThemeUI() {
  const p = window.KaixiTheme ? KaixiTheme.pref() : 'dark';
  const t = window.KaixiTheme ? KaixiTheme.resolved() : 'dark';
  document.querySelectorAll('[data-theme-pref]').forEach((b) => {
    const on = b.dataset.themePref === p;
    b.classList.toggle('on', on);
    b.setAttribute('aria-checked', on ? 'true' : 'false');
  });
  const nb = $('nav-theme');
  if (nb) nb.innerHTML = `${icon(t === 'dark' ? 'sun' : 'moon', 18)}<span>${t === 'dark' ? 'تم روشن' : 'تم تیره'}</span>`;
}
document.addEventListener('click', (e) => {
  const b = e.target.closest('[data-theme-pref]');
  if (b && window.KaixiTheme) { KaixiTheme.set(b.dataset.themePref); syncThemeUI(); }
});
$('nav-theme').addEventListener('click', () => {
  if (!window.KaixiTheme) return;
  KaixiTheme.set(KaixiTheme.resolved() === 'dark' ? 'light' : 'dark');
  syncThemeUI();
});
document.addEventListener('kaixi:theme', syncThemeUI);

/* =====================================================================
 *  Navigation
 * ===================================================================== */
const TAB_LOADERS = {
  tools: () => loadTools(),
  memory: () => loadMemory(),
  skills: () => loadSkills(),
  providers: () => loadProviders(),
  tasks: () => loadTasks(),
  workspace: () => window.KaixiWS && KaixiWS.load(),
  settings: () => syncSettings(),
};
const SECONDARY = ['memory', 'skills', 'providers', 'settings'];
let currentTab = 'chat';

const TAB_ORDER = ['chat', 'workspace', 'tasks', 'tools', 'memory', 'skills', 'providers', 'settings'];
function switchTab(tab) {
  if (!$('screen-' + tab)) return;
  const dir = TAB_ORDER.indexOf(tab) >= TAB_ORDER.indexOf(currentTab) ? 'fwd' : 'back';
  document.documentElement.dataset.tabDir = dir;
  currentTab = tab;
  document.querySelectorAll('.ni[data-tab]').forEach((x) => {
    const on = x.dataset.tab === tab;
    x.classList.toggle('on', on);
    x.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  $('nav-more').classList.toggle('on', SECONDARY.includes(tab));
  document.querySelectorAll('.screen').forEach((x) => x.classList.toggle('on', x.id === 'screen-' + tab));
  if (TAB_LOADERS[tab]) TAB_LOADERS[tab]();
  if (tab === 'chat') requestAnimationFrame(() => scrollToBottom(false));
}
document.querySelectorAll('.ni[data-tab]').forEach((b) => b.addEventListener('click', () => switchTab(b.dataset.tab)));

$('nav-more').addEventListener('click', () => {
  const items = [
    ['memory', 'memory', 'حافظه', 'MEMORY و دربارهٔ من'],
    ['skills', 'skills', 'مهارت‌ها', 'دستورالعمل‌های مرحله‌ای'],
    ['providers', 'providers', 'مدل‌ها', 'Providerها و زنجیرهٔ fallback'],
    ['settings', 'settings', 'تنظیمات', 'تم، گفتگو و درباره'],
  ];
  const c = UI.open(`${UI.head('بخش‌های بیشتر', 'grid')}<div class="menu">${items.map(([tab, ic, t, s]) => `
    <button type="button" data-go="${tab}" class="${currentTab === tab ? 'on' : ''}"><span class="ric" style="--c:var(--primary)">${icon(ic, 20)}</span><span class="rt"><b>${t}</b><span>${s}</span></span>${icon('chev-left', 18, 'chev')}</button>`).join('')}
    </div>`, { label: 'بخش‌های بیشتر' });
  c.querySelectorAll('[data-go]').forEach((b) => b.addEventListener('click', () => { UI.close(true); switchTab(b.dataset.go); }));
});

/* =====================================================================
 *  Markdown (safe: everything is escaped first)
 * ===================================================================== */
function mdInline(raw) {
  const stash = [];
  const keep = (h) => '\u0000' + (stash.push(h) - 1) + '\u0000';
  let s = esc(raw);
  s = s.replace(/`([^`\n]+)`/g, (_, c) => keep(`<code>${c}</code>`));
  s = s.replace(/\[([^\]\n]+)\]\((https?:\/\/[^\s)&]+(?:&amp;[^\s)&]+)*)\)/g, (_, t, u) => keep(`<a href="${u}" target="_blank" rel="noopener noreferrer">${t}</a>`));
  s = s.replace(/(^|[\s(])(https?:\/\/[^\s<]+[^\s<.,;:!?)\]'"،])/g, (_, p, u) => p + keep(`<a href="${u}" target="_blank" rel="noopener noreferrer" dir="ltr">${u}</a>`));
  s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>').replace(/__([^_\n]+)__/g, '<strong>$1</strong>');
  s = s.replace(/(^|[^*\w])\*([^*\n]+)\*(?!\w)/g, '$1<em>$2</em>');
  s = s.replace(/~~([^~\n]+)~~/g, '<del>$1</del>');
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => stash[i]);
}
function codeBlock(lang, code) {
  return `<div class="codeblk"><div class="codeblk-hd"><span>${esc(lang || 'code')}</span><button type="button" class="copybtn" data-copy aria-label="کپی کد">${icon('copy', 14)}<span>کپی</span></button></div><pre><code>${esc(code.replace(/\n$/, ''))}</code></pre></div>`;
}
function md(src) {
  const text = String(src || '').replace(/\r\n/g, '\n');
  const parts = text.split('```');
  let html = '';
  parts.forEach((part, idx) => {
    if (idx % 2 === 1) {
      const m = part.match(/^([\w+#.-]*)\n?([\s\S]*)$/);
      html += codeBlock(m ? m[1] : '', m ? m[2] : part);
      return;
    }
    const lines = part.split('\n');
    let para = [], list = null, table = [];
    const flushPara = () => { if (para.length) { html += `<p>${para.map(mdInline).join('<br>')}</p>`; para = []; } };
    const flushList = () => { if (list) { html += `<${list.t}>${list.items.map((x) => `<li>${mdInline(x)}</li>`).join('')}</${list.t}>`; list = null; } };
    const flushTable = () => {
      if (!table.length) return;
      const rows = table.filter((r) => !/^\|?\s*:?-{2,}/.test(r)).map((r) => r.replace(/^\||\|$/g, '').split('|').map((c) => c.trim()));
      html += `<div class="tbl"><table>${rows.map((r, i) => `<tr>${r.map((c) => i === 0 ? `<th>${mdInline(c)}</th>` : `<td>${mdInline(c)}</td>`).join('')}</tr>`).join('')}</table></div>`;
      table = [];
    };
    const flushAll = () => { flushPara(); flushList(); flushTable(); };
    for (const line of lines) {
      let m;
      if (!line.trim()) { flushAll(); continue; }
      if (/^\s*\|.*\|\s*$/.test(line)) { flushPara(); flushList(); table.push(line.trim()); continue; } else flushTable();
      if ((m = line.match(/^\s{0,3}#{1,6}\s+(.*)$/))) { flushAll(); html += `<h4>${mdInline(m[1])}</h4>`; continue; }
      if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) { flushAll(); html += '<hr>'; continue; }
      if ((m = line.match(/^\s*>\s?(.*)$/))) { flushAll(); html += `<blockquote>${mdInline(m[1])}</blockquote>`; continue; }
      if ((m = line.match(/^\s*[-*•+]\s+(.*)$/))) { flushPara(); if (!list || list.t !== 'ul') { flushList(); list = { t: 'ul', items: [] }; } list.items.push(m[1]); continue; }
      if ((m = line.match(/^\s*(?:\d+|[۰-۹]+)[.)]\s+(.*)$/))) { flushPara(); if (!list || list.t !== 'ol') { flushList(); list = { t: 'ol', items: [] }; } list.items.push(m[1]); continue; }
      flushList();
      para.push(line);
    }
    flushAll();
  });
  return html;
}

/* =====================================================================
 *  Chat
 * ===================================================================== */
const messagesEl = $('messages');
const chatInput = $('chat-input');
const btnSend = $('btn-send');
const chatSub = $('chat-sub');
const chatDot = $('chat-dot');
const emptyEl = $('chat-empty');
const scrollFab = $('scroll-fab');
let busy = false;
let imageMode = false;
let currentRun = null;

const TOOL_LABEL = {
  time: 'ساعت', search: 'جستجوی وب', fetch: 'خواندن صفحه', memory_read: 'خواندن حافظه',
  memory_write: 'نوشتن حافظه', skill_read: 'مهارت', task_run: 'اجرای تسک', file_save: 'ذخیرهٔ فایل',
  workspace_list: 'فهرست ورک‌اسپیس', workspace_read: 'خواندن فایل', workspace_write: 'نوشتن فایل',
  workspace_delete: 'حذف فایل', device_contacts: 'مخاطبین', device_info: 'اطلاعات گوشی',
  device_location: 'موقعیت', device_sms_read: 'خواندن پیامک', device_sms_send: 'ارسال پیامک',
  device_clipboard_read: 'خواندن کلیپ‌بورد', device_clipboard_write: 'نوشتن کلیپ‌بورد',
  device_scan: 'اسکنر', file_pick: 'انتخاب فایل', result: 'نتیجه',
};
const TOOL_ICON = {
  time: 'clock', search: 'search', fetch: 'globe', memory_read: 'memory', memory_write: 'memory',
  skill_read: 'skills', task_run: 'tasks', file_save: 'save', workspace_list: 'folder', workspace_read: 'file-text',
  workspace_write: 'edit', workspace_delete: 'trash', device_contacts: 'users', device_info: 'device',
  device_location: 'pin', device_sms_read: 'sms', device_sms_send: 'sms', device_clipboard_read: 'clipboard',
  device_clipboard_write: 'clipboard', device_scan: 'scan', file_pick: 'clip',
};

function nowTime() {
  const d = new Date();
  return fa(String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'));
}
function nearBottom() { return messagesEl.scrollHeight - messagesEl.scrollTop - messagesEl.clientHeight < 140; }
function scrollToBottom(smooth = true) {
  messagesEl.scrollTo({ top: messagesEl.scrollHeight, behavior: smooth && !reduceMotion() ? 'smooth' : 'auto' });
}
function autoScroll() { if (nearBottom()) scrollToBottom(false); else scrollFab.hidden = false; }
function updateEmpty() { emptyEl.hidden = !!messagesEl.querySelector('.msg'); }
function clearMessages() { [...messagesEl.querySelectorAll('.msg, .day')].forEach((x) => x.remove()); updateEmpty(); }
function ensureDay() {
  if (messagesEl.querySelector('.day')) return;
  const d = document.createElement('div');
  d.className = 'day'; d.innerHTML = '<span>امروز</span>';
  messagesEl.insertBefore(d, emptyEl.nextSibling);
}

messagesEl.addEventListener('scroll', () => { scrollFab.hidden = nearBottom(); }, { passive: true });
scrollFab.addEventListener('click', () => { scrollToBottom(); scrollFab.hidden = true; });

/* copy buttons (code blocks + message actions) */
messagesEl.addEventListener('click', async (e) => {
  const cb = e.target.closest('[data-copy]');
  if (cb) {
    const code = cb.closest('.codeblk').querySelector('code').textContent;
    if (await copyText(code)) { cb.classList.add('done'); cb.innerHTML = `${icon('check', 14)}<span>کپی شد</span>`; setTimeout(() => { cb.classList.remove('done'); cb.innerHTML = `${icon('copy', 14)}<span>کپی</span>`; }, 1600); }
    return;
  }
  const mc = e.target.closest('[data-copymsg]');
  if (mc) {
    const bub = mc.closest('.msg').querySelector('.bub');
    if (bub && await copyText(bub.dataset.raw || bub.innerText)) { mc.classList.add('done'); mc.innerHTML = icon('check', 15); setTimeout(() => { mc.classList.remove('done'); mc.innerHTML = icon('copy', 15); }, 1600); }
  }
});

/* «✅ نتیجهٔ ابزار X:» (legacy chat replies / history) → one-step timeline */
function parseToolResult(content) {
  const m = String(content).match(/^✅\s*نتیجهٔ ابزار\s*([^\s:]*)[:：]?\s*\n?([\s\S]*)$/);
  return { name: (m && m[1]) || 'result', summary: m ? m[2].trim() : content, ok: true };
}
function splitAttachTags(content) {
  const names = [];
  const text = String(content || '').replace(/\[پیوست:\s*([^\]]+)\]/g, (_, n) => { names.push(n.trim()); return ''; }).trim();
  return { text, names };
}
const isImageUrl = (s) => /^(https?:\/\/\S+\.(png|jpe?g|gif|webp)(\?\S*)?|data:image\/[\w+.-]+;base64,[\w+/=]+)$/i.test(String(s).trim());

/** Message action buttons. Buttons marked data-need-id only work for server-saved messages. */
function msgActions(role) {
  if (role === 'user') {
    return `<button type="button" class="mact" data-copymsg aria-label="کپی پیام">${icon('copy', 15)}</button>
      <button type="button" class="mact" data-act="edit" data-need-id aria-label="ویرایش و ارسال دوباره">${icon('edit', 15)}</button>
      <button type="button" class="mact" data-act="delete" data-need-id aria-label="حذف پیام">${icon('trash', 15)}</button>`;
  }
  return `<button type="button" class="mact" data-copymsg aria-label="کپی پیام">${icon('copy', 15)}</button>
    <button type="button" class="mact regen" data-act="regenerate" data-need-id aria-label="تولید دوبارهٔ پاسخ">${icon('refresh', 15)}</button>
    <button type="button" class="mact fb" data-act="like" data-need-id aria-label="پاسخ خوب بود" aria-pressed="false">${icon('thumb-up', 15)}</button>
    <button type="button" class="mact fb" data-act="dislike" data-need-id aria-label="پاسخ خوب نبود" aria-pressed="false">${icon('thumb-down', 15)}</button>
    <button type="button" class="mact" data-act="delete" data-need-id aria-label="حذف پیام">${icon('trash', 15)}</button>`;
}
function fmtTime(iso) {
  const d = iso ? new Date(iso) : new Date();
  if (isNaN(d)) return nowTime();
  return fa(String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'));
}
/** Attaches server identity (id, feedback, meta flags) to a rendered message. */
function bindMsg(el, m) {
  if (!el || !m) return el;
  if (m.id != null) el.dataset.id = String(m.id);
  const fb = Number(m.feedback || 0);
  el.querySelectorAll('.mact.fb').forEach((b) => {
    const on = (b.dataset.act === 'like' && fb === 1) || (b.dataset.act === 'dislike' && fb === -1);
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
  if (m.meta && m.meta.edited) el.classList.add('edited');
  if (m.created_at) { const ts = el.querySelector('.ts'); if (ts) ts.textContent = fmtTime(m.created_at); }
  return el;
}
function markLastBot() {
  const all = messagesEl.querySelectorAll('.msg.in');
  all.forEach((x, i) => x.classList.toggle('last-bot', i === all.length - 1));
}

/** Render a message. role: 'user' | 'bot'. Returns the .msg element (its .bub is the content node).
 *  opts: {typing, instant, scroll, id, meta, feedback, created_at, stagger} */
function renderMsg(role, content, opts = {}) {
  ensureDay();
  let attNames = [];
  content = content == null ? '' : String(content);
  if (role === 'user') { const sp = splitAttachTags(content); content = sp.text; attNames = sp.names; }
  const d = document.createElement('div');
  d.className = 'msg ' + (role === 'user' ? 'out' : 'in');
  const bub = document.createElement('div');
  bub.className = 'bub';
  d.appendChild(bub);

  const meta0 = opts.meta || {};
  if (role === 'user') { bub.textContent = content || '📎'; bub.dataset.raw = content || ''; }
  else if (opts.typing) setTyping(d);
  else if (meta0.image_file_id || meta0.image_url) setImageRef(d, meta0, content);
  else if (/^✅\s*نتیجهٔ ابزار/.test(content)) { bub.remove(); addStep(d, parseToolResult(content)); finishSteps(d, false); }
  else if (isImageUrl(content)) setImage(d, content.trim(), '');
  else setReply(d, content, { instant: true });
  if (role !== 'user' && Array.isArray(meta0.trace) && meta0.trace.length) {
    meta0.trace.forEach((t) => addStep(d, t));
    finishSteps(d, true);
  }
  if (meta0.stopped) d.classList.add('was-stopped');

  const meta = document.createElement('div');
  meta.className = 'meta';
  meta.innerHTML = role === 'user'
    ? `<span class="ts">${fmtTime(opts.created_at)}</span><span class="tick">${icon('check', 13)}</span><span class="edited-tag">ویرایش‌شده</span><span class="macts">${msgActions('user')}</span>`
    : `<span class="ts">${fmtTime(opts.created_at)}</span>${meta0.stopped ? `<span class="stop-tag">${icon('stop', 11)} متوقف شد</span>` : ''}<span class="macts">${msgActions('bot')}</span>`;
  d.appendChild(meta);
  if (opts.stagger != null) d.style.setProperty('--i', Math.min(opts.stagger, 12));
  messagesEl.appendChild(d);
  bindMsg(d, { id: opts.id, feedback: opts.feedback, meta: meta0 });
  updateEmpty();
  if (role === 'user' && Array.isArray(meta0.attachments) && meta0.attachments.length) attNames = meta0.attachments.map((a) => ({ name: a.name, id: a.id }));
  if (role !== 'user' && Array.isArray(meta0.files) && meta0.files.length) attNames = meta0.files;
  if (attNames.length) {
    if (window.KaixiAgent) KaixiAgent.decorate(d, attNames);
    else d.dataset.att = JSON.stringify(attNames); /* agent.js decorates on load */
  }
  if (role !== 'user') markLastBot();
  if (opts.scroll !== false) scrollToBottom(!opts.instant);
  return d;
}
function bubOf(holder) {
  let b = holder.querySelector('.bub');
  if (!b) { b = document.createElement('div'); b.className = 'bub'; holder.insertBefore(b, holder.querySelector('.meta')); }
  return b;
}
function setTyping(holder) {
  const b = bubOf(holder);
  b.className = 'bub'; b.removeAttribute('data-raw');
  b.innerHTML = '<span class="typing" role="img" aria-label="در حال نوشتن"><i></i><i></i><i></i></span><span class="think-wave" aria-hidden="true"><i></i><i></i><i></i><i></i><i></i><i></i><i></i></span>';
}
function setStatus(holder, text) {
  const b = bubOf(holder);
  b.className = 'bub';
  b.innerHTML = `<span class="status"><span class="spin" aria-hidden="true"></span><span>${esc(text)}</span></span>`;
  autoScroll();
}
function setError(holder, text) {
  const b = bubOf(holder);
  b.className = 'bub err';
  b.innerHTML = `${icon('alert', 18)}<span>${esc(text)}</span>`;
}
/** Final assistant reply with markdown + progressive "streaming" reveal. */
function setReply(holder, text, opts = {}) {
  const b = bubOf(holder);
  text = String(text == null ? '' : text);
  b.className = 'bub md';
  b.dataset.raw = text;
  if (opts.instant || reduceMotion() || text.length > 2400 || text.length < 24) {
    b.innerHTML = md(text); autoScroll(); return Promise.resolve();
  }
  return new Promise((resolve) => {
    const steps = Math.min(48, Math.max(10, Math.round(text.length / 18)));
    let i = 0;
    b.classList.add('caret');
    const tick = () => {
      i++;
      const cut = Math.round((text.length * i) / steps);
      let part = text.slice(0, cut);
      if ((part.match(/```/g) || []).length % 2) part += '\n```';
      b.innerHTML = md(part);
      autoScroll();
      if (i < steps) setTimeout(tick, 22);
      else { b.classList.remove('caret'); b.innerHTML = md(text); autoScroll(); resolve(); }
    };
    tick();
  });
}
function setImage(holder, url, prompt) {
  const b = bubOf(holder);
  b.className = 'bub img-bub';
  b.innerHTML = `<figure class="imgcard"><img src="${esc(url)}" alt="${esc(prompt || 'تصویر ساخته‌شده')}" loading="lazy">
    <figcaption class="img-acts">
      <button type="button" class="test" data-img-view>${icon('eye', 14)} مشاهده</button>
      ${/^data:image/.test(url) ? `<button type="button" class="test" data-img-save>${icon('save', 14)} ذخیره در ورک‌اسپیس</button>` : ''}
    </figcaption></figure>`;
  const open = () => window.KaixiAgent && KaixiAgent.openViewer({ name: 'kaixi-image.png', mime: 'image/png', dataUrl: url });
  b.querySelector('img').addEventListener('click', open);
  b.querySelector('[data-img-view]').addEventListener('click', open);
  const sv = b.querySelector('[data-img-save]');
  if (sv) sv.addEventListener('click', async () => {
    try {
      const name = 'images/kaixi-' + Date.now().toString(36) + '.png';
      await g.core.invoke('ws_write', { path: name, content: url.split(',')[1], b64: true });
      toast('در ورک‌اسپیس ذخیره شد', 'ok');
    } catch (e) { toast(errMsg(e), 'error'); }
  });
  b.querySelector('img').addEventListener('load', autoScroll);
}

/** Image stored on the server (ai_files) — skeleton first, then the real image. */
const imageCache = new Map();
function setImageRef(holder, meta, content) {
  const b = bubOf(holder);
  if (meta.image_url && !meta.image_file_id) { setImage(holder, meta.image_url, ''); return; }
  const id = meta.image_file_id;
  if (imageCache.has(id)) { setImage(holder, imageCache.get(id), content || ''); return; }
  b.className = 'bub img-bub';
  b.innerHTML = `<div class="imgsk sk"><div>${icon('photo', 28)}<span>در حال بارگذاری تصویر…</span></div></div>`;
  call('file_get', 'POST', { id }).then((r) => {
    const url = r && r.file && r.file.content;
    if (!url) throw new Error('تصویر پیدا نشد');
    imageCache.set(id, url);
    setImage(holder, url, content || '');
  }).catch((e) => setError(holder, errMsg(e)));
}

/* ---- live streaming of the assistant reply ---- */
function streamState(holder) {
  if (!holder._stream) holder._stream = { text: '', raf: 0, last: 0 };
  return holder._stream;
}
function streamPaint(holder) {
  const st = holder._stream;
  if (!st) return; /* streaming already ended (final text rendered) */
  st.raf = 0;
  st.last = performance.now();
  const b = bubOf(holder);
  let part = st.text;
  if ((part.match(/```/g) || []).length % 2) part += '\n```';
  b.innerHTML = md(part);
  autoScroll();
}
function streamDelta(holder, text) {
  if (!text) return;
  const st = streamState(holder);
  const b = bubOf(holder);
  if (!b.classList.contains('streaming')) {
    b.className = 'bub md streaming caret';
    holder.classList.add('is-streaming');
    document.documentElement.classList.add('streaming');
  }
  st.text += text;
  b.dataset.raw = st.text;
  /* paint at most every ~45ms to stay smooth on long answers */
  if (!st.raf) {
    const wait = Math.max(0, 45 - (performance.now() - st.last));
    st.raf = setTimeout(() => requestAnimationFrame(() => streamPaint(holder)), wait);
  }
}
function streamReset(holder) {
  const st = streamState(holder);
  clearTimeout(st.raf); st.raf = 0;
  st.text = '';
  const b = bubOf(holder);
  b.dataset.raw = '';
  if (b.classList.contains('streaming')) { b.className = 'bub'; setTyping(holder); }
}
function streamedText(holder) { return holder && holder._stream ? holder._stream.text : ''; }
/** Ends streaming: renders the authoritative final text (no typewriter when already streamed). */
function streamEnd(holder, finalText) {
  const st = streamState(holder);
  clearTimeout(st.raf); st.raf = 0;
  holder.classList.remove('is-streaming');
  document.documentElement.classList.remove('streaming');
  const had = !!st.text;
  holder._stream = null;
  if (finalText == null) finalText = st.text;
  if (had) { setReply(holder, finalText, { instant: true }); return Promise.resolve(); }
  return setReply(holder, finalText);
}

/* ---- agent steps timeline ---- */
function stepsOf(holder) {
  let s = holder.querySelector('.steps');
  if (!s) {
    s = document.createElement('details');
    s.className = 'steps';
    s.open = true;
    s.innerHTML = `<summary><span class="steps-ic"><span class="spin" aria-hidden="true"></span></span><span class="steps-t">در حال کار…</span>${icon('chev-down', 16, 'chev')}</summary><ol class="tl"></ol>`;
    holder.insertBefore(s, holder.firstChild);
  }
  return s;
}
function stepSummary(s) {
  const all = s.querySelectorAll('.st:not(.run)').length;
  const bad = s.querySelectorAll('.st.bad').length;
  const running = s.querySelector('.st.run');
  s.classList.toggle('has-bad', bad > 0);
  const t = s.querySelector('.steps-t');
  if (running) t.innerHTML = `<b>${esc(running.querySelector('.st-h b').textContent)}</b> · در حال اجرا`;
  else if (s.classList.contains('done')) t.innerHTML = `<b>${fa(all)} مرحله</b> اجرا شد${bad ? ` · ${fa(bad)} خطا` : ''}`;
  else t.innerHTML = `<b>${fa(all)} مرحله</b> تا اینجا`;
}
/** t = {name, ok, summary, step, running} → <li> */
function addStep(holder, t) {
  const s = stepsOf(holder);
  const li = document.createElement('li');
  li.className = 'st ' + (t.running ? 'run' : t.ok ? 'ok' : 'bad');
  const ic = t.running ? '<span class="spin" aria-hidden="true"></span>' : icon(TOOL_ICON[t.name] || (t.ok ? 'check' : 'alert'), 16);
  li.innerHTML = `<span class="st-dot">${ic}</span><div class="st-b">
    <div class="st-h"><b>${esc(TOOL_LABEL[t.name] || t.name)}</b><code>${esc(t.name)}</code>${t.ok === false && !t.running ? `<span class="chip r">خطا</span>` : ''}${t.step ? `<span class="st-n">مرحلهٔ ${fa(t.step)}</span>` : ''}</div>
    ${t.summary ? `<div class="st-s">${esc(t.summary)}</div>` : ''}</div>`;
  const sm = li.querySelector('.st-s');
  if (sm) sm.addEventListener('click', () => sm.classList.toggle('full'));
  s.querySelector('.tl').appendChild(li);
  stepSummary(s);
  autoScroll();
  return li;
}
function removeStep(li) { const s = li.closest('.steps'); li.remove(); if (s) stepSummary(s); }
function finishSteps(holder, collapse = true) {
  const s = holder.querySelector('.steps');
  if (!s) return;
  s.classList.add('done');
  s.querySelector('.steps-ic').innerHTML = icon(s.querySelector('.st.bad') ? 'alert' : 'check', 14);
  stepSummary(s);
  if (collapse) s.open = false;
}

const Chat = {
  setTyping, setStatus, setReply, setError, setImage, setImageRef, addStep, removeStep, finishSteps, autoScroll, scrollToBottom, md,
  streamDelta, streamReset, streamEnd, streamedText, bindMsg, markLastBot, imageCache,
};

function setBusy(v, label) {
  busy = v;
  btnSend.classList.toggle('stop', v);
  btnSend.setAttribute('aria-label', v ? 'توقف' : 'ارسال');
  btnSend.title = v ? 'توقف' : 'ارسال';
  document.documentElement.classList.toggle('busy', v);
  if (!v) document.documentElement.classList.remove('streaming');
  chatDot.className = 'dot ' + (v ? 'busy' : 'g');
  chatSub.textContent = v ? (label || 'در حال فکر کردن…') : chatSub.dataset.base || 'آنلاین · kaixi';
  updateSendState();
}
/** Starts a chat turn (Net.Run) — the Stop button cancels it. */
function beginRun(holder, label) {
  const run = new Net.Run();
  run.holder = holder;
  currentRun = run;
  setBusy(true, label);
  return run;
}
function endRun(run) {
  if (currentRun === run) { currentRun = null; setBusy(false); }
}
function isCurrentRun(run) { return currentRun === run && !run.cancelled; }
function currentRunActive() { return !!currentRun; }
function updateSendState() {
  const has = chatInput.value.trim() || (window.KaixiAgent && KaixiAgent.hasPending());
  btnSend.disabled = !busy && !has;
}
function autoGrow() {
  chatInput.style.height = 'auto';
  chatInput.style.height = Math.min(chatInput.scrollHeight, 160) + 'px';
  updateSendState();
}
chatInput.addEventListener('input', autoGrow);
document.addEventListener('kaixi:attachments', updateSendState);

function setImageMode(v) {
  imageMode = v;
  const b = $('btn-image');
  b.classList.toggle('on', v);
  b.setAttribute('aria-pressed', v ? 'true' : 'false');
  $('mode-pill').hidden = !v;
  chatInput.placeholder = v ? 'توضیح تصویر مورد نظر…' : 'پیام خود را بنویسید…';
}
$('btn-image').addEventListener('click', () => { setImageMode(!imageMode); chatInput.focus(); });

/** Real stop: cancels the in-flight HTTP/stream on the Rust side and the agent session on the server. */
function stopRun() {
  const run = currentRun;
  if (!run) return;
  currentRun = null;
  setBusy(false);
  const h = run.holder;
  if (h) {
    h.querySelectorAll('.st.run').forEach((li) => removeStep(li));
    const partial = streamedText(h);
    if (partial) {
      streamEnd(h, partial);
      h.classList.add('was-stopped');
      const ts = h.querySelector('.meta .ts');
      if (ts && !h.querySelector('.stop-tag')) ts.insertAdjacentHTML('afterend', `<span class="stop-tag">${icon('stop', 11)} متوقف شد</span>`);
    } else if (!h.querySelector('.imgcard')) {
      const b = bubOf(h); b.className = 'bub stopped'; b.innerHTML = `${icon('stop', 14)} متوقف شد`;
    }
    finishSteps(h);
  }
  toast('متوقف شد', 'info');
  run.cancel().finally(() => { if (window.Conv) Conv.afterStop(run); });
}

$('chat-form').addEventListener('submit', (e) => {
  e.preventDefault();
  if (busy) { stopRun(); return; }
  const text = chatInput.value.trim();
  const hasAtt = !!(window.KaixiAgent && KaixiAgent.hasPending());
  if (!text && !hasAtt) return;
  chatInput.value = '';
  autoGrow();
  Conv.submit(text, { image: imageMode && !!text });
});

chatInput.addEventListener('keydown', (e) => {
  const sendOnEnter = !window.Prefs || Prefs.get().send_on_enter !== false;
  if (sendOnEnter && e.key === 'Enter' && !e.shiftKey && !e.isComposing && window.matchMedia('(min-width: 600px)').matches) {
    e.preventDefault(); $('chat-form').requestSubmit();
  }
});

/* suggestions */
document.querySelectorAll('#sugg .sg').forEach((s) => {
  s.addEventListener('click', () => {
    if (s.dataset.image) setImageMode(true);
    chatInput.value = s.dataset.q;
    autoGrow();
    chatInput.focus();
  });
});

/* history / clear — conversation-aware (convo.js); legacy servers keep the single history */
function loadHistory(silent) { return Conv.reload(silent); }
function clearChat() { return Conv.clearCurrent(); }
$('btn-history').addEventListener('click', () => Conv.openMenu());
$('btn-newchat').addEventListener('click', () => Conv.newChat());
$('btn-convs').addEventListener('click', () => Conv.openList());

/* =====================================================================
 *  Skeletons
 * ===================================================================== */
function skeletonRows(n) {
  return `<div aria-busy="true" aria-label="در حال بارگذاری">${Array.from({ length: n }, () => `<div class="sk-row"><div class="sk sk-av"></div><div class="sk-lines"><div class="sk sk-l w60"></div><div class="sk sk-l w80"></div></div></div>`).join('')}</div>`;
}
function skeletonCards(n) {
  return Array.from({ length: n }, () => `<div class="sk-card" aria-busy="true">${skeletonRows(1)}</div>`).join('');
}
function emptyBox(ic, title, sub) {
  return `<div class="emptybox"><span class="eic">${icon(ic, 24)}</span><b>${esc(title)}</b><span>${esc(sub)}</span></div>`;
}

/* =====================================================================
 *  Tools
 * ===================================================================== */
const TOOLS = [
  { k: 'search', name: 'جستجوی وب', desc: 'جستجو در اینترنت برای پاسخ‌های به‌روز', c: 'var(--info)', ic: 'search' },
  { k: 'time', name: 'ساعت', desc: 'زمان و تاریخ دقیق در هر منطقهٔ زمانی', c: 'var(--mint)', ic: 'clock' },
  { k: 'fetch', name: 'خواندن صفحه', desc: 'خواندن محتوای لینک و صفحهٔ وب', c: 'var(--primary)', ic: 'cloud' },
];
let toolsState = {}, toolsLoaded = false;
function renderTools() {
  const list = $('tools-list');
  list.innerHTML = '';
  let on = 0;
  TOOLS.forEach((t) => {
    const v = !!toolsState[t.k];
    if (v) on++;
    const row = document.createElement('div');
    row.className = 'row' + (v ? '' : ' off');
    row.innerHTML = `
      <span class="ric" style="--c:${t.c}">${icon(t.ic, 21)}</span>
      <div class="rt"><b id="tl-${t.k}">${t.name}</b><span>${t.desc}</span></div>
      <button type="button" class="tg${v ? ' on' : ''}" role="switch" aria-checked="${v}" aria-labelledby="tl-${t.k}"><i></i></button>`;
    row.querySelector('.tg').addEventListener('click', () => { toolsState[t.k] = !toolsState[t.k]; saveTools(); });
    list.appendChild(row);
  });
  $('tools-count').textContent = `${fa(on)} از ${fa(TOOLS.length)} ابزار فعال است`;
  $('tools-bar').style.width = Math.round((on / TOOLS.length) * 100) + '%';
  $('tools-dot').className = 'dot ' + (on ? 'g' : 'r');
  const all = on === TOOLS.length;
  $('tools-master').classList.toggle('on', all);
  $('tools-master').setAttribute('aria-checked', all ? 'true' : 'false');
}
async function loadTools() {
  if (!toolsLoaded) $('tools-list').innerHTML = skeletonRows(3);
  try {
    const r = await call('tools');
    toolsState = r.tools || { time: r.time, search: r.search, fetch: r.fetch };
    toolsLoaded = true;
    renderTools();
  } catch (e) { toast(errMsg(e), 'error'); $('tools-list').innerHTML = emptyBox('alert', 'بارگذاری نشد', errMsg(e)); }
}
async function saveTools() {
  renderTools();
  try { await call('tools', 'POST', { ...toolsState }); toast('ابزارها ذخیره شد', 'ok'); }
  catch (e) { toast(errMsg(e), 'error'); loadTools(); }
}
$('tools-master').addEventListener('click', () => {
  const allOn = TOOLS.every((t) => toolsState[t.k]);
  TOOLS.forEach((t) => { toolsState[t.k] = !allOn; });
  saveTools();
});
$('tools-refresh').addEventListener('click', loadTools);

/* =====================================================================
 *  Memory
 * ===================================================================== */
function memCount(taId, nId, barId, cap) {
  const n = $(taId).value.length;
  $(nId).textContent = fa(n);
  const bar = $(barId);
  bar.style.width = Math.min(100, Math.round((n / cap) * 100)) + '%';
  bar.classList.toggle('over', n > cap);
}
async function loadMemory() {
  try {
    const r = await call('memory');
    $('mem-memory').value = r.memory || '';
    $('mem-user').value = r.user_profile || '';
    memCount('mem-memory', 'mem-memory-n', 'mem-memory-bar', 2200);
    memCount('mem-user', 'mem-user-n', 'mem-user-bar', 1375);
    const when = r.updated_at ? new Date(r.updated_at) : null;
    const label = when && !isNaN(when) ? 'آخرین ویرایش: ' + when.toLocaleDateString('fa-IR', { month: 'short', day: 'numeric' }) + '، ' + fmtTime(r.updated_at) : 'آخرین ویرایش: —';
    $('mem-memory-edit').textContent = label;
    $('mem-user-edit').textContent = label;
  } catch (e) { toast(errMsg(e), 'error'); }
}
['mem-memory', 'mem-user'].forEach((id, i) => {
  $(id).addEventListener('input', () => memCount(id, id + '-n', id + '-bar', i === 0 ? 2200 : 1375));
});
$('mem-save').addEventListener('click', async () => {
  try {
    await call('memory', 'POST', { memory: $('mem-memory').value, user_profile: $('mem-user').value });
    $('mem-memory-edit').textContent = 'آخرین ویرایش: همین حالا';
    $('mem-user-edit').textContent = 'آخرین ویرایش: همین حالا';
    toast('حافظه ذخیره شد', 'ok');
  } catch (e) { toast(errMsg(e), 'error'); }
});
$('mem-reset').addEventListener('click', loadMemory);
$('memory-reload').addEventListener('click', loadMemory);

/* =====================================================================
 *  Skills
 * ===================================================================== */
/* Card glyphs: inline SVG icon + tint (no emoji fonts needed). */
const GLYPHS = [['file-text', 'var(--info)'], ['globe', 'var(--mint)'], ['code', 'var(--warn)'], ['tasks', 'var(--pink)'], ['memory', 'var(--primary)'], ['wand', 'var(--mint)'], ['sms', 'var(--info)'], ['skills', 'var(--warn)'], ['bolt', 'var(--primary)'], ['battery', 'var(--success)']];
function glyph(i, override) {
  const [ic, c] = override || GLYPHS[Math.abs(Number(i) || 0) % GLYPHS.length];
  return `<div class="emo" aria-hidden="true" style="--c:${c}">${icon(ic, 21)}</div>`;
}
let skillsAll = [], skillsFilter = 'all', skillsQuery = '', skillsLoaded = false;
function skillCard(s, i) {
  const on = !!s.enabled;
  const d = document.createElement('article');
  d.className = 'card' + (on ? '' : ' off');
  d.style.animationDelay = Math.min(i, 8) * 30 + 'ms';
  const steps = (String(s.content || '').match(/##\s*مرحله/g) || []).length;
  d.innerHTML = `
    <div class="ch">
      ${glyph(s.id)}
      <div class="cht"><b id="sk-${esc(s.id)}">${esc(s.name)}</b>
        <span class="chip ${on ? 'g' : 'r'}"><span class="dot ${on ? 'g' : 'r'}"></span>${on ? 'فعال' : 'غیرفعال'}${steps ? ` · ${fa(steps)} مرحله` : ''}</span></div>
      <button type="button" class="tg sm${on ? ' on' : ''}" role="switch" aria-checked="${on}" aria-labelledby="sk-${esc(s.id)}"><i></i></button>
    </div>
    <p class="card-p">${esc(s.description || String(s.content || '').slice(0, 160))}</p>
    <div class="cf"><span>${s.last_used ? 'استفاده: ' + esc(String(s.last_used).slice(0, 10)) : 'استفاده: —'}</span>
      <div class="acts">
        <button type="button" class="ia" data-edit aria-label="ویرایش ${esc(s.name)}">${icon('edit', 17)}</button>
        <button type="button" class="ia del" data-del aria-label="حذف ${esc(s.name)}">${icon('trash', 17)}</button>
      </div></div>`;
  d.querySelector('.tg').addEventListener('click', async () => {
    try { await call('skills', 'POST', { op: 'update', id: s.id, enabled: !s.enabled }); loadSkills(); }
    catch (e) { toast(errMsg(e), 'error'); }
  });
  d.querySelector('[data-edit]').addEventListener('click', () => editSkill(s));
  d.querySelector('[data-del]').addEventListener('click', async () => {
    if (!(await UI.confirm('حذف مهارت', `مهارت «<b>${esc(s.name)}</b>» حذف شود؟`, 'حذف کن', true, 'trash'))) return;
    try { await call('skills', 'POST', { op: 'delete', id: s.id }); loadSkills(); toast('حذف شد', 'ok'); }
    catch (e) { toast(errMsg(e), 'error'); }
  });
  return d;
}
function renderSkills() {
  const list = $('skills-list');
  list.innerHTML = '';
  const onN = skillsAll.filter((s) => s.enabled).length;
  const seg = $('skills-seg');
  seg.children[0].textContent = `همه (${fa(skillsAll.length)})`;
  seg.children[1].textContent = `فعال (${fa(onN)})`;
  seg.children[2].textContent = `غیرفعال (${fa(skillsAll.length - onN)})`;
  let rows = skillsAll;
  if (skillsFilter === 'on') rows = rows.filter((s) => s.enabled);
  if (skillsFilter === 'off') rows = rows.filter((s) => !s.enabled);
  if (skillsQuery) rows = rows.filter((s) => (s.name + ' ' + (s.description || '')).includes(skillsQuery));
  rows.forEach((s, i) => list.appendChild(skillCard(s, i)));
  if (!rows.length) list.innerHTML = skillsAll.length ? emptyBox('search', 'مهارتی پیدا نشد', 'فیلتر یا عبارت جستجو را تغییر بده.') : emptyBox('skills', 'هنوز مهارتی نساخته‌ای', 'با دکمهٔ «مهارت جدید» یک دستورالعمل مرحله‌ای بساز.');
}
async function loadSkills() {
  if (!skillsLoaded) $('skills-list').innerHTML = skeletonCards(3);
  try {
    const r = await call('skills');
    skillsAll = r.skills || [];
    skillsLoaded = true;
    renderSkills();
  } catch (e) { toast(errMsg(e), 'error'); }
}
$('skills-seg').addEventListener('click', (e) => {
  const sp = e.target.closest('button'); if (!sp) return;
  [...$('skills-seg').children].forEach((x) => { x.classList.toggle('on', x === sp); x.setAttribute('aria-selected', x === sp ? 'true' : 'false'); });
  skillsFilter = sp.dataset.f;
  renderSkills();
});
$('skills-search').addEventListener('click', () => {
  const bar = $('skills-searchbar');
  bar.hidden = !bar.hidden;
  $('skills-search').setAttribute('aria-expanded', bar.hidden ? 'false' : 'true');
  if (!bar.hidden) $('skills-q').focus();
  else { $('skills-q').value = ''; skillsQuery = ''; renderSkills(); }
});
$('skills-q').addEventListener('input', () => { skillsQuery = $('skills-q').value.trim(); renderSkills(); });
const SKILL_HELP = 'برای مهارت مرحله‌ای از سربرگ‌های «## مرحله ۱»، «## مرحله ۲» … استفاده کن.';
async function editSkill(s) {
  const v = await UI.form('ویرایش مهارت', [
    { id: 'name', label: 'نام مهارت', value: s.name, required: true },
    { id: 'description', label: 'توضیح', value: s.description || '' },
    { id: 'content', label: 'متن مهارت (SKILL.md)', value: s.content || '', type: 'textarea', required: true, help: SKILL_HELP },
  ], 'ذخیره', 'skills');
  if (!v) return;
  try {
    await call('skills', 'POST', { op: 'update', id: s.id, name: v.name.trim(), description: v.description.trim(), content: v.content });
    toast('ذخیره شد', 'ok'); loadSkills();
  } catch (e) { toast(errMsg(e), 'error'); }
}
$('skills-add').addEventListener('click', async () => {
  const v = await UI.form('مهارت جدید', [
    { id: 'name', label: 'نام مهارت', placeholder: 'مثلاً: خلاصهٔ مقاله', required: true },
    { id: 'description', label: 'توضیح (اختیاری)', placeholder: 'یک خط دربارهٔ کاربرد' },
    { id: 'content', label: 'متن مهارت (SKILL.md)', type: 'textarea', placeholder: '## مرحله ۱\n…', required: true, help: SKILL_HELP },
  ], 'ساخت مهارت', 'skills');
  if (!v) return;
  try {
    await call('skills', 'POST', { op: 'create', name: v.name.trim(), description: v.description.trim(), content: v.content });
    toast('مهارت ساخته شد', 'ok'); loadSkills();
  } catch (e) { toast(errMsg(e), 'error'); }
});

/* =====================================================================
 *  Providers
 * ===================================================================== */
let provs = [], provTest = { ms: null, ok: 0, total: 0 }, provLoaded = false;
function applyActiveProvider() {
  const act = provs.find((p) => p.enabled) || null;
  if (act) { chatSub.dataset.base = 'آنلاین · ' + (act.model || act.name); if (!busy) chatSub.textContent = chatSub.dataset.base; }
  syncSettings();
  return act;
}
function renderProviders() {
  const list = $('prov-list');
  list.innerHTML = '';
  provs.forEach((p, i) => {
    const on = !!p.enabled;
    const row = document.createElement('div');
    row.className = 'prow' + (on ? '' : ' off');
    row.dataset.id = p.id;
    row.innerHTML = `
      <span class="drag" aria-label="جابجایی" title="برای تغییر ترتیب بکشید">${icon('grip', 18)}</span>
      <span class="prio${i === 0 && on ? ' first' : ''}" aria-label="اولویت ${fa(i + 1)}">${fa(i + 1)}</span>
      <button type="button" class="pt" aria-label="ویرایش ${esc(p.name)}"><b><span class="dot ${on ? 'g' : 'r'}"></span><span class="nm" dir="auto">${esc(p.name)}</span>${p.vision ? `<span class="vis" title="vision">${icon('eye', 12)}</span>` : ''}</b><span class="mchip">${esc(p.model || '—')}</span></button>
      <button type="button" class="test">${icon('play', 12)} تست</button>
      <button type="button" class="tg sm${on ? ' on' : ''}" role="switch" aria-checked="${on}" aria-label="فعال بودن ${esc(p.name)}"><i></i></button>`;
    row.querySelector('.test').addEventListener('click', (e) => { e.stopPropagation(); testProv(row.querySelector('.test'), p); });
    row.querySelector('.pt').addEventListener('click', () => fillProv(p));
    row.querySelector('.tg').addEventListener('click', async () => {
      try { await call('providers', 'POST', { op: 'update', id: p.id, enabled: !p.enabled }); loadProviders(); }
      catch (err) { toast(errMsg(err), 'error'); }
    });
    list.appendChild(row);
  });
  const act = applyActiveProvider();
  $('active-name').textContent = act ? act.name : 'legacy (Apinex)';
  $('active-model').textContent = act ? (act.model || '—') : 'پیش‌فرض';
  $('st-lat').innerHTML = provTest.ms != null ? fa(provTest.ms) + '<small>ms</small>' : '—';
  $('st-ok').textContent = provTest.total ? fa(Math.round((provTest.ok / provTest.total) * 100)) + '٪' : '—';
  $('st-backup').textContent = fa(provs.filter((p) => p.enabled).length);
  if (!provs.length) list.innerHTML = `<div class="sk-row">${emptyBox('providers', 'جدول خالی است', 'پیش‌فرض legacy (Apinex) استفاده می‌شود.')}</div>`;
}
async function loadProviders() {
  if (!provLoaded) $('prov-list').innerHTML = skeletonRows(3);
  try {
    const r = await call('providers');
    provs = r.providers || [];
    provLoaded = true;
    renderProviders();
  } catch (e) { toast(errMsg(e), 'error'); }
}
async function testProv(btn, p) {
  const old = btn.innerHTML;
  btn.innerHTML = '<span class="spin"></span> تست';
  btn.disabled = true;
  try {
    const r = await call('providers', 'POST', { op: 'test', id: p.id });
    provTest.total++;
    if (r.result && r.result.ok) {
      provTest.ok++; provTest.ms = r.result.ms;
      toast(`سالم (${fa(r.result.ms)}ms): ${(r.result.sample || '').slice(0, 40)}`, 'ok');
    } else toast((r.result && r.result.error) || 'ناموفق', 'error');
  } catch (e) { provTest.total++; toast(errMsg(e), 'error'); }
  btn.innerHTML = old;
  btn.disabled = false;
  loadProviders();
}
/* drag to reorder */
let dragRow = null;
$('prov-list').addEventListener('pointerdown', (e) => {
  const h = e.target.closest('.drag');
  if (!h) return;
  dragRow = h.closest('.prow');
  dragRow.classList.add('dragging');
  e.preventDefault();
});
window.addEventListener('pointermove', (e) => {
  if (!dragRow) return;
  const el = document.elementFromPoint(e.clientX, e.clientY);
  const row = el && el.closest && el.closest('.prow');
  if (row && row !== dragRow && row.parentElement === dragRow.parentElement) {
    const rows = [...dragRow.parentElement.children];
    if (rows.indexOf(row) < rows.indexOf(dragRow)) dragRow.parentElement.insertBefore(dragRow, row);
    else dragRow.parentElement.insertBefore(dragRow, row.nextSibling);
  }
});
window.addEventListener('pointerup', async () => {
  if (!dragRow) return;
  dragRow.classList.remove('dragging');
  dragRow = null;
  const ids = [...$('prov-list').querySelectorAll('.prow')].map((r) => Number(r.dataset.id));
  try { await call('providers', 'POST', { op: 'reorder', ids }); toast('ترتیب ذخیره شد', 'ok'); loadProviders(); }
  catch (e) { toast(errMsg(e), 'error'); }
});
/* form */
const provForm = $('prov-form');
const provVision = $('prov-vision');
provVision.addEventListener('click', () => { provVision.classList.toggle('on'); provVision.setAttribute('aria-checked', provVision.classList.contains('on')); });
function fillProv(p) {
  if (!$('prov-id-holder')) { const h = document.createElement('input'); h.type = 'hidden'; h.id = 'prov-id-holder'; provForm.appendChild(h); }
  $('prov-id-holder').value = p.id;
  $('prov-name').value = p.name || '';
  $('prov-base').value = p.base_url || '';
  $('prov-key').value = p.api_key || '';
  $('prov-model').value = p.model || '';
  provVision.classList.toggle('on', !!p.vision);
  provVision.setAttribute('aria-checked', !!p.vision);
  $('prov-submit-t').textContent = 'ذخیرهٔ تغییرات';
  $('prov-form-title').textContent = 'ویرایش «' + (p.name || '') + '»';
  $('prov-editrow').hidden = false;
  provForm.classList.add('editing');
  provForm.scrollIntoView({ behavior: reduceMotion() ? 'auto' : 'smooth', block: 'center' });
}
function provResetForm() {
  provForm.reset();
  provVision.classList.remove('on');
  provVision.setAttribute('aria-checked', 'false');
  const h = $('prov-id-holder');
  if (h) h.value = '';
  $('prov-submit-t').textContent = 'افزودن provider';
  $('prov-form-title').textContent = 'افزودن provider';
  $('prov-editrow').hidden = true;
  provForm.classList.remove('editing');
}
$('prov-cancel').addEventListener('click', provResetForm);
$('prov-del').addEventListener('click', async () => {
  const h = $('prov-id-holder');
  if (!h || !h.value) return;
  if (!(await UI.confirm('حذف provider', `«<b>${esc($('prov-name').value)}</b>» از زنجیره حذف شود؟`, 'حذف کن', true, 'trash'))) return;
  try { await call('providers', 'POST', { op: 'delete', id: Number(h.value) }); provResetForm(); loadProviders(); toast('حذف شد', 'ok'); }
  catch (e) { toast(errMsg(e), 'error'); }
});
provForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const h = $('prov-id-holder');
  const id = h ? h.value : '';
  const body = {
    name: $('prov-name').value.trim(),
    base_url: $('prov-base').value.trim(),
    api_key: $('prov-key').value.trim(),
    model: $('prov-model').value.trim(),
    vision: provVision.classList.contains('on'),
  };
  if (!body.name || !body.base_url || !body.model) { toast('نام، base_url و مدل لازم است', 'error'); provForm.classList.add('nudge'); setTimeout(() => provForm.classList.remove('nudge'), 320); return; }
  try {
    if (id) await call('providers', 'POST', { op: 'update', id: Number(id), ...body });
    else await call('providers', 'POST', { op: 'create', ...body });
    provResetForm();
    toast('ذخیره شد', 'ok');
    loadProviders();
  } catch (e2) { toast(errMsg(e2), 'error'); }
});
$('prov-refresh').addEventListener('click', loadProviders);

/* =====================================================================
 *  Tasks
 * ===================================================================== */
let tasksAll = [], tasksLoaded = false;
const taskBad = (t) => !!t.last_run && /❌|خطا|error/i.test(String(t.last_output || ''));
function taskStatus(t) {
  if (!t.last_run) return { cls: 'n', ic: 'clock', text: 'هنوز اجرا نشده' };
  const d = new Date(t.last_run);
  const when = isNaN(d) ? fa(String(t.last_run).slice(5, 16).replace('T', ' '))
    : d.toLocaleDateString('fa-IR', { month: 'short', day: 'numeric' }) + '، ' + fa(String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'));
  return taskBad(t) ? { cls: 'r', ic: 'x', text: 'خطا · ' + when } : { cls: 'g', ic: 'check', text: 'موفق · ' + when };
}
function renderTasks() {
  const list = $('tasks-list');
  list.innerHTML = '';
  const today = new Date().toISOString().slice(0, 10);
  $('tk-on').textContent = fa(tasksAll.filter((t) => t.enabled).length);
  $('tk-today').textContent = fa(tasksAll.filter((t) => String(t.last_run || '').startsWith(today)).length);
  $('tk-err').textContent = fa(tasksAll.filter(taskBad).length);
  tasksAll.forEach((t, i) => {
    const on = !!t.enabled;
    const st = taskStatus(t);
    const d = document.createElement('article');
    d.className = 'card task' + (on ? '' : ' off');
    d.style.animationDelay = Math.min(i, 8) * 30 + 'ms';
    d.innerHTML = `
      <div class="ch">
        ${glyph(i + 3, /باتری|battery/i.test(t.name) ? ['battery', 'var(--success)'] : /خبر|اخبار|news/i.test(t.name) ? ['globe', 'var(--info)'] : null)}
        <div class="cht"><b id="tk-${esc(t.id)}">${esc(t.name)}</b>
          <span class="schip">${icon('clock', 12)} ${esc(t.schedule)}</span></div>
        <button type="button" class="tg${on ? ' on' : ''}" role="switch" aria-checked="${on}" aria-labelledby="tk-${esc(t.id)}"><i></i></button>
      </div>
      ${t.last_output ? `<div class="task-out" dir="auto">${esc(String(t.last_output).slice(0, 240))}</div>` : ''}
      <div class="cf">
        <span class="run ${st.cls}">${icon(st.ic, 13)} ${st.text}</span>
        <div class="acts">
          <button type="button" class="runbtn" data-run aria-label="اجرای الان ${esc(t.name)}">${icon('play', 12)} اجرا</button>
          <button type="button" class="ia" data-edit aria-label="ویرایش ${esc(t.name)}">${icon('edit', 17)}</button>
          <button type="button" class="ia del" data-del aria-label="حذف ${esc(t.name)}">${icon('trash', 17)}</button>
        </div>
      </div>`;
    d.querySelector('.tg').addEventListener('click', async () => {
      try { await call('tasks', 'POST', { op: 'update', id: t.id, enabled: !t.enabled }); loadTasks(); }
      catch (e) { toast(errMsg(e), 'error'); }
    });
    const runBtn = d.querySelector('[data-run]');
    runBtn.addEventListener('click', async () => {
      runBtn.disabled = true; runBtn.innerHTML = '<span class="spin"></span> اجرا';
      try {
        const r = await call('tasks', 'POST', { op: 'run', id: t.id });
        toast('اجرا شد', 'ok');
        if (window.KaixiAgent) KaixiAgent.notify('⏰ ' + t.name, String(r.output || '').slice(0, 160));
        loadTasks();
      } catch (e) { toast(errMsg(e), 'error'); runBtn.disabled = false; runBtn.innerHTML = `${icon('play', 12)} اجرا`; }
    });
    d.querySelector('[data-edit]').addEventListener('click', () => editTask(t));
    d.querySelector('[data-del]').addEventListener('click', async () => {
      if (!(await UI.confirm('حذف تسک', `تسک «<b>${esc(t.name)}</b>» حذف شود؟`, 'حذف کن', true, 'trash'))) return;
      try { await call('tasks', 'POST', { op: 'delete', id: t.id }); loadTasks(); toast('حذف شد', 'ok'); }
      catch (e) { toast(errMsg(e), 'error'); }
    });
    list.appendChild(d);
  });
  if (!tasksAll.length) list.innerHTML = emptyBox('tasks', 'وظیفه‌ای ثبت نشده', 'با «تسک جدید» یک کار زمان‌بندی‌شده بساز.');
}
async function loadTasks() {
  if (!tasksLoaded) $('tasks-list').innerHTML = skeletonCards(3);
  try {
    const r = await call('tasks');
    tasksAll = r.tasks || [];
    tasksLoaded = true;
    renderTasks();
  } catch (e) { toast(errMsg(e), 'error'); }
}
const TASK_FIELDS = (t = {}) => [
  { id: 'name', label: 'نام تسک', value: t.name || '', placeholder: 'مثلاً: گزارش باتری', required: true },
  { id: 'schedule', label: 'زمان‌بندی', value: t.schedule || '', placeholder: 'هر ۵ دقیقه / هر روز ۹:۰۰', required: true },
  { id: 'instruction', label: 'دستور اجرا', value: t.instruction || '', type: 'textarea', placeholder: 'سطح باتری را گزارش کن', required: true },
];
async function editTask(t) {
  const v = await UI.form('ویرایش تسک', TASK_FIELDS(t), 'ذخیره', 'tasks');
  if (!v) return;
  try {
    await call('tasks', 'POST', { op: 'update', id: t.id, name: v.name.trim(), schedule: v.schedule.trim(), instruction: v.instruction.trim() });
    toast('ذخیره شد', 'ok'); loadTasks();
  } catch (e) { toast(errMsg(e), 'error'); }
}
$('tasks-add').addEventListener('click', async () => {
  const v = await UI.form('تسک جدید', TASK_FIELDS(), 'ساخت تسک', 'tasks');
  if (!v) return;
  try {
    await call('tasks', 'POST', { op: 'create', name: v.name.trim(), schedule: v.schedule.trim(), instruction: v.instruction.trim() });
    toast('تسک ساخته شد', 'ok'); loadTasks();
  } catch (e) { toast(errMsg(e), 'error'); }
});
$('tasks-refresh').addEventListener('click', loadTasks);

/* =====================================================================
 *  Settings
 * ===================================================================== */
function syncSettings() {
  syncThemeUI();
  const act = provs.find((p) => p.enabled);
  $('set-prov-name').textContent = act ? act.name : 'legacy (Apinex)';
  $('set-prov-model').textContent = act ? (act.model || '—') + (act.vision ? ' · vision' : '') : 'پیش‌فرض سرور';
}
$('set-provider').addEventListener('click', () => switchTab('providers'));
$('set-history').addEventListener('click', () => Conv.openList());
$('set-clear').addEventListener('click', clearChat);
$('set-export').addEventListener('click', () => Conv.exportChat());
$('set-delete-all').addEventListener('click', () => Conv.deleteAll());
$('set-onboarding').addEventListener('click', () => Onboarding.show());

/* =====================================================================
 *  Onboarding (first run)
 * ===================================================================== */
const Onboarding = (function () {
  const el = $('onboarding');
  const track = $('onb-track');
  const dots = [...$('onb-dots').children];
  const next = $('onb-next');
  let i = 0;
  const N = dots.length;
  function go(n) {
    i = Math.max(0, Math.min(N - 1, n));
    track.style.transform = `translateX(${i * 100}%)`; /* RTL: slides flow right→left */
    dots.forEach((d, k) => d.classList.toggle('on', k === i));
    next.textContent = i === N - 1 ? 'شروع کنیم' : 'بعدی';
    track.querySelectorAll('.onb-slide').forEach((s, k) => s.setAttribute('aria-hidden', k === i ? 'false' : 'true'));
  }
  function done() {
    try { localStorage.setItem('kaixi.onboarded', '1'); } catch (_) { /* ignore */ }
    const nm = $('onb-name-in') ? $('onb-name-in').value.trim() : '';
    if (nm && window.Prefs) Prefs.set({ name: nm });
    if (reduceMotion()) el.hidden = true;
    else { el.classList.add('closing'); setTimeout(() => { el.hidden = true; el.classList.remove('closing'); }, 300); }
    if (isWide()) setTimeout(() => chatInput.focus({ preventScroll: true }), 320);
  }
  function show() {
    syncThemeUI(); go(0); el.hidden = false; el.focus({ preventScroll: true });
    if ($('onb-name-in') && window.Prefs) $('onb-name-in').value = Prefs.get().name || '';
  }
  next.addEventListener('click', () => (i === N - 1 ? done() : go(i + 1)));
  $('onb-skip').addEventListener('click', done);
  /* swipe */
  let sx = null;
  el.addEventListener('pointerdown', (e) => { sx = e.target.closest('input, .seg') ? null : e.clientX; });
  el.addEventListener('pointerup', (e) => {
    if (sx == null) return;
    const dx = e.clientX - sx; sx = null;
    if (Math.abs(dx) > 50) go(i + (dx > 0 ? 1 : -1)); /* RTL: swipe right = next */
  });
  el.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowLeft') go(i + 1);
    if (e.key === 'ArrowRight') go(i - 1);
    if (e.key === 'Escape') done();
  });
  return { show, done, go };
})();

/* =====================================================================
 *  Boot
 * ===================================================================== */
/* runs after every script (convo.js, fx.js) has loaded */
document.addEventListener('DOMContentLoaded', async function boot() {
  syncThemeUI();
  autoGrow();
  updateEmpty();
  let seen = null;
  try { seen = localStorage.getItem('kaixi.onboarded'); } catch (_) { /* ignore */ }
  if (!seen) Onboarding.show();
  try { await Conv.init(); } catch (e) { /* offline — empty state stays */ }
  try {
    const r = await call('providers');
    provs = r.providers || [];
    applyActiveProvider();
  } catch (e) { /* silent */ }
});
