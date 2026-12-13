/* Kaixi v3 — agent client (streaming) · attachments · workspace · device access.
 * Loaded after app.js (uses: g, call, toast, errMsg, fa, esc, icon, onPress, UI, Chat, Net,
 * setBusy, TOOL_LABEL, messagesEl, renderMsg). Plain JS, no framework. */
(function () {
  'use strict';

  const invoke = (cmd, args) => g.core.invoke(cmd, args || {});
  const MAX_FILES = 3;
  const MAX_BYTES = 5 * 1024 * 1024;
  const VALUE_CAP = 8000; // chars of a local tool result sent back to the server

  /* ================================================================
   *  File helpers + viewer
   * ================================================================ */
  function b64ToText(b64) {
    try {
      const bin = atob(b64);
      const bytes = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
      return new TextDecoder('utf-8').decode(bytes);
    } catch (_) { return ''; }
  }
  function fmtSize(n) {
    n = Number(n) || 0;
    if (n < 1024) return fa(n) + ' بایت';
    if (n < 1024 * 1024) return fa((n / 1024).toFixed(1)) + ' ک.ب';
    return fa((n / 1024 / 1024).toFixed(1)) + ' م.ب';
  }
  const isHtml = (f) => /html/i.test(f.mime || '') || /\.html?$/i.test(f.name || '');
  const isImage = (f) => /^image\//i.test(f.mime || '') || /\.(png|jpe?g|gif|webp)$/i.test(f.name || '');
  const isPdf = (f) => /pdf/i.test(f.mime || '') || /\.pdf$/i.test(f.name || '');
  const isTextLike = (f) => /^text\/|json|xml|csv|markdown/i.test(f.mime || '') || /\.(txt|md|csv|json|xml|log|html?|js|css)$/i.test(f.name || '');
  const ext = (name) => { const m = String(name || '').match(/\.([a-z0-9]{1,5})$/i); return m ? m[1].toLowerCase() : ''; };

  /** Icon + tint for a file type (used by chips and workspace rows). */
  function fileKind(f) {
    if (f.is_dir) return { ic: 'folder', c: 'var(--primary)' };
    if (isImage(f)) return { ic: 'photo', c: 'var(--pink)' };
    if (isPdf(f)) return { ic: 'file-text', c: 'var(--danger)' };
    if (isHtml(f) || /\.(js|css|json|xml|py|rs|kt|ts)$/i.test(f.name || '')) return { ic: 'code', c: 'var(--warn)' };
    if (isTextLike(f)) return { ic: 'file-text', c: 'var(--info)' };
    return { ic: 'file', c: 'var(--text-2)' };
  }

  /** Viewer: HTML in a sandboxed iframe, image as data URL, text/CSV in <pre>. */
  function openViewer(f) {
    let body;
    let text = f.text != null ? f.text : (f.content_b64 && isTextLike(f) ? b64ToText(f.content_b64) : null);
    if (text == null && typeof f.content === 'string' && !String(f.content).startsWith('data:')) text = f.content;
    const dataUrl = f.dataUrl || (typeof f.content === 'string' && f.content.startsWith('data:') ? f.content : null) ||
      (f.content_b64 && isImage(f) ? `data:${f.mime || 'image/jpeg'};base64,${f.content_b64}` : null);

    if (isHtml(f) && text != null) body = '<iframe class="viewer" sandbox="allow-scripts" title="پیش‌نمایش HTML"></iframe>';
    else if (isImage(f) && dataUrl) body = `<img class="viewer-img" src="${esc(dataUrl)}" alt="${esc(f.name)}">`;
    else if (text != null) body = `<pre class="viewer-pre">${esc(text)}</pre>`;
    else body = `<div class="emptybox"><span class="eic">${icon(fileKind(f).ic, 24)}</span><b>پیش‌نمایش ممکن نیست</b><span>این نوع فایل (${esc(f.mime || ext(f.name) || '?')}) در اپ نمایش داده نمی‌شود.</span></div>`;

    const c = UI.open(`${UI.head(f.name || 'فایل', fileKind(f).ic)}
      <div class="mb">${body}</div>
      <div class="mfoot"><span dir="ltr">${esc(f.mime || '')}</span><span>${f.size != null ? fmtSize(f.size) : ''}</span></div>`, { label: f.name || 'فایل' });
    const fr = c.querySelector('iframe.viewer');
    if (fr) fr.srcdoc = text;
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
   *  Attachments (📎 tap = pick files · long-press = camera)
   * ================================================================ */
  const chipsEl = document.getElementById('att-chips');
  const fileCache = new Map(); // name -> {name,mime,size,content_b64|text|content}
  let pending = [];

  function thumbHtml(f) {
    if (isImage(f) && f.content_b64) return `<span class="thumb"><img src="data:${esc(f.mime || 'image/jpeg')};base64,${f.content_b64}" alt=""></span>`;
    const k = fileKind(f);
    return `<span class="thumb" style="color:${k.c};background:color-mix(in srgb,${k.c} 14%,transparent)">${ext(f.name) || icon(k.ic, 16)}</span>`;
  }

  function renderChips() {
    chipsEl.innerHTML = '';
    chipsEl.hidden = !pending.length;
    pending.forEach((f, i) => {
      const c = document.createElement('div');
      c.className = 'achip';
      c.setAttribute('role', 'button');
      c.tabIndex = 0;
      c.setAttribute('aria-label', 'پیش‌نمایش ' + f.name);
      c.innerHTML = `${thumbHtml(f)}<span class="ainfo"><span class="an">${esc(f.name)}</span><small>${fmtSize(f.size)}</small></span><button type="button" class="ax" aria-label="حذف پیوست ${esc(f.name)}">${icon('x', 14)}</button>`;
      c.addEventListener('click', (e) => { if (!e.target.closest('.ax')) openViewer(f); });
      c.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target === c) openViewer(f); });
      c.querySelector('.ax').addEventListener('click', () => { pending.splice(i, 1); renderChips(); });
      chipsEl.appendChild(c);
    });
    document.dispatchEvent(new CustomEvent('kaixi:attachments', { detail: { count: pending.length } }));
  }

  function addFiles(list) {
    for (const f of list || []) {
      if (!f) continue;
      if (pending.length >= MAX_FILES) { toast(`حداکثر ${fa(MAX_FILES)} پیوست`, 'error'); break; }
      if (Number(f.size) > MAX_BYTES) { toast(`«${f.name}» بیشتر از ۵ مگابایت است`, 'error'); continue; }
      pending.push({ name: f.name, mime: f.mime || 'application/octet-stream', size: Number(f.size) || 0, content_b64: f.content_b64 });
    }
    renderChips();
  }

  async function pickAttachments() {
    try { const r = await invoke('device', { method: 'pickFiles', args: { multiple: true } }); addFiles(r.files); }
    catch (e) { toast(errMsg(e), 'error'); }
  }
  async function captureAttachment() {
    try { const r = await invoke('device', { method: 'cameraCapture', args: {} }); addFiles([r]); }
    catch (e) { toast(errMsg(e), 'error'); }
  }
  onPress(document.getElementById('btn-attach'), { onTap: pickAttachments, onLong: captureAttachment, ms: 650 });

  /** Adds clickable attachment chips to a message element. names: [string | {name,id}] */
  function decorate(msgEl, names) {
    if (!names || !names.length) return;
    const old = msgEl.querySelector('.attchips.inmsg');
    if (old) old.remove();
    const wrap = document.createElement('div');
    wrap.className = 'attchips inmsg';
    names.forEach((n) => {
      const name = n.name || n;
      const cached = fileCache.get(name) || { name };
      const c = document.createElement('button');
      c.type = 'button';
      c.className = 'achip';
      c.setAttribute('aria-label', 'مشاهدهٔ پیوست ' + name);
      c.innerHTML = `${thumbHtml(cached)}<span class="ainfo"><span class="an">${esc(name)}</span>${cached.size ? `<small>${fmtSize(cached.size)}</small>` : ''}</span>`;
      c.addEventListener('click', async () => {
        if (fileCache.has(name)) return openViewer(fileCache.get(name));
        if (n.id) {
          try {
            const r = await call('file_get', 'POST', { id: n.id });
            fileCache.set(name, r.file);
            return openViewer(r.file);
          } catch (e) { return toast(errMsg(e), 'error'); }
        }
        toast('پیش‌نمایش فقط برای فایل‌های همین نشست در دسترس است', 'info');
      });
      wrap.appendChild(c);
    });
    msgEl.insertBefore(wrap, msgEl.querySelector('.meta'));
  }

  /** Splits "[پیوست: name]" tags out of a stored message. */
  function splitTags(content) {
    const names = [];
    const text = String(content || '').replace(/\[پیوست:\s*([^\]]+)\]/g, (_, n) => { names.push(n.trim()); return ''; }).trim();
    return { text, names };
  }

  /* ================================================================
   *  Agent / chat turn: streaming (agent_stream · chat_stream) with
   *  fallback to the classic JSON actions (agent · chat), local tools,
   *  conversations, regenerate / edit, and real cancellation.
   * ================================================================ */
  function newSessionId() {
    return 'app_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
  }
  /* kept for API compatibility (v2 stored one session for every message) */
  function resetSession() { try { localStorage.removeItem('kaixi.session'); } catch (_) { /* ignore */ } }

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
        const ok = await UI.confirm('حذف فایل', `دستیار می‌خواهد <b dir="ltr">${esc(a.path || '')}</b> را از ورک‌اسپیس حذف کند.`, 'حذف کن', true, 'trash');
        if (!ok) throw new Error('کاربر حذف را رد کرد');
        const r = await invoke('ws_delete', { path: String(a.path || '') });
        if (window.KaixiWS) KaixiWS.refreshIfOpen();
        return r;
      }
      case 'device_contacts': return dev('contacts', { query: a.query || '', limit: a.limit || 50 });
      case 'device_info': return dev('deviceInfo');
      case 'device_location': {
        const ok = await UI.confirm('ارسال موقعیت', 'دستیار می‌خواهد موقعیت فعلی گوشی را بخواند و برای پاسخ به سرور بفرستد.', 'اجازه بده', false, 'pin');
        if (!ok) throw new Error('کاربر ارسال موقعیت را رد کرد');
        return dev('location');
      }
      case 'device_sms_read': return dev('smsRead', { limit: a.limit || 10 });
      case 'device_sms_send': {
        const ok = await UI.confirm('ارسال پیامک',
          `گیرنده: <b dir="ltr">${esc(a.to || '')}</b><pre class="viewer-pre" dir="auto">${esc(a.body || '')}</pre>`, 'ارسال پیامک', true, 'sms');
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

  const streamWanted = () => (!window.Prefs || Prefs.get().stream !== false) && Net.canStream();
  const cancelledError = () => Object.assign(new Error('متوقف شد'), { cancelled: true, __net: true });

  /**
   * Runs one streaming request and dispatches its SSE events.
   * Returns {done, pending, error, events}.
   */
  async function streamOnce(action, body, ctx) {
    const out = { done: null, pending: null, error: null, events: 0 };
    const id = ctx.run.id();
    try {
      await Net.stream(action, body, {
        id,
        onEvent: (ev) => {
          out.events++;
          if (ctx.run.cancelled) return;
          handleEvent(ev, ctx, out);
        },
      });
    } finally {
      ctx.run.release(id);
    }
    return out;
  }

  function handleEvent(ev, ctx, out) {
    const h = ctx.holder;
    switch (ev.type) {
      case 'conversation': if (ctx.onMeta) ctx.onMeta({ conversation: ev.conversation }); break;
      case 'user_message': if (ctx.onMeta) ctx.onMeta({ user_message: ev.message }); break;
      case 'status': {
        const li = Chat.addStep(h, { name: ev.tool, running: true, summary: 'در حال اجرا…' });
        (ctx.running[ev.tool] = ctx.running[ev.tool] || []).push(li);
        setBusy(true, `در حال اجرای «${TOOL_LABEL[ev.tool] || ev.tool}»…`);
        break;
      }
      case 'step': {
        const t = ev.step || {};
        const list = ctx.running[t.name];
        if (list && list.length) Chat.removeStep(list.shift());
        Chat.addStep(h, t);
        ctx.shown++;
        setBusy(true, 'در حال فکر کردن…');
        break;
      }
      case 'delta':
        if (!ctx.streamedOnce) { ctx.streamedOnce = true; setBusy(true, 'در حال نوشتن…'); }
        Chat.streamDelta(h, ev.text);
        break;
      case 'reset': Chat.streamReset(h); break;
      case 'pending': out.pending = ev; break;
      case 'done': out.done = ev; break;
      case 'title': if (ctx.onMeta) ctx.onMeta({ title: ev.title, conversation_id: ev.conversation_id }); break;
      case 'final': if (ctx.onMeta && ev.conversation) ctx.onMeta({ conversation: ev.conversation }); break;
      case 'error': out.error = ev; break;
      default: break;
    }
  }

  /** Runs the local tools of a pending agent response (with confirmations). */
  async function runPending(pend, ctx) {
    const results = [];
    for (const c of pend.local_calls || []) {
      if (ctx.run.cancelled) throw cancelledError();
      const li = Chat.addStep(ctx.holder, { name: c.name, running: true, summary: 'روی گوشی اجرا می‌شود…' });
      setBusy(true, `در حال اجرای «${TOOL_LABEL[c.name] || c.name}» روی گوشی…`);
      try {
        results.push({ id: c.id, ok: true, value: clip(await runLocal(c)) });
      } catch (e) {
        results.push({ id: c.id, ok: false, error: errMsg(e) });
      }
      Chat.removeStep(li); /* the server trace reports the real outcome */
    }
    if (ctx.run.cancelled) throw cancelledError();
    return results;
  }

  /**
   * One chat turn.
   * opts: {text, holder, run, conversationId, mode:'agent'|'chat', regenerate, editMessageId, onMeta}
   * Resolves with the final server result ({reply, trace, user_message, assistant_message, ...}).
   */
  async function send(opts) {
    if (typeof opts === 'string') opts = { text: opts, holder: arguments[1], run: arguments[2] }; /* v2 signature */
    const { holder, run } = opts;
    const text = opts.text || '';
    const atts = opts.regenerate || opts.editMessageId ? [] : pending.slice();
    if (!opts.regenerate && !opts.editMessageId) { pending = []; renderChips(); }
    atts.forEach((f) => fileCache.set(f.name, f));
    const sid = newSessionId();
    run.sessionId = sid;

    await Net.probe(); /* cached; re-probes when the boot probe ran offline */
    const convMode = Net.has('conversations');
    const mode = opts.mode === 'chat' && !atts.length ? 'chat' : 'agent';
    const body = { text, session_id: sid };
    if (atts.length) body.attachments = atts.map((f) => ({ name: f.name, mime: f.mime, size: f.size, content_b64: f.content_b64 }));
    if (convMode) {
      if (opts.conversationId) body.conversation_id = opts.conversationId;
      else body.new_conversation = true;
      if (opts.regenerate) body.regenerate = true;
      if (opts.editMessageId) body.edit_message_id = opts.editMessageId;
    }
    const ctx = { holder, run, onMeta: opts.onMeta, running: {}, shown: 0, streamedOnce: false };
    const showTrace = (trace) => {
      (trace || []).slice(ctx.shown).forEach((t) => Chat.addStep(holder, t));
      ctx.shown = Math.max(ctx.shown, (trace || []).length);
    };
    const meta = (r) => {
      if (!ctx.onMeta || !r) return;
      if (r.conversation) ctx.onMeta({ conversation: r.conversation });
      else if (r.conversation_id) ctx.onMeta({ conversation: { id: r.conversation_id } });
      if (r.user_message) ctx.onMeta({ user_message: r.user_message });
    };

    let useStream = streamWanted() && Net.has(mode === 'chat' ? 'stream' : 'agent_stream');
    let r = null;

    /* ---- first request ---- */
    if (useStream) {
      try {
        const out = await streamOnce(mode === 'chat' ? 'chat_stream' : 'agent_stream', body, ctx);
        if (run.cancelled) throw cancelledError();
        if (out.error) throw Object.assign(new Error(out.error.error || 'خطا'), { __net: true, status: out.error.status });
        r = out.done || out.pending;
        if (!r) throw Object.assign(new Error('پاسخ کامل از سرور نرسید'), { __net: true, incomplete: true, events: out.events });
      } catch (e) {
        if (run.cancelled || e.cancelled) throw cancelledError();
        /* Streaming unavailable (old server / no Channel) and nothing happened yet -> classic request. */
        if ((e.noStream || e.unknownAction || (e.status === 404 && !e.events)) && !e.events) useStream = false;
        else throw e;
      }
    }
    if (!useStream && !r) {
      const id = run.id();
      try {
        r = await call(mode === 'chat' ? 'chat' : 'agent', 'POST', body, { id });
      } finally { run.release(id); }
      if (run.cancelled) throw cancelledError();
      if (r.ok === false) throw new Error(r.error || 'خطا');
      meta(r);
      showTrace(r.trace);
    }

    /* ---- local tool round trips ---- */
    let guard = 0;
    while (r && r.pending && guard++ < 8) {
      meta(r);
      if (!useStream) showTrace(r.trace);
      const results = await runPending(r, ctx);
      Chat.setTyping(holder);
      setBusy(true, 'در حال فکر کردن…');
      const stepBody = { session_id: r.session_id || sid, results };
      if (useStream) {
        const out = await streamOnce('agent_step_stream', stepBody, ctx);
        if (run.cancelled) throw cancelledError();
        if (out.error) throw Object.assign(new Error(out.error.error || 'خطا'), { __net: true });
        r = out.done || out.pending;
        if (!r) throw Object.assign(new Error('پاسخ کامل از سرور نرسید'), { __net: true });
      } else {
        const id = run.id();
        try { r = await call('agent_step', 'POST', stepBody, { id }); } finally { run.release(id); }
        if (run.cancelled) throw cancelledError();
        if (r.ok === false) throw new Error(r.error || 'خطا');
        showTrace(r.trace);
      }
    }

    /* ---- final answer ---- */
    if (!useStream) showTrace(r.trace);
    meta(r);
    Chat.finishSteps(holder);
    if (r.stopped) holder.classList.add('was-stopped');
    await Chat.streamEnd(holder, r.reply || '…');
    if (r.files && r.files.length) {
      r.files.forEach((f) => { if (f && f.name && f.content_b64) fileCache.set(f.name, f); });
      decorate(holder, r.files);
    }
    (r.notify || []).forEach((n) => notify(n.title, n.body));
    Chat.autoScroll();
    return r;
  }

  /* ================================================================
   *  Workspace tab
   * ================================================================ */
  const wsList = document.getElementById('ws-list');
  const wsCrumbs = document.getElementById('ws-crumbs');
  let cwd = '', wsLoaded = false;

  function crumbs() {
    wsCrumbs.innerHTML = '';
    const parts = cwd ? cwd.split('/') : [];
    const mk = (label, path, isHome) => {
      const s = document.createElement('button');
      s.type = 'button';
      s.innerHTML = isHome ? `<span style="display:inline-flex;gap:4px;align-items:center">${icon('folder', 14)} ${esc(label)}</span>` : esc(label);
      s.addEventListener('click', () => { cwd = path; load(); });
      wsCrumbs.appendChild(s);
    };
    mk('ورک‌اسپیس', '', true);
    parts.forEach((p, i) => {
      const sep = document.createElement('span');
      sep.className = 'sep';
      sep.innerHTML = icon('chev-left', 14);
      wsCrumbs.appendChild(sep);
      mk(p, parts.slice(0, i + 1).join('/'));
    });
    const last = wsCrumbs.lastElementChild;
    if (last) last.setAttribute('aria-current', 'page');
  }

  function fmtDate(ms) {
    if (!ms) return '—';
    const d = new Date(ms);
    return d.toLocaleDateString('fa-IR') + ' ' + fa(String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'));
  }

  async function deleteItem(it) {
    const ok = await UI.confirm(it.is_dir ? 'حذف پوشه' : 'حذف فایل',
      `«<b dir="auto">${esc(it.name)}</b>» ${it.is_dir ? 'و همهٔ محتوایش ' : ''}برای همیشه حذف شود؟`, 'حذف کن', true, 'trash');
    if (!ok) return;
    try { await invoke('ws_delete', { path: it.path }); toast('حذف شد', 'ok'); load(); }
    catch (err) { toast(errMsg(err), 'error'); }
  }

  function itemCard(it, i) {
    const k = fileKind(it);
    const d = document.createElement('div');
    d.className = 'card wsrow';
    d.tabIndex = 0;
    d.setAttribute('role', 'button');
    d.setAttribute('aria-label', (it.is_dir ? 'پوشهٔ ' : 'فایل ') + it.name + ' — نگه‌داشتن یا کلید Delete برای حذف');
    d.style.animationDelay = Math.min(i, 10) * 25 + 'ms';
    d.innerHTML = `
      <span class="fic" style="--c:${k.c}">${icon(k.ic, 20)}${!it.is_dir && ext(it.name) ? `<small>${esc(ext(it.name))}</small>` : ''}</span>
      <span class="rt"><b dir="auto">${esc(it.name)}</b><span>${it.is_dir ? 'پوشه' : fmtSize(it.size)} · ${fmtDate(it.modified)}</span></span>
      <button type="button" class="ia del" aria-label="حذف ${esc(it.name)}">${icon('trash', 16)}</button>`;
    const delBtn = d.querySelector('.ia.del');
    delBtn.addEventListener('pointerup', (e) => e.stopPropagation());
    delBtn.addEventListener('click', (e) => { e.stopPropagation(); deleteItem(it); });
    onPress(d, {
      onTap: (e) => { if (e && e.target && e.target.closest && e.target.closest('.ia')) return; if (it.is_dir) { cwd = it.path; load(); } else openFile(it.path); },
      onLong: () => deleteItem(it),
      ms: 650,
    });
    return d;
  }

  async function load() {
    crumbs();
    if (!wsLoaded) wsList.innerHTML = Array.from({ length: 4 }, () => `<div class="sk-card"><div class="sk-row"><div class="sk sk-av"></div><div class="sk-lines"><div class="sk sk-l w40"></div><div class="sk sk-l w60"></div></div></div></div>`).join('');
    try {
      const r = await invoke('ws_list', { path: cwd });
      wsLoaded = true;
      wsList.innerHTML = '';
      const items = (r.items || []).slice().sort((a, b) => (b.is_dir - a.is_dir) || String(a.name).localeCompare(String(b.name), 'fa'));
      items.forEach((it, i) => wsList.appendChild(itemCard(it, i)));
      if (!items.length) wsList.innerHTML = `<div class="emptybox"><span class="eic">${icon('folder', 24)}</span><b>این پوشه خالی است</b><span>با «جدید» فایل یا پوشه بساز؛ دستیار هم می‌تواند اینجا بنویسد.</span></div>`;
    } catch (e) {
      wsList.innerHTML = `<div class="emptybox"><span class="eic">${icon('alert', 24)}</span><b>خطا</b><span>${esc(errMsg(e))}</span></div>`;
    }
  }

  async function openFile(path) {
    let f;
    try { f = await invoke('ws_read', { path }); } catch (e) { toast(errMsg(e), 'error'); return; }
    if (f.b64 != null) {
      if (isImage(f)) return openViewer({ name: f.name, mime: f.mime, size: f.size, content_b64: f.b64 });
      const c = UI.open(`${UI.head(f.name, fileKind(f).ic)}
        <div class="emptybox"><span class="eic">${icon('file', 24)}</span><b>فایل باینری</b><span>${fmtSize(f.size)} — قابل ویرایش متنی نیست.</span></div>
        <div class="btns"><button type="button" class="pbtn" data-share>${icon('share', 18)} اشتراک‌گذاری</button></div>`, { label: f.name });
      c.querySelector('[data-share]').addEventListener('click', async () => {
        try { await dev('shareFile', { name: f.name, mime: f.mime, content_b64: f.b64 }); } catch (e) { toast(errMsg(e), 'error'); }
      });
      return;
    }
    const c = UI.open(`${UI.head(f.name, fileKind(f).ic)}
      <label class="sr-only" for="ws-editor">محتوای فایل</label>
      <textarea class="ta editor" id="ws-editor" spellcheck="false" dir="auto"></textarea>
      <div class="mfoot"><span dir="ltr">${esc(f.mime)}</span><span data-n></span></div>
      <div class="btns">
        <button type="button" class="pbtn" data-save>${icon('save', 18)} ذخیره</button>
        ${isHtml(f) ? `<button type="button" class="gbtn" data-prev>${icon('eye', 16)} پیش‌نمایش</button>` : ''}
        <button type="button" class="gbtn" data-share>${icon('share', 16)} اشتراک</button>
      </div>`, { label: f.name });
    const ta = c.querySelector('textarea');
    const n = c.querySelector('[data-n]');
    ta.value = f.text;
    const upd = () => { n.textContent = fa(ta.value.length) + ' نویسه'; };
    upd();
    ta.addEventListener('input', upd);
    c.querySelector('[data-save]').addEventListener('click', async () => {
      try { await invoke('ws_write', { path, content: ta.value, b64: false }); toast('ذخیره شد', 'ok'); load(); }
      catch (e) { toast(errMsg(e), 'error'); }
    });
    const prev = c.querySelector('[data-prev]');
    if (prev) prev.addEventListener('click', () => openViewer({ name: f.name, mime: f.mime, size: ta.value.length, text: ta.value }));
    c.querySelector('[data-share]').addEventListener('click', async () => {
      try { await dev('shareFile', { name: f.name, mime: f.mime, text: ta.value }); } catch (e) { toast(errMsg(e), 'error'); }
    });
  }

  document.getElementById('ws-add').addEventListener('click', () => {
    const c = UI.open(`${UI.head('مورد جدید', 'plus')}
      <div class="hint neutral">${icon('folder', 16)}<span>مسیر: <b dir="auto">${esc(cwd || 'ورک‌اسپیس')}</b></span></div>
      <div class="fin"><label for="ws-new-name">نام</label><div><input id="ws-new-name" dir="auto" placeholder="note.md" autofocus></div></div>
      <div class="btns">
        <button type="button" class="pbtn" data-file>${icon('file-plus', 18)} فایل جدید</button>
        <button type="button" class="gbtn" data-dir>${icon('folder-plus', 18)} پوشهٔ جدید</button>
      </div>`, { label: 'فایل یا پوشهٔ جدید' });
    const inp = c.querySelector('#ws-new-name');
    const full = () => {
      const nm = inp.value.trim();
      if (!nm) { toast('نام لازم است', 'error'); inp.focus(); return null; }
      return (cwd ? cwd + '/' : '') + nm;
    };
    c.querySelector('[data-file]').addEventListener('click', async () => {
      const p = full(); if (!p) return;
      try { await invoke('ws_write', { path: p, content: '', b64: false }); UI.close(true); load(); setTimeout(() => openFile(p), 230); }
      catch (e) { toast(errMsg(e), 'error'); }
    });
    c.querySelector('[data-dir]').addEventListener('click', async () => {
      const p = full(); if (!p) return;
      try { await invoke('ws_mkdir', { path: p }); UI.close(true); load(); }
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
  function kvSheet(title, ic, rows, extraHtml) {
    UI.open(`${UI.head(title, ic)}<div class="kv-list">${rows.map(([k, v]) => `<div><span>${esc(k)}</span><b dir="auto">${esc(v)}</b></div>`).join('')}</div>${extraHtml || ''}`, { label: title });
  }

  document.getElementById('dev-contacts').addEventListener('click', () => {
    const c = UI.open(`${UI.head('مخاطبین', 'users')}
      <form class="searchbar" data-q>${icon('search', 18)}<input type="search" placeholder="نام یا شماره (خالی = همه)" aria-label="جستجوی مخاطب" autofocus></form>
      <div data-res></div>`, { label: 'مخاطبین' });
    const res = c.querySelector('[data-res]');
    c.querySelector('[data-q]').addEventListener('submit', async (e) => {
      e.preventDefault();
      res.innerHTML = skeletonRows(3);
      try {
        const r = await dev('contacts', { query: c.querySelector('input').value.trim(), limit: 100 });
        const list = r.contacts || [];
        res.innerHTML = list.length
          ? `<div class="kv-list">${list.map((x) => `<div><span dir="auto">${esc(x.name)}</span><b dir="ltr">${esc((x.phones || []).join('، '))}</b></div>`).join('')}</div>`
          : `<div class="emptybox"><b>مخاطبی پیدا نشد</b></div>`;
      } catch (err) { res.innerHTML = ''; toast(errMsg(err), 'error'); }
    });
  });
  document.getElementById('dev-location').addEventListener('click', async () => {
    try {
      const r = await dev('location');
      const url = `https://www.openstreetmap.org/?mlat=${r.lat}&mlon=${r.lon}#map=16/${r.lat}/${r.lon}`;
      kvSheet('موقعیت فعلی', 'pin', [['عرض جغرافیایی', String(r.lat)], ['طول جغرافیایی', String(r.lon)], ['دقت', fa(Math.round(r.acc)) + ' متر']],
        `<a class="gbtn" href="${esc(url)}" target="_blank" rel="noopener">${icon('globe', 16)} نمایش در OpenStreetMap</a>`);
    } catch (e) { toast(errMsg(e), 'error'); }
  });
  document.getElementById('dev-scan').addEventListener('click', async () => {
    try {
      const r = await invoke('plugin:barcode-scanner|scan', { windowed: false, formats: [] });
      UI.result('نتیجهٔ اسکن', `${r.content}\n\n(${r.format})`, 'scan');
      try { await dev('clipboardWrite', { text: String(r.content || '') }); toast('در کلیپ‌بورد کپی شد', 'ok'); } catch (_) { /* optional */ }
    } catch (e) { toast(errMsg(e), 'error'); }
  });
  document.getElementById('dev-clipboard').addEventListener('click', async () => {
    try { const r = await dev('clipboardRead'); UI.result('کلیپ‌بورد', r.text || '(خالی)', 'clipboard'); }
    catch (e) { toast(errMsg(e), 'error'); }
  });
  document.getElementById('dev-info').addEventListener('click', async () => {
    try {
      const r = await dev('deviceInfo');
      kvSheet('اطلاعات گوشی', 'device', [
        ['برند', r.brand], ['مدل', r.model], ['اندروید', `${r.android} (SDK ${r.sdk})`],
        ['باتری', fa(r.battery) + '٪' + (r.plugged ? ' · در حال شارژ' : '')],
      ]);
    } catch (e) { toast(errMsg(e), 'error'); }
  });

  /* ================================================================
   *  Public API for app.js
   * ================================================================ */
  window.KaixiAgent = {
    send, decorate, splitTags, resetSession, notify, openViewer,
    confirmDialog: (t, b, ok, danger) => UI.confirm(t, b, ok, danger),
    hasPending: () => pending.length > 0,
    pendingFiles: () => pending.slice(),
    addFiles,
  };

  /* messages rendered before this file loaded */
  const decoratePending = () => document.querySelectorAll('.msg[data-att]').forEach((m) => {
    try { decorate(m, JSON.parse(m.dataset.att)); } catch (_) { /* ignore */ }
    delete m.dataset.att;
  });
  decoratePending();
  new MutationObserver(decoratePending).observe(messagesEl, { childList: true });

  checkTasksDone();
})();
