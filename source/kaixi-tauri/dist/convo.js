/* Kaixi v3 — conversations, message actions, synced settings.
 * Loaded after app.js and agent.js. Exposes window.Conv and window.Prefs.
 *   Conv: multiple conversations (list · search · rename · pin · export · delete),
 *         send / image / regenerate / edit / delete / feedback, stop reconciliation.
 *   Prefs: app preferences kept in localStorage and synced to the server (action=settings).
 * Falls back to the single legacy history when the server predates v3 (no action=ping). */
(function () {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const LS_CONV = 'kaixi.conv';
  const LS_PREFS = 'kaixi.prefs';
  const lsGet = (k) => { try { return localStorage.getItem(k); } catch (_) { return null; } };
  const lsSet = (k, v) => { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (_) { /* ignore */ } };

  /* ================================================================
   *  Prefs (local first, synced to action=settings)
   * ================================================================ */
  const PREF_DEFAULTS = { name: '', mode: 'agent', stream: true, send_on_enter: true, haptics: true, auto_title: true };
  const Prefs = (function () {
    let prefs = { ...PREF_DEFAULTS };
    try { Object.assign(prefs, JSON.parse(lsGet(LS_PREFS) || '{}')); } catch (_) { /* ignore */ }
    let server = { persona: 'default', temperature: 0.7, system_prompt: '', thinking: '' };
    let pushTimer = null;
    let pendingPush = {};

    function persist() { lsSet(LS_PREFS, JSON.stringify(prefs)); }
    function push(patch) {
      Object.assign(pendingPush, patch);
      clearTimeout(pushTimer);
      pushTimer = setTimeout(async () => {
        const p = pendingPush; pendingPush = {};
        if (!Net.has('settings')) return;
        try { await call('settings', 'POST', { prefs: p }); } catch (e) { toast(errMsg(e), 'error'); }
      }, 500);
    }
    function set(patch, { sync = true } = {}) {
      Object.assign(prefs, patch);
      persist();
      apply();
      if (sync) push(patch);
    }
    async function setServer(patch) {
      Object.assign(server, patch);
      applyServer();
      if (!Net.has('settings')) { toast('این تنظیم به سرور نسخهٔ ۳ نیاز دارد', 'info'); return; }
      try {
        const r = await call('settings', 'POST', patch);
        if (r && r.settings) { server = { ...server, ...pick(r.settings) }; applyServer(); }
        toast('ذخیره شد', 'ok');
      } catch (e) { toast(errMsg(e), 'error'); }
    }
    const pick = (s) => ({ persona: s.persona || 'default', temperature: s.temperature != null ? Number(s.temperature) : 0.7, system_prompt: s.system_prompt || '', thinking: s.thinking || '' });
    async function load() {
      if (!Net.has('settings')) { apply(); return; }
      try {
        const r = await call('settings');
        const s = r && r.settings;
        if (!s) return;
        server = pick(s);
        const sp = s.prefs || {};
        /* the server copy wins for synced keys, so a reinstall restores the user's choices */
        const next = {};
        Object.keys(PREF_DEFAULTS).forEach((k) => { if (sp[k] !== undefined) next[k] = sp[k]; });
        Object.assign(prefs, next);
        persist();
        apply();
        applyServer();
      } catch (_) { apply(); }
    }
    function greet() {
      const g = $('empty-greet');
      if (!g) return;
      g.innerHTML = prefs.name ? `سلام ${esc(prefs.name)} <span aria-hidden="true" class="wave-hand">👋</span>` : 'سلام <span aria-hidden="true" class="wave-hand">👋</span>';
    }
    function setSwitch(id, on) {
      const b = $(id);
      if (!b) return;
      b.classList.toggle('on', !!on);
      b.setAttribute('aria-checked', on ? 'true' : 'false');
    }
    function setRadio(groupId, v) {
      const g = $(groupId);
      if (!g) return;
      [...g.querySelectorAll('[data-v]')].forEach((b) => {
        const on = b.dataset.v === v;
        b.classList.toggle('on', on);
        b.setAttribute('aria-checked', on ? 'true' : 'false');
      });
    }
    function apply() {
      greet();
      const n = $('set-name');
      if (n && document.activeElement !== n) n.value = prefs.name || '';
      setRadio('set-mode', prefs.mode === 'chat' ? 'chat' : 'agent');
      setSwitch('set-stream', prefs.stream !== false);
      setSwitch('set-enter', prefs.send_on_enter !== false);
      setSwitch('set-autotitle', prefs.auto_title !== false);
      setSwitch('set-haptics', prefs.haptics !== false);
      document.documentElement.dataset.mode = prefs.mode === 'chat' ? 'chat' : 'agent';
    }
    function applyServer() {
      setRadio('set-persona', server.persona || 'default');
      const t = $('set-temp');
      if (t && document.activeElement !== t) t.value = String(server.temperature);
      const tv = $('set-temp-v');
      if (tv) tv.textContent = fa(Number(server.temperature).toFixed(1)).replace('.', '٫');
      const ss = $('set-sysprompt-s');
      if (ss) ss.textContent = server.system_prompt ? server.system_prompt.replace(/\s+/g, ' ').slice(0, 70) + (server.system_prompt.length > 70 ? '…' : '') : 'تعریف نشده — از شخصیت انتخاب‌شده استفاده می‌شود';
    }
    return { get: () => prefs, server: () => server, set, setServer, load, apply, applyServer };
  })();
  window.Prefs = Prefs;

  /* ---- settings controls ---- */
  (function wireSettings() {
    let nameTimer = null;
    $('set-name').addEventListener('input', (e) => {
      clearTimeout(nameTimer);
      const v = e.target.value.trim().slice(0, 40);
      nameTimer = setTimeout(() => Prefs.set({ name: v }), 400);
    });
    $('set-persona').addEventListener('click', (e) => {
      const b = e.target.closest('[data-v]');
      if (b) Prefs.setServer({ persona: b.dataset.v });
    });
    const temp = $('set-temp');
    temp.addEventListener('input', () => { $('set-temp-v').textContent = fa(Number(temp.value).toFixed(1)).replace('.', '٫'); });
    temp.addEventListener('change', () => Prefs.setServer({ temperature: Number(temp.value) }));
    $('set-sysprompt').addEventListener('click', async () => {
      const v = await UI.form('دستور سفارشی سیستم', [
        { id: 'sp', label: 'متن دستور (خالی = استفاده از شخصیت)', type: 'textarea', value: Prefs.server().system_prompt || '', placeholder: 'مثلاً: همیشه کوتاه و با فهرست جواب بده.', help: 'در حالت ایجنت به‌عنوان «سبک پاسخ» و در چت ساده به‌جای پرامپت سیستم استفاده می‌شود.' },
      ], 'ذخیره', 'edit');
      if (v) Prefs.setServer({ system_prompt: v.sp.trim() });
    });
    $('set-mode').addEventListener('click', (e) => {
      const b = e.target.closest('[data-v]');
      if (b) { Prefs.set({ mode: b.dataset.v }); toast(b.dataset.v === 'chat' ? 'چت ساده: سریع، بدون ابزار' : 'حالت ایجنت: با ابزار و چند مرحله', 'info'); }
    });
    const tog = (id, key) => $(id).addEventListener('click', () => Prefs.set({ [key]: !(Prefs.get()[key] !== false) }));
    tog('set-stream', 'stream');
    tog('set-enter', 'send_on_enter');
    tog('set-autotitle', 'auto_title');
    tog('set-haptics', 'haptics');
    document.addEventListener('kaixi:theme', (e) => {
      if (e.detail && e.detail.pref && Net.has('settings')) call('settings', 'POST', { prefs: { theme: e.detail.pref } }).catch(() => {});
    });
  })();

  /* ================================================================
   *  Small helpers
   * ================================================================ */
  function ago(iso) {
    const d = new Date(iso);
    if (isNaN(d)) return '';
    const s = (Date.now() - d.getTime()) / 1000;
    if (s < 60) return 'همین حالا';
    if (s < 3600) return fa(Math.floor(s / 60)) + ' دقیقه پیش';
    if (s < 86400 && new Date().getDate() === d.getDate()) return fa(Math.floor(s / 3600)) + ' ساعت پیش';
    const y = new Date(); y.setDate(y.getDate() - 1);
    if (y.toDateString() === d.toDateString()) return 'دیروز';
    return d.toLocaleDateString('fa-IR', { month: 'short', day: 'numeric' });
  }
  function dayKey(iso) { const d = iso ? new Date(iso) : new Date(); return isNaN(d) ? '' : d.toDateString(); }
  function dayLabel(iso) {
    const d = new Date(iso);
    if (isNaN(d)) return 'امروز';
    const today = new Date();
    if (d.toDateString() === today.toDateString()) return 'امروز';
    const y = new Date(); y.setDate(y.getDate() - 1);
    if (d.toDateString() === y.toDateString()) return 'دیروز';
    return d.toLocaleDateString('fa-IR', { weekday: 'long', month: 'long', day: 'numeric' });
  }
  function addDay(iso) {
    const el = document.createElement('div');
    el.className = 'day';
    el.dataset.key = dayKey(iso);
    el.innerHTML = `<span>${esc(dayLabel(iso))}</span>`;
    messagesEl.appendChild(el);
  }
  function ensureToday() {
    const days = messagesEl.querySelectorAll('.day');
    const last = days[days.length - 1];
    if (!last) return; /* renderMsg adds the first «امروز» itself */
    if (last.dataset.key && last.dataset.key !== dayKey()) addDay(new Date().toISOString());
  }
  const msgEls = () => [...messagesEl.querySelectorAll('.msg')];
  function removeAfter(el) {
    let n = el.nextElementSibling;
    while (n) { const next = n.nextElementSibling; if (n.classList.contains('msg') || n.classList.contains('day')) n.remove(); n = next; }
  }
  function animateOut(el) {
    return new Promise((resolve) => {
      if (reduceMotion()) { el.remove(); resolve(); return; }
      el.classList.add('leaving');
      setTimeout(() => { el.remove(); resolve(); }, 230);
    });
  }

  /* ================================================================
   *  Conversations
   * ================================================================ */
  let current = null; /* {id, title, pinned} — null = new chat not saved yet */
  let list = [];
  let loadToken = 0;
  const legacy = () => !Net.has('conversations');

  function setTitle(t) {
    $('chat-title').textContent = t || 'دستیار کیکسی';
    $('chat-title').classList.remove('title-in');
    void $('chat-title').offsetWidth;
    $('chat-title').classList.add('title-in');
  }
  function setCurrent(c) {
    if (!c || !c.id) return;
    const known = list.find((x) => x.id === c.id);
    current = { ...(known || {}), ...(current && current.id === c.id ? current : {}), ...c };
    lsSet(LS_CONV, current.id);
    if (known) Object.assign(known, current); else list.unshift({ ...current });
    setTitle(current.title || 'گفتگوی جدید');
  }

  async function refreshList() {
    if (legacy()) return list;
    try {
      const r = await call('conversations');
      list = r.conversations || [];
    } catch (e) { /* offline: keep the old list */ }
    return list;
  }
  let listTimer = null;
  const refreshListSoon = () => { clearTimeout(listTimer); listTimer = setTimeout(refreshList, 900); };

  function skeletonChat() {
    const wrap = document.createElement('div');
    wrap.className = 'chat-sk';
    wrap.innerHTML = `<div class="sk sk-bub r"></div><div class="sk sk-bub"></div><div class="sk sk-bub r short"></div><div class="sk sk-bub"></div>`;
    messagesEl.appendChild(wrap);
    return wrap;
  }

  function renderAll(msgs) {
    clearMessages();
    let lastKey = null;
    const n = msgs.length;
    msgs.forEach((m, i) => {
      const k = dayKey(m.created_at);
      if (k && k !== lastKey) { addDay(m.created_at); lastKey = k; }
      renderMsg(m.role === 'user' ? 'user' : 'bot', m.content, {
        instant: true, scroll: false, id: m.id, meta: m.meta || {}, feedback: m.feedback, created_at: m.created_at,
        stagger: n - i <= 8 ? 8 - (n - i) : null,
      });
    });
    Chat.markLastBot();
    scrollToBottom(false);
  }

  async function open(id, { highlight, silent } = {}) {
    if (window.currentRunActive && currentRunActive()) return;
    const token = ++loadToken;
    const known = list.find((c) => c.id === id);
    current = known ? { ...known } : { id };
    lsSet(LS_CONV, id);
    setTitle(current.title || '…');
    clearMessages();
    const sk = skeletonChat();
    try {
      const r = await call('messages', 'GET', null, { query: { conversation_id: id } });
      if (token !== loadToken) return;
      sk.remove();
      setCurrent(r.conversation || { id });
      renderAll(r.messages || []);
      if (highlight) {
        const el = messagesEl.querySelector(`.msg[data-id="${CSS.escape(String(highlight))}"]`);
        if (el) {
          el.scrollIntoView({ block: 'center', behavior: reduceMotion() ? 'auto' : 'smooth' });
          el.classList.add('flash');
          setTimeout(() => el.classList.remove('flash'), 1800);
        }
      }
      if (!silent) switchTab('chat');
    } catch (e) {
      sk.remove();
      if (token !== loadToken) return;
      if (e && e.status === 404) { lsSet(LS_CONV, null); newChat({ silent: true }); toast('این گفتگو دیگر وجود ندارد', 'info'); refreshList(); return; }
      toast(errMsg(e), 'error');
    }
  }

  function newChat({ silent } = {}) {
    if (window.currentRunActive && currentRunActive()) { toast('اول پاسخ فعلی را متوقف کن', 'info'); return; }
    loadToken++;
    current = null;
    lsSet(LS_CONV, null);
    clearMessages();
    setTitle(legacy() ? 'دستیار کیکسی' : 'گفتگوی جدید');
    if (!silent) {
      switchTab('chat');
      if (isWide()) chatInput.focus({ preventScroll: true });
      if (!legacy()) toast('گفتگوی جدید', 'info');
    }
  }

  async function legacyHistory(silent) {
    try {
      const r = await call('history');
      const h = r.history || [];
      clearMessages();
      h.forEach((m) => renderMsg(m.role === 'user' ? 'user' : 'bot', m.content, { instant: true, scroll: false }));
      scrollToBottom(false);
      if (!silent) toast(h.length ? 'تاریخچه بارگذاری شد' : 'تاریخچه خالی است', h.length ? 'ok' : 'info');
    } catch (e) { if (!silent) toast(errMsg(e), 'error'); }
  }

  async function reload(silent) {
    if (legacy()) return legacyHistory(silent);
    if (current && current.id) return open(current.id, { silent: true });
    return null;
  }

  async function init() {
    const f = await Net.probe();
    Prefs.apply();
    const about = $('set-about-s');
    if (about && !f.offline) about.textContent = 'رایگان، شخصی، وزیرمتن (OFL) · ' + (f.legacy ? 'سرور نسخهٔ قدیمی (بدون استریم)' : 'سرور v' + (f.version || '3'));
    if (f.offline) return;
    if (legacy()) { setTitle('دستیار کیکسی'); await legacyHistory(true); return; }
    Prefs.load();
    await refreshList();
    if (!list.length) {
      try {
        const r = await call('conversations', 'POST', { op: 'import_legacy' });
        if (r && r.imported) await refreshList();
      } catch (_) { /* optional */ }
    }
    const saved = lsGet(LS_CONV);
    const pick = list.find((c) => c.id === saved);
    if (pick) await open(pick.id, { silent: true });
    else newChat({ silent: true });
  }

  /* ---- live meta from a running turn ---- */
  function metaHandler(userEl) {
    return (m) => {
      if (m.conversation && m.conversation.id) setCurrent(m.conversation);
      if (m.user_message && userEl) Chat.bindMsg(userEl, m.user_message);
      if (m.title) {
        if (current && (!m.conversation_id || m.conversation_id === current.id)) { current.title = m.title; setTitle(m.title); }
        const c = list.find((x) => x.id === m.conversation_id);
        if (c) c.title = m.title;
      }
    };
  }

  function failBubble(holder, e, retry) {
    Chat.setError(holder, errMsg(e));
    Chat.finishSteps(holder);
    const b = holder.querySelector('.bub.err');
    if (b && retry) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'retry';
      btn.innerHTML = `${icon('refresh', 14)} تلاش دوباره`;
      btn.addEventListener('click', retry);
      b.appendChild(btn);
    }
  }

  /** Sends a new message (or an image prompt). */
  async function submit(text, { image } = {}) {
    if (image) return makeImage(text);
    ensureToday();
    const userEl = renderMsg('user', text || '📎');
    const pendingFiles = window.KaixiAgent ? KaixiAgent.pendingFiles() : [];
    if (pendingFiles.length) KaixiAgent.decorate(userEl, pendingFiles.map((f) => f.name));
    return turn({ text, userEl });
  }

  /** Runs one assistant turn into a fresh bot bubble. */
  async function turn({ text, userEl, regenerate, editMessageId }) {
    const holder = renderMsg('bot', '', { typing: true });
    const run = beginRun(holder);
    try {
      const r = await KaixiAgent.send({
        text, holder, run,
        conversationId: current && current.id,
        mode: Prefs.get().mode,
        regenerate, editMessageId,
        onMeta: metaHandler(userEl),
      });
      if (r && r.user_message && userEl) Chat.bindMsg(userEl, r.user_message);
      if (r && r.assistant_message) Chat.bindMsg(holder, r.assistant_message);
      if (r && r.conversation) setCurrent(r.conversation);
    } catch (e) {
      if (!run.cancelled && !(e && e.cancelled)) {
        failBubble(holder, e, () => {
          holder.remove();
          if (userEl && userEl.dataset.id && current) turn({ userEl, regenerate: true });
          else if (userEl) { const t = userEl.querySelector('.bub').dataset.raw || ''; userEl.remove(); submit(t); }
        });
      }
    } finally {
      endRun(run);
      Chat.markLastBot();
      refreshListSoon();
      if (isWide()) chatInput.focus({ preventScroll: true });
    }
  }

  async function makeImage(prompt) {
    ensureToday();
    const userEl = renderMsg('user', '🖼 ' + prompt);
    const holder = renderMsg('bot', '', { typing: true });
    const b = holder.querySelector('.bub');
    b.className = 'bub img-bub';
    b.innerHTML = `<div class="imgsk sk"><div>${icon('photo', 28)}<span>در حال ساخت تصویر… (تا ۴۵ ثانیه)</span></div></div>`;
    const run = beginRun(holder, 'در حال ساخت تصویر…');
    const body = { prompt };
    if (!legacy()) { if (current && current.id) body.conversation_id = current.id; else body.new_conversation = true; }
    const id = run.id();
    try {
      const r = await call('image', 'POST', body, { id });
      if (run.cancelled) return;
      const url = r.image || r.imageUrl;
      if (!url) throw new Error(r.error || 'پاسخ تصویر خالی بود');
      Chat.setImage(holder, url, prompt);
      if (r.conversation_id) setCurrent({ id: r.conversation_id, title: (current && current.title) || prompt.slice(0, 46) });
      if (r.user_message) Chat.bindMsg(userEl, r.user_message);
      if (r.assistant_message) {
        Chat.bindMsg(holder, r.assistant_message);
        if (r.assistant_message.meta && r.assistant_message.meta.image_file_id && r.image) Chat.imageCache.set(r.assistant_message.meta.image_file_id, r.image);
      }
    } catch (e) {
      if (!run.cancelled && !(e && e.cancelled)) failBubble(holder, e, () => { holder.remove(); userEl.remove(); makeImage(prompt); });
    } finally {
      run.release(id);
      endRun(run);
      Chat.markLastBot();
      refreshListSoon();
    }
  }

  /** After Stop: the server saved the partial answer — pick up the real message ids. */
  async function afterStop(run) {
    if (legacy() || !current || !current.id) return;
    const convId = current.id;
    await new Promise((r) => setTimeout(r, 1400));
    if (!current || current.id !== convId || (window.currentRunActive && currentRunActive())) return;
    try {
      const r = await call('messages', 'GET', null, { query: { conversation_id: convId } });
      const server = r.messages || [];
      const els = msgEls();
      if (server.length > els.length) {
        renderAll(server); /* the server knows more (e.g. another device) */
      } else {
        /* bind ids in order; a partial answer the server did not keep stays as a local bubble */
        for (let i = 0; i < Math.min(server.length, els.length); i++) {
          const m = server[i];
          if ((m.role === 'user') !== els[i].classList.contains('out')) break;
          Chat.bindMsg(els[i], m);
        }
      }
      Chat.markLastBot();
      refreshListSoon();
    } catch (_) { /* offline */ }
  }

  /* ================================================================
   *  Message actions (delegated)
   * ================================================================ */
  async function regenerate(el) {
    if (window.currentRunActive && currentRunActive()) return;
    if (!current || !el.dataset.id) return;
    const prevUser = (() => { let p = el.previousElementSibling; while (p && !(p.classList.contains('msg') && p.classList.contains('out'))) p = p.previousElementSibling; return p; })();
    removeAfter(el);
    await animateOut(el);
    return turn({ userEl: prevUser, regenerate: true });
  }

  async function edit(el) {
    if (window.currentRunActive && currentRunActive()) return;
    if (!current || !el.dataset.id) return;
    const bub = el.querySelector('.bub');
    const old = bub.dataset.raw || bub.textContent || '';
    const v = await UI.form('ویرایش پیام', [
      { id: 'text', label: 'متن پیام', type: 'textarea', value: old, required: true, help: 'پیام‌های بعد از این پیام حذف می‌شوند و پاسخ دوباره ساخته می‌شود.' },
    ], 'ارسال دوباره', 'edit');
    if (!v || !v.text.trim() || v.text.trim() === old.trim()) return;
    const text = v.text.trim();
    bub.textContent = text;
    bub.dataset.raw = text;
    el.classList.add('edited');
    removeAfter(el);
    return turn({ text, userEl: el, editMessageId: el.dataset.id });
  }

  async function remove(el) {
    const id = el.dataset.id;
    if (!id) return;
    const ok = await UI.confirm('حذف پیام', 'این پیام از گفتگو حذف شود؟ این کار برگشت‌پذیر نیست.', 'حذف کن', true, 'trash');
    if (!ok) return;
    try {
      await call('messages', 'POST', { op: 'delete', id: Number(id) });
      await animateOut(el);
      Chat.markLastBot();
      updateEmpty();
      refreshListSoon();
      toast('پیام حذف شد', 'ok');
    } catch (e) { toast(errMsg(e), 'error'); }
  }

  async function feedback(el, val) {
    const id = el.dataset.id;
    if (!id) return;
    const cur = el.querySelector('.mact.fb.on');
    const curVal = cur ? (cur.dataset.act === 'like' ? 1 : -1) : 0;
    const next = curVal === val ? 0 : val;
    Chat.bindMsg(el, { feedback: next });
    try {
      await call('messages', 'POST', { op: 'feedback', id: Number(id), feedback: next });
      if (next) toast(next > 0 ? 'ممنون! بازخورد ثبت شد' : 'ثبت شد؛ می‌توانی پاسخ را دوباره بسازی', 'ok');
    } catch (e) { Chat.bindMsg(el, { feedback: curVal }); toast(errMsg(e), 'error'); }
  }

  messagesEl.addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]');
    if (!b || !messagesEl.contains(b)) return;
    const el = b.closest('.msg');
    if (!el) return;
    if (b.hasAttribute('data-need-id') && !el.dataset.id) { toast('این پیام هنوز روی سرور ذخیره نشده', 'info'); return; }
    const a = b.dataset.act;
    if (a === 'regenerate') regenerate(el);
    else if (a === 'edit') edit(el);
    else if (a === 'delete') remove(el);
    else if (a === 'like') feedback(el, 1);
    else if (a === 'dislike') feedback(el, -1);
  });

  /* ================================================================
   *  Conversation list sheet (search · open · rename · pin · export · delete)
   * ================================================================ */
  function convRow(c, i) {
    const on = current && current.id === c.id;
    return `<div class="conv${on ? ' on' : ''}" data-id="${esc(c.id)}" style="--i:${Math.min(i, 12)}">
      <button type="button" class="conv-main" data-open="${esc(c.id)}">
        <span class="conv-ic">${icon(c.pinned ? 'bookmark' : 'chat', 18)}</span>
        <span class="rt"><b dir="auto">${esc(c.title || 'گفتگوی جدید')}</b><span dir="auto">${esc(c.last_preview || 'بدون پیام')}</span></span>
        <span class="conv-t">${esc(ago(c.updated_at))}</span>
      </button>
      <button type="button" class="ia conv-more" data-more="${esc(c.id)}" aria-label="گزینه‌های ${esc(c.title || '')}">${icon('dots', 17)}</button>
    </div>`;
  }

  function openList() {
    if (legacy()) {
      UI.open(`${UI.head('گفتگوها', 'list')}<div class="emptybox"><span class="eic">${icon('info', 24)}</span><b>سرور هنوز نسخهٔ ۳ نیست</b><span>برای چند گفتگو، سرور را به‌روز کن و فایل supabase/v3.sql را اجرا کن. فعلاً تاریخچهٔ تکی در دسترس است.</span></div>
        <div class="btns"><button type="button" class="pbtn" data-h>${icon('history', 18)} بارگذاری تاریخچه</button></div>`, { label: 'گفتگوها' })
        .querySelector('[data-h]').addEventListener('click', () => { UI.close(true); legacyHistory(false); });
      return;
    }
    const c = UI.open(`${UI.head('گفتگوها', 'list')}
      <div class="conv-tools">
        <div class="searchbar">${icon('search', 18)}<input type="search" data-q placeholder="جستجو در عنوان‌ها و پیام‌ها…" aria-label="جستجوی گفتگو"></div>
        <button type="button" class="pbtn sm" data-new>${icon('new-chat', 18)} گفتگوی جدید</button>
      </div>
      <div class="conv-list" data-list aria-live="polite">${skeletonRows(4)}</div>`, { label: 'گفتگوها', cls: 'tall' });
    const listEl = c.querySelector('[data-list]');
    const q = c.querySelector('[data-q]');
    let hits = null;
    let st = null;

    const paint = () => {
      const term = q.value.trim();
      const rows = term ? list.filter((x) => (x.title + ' ' + (x.last_preview || '')).toLowerCase().includes(term.toLowerCase())) : list;
      let html = '';
      const pinned = rows.filter((x) => x.pinned);
      const rest = rows.filter((x) => !x.pinned);
      let i = 0;
      if (pinned.length) html += `<h3 class="conv-sect">سنجاق‌شده</h3>` + pinned.map((x) => convRow(x, i++)).join('');
      if (rest.length) html += (pinned.length ? `<h3 class="conv-sect">همه</h3>` : '') + rest.map((x) => convRow(x, i++)).join('');
      if (hits && hits.messages && hits.messages.length) {
        html += `<h3 class="conv-sect">در پیام‌ها</h3>` + hits.messages.map((m, k) => `
          <button type="button" class="hit" data-open="${esc(m.conversation_id)}" data-hl="${esc(m.id)}" style="--i:${Math.min(i + k, 12)}">
            <span class="conv-ic">${icon(m.role === 'user' ? 'user' : 'logo', 16)}</span>
            <span class="rt"><b dir="auto">${esc(m.title || '')}</b><span dir="auto">${esc(m.snippet)}</span></span></button>`).join('');
      }
      if (!html) html = term ? emptyBox('search', 'چیزی پیدا نشد', 'عبارت دیگری را امتحان کن.') : emptyBox('chat', 'هنوز گفتگویی نیست', 'اولین پیامت یک گفتگوی تازه می‌سازد.');
      listEl.innerHTML = html;
    };

    listEl.addEventListener('click', (e) => {
      const more = e.target.closest('[data-more]');
      if (more) { rowMenu(list.find((x) => x.id === more.dataset.more)); return; }
      const o = e.target.closest('[data-open]');
      if (o) { UI.close(true); open(o.dataset.open, { highlight: o.dataset.hl }); }
    });
    q.addEventListener('input', () => {
      paint();
      clearTimeout(st);
      const term = q.value.trim();
      if (term.length < 2) { hits = null; paint(); return; }
      st = setTimeout(async () => {
        try {
          const r = await call('search', 'GET', null, { query: { q: term } });
          if (q.value.trim() !== term) return;
          hits = r;
          paint();
        } catch (_) { /* local filter still works */ }
      }, 280);
    });
    c.querySelector('[data-new]').addEventListener('click', () => { UI.close(true); newChat(); });
    refreshList().then(paint);
    if (list.length) paint();
  }

  function rowMenu(c) {
    if (!c) return;
    const m = UI.open(`${UI.head(c.title || 'گفتگو', 'chat')}<div class="menu">
      <button type="button" data-a="open"><span class="ric" style="--c:var(--primary)">${icon('chat', 20)}</span><span class="rt"><b>باز کردن</b><span>${esc(ago(c.updated_at))} · ${fa(c.message_count || 0)} پیام</span></span></button>
      <button type="button" data-a="rename"><span class="ric" style="--c:var(--info)">${icon('edit', 20)}</span><span class="rt"><b>تغییر نام</b><span>یا عنوان خودکار با هوش مصنوعی</span></span></button>
      <button type="button" data-a="pin"><span class="ric" style="--c:var(--warn)">${icon('bookmark', 20)}</span><span class="rt"><b>${c.pinned ? 'برداشتن سنجاق' : 'سنجاق کردن'}</b><span>نمایش در بالای فهرست</span></span></button>
      <button type="button" data-a="export"><span class="ric" style="--c:var(--mint)">${icon('download', 20)}</span><span class="rt"><b>خروجی Markdown</b><span>ذخیره، اشتراک یا کپی</span></span></button>
      <button type="button" data-a="delete" class="danger"><span class="ric" style="--c:var(--danger)">${icon('trash', 20)}</span><span class="rt"><b>حذف گفتگو</b><span>با تأیید</span></span></button>
    </div>`, { label: 'گزینه‌های گفتگو' });
    m.querySelectorAll('[data-a]').forEach((b) => b.addEventListener('click', () => {
      const a = b.dataset.a;
      UI.close(true);
      setTimeout(() => {
        if (a === 'open') open(c.id);
        if (a === 'rename') rename(c);
        if (a === 'pin') togglePin(c);
        if (a === 'export') exportChat(c.id);
        if (a === 'delete') deleteConv(c);
      }, 200);
    }));
  }

  async function rename(c) {
    c = c || current;
    if (!c || !c.id) { toast('این گفتگو هنوز ذخیره نشده', 'info'); return; }
    const card = UI.open(`${UI.head('تغییر نام گفتگو', 'edit')}
      <form class="stack" data-f>
        <div class="fin"><label for="cv-title">عنوان</label><div><input id="cv-title" dir="auto" maxlength="80" value="${esc(c.title || '')}" autofocus></div></div>
        <div class="btns"><button type="submit" class="pbtn">ذخیره</button><button type="button" class="gbtn" data-auto>${icon('wand', 16)} عنوان خودکار</button></div>
      </form>`, { label: 'تغییر نام گفتگو' });
    const apply = (row) => {
      if (!row) return;
      const l = list.find((x) => x.id === row.id);
      if (l) Object.assign(l, row);
      if (current && current.id === row.id) { current.title = row.title; setTitle(row.title); }
    };
    card.querySelector('[data-f]').addEventListener('submit', async (e) => {
      e.preventDefault();
      const t = card.querySelector('#cv-title').value.trim();
      if (!t) { toast('عنوان لازم است', 'error'); return; }
      try { const r = await call('conversations', 'POST', { op: 'rename', id: c.id, title: t }); apply(r.conversation); UI.close(true); toast('نام گفتگو عوض شد', 'ok'); }
      catch (err) { toast(errMsg(err), 'error'); }
    });
    card.querySelector('[data-auto]').addEventListener('click', async (e) => {
      const btn = e.currentTarget;
      btn.disabled = true; btn.innerHTML = '<span class="spin"></span> در حال ساخت…';
      try { const r = await call('conversations', 'POST', { op: 'autotitle', id: c.id }); apply(r.conversation); UI.close(true); toast('عنوان ساخته شد', 'ok'); }
      catch (err) { toast(errMsg(err), 'error'); btn.disabled = false; btn.innerHTML = `${icon('wand', 16)} عنوان خودکار`; }
    });
  }

  async function togglePin(c) {
    c = c || current;
    if (!c || !c.id) return;
    try {
      const r = await call('conversations', 'POST', { op: 'pin', id: c.id, pinned: !c.pinned });
      const row = r.conversation || { ...c, pinned: !c.pinned };
      const l = list.find((x) => x.id === c.id);
      if (l) Object.assign(l, row);
      if (current && current.id === c.id) current.pinned = row.pinned;
      toast(row.pinned ? 'سنجاق شد' : 'سنجاق برداشته شد', 'ok');
    } catch (e) { toast(errMsg(e), 'error'); }
  }

  async function deleteConv(c) {
    c = c || current;
    if (!c || !c.id) return;
    const ok = await UI.confirm('حذف گفتگو', `گفتگوی «<b dir="auto">${esc(c.title || '')}</b>» و همهٔ پیام‌هایش حذف شود؟`, 'حذف کن', true, 'trash');
    if (!ok) return;
    try {
      await call('conversations', 'POST', { op: 'delete', id: c.id });
      list = list.filter((x) => x.id !== c.id);
      if (current && current.id === c.id) newChat({ silent: true });
      toast('گفتگو حذف شد', 'ok');
    } catch (e) { toast(errMsg(e), 'error'); }
  }

  async function clearCurrent() {
    if (legacy()) {
      const ok = await UI.confirm('پاک کردن گفتگو؟', 'همهٔ پیام‌های این گفتگو و نشست ایجنت حذف می‌شود. این کار برگشت‌پذیر نیست.', 'پاک کن', true, 'trash');
      if (!ok) return;
      try { await call('reset', 'POST', {}); KaixiAgent.resetSession(); clearMessages(); toast('گفتگو پاک شد', 'ok'); }
      catch (e) { toast(errMsg(e), 'error'); }
      return;
    }
    if (!current || !current.id) { clearMessages(); return; }
    const ok = await UI.confirm('پاک کردن پیام‌ها؟', 'همهٔ پیام‌های این گفتگو حذف می‌شود ولی خود گفتگو می‌ماند. این کار برگشت‌پذیر نیست.', 'پاک کن', true, 'trash');
    if (!ok) return;
    try { await call('conversations', 'POST', { op: 'clear', id: current.id }); clearMessages(); refreshListSoon(); toast('گفتگو پاک شد', 'ok'); }
    catch (e) { toast(errMsg(e), 'error'); }
  }

  async function deleteAll() {
    if (legacy()) return clearCurrent();
    const ok = await UI.confirm('حذف همهٔ گفتگوها', `<b>${fa(list.length)}</b> گفتگو و تاریخچهٔ قدیمی سرور برای همیشه حذف می‌شود.`, 'همه را حذف کن', true, 'alert');
    if (!ok) return;
    try {
      await call('conversations', 'POST', { op: 'delete_all', confirm: true });
      list = [];
      newChat({ silent: true });
      toast('همهٔ گفتگوها حذف شد', 'ok');
    } catch (e) { toast(errMsg(e), 'error'); }
  }

  /** Markdown of the visible chat (used with legacy servers). */
  function domMarkdown() {
    const out = ['# ' + ($('chat-title').textContent || 'گفتگو'), ''];
    msgEls().forEach((el) => {
      const b = el.querySelector('.bub');
      out.push(el.classList.contains('out') ? '## 🧑 کاربر' : '## ✨ کیکسی', '', (b && (b.dataset.raw || b.innerText)) || '', '');
    });
    return out.join('\n');
  }

  async function exportChat(id) {
    id = id || (current && current.id);
    let filename, markdown;
    try {
      if (id && !legacy()) {
        const r = await call('conversations', 'POST', { op: 'export', id });
        filename = r.filename; markdown = r.markdown;
      } else {
        if (!msgEls().length) { toast('گفتگو خالی است', 'info'); return; }
        filename = 'kaixi-chat-' + new Date().toISOString().slice(0, 10) + '.md';
        markdown = domMarkdown();
      }
    } catch (e) { toast(errMsg(e), 'error'); return; }
    const c = UI.open(`${UI.head('خروجی گفتگو', 'download')}
      <div class="hint neutral">${icon('file-text', 16)}<span dir="ltr">${esc(filename)}</span><span class="muted sm">${fa(markdown.length)} نویسه</span></div>
      <pre class="viewer-pre export-pre" dir="auto">${esc(markdown.slice(0, 3000))}${markdown.length > 3000 ? '\n…' : ''}</pre>
      <div class="btns three">
        <button type="button" class="pbtn" data-save>${icon('save', 18)} ورک‌اسپیس</button>
        <button type="button" class="gbtn" data-share>${icon('share', 16)} اشتراک</button>
        <button type="button" class="gbtn" data-copy>${icon('copy', 16)} کپی</button>
      </div>`, { label: 'خروجی گفتگو' });
    c.querySelector('[data-save]').addEventListener('click', async () => {
      try {
        const path = 'exports/' + filename;
        await g.core.invoke('ws_write', { path, content: markdown, b64: false });
        if (window.KaixiWS) KaixiWS.refreshIfOpen();
        UI.close(true);
        toast('در ورک‌اسپیس ذخیره شد: ' + path, 'ok');
      } catch (e) { toast(errMsg(e), 'error'); }
    });
    c.querySelector('[data-share]').addEventListener('click', async () => {
      try { await g.core.invoke('device', { method: 'shareFile', args: { name: filename, mime: 'text/markdown', text: markdown } }); }
      catch (e) { toast(errMsg(e), 'error'); }
    });
    c.querySelector('[data-copy]').addEventListener('click', async () => {
      if (await copyText(markdown)) toast('کپی شد', 'ok'); else toast('کپی ناموفق بود', 'error');
    });
  }

  /* ---- chat ⋯ menu ---- */
  function openMenu() {
    const has = !!(current && current.id) && !legacy();
    const item = (a, ic, c, t, s, cls = '') => `<button type="button" data-a="${a}" class="${cls}"><span class="ric" style="--c:${c}">${icon(ic, 20)}</span><span class="rt"><b>${t}</b><span>${s}</span></span></button>`;
    const html = `${UI.head(has ? current.title || 'گفتگو' : 'گفتگو', 'chat')}<div class="menu">
      ${legacy() ? item('history', 'history', 'var(--info)', 'بارگذاری تاریخچه', 'پیام‌های ذخیره‌شده روی سرور') : item('list', 'list', 'var(--info)', 'همهٔ گفتگوها', 'جستجو و جابه‌جایی بین گفتگوها')}
      ${has ? item('rename', 'edit', 'var(--primary)', 'تغییر نام', 'عنوان دستی یا خودکار') : ''}
      ${has ? item('pin', 'bookmark', 'var(--warn)', current.pinned ? 'برداشتن سنجاق' : 'سنجاق کردن', 'نمایش در بالای فهرست') : ''}
      ${item('export', 'download', 'var(--mint)', 'خروجی Markdown', 'ذخیره، اشتراک یا کپی')}
      ${item('theme', 'moon', 'var(--primary)', 'تغییر تم', 'تیره / روشن')}
      ${item('settings', 'settings', 'var(--text-2)', 'تنظیمات', 'شخصیت، حالت پاسخ، استریم')}
      ${item('clear', 'trash', 'var(--danger)', 'پاک کردن پیام‌ها', 'با تأیید', 'danger')}
      ${has ? item('delete', 'alert', 'var(--danger)', 'حذف گفتگو', 'با تأیید', 'danger') : ''}
    </div>`;
    const c = UI.open(html, { label: 'گزینه‌های گفتگو' });
    c.querySelectorAll('[data-a]').forEach((b) => b.addEventListener('click', () => {
      const a = b.dataset.a;
      UI.close(true);
      setTimeout(() => {
        if (a === 'list') openList();
        if (a === 'history') legacyHistory(false);
        if (a === 'rename') rename();
        if (a === 'pin') togglePin();
        if (a === 'export') exportChat();
        if (a === 'clear') clearCurrent();
        if (a === 'delete') deleteConv();
        if (a === 'settings') switchTab('settings');
        if (a === 'theme' && window.KaixiTheme) { KaixiTheme.set(KaixiTheme.resolved() === 'dark' ? 'light' : 'dark'); syncThemeUI(); }
      }, 210);
    }));
  }

  window.Conv = {
    init, open, newChat, reload, submit, afterStop, openList, openMenu, rename, togglePin,
    exportChat, clearCurrent, deleteAll, deleteConv, refreshList,
    get current() { return current; },
    get list() { return list; },
  };
})();
