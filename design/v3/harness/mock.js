/* Test harness only — mocked window.__TAURI__ (not shipped). */
(function(){
  const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAIAAAAlC+aJAAAAZklEQVR4nO3PAQ2AMBDAwGdBJUpQjI0ho1lylxro9T7fmn1u96w5moGagZqBmoGagZqBmoGagZqBmoGagZqBmoGagZqBmoGagZqBmoGagZqBmoGagZqBmoGagZqBmoGagZqBmoHaD8ybQnOMEaTZAAAAAElFTkSuQmCC';
  const wait = (ms) => new Promise(r => setTimeout(r, ms));
  const state = {
    tools: { search: true, time: true, fetch: false },
    memory: 'کاربر برنامه‌نویس است و پروژهٔ کیکسی را می‌سازد.\nترجیح: پاسخ‌های کوتاه و فارسی.\nمنطقهٔ زمانی: تهران.',
    user_profile: 'کامیاب؛ علاقه‌مند به Rust و Tauri. صبح‌ها اخبار فناوری می‌خواند.',
    providers: [
      { id: 1, name: 'DeepSeek', base_url: 'https://api.deepseek.com/v1', api_key: 'sk-xxx', model: 'deepseek-chat', enabled: true, vision: false, priority: 1 },
      { id: 2, name: 'OpenRouter', base_url: 'https://openrouter.ai/api/v1', api_key: 'sk-or', model: 'google/gemini-2.0-flash-exp:free', enabled: true, vision: true, priority: 2 },
      { id: 3, name: 'Groq', base_url: 'https://api.groq.com/openai/v1', api_key: 'gsk', model: 'llama-3.3-70b-versatile', enabled: false, vision: false, priority: 3 },
    ],
    skills: [
      { id: 1, name: 'خلاصهٔ مقاله', description: 'لینک را می‌خواند، نکات کلیدی را در پنج بولت و یک جمع‌بندی برمی‌گرداند.', content: '## مرحله ۱\nبخوان\n## مرحله ۲\nخلاصه کن', enabled: true, last_used: '2026-12-12T10:00:00Z' },
      { id: 2, name: 'گزارش روزانهٔ باتری', description: 'وضعیت باتری و شارژ گوشی را می‌خواند و هشدار می‌دهد.', content: '...', enabled: true },
      { id: 3, name: 'مترجم رسمی', description: 'متن را به انگلیسی رسمی و مؤدبانه ترجمه می‌کند.', content: '...', enabled: false },
      { id: 4, name: 'برنامه‌ریز هفته', description: 'تسک‌های هفته را از روی یادداشت‌ها می‌سازد.', content: '## مرحله ۱\na\n## مرحله ۲\nb\n## مرحله ۳\nc', enabled: true },
    ],
    tasks: [
      { id: 1, name: 'خلاصهٔ اخبار صبح', schedule: 'هر روز ۹:۰۰', instruction: 'اخبار فناوری را خلاصه کن', enabled: true, last_run: new Date().toISOString(), last_output: 'پنج خبر مهم امروز: انتشار Tauri 2.3، ...' },
      { id: 2, name: 'گزارش باتری', schedule: 'هر ۳ ساعت', instruction: 'سطح باتری را گزارش کن', enabled: true, last_run: '2026-12-12T18:30:00Z', last_output: '❌ خطا: دسترسی به دستگاه ممکن نشد' },
      { id: 3, name: 'یادآور آب', schedule: 'هر ۲ ساعت', instruction: 'یادآوری نوشیدن آب', enabled: false, last_run: null, last_output: null },
    ],
    history: [],
    ws: {
      '': [
        { name: 'notes', path: 'notes', is_dir: true, size: 0, modified: Date.now() - 86400000 },
        { name: 'images', path: 'images', is_dir: true, size: 0, modified: Date.now() - 3600000 },
        { name: 'landing.html', path: 'landing.html', is_dir: false, size: 4821, modified: Date.now() - 7200000 },
        { name: 'گزارش-هفتگی.md', path: 'گزارش-هفتگی.md', is_dir: false, size: 1320, modified: Date.now() - 600000 },
        { name: 'expenses.csv', path: 'expenses.csv', is_dir: false, size: 912, modified: Date.now() - 300000 },
        { name: 'photo.png', path: 'photo.png', is_dir: false, size: 245000, modified: Date.now() - 100000 },
      ],
      'notes': [ { name: 'ideas.txt', path: 'notes/ideas.txt', is_dir: false, size: 210, modified: Date.now() } ],
      'images': [],
    },
  };
  window.__MOCK = state;
  window.__MOCK_DELAY = 250;
  let agentCalls = 0;
  async function api(action, method, body) {
    await wait(window.__MOCK_DELAY);
    const b = body ? JSON.parse(body) : {};
    switch (action) {
      case 'history': return { ok: true, history: state.history };
      case 'reset': state.history = []; return { ok: true };
      case 'tools': if (method === 'POST') { state.tools = { time: !!b.time, search: !!b.search, fetch: !!b.fetch }; } return { ok: true, tools: state.tools };
      case 'memory': if (method === 'POST') { state.memory = b.memory; state.user_profile = b.user_profile; } return { ok: true, memory: state.memory, user_profile: state.user_profile };
      case 'skills': return { ok: true, skills: state.skills };
      case 'providers': if (b.op === 'test') return { ok: true, result: { ok: true, ms: 412, sample: 'سلام!' } }; return { ok: true, providers: state.providers };
      case 'tasks': if (b.op === 'run') return { ok: true, output: 'انجام شد' }; return { ok: true, tasks: state.tasks };
      case 'image': await wait(600); return { ok: true, image: 'data:image/png;base64,' + PNG };
      case 'chat': return { ok: true, reply: 'پاسخ ساده' };
      case 'agent': {
        agentCalls++;
        if (window.__AGENT_MODE === 'local') {
          return { ok: true, reply: null, pending: true, session_id: b.session_id, local_calls: [{ id: 'c1', name: 'device_sms_send', args: { to: '+98912xxxxxxx', body: 'سلام! جلسه ساعت ۵ عصر است.' } }], trace: [{ name: 'device_contacts', ok: true, summary: 'مخاطب «مهسا» پیدا شد', step: 1 }] };
        }
        return { ok: true, session_id: b.session_id, reply: window.__AGENT_REPLY, trace: window.__AGENT_TRACE || [], files: [] };
      }
      case 'agent_step': return { ok: true, reply: 'پیامک ارسال شد ✅', trace: [{ name: 'device_contacts', ok: true, summary: 'مخاطب پیدا شد', step: 1 }, { name: 'device_sms_send', ok: true, summary: 'ارسال شد', step: 2 }] };
      case 'file_get': return { ok: true, file: { name: 'x.txt', mime: 'text/plain', text: 'hello' } };
      default: return { ok: false, error: 'unknown ' + action };
    }
  }
  async function invoke(cmd, args) {
    args = args || {};
    if (cmd === 'api') return JSON.stringify(await api(args.action, args.method, args.body));
    await wait(120);
    if (cmd === 'ws_list') return { items: state.ws[args.path || ''] || [] };
    if (cmd === 'ws_read') {
      if (/\.png$/.test(args.path)) return { name: 'photo.png', mime: 'image/png', size: 245000, b64: PNG };
      return { name: args.path.split('/').pop(), mime: /html$/.test(args.path) ? 'text/html' : 'text/markdown', size: 1320, text: /html$/.test(args.path) ? '<h1 style="font-family:sans-serif">سلام از کیکسی</h1><p>صفحهٔ نمونه</p>' : '# گزارش هفتگی\n\n- انتشار نسخهٔ ۳\n- بازطراحی رابط کاربری\n' };
    }
    if (cmd === 'ws_write' || cmd === 'ws_mkdir' || cmd === 'ws_delete') return { ok: true };
    if (cmd === 'device') {
      const m = args.method;
      if (m === 'deviceInfo') return { brand: 'Samsung', model: 'Galaxy S23', android: '14', sdk: 34, battery: 78, plugged: true };
      if (m === 'contacts') return { contacts: [{ name: 'مهسا', phones: ['0912 111 2233'] }, { name: 'علی رضایی', phones: ['0935 444 5566', '021 8888 7777'] }] };
      if (m === 'location') return { lat: 35.6892, lon: 51.389, acc: 12.4 };
      if (m === 'clipboardRead') return { text: 'https://github.com/mahanpheonix-arch/kaixi-apk' };
      if (m === 'pickFiles') return { files: [{ name: 'report.html', mime: 'text/html', size: 2048, content_b64: btoa('<h1>Report</h1>') }] };
      if (m === 'smsSend') return { ok: true };
      return { ok: true };
    }
    if (cmd.startsWith('plugin:notification')) return cmd.endsWith('is_permission_granted') ? true : 'granted';
    if (cmd.startsWith('plugin:barcode')) return { content: 'https://kaixi.app', format: 'QR_CODE' };
    throw new Error('mock: unknown command ' + cmd);
  }
  window.__TAURI__ = { core: { invoke } };
  window.__PNG = PNG;
})();
