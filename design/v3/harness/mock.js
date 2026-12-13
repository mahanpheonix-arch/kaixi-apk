/* Test harness only — mocked window.__TAURI__ (not shipped).
 * Emulates the Rust commands (api, api_stream + Channel, api_cancel, ws_*, device, plugins)
 * and a v3 server (conversations, messages, search, settings, streaming SSE, cancel). */
(function () {
  const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAZklEQVR4nO3PAQ2AMBDAwGdBJUpQjI0ho1lylxro9T7fmn1u96w5moGagZqBmoGagZqBmoGagZqBmoGagZqBmoGagZqBmoGagZqBmoGagZqBmoGagZqBmoGagZqBmoGagZqBmoHaD8ybQnOMEaTZAAAAAElFTkSuQmCC';
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const now = () => new Date().toISOString();
  let seq = 100;
  const uuid = () => 'c' + (++seq).toString(16).padStart(7, '0') + '-0000-4000-8000-000000000000';
  const state = {
    tools: { search: true, time: true, fetch: false },
    memory: 'کاربر برنامه‌نویس است و پروژهٔ کیکسی را می‌سازد.\nترجیح: پاسخ‌های کوتاه و فارسی.\nمنطقهٔ زمانی: تهران.',
    user_profile: 'کامیاب؛ علاقه‌مند به Rust و Tauri. صبح‌ها اخبار فناوری می‌خواند.',
    memory_at: now(),
    providers: [
      { id: 1, name: 'DeepSeek', base_url: 'https://api.deepseek.com/v1', api_key: 'sk-xxx', model: 'deepseek-chat', enabled: true, vision: false, priority: 1 },
      { id: 2, name: 'OpenRouter', base_url: 'https://openrouter.ai/api/v1', api_key: 'sk-or', model: 'google/gemini-2.0-flash-exp:free', enabled: true, vision: true, priority: 2 },
      { id: 3, name: 'Groq', base_url: 'https://api.groq.com/openai/v1', api_key: 'gsk', model: 'llama-3.3-70b-versatile', enabled: false, vision: false, priority: 3 },
    ],
    skills: [
      { id: 1, name: 'خلاصهٔ مقاله', description: 'لینک را می‌خواند، نکات کلیدی را در پنج بولت و یک جمع‌بندی برمی‌گرداند.', content: '## مرحله ۱\nبخوان\n## مرحله ۲\nخلاصه کن', enabled: true, last_used: '2026-12-12T10:00:00Z' },
      { id: 2, name: 'گزارش روزانهٔ باتری', description: 'وضعیت باتری و شارژ گوشی را می‌خواند و هشدار می‌دهد.', content: '...', enabled: true },
      { id: 3, name: 'مترجم رسمی', description: 'متن را به انگلیسی رسمی و مؤدبانه ترجمه می‌کند.', content: '...', enabled: false },
    ],
    tasks: [
      { id: 1, name: 'خلاصهٔ اخبار صبح', schedule: 'هر روز ۹:۰۰', instruction: 'اخبار فناوری را خلاصه کن', enabled: true, last_run: now(), last_output: 'پنج خبر مهم امروز: انتشار Tauri 2.3، ...' },
      { id: 2, name: 'گزارش باتری', schedule: 'هر ۳ ساعت', instruction: 'سطح باتری را گزارش کن', enabled: true, last_run: '2026-12-12T18:30:00Z', last_output: '❌ خطا: دسترسی به دستگاه ممکن نشد' },
    ],
    history: [],
    conversations: [],
    messages: [],
    settings: { persona: 'default', temperature: 0.7, system_prompt: '', thinking: '', model: '', prefs: { name: 'کامیاب', mode: 'agent', stream: true, send_on_enter: true, haptics: true, auto_title: true, theme: 'system' } },
    files: {},
    cancelled: {},
    calls: [],
    ws: {
      '': [
        { name: 'notes', path: 'notes', is_dir: true, size: 0, modified: Date.now() - 86400000 },
        { name: 'landing.html', path: 'landing.html', is_dir: false, size: 4821, modified: Date.now() - 7200000 },
        { name: 'گزارش-هفتگی.md', path: 'گزارش-هفتگی.md', is_dir: false, size: 1320, modified: Date.now() - 600000 },
      ],
      notes: [{ name: 'ideas.txt', path: 'notes/ideas.txt', is_dir: false, size: 210, modified: Date.now() }],
    },
    written: {},
  };
  window.__MOCK = state;
  window.__MOCK_DELAY = 120;
  window.__STREAM_DELAY = 45;
  window.__AGENT_REPLY = 'سلام! چطور می‌توانم کمکت کنم؟';
  window.__AGENT_TRACE = [];
  window.__AGENT_MODE = '';
  window.__LEGACY = !!window.__LEGACY; /* true = behave like a v2 server (no ping) */

  const conv = (id) => state.conversations.find((c) => c.id === id);
  function touch(c) {
    const ms = state.messages.filter((m) => m.conversation_id === c.id);
    c.message_count = ms.length;
    c.last_preview = ms.length ? String(ms[ms.length - 1].content).slice(0, 100) : '';
    c.updated_at = now();
  }
  function addMsg(convId, role, content, meta) {
    const m = { id: ++seq, conversation_id: convId, role, content, meta: meta || {}, feedback: 0, created_at: now() };
    state.messages.push(m);
    touch(conv(convId));
    return m;
  }
  function ensureConv(b, text) {
    let c = b.conversation_id && conv(b.conversation_id);
    if (!c) {
      c = { id: uuid(), title: String(text || 'گفتگوی جدید').slice(0, 46), pinned: false, archived: false, last_preview: '', message_count: 0, created_at: now(), updated_at: now() };
      state.conversations.unshift(c);
    }
    return c;
  }
  window.__seedConversation = (title, msgs, extra) => {
    const c = { id: uuid(), title, pinned: false, archived: false, last_preview: '', message_count: 0, created_at: now(), updated_at: now(), ...(extra || {}) };
    state.conversations.push(c);
    msgs.forEach((m) => addMsg(c.id, m.role, m.content, m.meta));
    return c.id;
  };

  /* resolves the turn for agent/chat (+regenerate/edit) and returns {c, user} */
  function resolveTurn(b) {
    if (b.regenerate || b.edit_message_id) {
      const c = conv(b.conversation_id);
      let u;
      if (b.edit_message_id) {
        u = state.messages.find((m) => m.id === Number(b.edit_message_id));
        u.content = b.text; u.meta = { ...u.meta, edited: true };
      } else {
        u = [...state.messages].reverse().find((m) => m.conversation_id === c.id && m.role === 'user');
      }
      state.messages = state.messages.filter((m) => !(m.conversation_id === c.id && m.id > u.id));
      touch(c);
      return { c, user: u };
    }
    const c = ensureConv(b, b.text);
    const meta = b.attachments ? { attachments: b.attachments.map((a, i) => ({ id: 'f' + i, name: a.name, mime: a.mime, size: a.size })) } : {};
    const tags = (b.attachments || []).map((a) => `[پیوست: ${a.name}]`).join(' ');
    const user = addMsg(c.id, 'user', (b.text + (tags ? '\n' + tags : '')).trim(), meta);
    return { c, user };
  }

  async function api(action, method, body, query) {
    await wait(window.__MOCK_DELAY);
    const b = body ? JSON.parse(body) : {};
    const q = query || {};
    state.calls.push({ action, method, b, q });
    if (window.__LEGACY && ['ping', 'conversations', 'messages', 'search', 'settings', 'agent_cancel'].includes(action)) throw 'HTTP 400: {"ok":false,"error":"unknown action"}';
    switch (action) {
      case 'ping': return { ok: true, version: '3.0', features: ['stream', 'agent_stream', 'agent_cancel', 'conversations', 'messages', 'search', 'settings', 'regenerate', 'edit', 'feedback', 'export', 'image_conversation'] };
      case 'history': return { ok: true, history: state.history };
      case 'reset': state.history = []; return { ok: true };
      case 'tools': if (method === 'POST') state.tools = { time: !!b.time, search: !!b.search, fetch: !!b.fetch }; return { ok: true, tools: state.tools };
      case 'memory': if (method === 'POST') { state.memory = b.memory; state.user_profile = b.user_profile; state.memory_at = now(); } return { ok: true, memory: state.memory, user_profile: state.user_profile, updated_at: state.memory_at };
      case 'skills': return { ok: true, skills: state.skills };
      case 'providers': if (b.op === 'test') return { ok: true, result: { ok: true, ms: 412, sample: 'سلام!' } }; return { ok: true, providers: state.providers };
      case 'tasks': if (b.op === 'run') return { ok: true, output: 'انجام شد' }; return { ok: true, tasks: state.tasks };
      case 'file_get': return { ok: true, file: state.files[b.id] || { name: 'x.txt', mime: 'text/plain', text: 'hello' } };
      case 'settings':
        if (method === 'POST') {
          const { prefs, ...rest } = b;
          Object.assign(state.settings, rest);
          if (prefs) Object.assign(state.settings.prefs, prefs);
        }
        return { ok: true, settings: state.settings };
      case 'conversations':
        if (method === 'GET') return { ok: true, conversations: state.conversations.filter((c) => !c.archived).slice().sort((x, y) => (y.pinned - x.pinned) || y.updated_at.localeCompare(x.updated_at)) };
        switch (b.op) {
          case 'create': { const c = ensureConv({}, b.title); return { ok: true, conversation: c }; }
          case 'rename': { const c = conv(b.id); c.title = b.title; return { ok: true, conversation: c }; }
          case 'pin': { const c = conv(b.id); c.pinned = b.pinned !== false; return { ok: true, conversation: c }; }
          case 'delete': state.conversations = state.conversations.filter((c) => c.id !== b.id); state.messages = state.messages.filter((m) => m.conversation_id !== b.id); return { ok: true };
          case 'delete_all': state.conversations = []; state.messages = []; return { ok: true };
          case 'clear': state.messages = state.messages.filter((m) => m.conversation_id !== b.id); touch(conv(b.id)); return { ok: true, conversation: conv(b.id) };
          case 'autotitle': { const c = conv(b.id); c.title = 'عنوان هوشمند'; return { ok: true, conversation: c }; }
          case 'import_legacy': return { ok: true, imported: 0, conversation: null };
          case 'export': {
            const c = conv(b.id);
            const md = ['# ' + c.title, ''].concat(state.messages.filter((m) => m.conversation_id === c.id).map((m) => `## ${m.role === 'user' ? '🧑 کاربر' : '✨ کیکسی'}\n\n${m.content}\n`)).join('\n');
            return { ok: true, filename: 'kaixi-' + c.title.replace(/\s+/g, '-') + '.md', markdown: md, conversation: c };
          }
          default: return { ok: false, error: 'op' };
        }
      case 'messages':
        if (method === 'GET') {
          const c = conv(q.conversation_id);
          if (!c) throw 'HTTP 404: {"ok":false,"error":"گفتگو پیدا نشد"}';
          return { ok: true, conversation: c, messages: state.messages.filter((m) => m.conversation_id === c.id) };
        }
        {
          const m = state.messages.find((x) => x.id === Number(b.id));
          if (b.op === 'delete') { state.messages = state.messages.filter((x) => x !== m); touch(conv(m.conversation_id)); return { ok: true, deleted: m.id }; }
          if (b.op === 'feedback') { m.feedback = b.feedback; return { ok: true, message: m }; }
          if (b.op === 'update') { m.content = b.content; return { ok: true, message: m }; }
          return { ok: false };
        }
      case 'search': {
        const t = String(q.q || '');
        return {
          ok: true,
          conversations: state.conversations.filter((c) => c.title.includes(t)),
          messages: state.messages.filter((m) => m.content.includes(t)).map((m) => ({ id: m.id, conversation_id: m.conversation_id, title: conv(m.conversation_id).title, role: m.role, snippet: m.content.slice(0, 120) })),
        };
      }
      case 'agent_cancel': state.cancelled[b.session_id] = true; return { ok: true, cancelled: true };
      case 'image': {
        await wait(600);
        const img = 'data:image/png;base64,' + PNG;
        if (b.conversation_id || b.new_conversation) {
          const c = ensureConv(b, b.prompt);
          const u = addMsg(c.id, 'user', '🖼 ' + b.prompt, { mode: 'image' });
          const fid = 'img' + (++seq);
          state.files[fid] = { name: 'kaixi-image.png', mime: 'image/png', content: img };
          const a = addMsg(c.id, 'assistant', '', { mode: 'image', image_file_id: fid });
          return { ok: true, image: img, conversation_id: c.id, user_message: u, assistant_message: a };
        }
        return { ok: true, image: img };
      }
      case 'chat': case 'agent': {
        if (!b.conversation_id && !b.new_conversation && !b.regenerate && !b.edit_message_id) {
          if (action === 'agent' && window.__AGENT_MODE === 'local') return localPending(b, null, null);
          return { ok: true, session_id: b.session_id, reply: window.__AGENT_REPLY, trace: window.__AGENT_TRACE, files: [] };
        }
        const { c, user } = resolveTurn(b);
        if (action === 'agent' && window.__AGENT_MODE === 'local') return localPending(b, c, user);
        const a = addMsg(c.id, 'assistant', window.__AGENT_REPLY, { trace: window.__AGENT_TRACE });
        return { ok: true, session_id: b.session_id, reply: window.__AGENT_REPLY, trace: window.__AGENT_TRACE, conversation_id: c.id, conversation: c, user_message: user, assistant_message: a, files: [] };
      }
      case 'agent_step': return stepResult(b);
      default: return { ok: false, error: 'unknown ' + action };
    }
  }
  const sessions = {};
  function localPending(b, c, user) {
    sessions[b.session_id] = { c, user };
    return {
      ok: true, reply: null, pending: true, session_id: b.session_id,
      local_calls: [{ id: 'c1', name: 'device_sms_send', args: { to: '+98912xxxxxxx', body: 'سلام! جلسه ساعت ۵ عصر است.' } }],
      trace: [{ name: 'device_contacts', ok: true, summary: 'مخاطب «مهسا» پیدا شد', step: 1 }],
      conversation_id: c && c.id, user_message: user,
    };
  }
  function stepResult(b) {
    const s = sessions[b.session_id] || {};
    const okSms = (b.results || [])[0] && b.results[0].ok;
    const reply = okSms ? 'پیامک ارسال شد ✅' : 'باشه، پیامک ارسال نشد.';
    const trace = [{ name: 'device_contacts', ok: true, summary: 'مخاطب پیدا شد', step: 1 }, { name: 'device_sms_send', ok: !!okSms, summary: okSms ? 'ارسال شد' : 'کاربر رد کرد', step: 2 }];
    const a = s.c ? addMsg(s.c.id, 'assistant', reply, { trace }) : null;
    return { ok: true, reply, trace, session_id: b.session_id, conversation_id: s.c && s.c.id, user_message: s.user, assistant_message: a };
  }

  /* ---------------- streaming (api_stream over a fake Channel) ---------------- */
  class Channel { constructor() { this.onmessage = null; } }
  const inflight = {};
  function tokens(text) { return String(text).match(/\S+\s*|\s+/g) || []; }
  async function streamAction(id, action, body, ch) {
    const b = JSON.parse(body || '{}');
    state.calls.push({ action, method: 'POST', b });
    const flag = (inflight[id] = { cancelled: false });
    const send = (o) => { if (flag.cancelled) throw 'cancelled'; ch.onmessage({ t: 'chunk', d: 'data: ' + JSON.stringify(o) + '\n\n' }); };
    const pause = async (ms) => { await wait(ms); if (flag.cancelled) throw 'cancelled'; };
    try {
      if (window.__LEGACY) throw 'HTTP 400: {"ok":false,"error":"unknown action"}';
      await pause(window.__MOCK_DELAY);
      ch.onmessage({ t: 'open', status: 200 });
      let c, user, reply = window.__AGENT_REPLY, trace = window.__AGENT_TRACE || [];
      if (action === 'agent_step_stream') {
        const s = sessions[b.session_id] || {};
        c = s.c; user = s.user;
        const okSms = (b.results || [])[0] && b.results[0].ok;
        reply = okSms ? 'پیامک برای **مهسا** ارسال شد ✅ ساعت ۵ عصر را یادآوری کردم.' : 'باشه، پیامک ارسال نشد.';
        trace = [{ name: 'device_sms_send', ok: !!okSms, summary: okSms ? 'ارسال شد' : 'کاربر رد کرد', step: 2 }];
        for (const t of trace) { send({ type: 'step', step: t }); await pause(150); }
      } else {
        ({ c, user } = resolveTurn(b));
        send({ type: 'conversation', conversation: c });
        send({ type: 'user_message', message: user });
        if (action === 'agent_stream' && window.__AGENT_MODE === 'local') {
          await pause(250);
          send({ type: 'step', step: { name: 'device_contacts', ok: true, summary: 'مخاطب «مهسا» پیدا شد', step: 1 } });
          sessions[b.session_id] = { c, user };
          send({ type: 'pending', ok: true, reply: null, pending: true, session_id: b.session_id, conversation_id: c.id, user_message: user, local_calls: [{ id: 'c1', name: 'device_sms_send', args: { to: '+98912xxxxxxx', body: 'سلام! جلسه ساعت ۵ عصر است.' } }], trace: [] });
          send({ type: 'end' });
          ch.onmessage({ t: 'end' });
          return;
        }
        for (const t of trace) {
          send({ type: 'status', tool: t.name, step: t.step });
          await pause(window.__STEP_DELAY || 350);
          send({ type: 'step', step: t });
        }
      }
      let streamed = '';
      for (const tk of tokens(reply)) {
        await pause(window.__STREAM_DELAY);
        streamed += tk;
        send({ type: 'delta', text: tk });
      }
      const a = c ? addMsg(c.id, 'assistant', reply, { trace }) : null;
      send({ type: 'done', ok: true, reply, trace, session_id: b.session_id, conversation_id: c && c.id, user_message: user, assistant_message: a, files: [], notify: [] });
      if (c && c.message_count <= 2 && !b.regenerate) {
        await pause(200);
        c.title = window.__AUTO_TITLE || 'هوای فردای تهران';
        send({ type: 'title', conversation_id: c.id, title: c.title });
      }
      send({ type: 'final', title: null, conversation: c || null });
      send({ type: 'end' });
      ch.onmessage({ t: 'end' });
    } catch (e) {
      if (e === 'cancelled') {
        /* server saves the partial answer, as lib/agent.js does */
        throw 'cancelled';
      }
      throw e;
    } finally {
      delete inflight[id];
    }
  }

  async function cancellable(id, fn) {
    if (!id) return fn();
    const flag = (inflight[id] = { cancelled: false });
    const res = await fn();
    if (flag.cancelled) throw 'cancelled';
    delete inflight[id];
    return res;
  }

  async function invoke(cmd, args) {
    args = args || {};
    if (cmd === 'api') return cancellable(args.id, async () => JSON.stringify(await api(args.action, args.method, args.body, args.query)));
    if (cmd === 'api_stream') return streamAction(args.id, args.action, args.body, args.onEvent);
    if (cmd === 'api_cancel') { const f = inflight[args.id]; if (f) { f.cancelled = true; return true; } return false; }
    await wait(80);
    if (cmd === 'ws_list') return { items: state.ws[args.path || ''] || [] };
    if (cmd === 'ws_read') {
      return { name: args.path.split('/').pop(), mime: /html$/.test(args.path) ? 'text/html' : 'text/markdown', size: 1320, text: /html$/.test(args.path) ? '<h1>سلام از کیکسی</h1>' : '# گزارش هفتگی\n\n- انتشار نسخهٔ ۳\n' };
    }
    if (cmd === 'ws_write') { state.written[args.path] = args.content; return { ok: true, path: args.path }; }
    if (cmd === 'ws_mkdir' || cmd === 'ws_delete') return { ok: true };
    if (cmd === 'device') {
      const m = args.method;
      if (m === 'deviceInfo') return { brand: 'Samsung', model: 'Galaxy S23', android: '14', sdk: 34, battery: 78, plugged: true };
      if (m === 'contacts') return { contacts: [{ name: 'مهسا', phones: ['0912 111 2233'] }] };
      if (m === 'location') return { lat: 35.6892, lon: 51.389, acc: 12.4 };
      if (m === 'clipboardRead') return { text: 'https://github.com/mahanpheonix-arch/kaixi-apk' };
      if (m === 'pickFiles') return { files: [{ name: 'report.html', mime: 'text/html', size: 2048, content_b64: btoa('<h1>Report</h1>') }] };
      return { ok: true };
    }
    if (cmd.startsWith('plugin:notification')) return cmd.endsWith('is_permission_granted') ? true : 'granted';
    if (cmd.startsWith('plugin:barcode')) return { content: 'https://kaixi.app', format: 'QR_CODE' };
    throw new Error('mock: unknown command ' + cmd);
  }
  window.__TAURI__ = { core: { invoke, Channel } };
  window.__PNG = PNG;
})();
