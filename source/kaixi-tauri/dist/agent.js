/* دستیار کیکسی — agent client · attachments · workspace · device access
 * Loaded after app.js (uses: g, call, toast, errMsg, fa, esc, armIa, messagesEl, renderMsg).
 * Plain JS, no framework. */
(function () {
  'use strict';

  const invoke = (cmd, args) => g.core.invoke(cmd, args || {});
  const MAX_FILES = 3;
  const MAX_BYTES = 5 * 1024 * 1024;
  const VALUE_CAP = 8000; // chars of a local tool result sent back to the server

  /* ================================================================
   *  Small UI kit: modal (confirm / viewer / editor)
   * ================================================================ */
  const modal = document.getElementById('modal');
  const modalCard = document.getElementById('modal-card');
  let modalClose = null;

  function closeModal(value) {
    modal.hidden = true;
    modalCard.innerHTML = '';
    const fn = modalClose;
    modalClose = null;
    if (fn) fn(value);
  }
  modal.addEventListener('click', (e) => { if (e.target === modal) closeModal(false); });

  function openModal(html, onClose) {
    if (modalClose) closeModal(false);
    modalCard.innerHTML = html;
    modal.hidden = false;
    modalClose = onClose || null;
  }

  /** Explicit confirmation (delete / SMS / location). Resolves true/false. */
  function confirmDialog(title, bodyHtml, okLabel, danger) {
    return new Promise((resolve) => {
      openModal(`
        <div class="mh"><b>${esc(title)}</b></div>
        <div class="mb">${bodyHtml}</div>
        <div class="btns">
          <button type="button" class="pbtn${danger ? ' danger' : ''}" data-ok>${esc(okLabel || 'تأیید')}</button>
          <button type="button" class="gbtn" data-no>لغو</button>
        </div>`, resolve);
      modalCard.querySelector('[data-ok]').addEventListener('click', () => closeModal(true));
      modalCard.querySelector('[data-no]').addEventListener('click', () => closeModal(false));
    });
  }

  function b64ToText(b64) {
    try {
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return new TextDecoder('utf-8').decode(bytes);
    } catch (_) { return ''; }
  }
  function textToB64(text) {
    const bytes = new TextEncoder().encode(text);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(bin);
  }
  function fmtSize(n) {
    n = Number(n) || 0;
    if (n < 1024) return fa(n) + ' بایت';
    if (n < 1024 * 1024) return fa((n / 1024).toFixed(1)) + ' ک.ب';
    return fa((n / 1024 / 1024).toFixed(1)) + ' م.ب';
  }
  const isHtml = (f) => /html/i.test(f.mime || '') || /\.html?$/i.test(f.name || '');
  const isImage = (f) => /^image\//i.test(f.mime || '') || /\.(png|jpe?g|gif|webp)$/i.test(f.name || '');
  const isTextLike = (f) => /^text\/|json|xml|csv|markdown/i.test(f.mime || '') || /\.(txt|md|csv|json|xml|log|html?|js|css)$/i.test(f.name || '');

  /** Viewer: HTML in sandboxed iframe, image as data URL, text/CSV in <pre>. */
  function openViewer(f) {
    let body;
    let text = f.text != null ? f.text : (f.content_b64 && isTextLike(f) ? b64ToText(f.content_b64) : null);
    if (text == null && typeof f.content === 'string' && !String(f.content).startsWith('data:')) text = f.content;
    const dataUrl = f.dataUrl || (typeof f.content === 'string' && f.content.startsWith('data:') ? f.content : null) ||
      (f.content_b64 && isImage(f) ? `data:${f.mime || 'image/jpeg'};base64,${f.content_b64}` : null);

    if (isHtml(f) && text != null) {
      body = '<iframe class="viewer" sandbox="allow-scripts"></iframe>';
    } else if (isImage(f) && dataUrl) {
      body = `<img class="viewer-img" src="${esc(dataUrl)}" alt="${esc(f.name)}">`;
    } else if (text != null) {
      body = `<pre class="viewer-pre">${esc(text)}</pre>`;
    } else {
      body = '<div class="hint">پیش‌نمایش این نوع فایل ممکن نیست.</div>';
    }
    openModal(`
      <div class="mh"><b>📎 ${esc(f.name || 'فایل')}</b><button type="button" class="ib" data-x>✕</button></div>
      <div class="mb">${body}</div>
      <div class="cc"><span>${esc(f.mime || '')}</span><span>${f.size != null ? fmtSize(f.size) : ''}</span></div>`);
    const fr = modalCard.querySelector('iframe.viewer');
    if (fr) fr.srcdoc = text;
    modalCard.querySelector('[data-x]').addEventListener('click', () => closeModal(false));
  }

  /* ================================================================
   *  Notifications (tauri-plugin-notification)
   * ================================================================ */
  async function notify(title, body) {
    try {
      let ok = await invoke('plugin:notification|is_permission_granted');
      if (!ok) ok = (await invoke('plugin:notification|request_permission')) === 'granted';
      if (!ok) return;
      await invoke('plugin:notification|notify', { options: { title: String(title), body: String(body || '') } });
    } catch (e) { /* notifications are best effort */ }
  }

  async function checkTasksDone() {
    try {
      const r = await call('tasks');
      const last = Number(localStorage.getItem('kaixi.tasksSeen') || 0);
      let max = last;
      (r.tasks || []).forEach((t) => {
        const ts = t.last_run ? Date.parse(t.last_run) : 0;
        if (ts > last && last > 0) notify('⏰ ' + t.name, String(t.last_output || '').slice(0, 160));
        if (ts > max) max = ts;
      });
      localStorage.setItem('kaixi.tasksSeen', String(max || Date.now()));
    } catch (_) { /* offline */ }
  }

  /* ================================================================
   *  Attachments (📎)
   * ================================================================ */
  const chipsEl = document.getElementById('att-chips');
  const fileCache = new Map(); // name -> {name,mime,size,content_b64|text|content}
  let pending = [];

  function renderChips() {
    chipsEl.innerHTML = '';
    chipsEl.hidden = !pending.length;
    pending.forEach((f, i) => {
      const c = document.createElement('span');
      c.className = 'achip';
      c.innerHTML = `📎 <span class="an">${esc(f.name)}</span><small>${fmtSize(f.size)}</small><button type="button" title="حذف">✕</button>`;
      c.querySelector('.an').addEventListener('click', () => openViewer(f));
      c.querySelector('button').addEventListener('click', () => { pending.splice(i, 1); renderChips(); });
      chipsEl.appendChild(c);
    });
  }

  function addFiles(list) {
    for (const f of list || []) {
      if (pending.length >= MAX_FILES) { toast(`حداکثر ${fa(MAX_FILES)} پیوست`, 'error'); break; }
      if (Number(f.size) > MAX_BYTES) { toast(`«${f.name}» بیشتر از ۵ مگابایت است`, 'error'); continue; }
      pending.push({ name: f.name, mime: f.mime || 'application/octet-stream', size: Number(f.size) || 0, content_b64: f.content_b64 });
    }
    renderChips();
  }

  async function pickAttachments() {
    try {
      const r = await invoke('device', { method: 'pickFiles', args: { multiple: true } });
      addFiles(r.files);
    } catch (e) { toast(errMsg(e), 'error'); }
  }
  async function captureAttachment() {
    try {
      const r = await invoke('device', { method: 'cameraCapture', args: {} });
      addFiles([r]);
    } catch (e) { toast(errMsg(e), 'error'); }
  }

  const attachBtn = document.getElementById('btn-attach');
  let attTimer = null, attLong = false;
  attachBtn.addEventListener('pointerdown', () => {
    attLong = false;
    attTimer = setTimeout(() => { attLong = true; captureAttachment(); }, 650);
  });
  attachBtn.addEventListener('pointerup', () => {
    clearTimeout(attTimer);
    if (!attLong) pickAttachments();
  });
  attachBtn.addEventListener('pointerleave', () => clearTimeout(attTimer));

  /** Adds clickable «📎 name» chips under a message element. */
  function decorate(msgEl, names) {
    if (!names || !names.length) return;
    const wrap = document.createElement('div');
    wrap.className = 'attchips inmsg';
    names.forEach((n) => {
      const c = document.createElement('span');
      c.className = 'achip';
      c.innerHTML = `📎 <span class="an">${esc(n.name || n)}</span>`;
      c.addEventListener('click', async () => {
        const name = n.name || n;
        if (fileCache.has(name)) return openViewer(fileCache.get(name));
        if (n.id) {
          try {
            const r = await call('file_get', 'POST', { id: n.id });
            fileCache.set(name, r.file);
            return openViewer(r.file);
          } catch (e) { return toast(errMsg(e), 'error'); }
        }
        toast('پیش‌نمایش فقط برای فایل‌های همین نشست در دسترس است', 'error');
      });
      wrap.appendChild(c);
    });
    const ts = msgEl.querySelector('.ts');
    msgEl.insertBefore(wrap, ts);
  }

  /** Splits "[پیوست: name]" tags out of a stored message. */
  function splitTags(content) {
    const names = [];
    const text = String(content || '').replace(/\[پیوست:\s*([^\]]+)\]/g, (_, n) => { names.push(n.trim()); return ''; }).trim();
    return { text, names };
  }

  /* ================================================================
   *  Agent loop (server JSON protocol + local tools)
   * ================================================================ */
  function sessionId() {
    let s = localStorage.getItem('kaixi.session');
    if (!s) {
      s = 'app_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
      localStorage.setItem('kaixi.session', s);
    }
    return s;
  }
  function resetSession() { localStorage.removeItem('kaixi.session'); }

  const TOOL_LABEL = {
    time: 'ساعت', search: 'جستجوی وب', fetch: 'خواندن صفحه', memory_read: 'خواندن حافظه',
    memory_write: 'نوشتن حافظه', skill_read: 'مهارت', task_run: 'اجرای تسک', file_save: 'ذخیرهٔ فایل',
    workspace_list: 'فهرست ورک‌اسپیس', workspace_read: 'خواندن فایل', workspace_write: 'نوشتن فایل',
    workspace_delete: 'حذف فایل', device_contacts: 'مخاطبین', device_info: 'اطلاعات گوشی',
    device_location: 'موقعیت', device_sms_read: 'خواندن پیامک', device_sms_send: 'ارسال پیامک',
    device_clipboard_read: 'خواندن کلیپ‌بورد', device_clipboard_write: 'نوشتن کلیپ‌بورد',
    device_scan: 'اسکنر', file_pick: 'انتخاب فایل',
  };

  function toolCard(t) {
    const d = document.createElement('div');
    d.className = 'msg in';
    d.innerHTML = `<div class="toolcard${t.ok ? '' : ' bad'}">
      <div class="tch"><span class="tcb">${t.ok ? '✅ نتیجهٔ ابزار' : '❌ خطای ابزار'}</span><span class="tcn">
        ${esc(TOOL_LABEL[t.name] || '')} · <code dir="ltr">${esc(t.name)}</code></span></div>
      <div class="tcr">${esc(t.summary || '')}</div>
      ${t.step ? `<div class="tcf">مرحلهٔ ${fa(t.step)}</div>` : ''}
    </div>`;
    return d;
  }

  function clip(v) {
    let s;
    try { s = typeof v === 'string' ? v : JSON.stringify(v); } catch (_) { s = String(v); }
    if (s.length <= VALUE_CAP) return v;
    return s.slice(0, VALUE_CAP) + '…(بریده شد)';
  }

  const dev = (method, args) => invoke('device', { method, args: args || {} });

  async function runLocal(c) {
    const a = c.args || {};
    switch (c.name) {
      case 'workspace_list': return invoke('ws_list', { path: a.path || '' });
      case 'workspace_read': return invoke('ws_read', { path: String(a.path || '') });
      case 'workspace_write': {
        const r = await invoke('ws_write', { path: String(a.path || ''), content: String(a.content == null ? '' : a.content), b64: false });
        if (window.KaixiWS) KaixiWS.refreshIfOpen();
        return r;
      }
      case 'workspace_delete': {
        const ok = await confirmDialog('حذف فایل', `دستیار می‌خواهد <b dir="ltr">${esc(a.path || '')}</b> را حذف کند.`, 'حذف کن', true);
        if (!ok) throw new Error('کاربر حذف را رد کرد');
        const r = await invoke('ws_delete', { path: String(a.path || '') });
        if (window.KaixiWS) KaixiWS.refreshIfOpen();
        return r;
      }
      case 'device_contacts': return dev('contacts', { query: a.query || '', limit: a.limit || 50 });
      case 'device_info': return dev('deviceInfo');
      case 'device_location': {
        const ok = await confirmDialog('ارسال موقعیت', 'دستیار می‌خواهد موقعیت فعلی گوشی را بخواند و به سرور بفرستد.', 'اجازه بده', false);
        if (!ok) throw new Error('کاربر ارسال موقعیت را رد کرد');
        return dev('location');
      }
      case 'device_sms_read': return dev('smsRead', { limit: a.limit || 10 });
      case 'device_sms_send': {
        const ok = await confirmDialog('ارسال پیامک',
          `گیرنده: <b dir="ltr">${esc(a.to || '')}</b><pre class="viewer-pre">${esc(a.body || '')}</pre>`, 'ارسال پیامک', true);
        if (!ok) throw new Error('کاربر ارسال پیامک را رد کرد');
        return dev('smsSend', { to: String(a.to || ''), body: String(a.body || '') });
      }
      case 'device_clipboard_read': return dev('clipboardRead');
      case 'device_clipboard_write': return dev('clipboardWrite', { text: String(a.text || '') });
      case 'device_scan': {
        const r = await invoke('plugin:barcode-scanner|scan', { windowed: false, formats: [] });
        return { value: r.content, format: r.format };
      }
      case 'file_pick': {
        const r = await dev('pickFiles', { multiple: false });
        return (r.files || []).map((f) => {
          fileCache.set(f.name, f);
          return { name: f.name, mime: f.mime, size: f.size, text: isTextLike(f) ? b64ToText(f.content_b64).slice(0, 6000) : undefined };
        });
      }
      default: throw new Error('ابزار محلی ناشناخته: ' + c.name);
    }
  }

  /**
   * Sends a message through action=agent and drives the local-tool round
   * trips (action=agent_step) until a final reply arrives.
   * holder = the assistant placeholder message element (from renderMsg).
   */
  async function send(text, holder) {
    const atts = pending.slice();
    pending = [];
    renderChips();
    atts.forEach((f) => fileCache.set(f.name, f));
    const sid = sessionId();
    let shown = 0;
    const showTrace = (trace) => {
      (trace || []).slice(shown).forEach((t) => messagesEl.insertBefore(toolCard(t), holder));
      shown = (trace || []).length;
      messagesEl.scrollTop = messagesEl.scrollHeight;
    };

    let r = await call('agent', 'POST', {
      text,
      session_id: sid,
      attachments: atts.map((f) => ({ name: f.name, mime: f.mime, size: f.size, content_b64: f.content_b64 })),
    });
    if (r.ok === false) throw new Error(r.error || 'خطا');
    showTrace(r.trace);

    let guard = 0;
    while (r.pending && guard++ < 8) {
      const results = [];
      for (const c of r.local_calls || []) {
        holder.querySelector('.bub').textContent = `در حال اجرای «${TOOL_LABEL[c.name] || c.name}» روی گوشی…`;
        try {
          results.push({ id: c.id, ok: true, value: clip(await runLocal(c)) });
        } catch (e) {
          results.push({ id: c.id, ok: false, error: errMsg(e) });
        }
      }
      holder.querySelector('.bub').textContent = '…';
      r = await call('agent_step', 'POST', { session_id: r.session_id || sid, results });
      if (r.ok === false) throw new Error(r.error || 'خطا');
      showTrace(r.trace);
    }

    holder.querySelector('.bub').textContent = r.reply || '…';
    if (r.files && r.files.length) decorate(holder, r.files);
    (r.notify || []).forEach((n) => notify(n.title, n.body));
    messagesEl.scrollTop = messagesEl.scrollHeight;
    return r;
  }

  /* ================================================================
   *  Workspace tab
   * ================================================================ */
  const wsList = document.getElementById('ws-list');
  const wsCrumbs = document.getElementById('ws-crumbs');
  let cwd = '';

  function crumbs() {
    wsCrumbs.innerHTML = '';
    const parts = cwd ? cwd.split('/') : [];
    const mk = (label, path) => {
      const s = document.createElement('span');
      s.textContent = label;
      s.addEventListener('click', () => { cwd = path; load(); });
      wsCrumbs.appendChild(s);
    };
    mk('ورک‌اسپیس', '');
    parts.forEach((p, i) => {
      const sep = document.createElement('i');
      sep.textContent = '‹';
      wsCrumbs.appendChild(sep);
      mk(p, parts.slice(0, i + 1).join('/'));
    });
  }

  const FOLDER_SVG = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M5 4h4l3 3h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2"/></svg>';
  const FILE_SVG = '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M14 3v4a1 1 0 0 0 1 1h4"/><path d="M17 21H7a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h7l5 5v11a2 2 0 0 1-2 2z"/></svg>';
  const TRASH_SVG = '<svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>';

  function fmtDate(ms) {
    if (!ms) return '—';
    const d = new Date(ms);
    return fa(d.toLocaleDateString('fa-IR')) + ' ' + fa(String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'));
  }

  function itemCard(it) {
    const d = document.createElement('div');
    d.className = 'card wsrow';
    d.innerHTML = `
      <div class="ch">
        <div class="emo ${it.is_dir ? 'dir' : ''}">${it.is_dir ? FOLDER_SVG : FILE_SVG}</div>
        <div class="cht"><b dir="auto">${esc(it.name)}</b>
          <span class="muted sm">${it.is_dir ? 'پوشه' : fmtSize(it.size)} · ${fmtDate(it.modified)}</span></div>
        <button type="button" class="ia del" hidden title="حذف">${TRASH_SVG}</button>
      </div>`;
    const delBtn = d.querySelector('.ia.del');
    let t = null, long = false;
    d.addEventListener('pointerdown', (e) => {
      if (e.target.closest('.ia')) return;
      long = false;
      t = setTimeout(() => {
        long = true;
        delBtn.hidden = false;
        armIa(delBtn, () => {});
        setTimeout(() => { if (delBtn.dataset.armed !== '1') delBtn.hidden = true; }, 3100);
        toast('برای حذف، آیکن قرمز را بزنید', 'error');
      }, 650);
    });
    d.addEventListener('pointerup', (e) => {
      clearTimeout(t);
      if (long || e.target.closest('.ia')) return;
      if (it.is_dir) { cwd = it.path; load(); } else openFile(it.path);
    });
    d.addEventListener('pointerleave', () => clearTimeout(t));
    delBtn.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (delBtn.dataset.armed !== '1') { delBtn.hidden = true; return; }
      delBtn.dataset.armed = '';
      delBtn.classList.remove('armed');
      try { await invoke('ws_delete', { path: it.path }); toast('حذف شد', 'ok'); load(); }
      catch (err) { toast(errMsg(err), 'error'); }
    });
    return d;
  }

  async function load() {
    crumbs();
    try {
      const r = await invoke('ws_list', { path: cwd });
      wsList.innerHTML = '';
      (r.items || []).forEach((it) => wsList.appendChild(itemCard(it)));
      if (!(r.items || []).length) wsList.innerHTML = '<div class="hint">این پوشه خالی است — با + فایل یا پوشه بساز.</div>';
    } catch (e) {
      wsList.innerHTML = `<div class="hint">${esc(errMsg(e))}</div>`;
    }
  }

  async function openFile(path) {
    let f;
    try { f = await invoke('ws_read', { path }); } catch (e) { toast(errMsg(e), 'error'); return; }
    if (f.b64 != null) {
      if (isImage(f)) return openViewer({ name: f.name, mime: f.mime, size: f.size, content_b64: f.b64 });
      openModal(`
        <div class="mh"><b>${esc(f.name)}</b><button type="button" class="ib" data-x>✕</button></div>
        <div class="mb"><div class="hint">فایل باینری است (${fmtSize(f.size)}) و قابل ویرایش متنی نیست.</div></div>
        <div class="btns"><button type="button" class="pbtn" data-share>اشتراک‌گذاری</button></div>`);
      bindBinary(f);
      return;
    }
    openModal(`
      <div class="mh"><b dir="auto">${esc(f.name)}</b><button type="button" class="ib" data-x>✕</button></div>
      <textarea class="ta editor" spellcheck="false" dir="auto"></textarea>
      <div class="cc"><span>${esc(f.mime)}</span><span data-n></span></div>
      <div class="btns">
        <button type="button" class="pbtn" data-save>ذخیره</button>
        ${isHtml(f) ? '<button type="button" class="gbtn" data-prev>پیش‌نمایش</button>' : ''}
        <button type="button" class="gbtn" data-share>اشتراک</button>
      </div>`);
    const ta = modalCard.querySelector('textarea');
    const n = modalCard.querySelector('[data-n]');
    ta.value = f.text;
    const upd = () => { n.textContent = fa(ta.value.length) + ' نویسه'; };
    upd();
    ta.addEventListener('input', upd);
    modalCard.querySelector('[data-x]').addEventListener('click', () => closeModal(false));
    modalCard.querySelector('[data-save]').addEventListener('click', async () => {
      try { await invoke('ws_write', { path, content: ta.value, b64: false }); toast('ذخیره شد', 'ok'); load(); }
      catch (e) { toast(errMsg(e), 'error'); }
    });
    const prev = modalCard.querySelector('[data-prev]');
    if (prev) prev.addEventListener('click', () => openViewer({ name: f.name, mime: f.mime, size: ta.value.length, text: ta.value }));
    modalCard.querySelector('[data-share]').addEventListener('click', async () => {
      try { await dev('shareFile', { name: f.name, mime: f.mime, text: ta.value }); }
      catch (e) { toast(errMsg(e), 'error'); }
    });
  }
  function bindBinary(f) {
    modalCard.querySelector('[data-x]').addEventListener('click', () => closeModal(false));
    modalCard.querySelector('[data-share]').addEventListener('click', async () => {
      try { await dev('shareFile', { name: f.name, mime: f.mime, content_b64: f.b64 }); }
      catch (e) { toast(errMsg(e), 'error'); }
    });
  }

  document.getElementById('ws-add').addEventListener('click', () => {
    openModal(`
      <div class="mh"><b>مورد جدید در «${esc(cwd || 'ورک‌اسپیس')}»</b></div>
      <div class="fin"><label>نام</label><div><input id="ws-new-name" dir="auto" placeholder="note.md"></div></div>
      <div class="btns">
        <button type="button" class="pbtn" data-file>فایل جدید</button>
        <button type="button" class="gbtn" data-dir>پوشهٔ جدید</button>
      </div>`);
    const inp = modalCard.querySelector('#ws-new-name');
    inp.focus();
    const full = () => {
      const nm = inp.value.trim();
      if (!nm) { toast('نام لازم است', 'error'); return null; }
      return (cwd ? cwd + '/' : '') + nm;
    };
    modalCard.querySelector('[data-file]').addEventListener('click', async () => {
      const p = full(); if (!p) return;
      try { await invoke('ws_write', { path: p, content: '', b64: false }); closeModal(true); load(); openFile(p); }
      catch (e) { toast(errMsg(e), 'error'); }
    });
    modalCard.querySelector('[data-dir]').addEventListener('click', async () => {
      const p = full(); if (!p) return;
      try { await invoke('ws_mkdir', { path: p }); closeModal(true); load(); }
      catch (e) { toast(errMsg(e), 'error'); }
    });
  });
  document.getElementById('ws-refresh').addEventListener('click', load);

  window.KaixiWS = {
    load,
    refreshIfOpen() {
      const s = document.getElementById('screen-workspace');
      if (s && s.classList.contains('on')) load();
    },
  };

  /* ================================================================
   *  Device cards (tools tab)
   * ================================================================ */
  function showResult(title, text) {
    openModal(`
      <div class="mh"><b>${esc(title)}</b><button type="button" class="ib" data-x>✕</button></div>
      <pre class="viewer-pre">${esc(text)}</pre>`);
    modalCard.querySelector('[data-x]').addEventListener('click', () => closeModal(false));
  }

  document.getElementById('dev-contacts').addEventListener('click', async () => {
    const q = prompt('جستجوی مخاطب (خالی = همه):', '');
    if (q === null) return;
    try {
      const r = await dev('contacts', { query: q.trim(), limit: 100 });
      const lines = (r.contacts || []).map((c) => `${c.name}: ${(c.phones || []).join('، ')}`);
      showResult('مخاطبین', lines.length ? lines.join('\n') : 'مخاطبی پیدا نشد.');
    } catch (e) { toast(errMsg(e), 'error'); }
  });
  document.getElementById('dev-location').addEventListener('click', async () => {
    try {
      const r = await dev('location');
      showResult('موقعیت فعلی', `عرض: ${r.lat}\nطول: ${r.lon}\nدقت: ${Math.round(r.acc)} متر\nhttps://www.openstreetmap.org/?mlat=${r.lat}&mlon=${r.lon}#map=16/${r.lat}/${r.lon}`);
    } catch (e) { toast(errMsg(e), 'error'); }
  });
  document.getElementById('dev-scan').addEventListener('click', async () => {
    try {
      const r = await invoke('plugin:barcode-scanner|scan', { windowed: false, formats: [] });
      showResult('نتیجهٔ اسکن', `${r.content}\n\n(${r.format})`);
      try { await dev('clipboardWrite', { text: String(r.content || '') }); toast('در کلیپ‌بورد کپی شد', 'ok'); } catch (_) { /* optional */ }
    } catch (e) { toast(errMsg(e), 'error'); }
  });
  document.getElementById('dev-clipboard').addEventListener('click', async () => {
    try {
      const r = await dev('clipboardRead');
      showResult('کلیپ‌بورد', r.text || '(خالی)');
    } catch (e) { toast(errMsg(e), 'error'); }
  });
  document.getElementById('dev-info').addEventListener('click', async () => {
    try {
      const r = await dev('deviceInfo');
      showResult('اطلاعات گوشی', `برند: ${r.brand}\nمدل: ${r.model}\nاندروید: ${r.android} (SDK ${r.sdk})\nباتری: ${r.battery}٪ ${r.plugged ? '(در حال شارژ)' : ''}`);
    } catch (e) { toast(errMsg(e), 'error'); }
  });

  /* ================================================================
   *  Public API for app.js
   * ================================================================ */
  window.KaixiAgent = { send, decorate, splitTags, resetSession, notify, openViewer, confirmDialog, hasPending: () => pending.length > 0 };

  /* پیام‌هایی که پیش از بارگذاری این فایل رندر شدند */
  document.querySelectorAll('.msg[data-att]').forEach((m) => {
    try { decorate(m, JSON.parse(m.dataset.att)); } catch (_) { /* ignore */ }
    delete m.dataset.att;
  });
  new MutationObserver(() => {
    document.querySelectorAll('.msg[data-att]').forEach((m) => {
      try { decorate(m, JSON.parse(m.dataset.att)); } catch (_) { /* ignore */ }
      delete m.dataset.att;
    });
  }).observe(messagesEl, { childList: true });

  checkTasksDone();
})();
