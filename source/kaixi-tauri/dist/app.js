/* دستیار کیکسی — Tauri frontend · تم رسمی طراحی */
const g = window.__TAURI__;

async function call(action, method = 'GET', body = null) {
  const raw = await g.core.invoke('api', {
    action,
    method,
    body: body ? JSON.stringify(body) : null,
  });
  try { return JSON.parse(raw); } catch { return { ok: true, raw }; }
}

let toastTimer = null;
function toast(msg, type = '') {
  const t = document.getElementById('toast');
  t.textContent = msg;
  t.className = 'show ' + type;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (t.className = ''), 2800);
}
function errMsg(e) { return String(e || 'خطای ناشناخته').replace(/^.*?(".*?").*$/, '$1').slice(0, 180); }
function fa(n) { return String(n).replace(/\d/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[d]); }
function esc(s) { const d = document.createElement('div'); d.textContent = s == null ? '' : String(s); return d.innerHTML; }

/* حذف دومرحله‌ای روی دکمه‌های آیکنی */
function armIa(btn, fn) {
  if (btn.dataset.armed === '1') { btn.dataset.armed = ''; btn.classList.remove('armed'); fn(); return; }
  btn.dataset.armed = '1';
  btn.classList.add('armed');
  setTimeout(() => {
    if (btn.dataset.armed === '1') { btn.dataset.armed = ''; btn.classList.remove('armed'); }
  }, 3000);
}

/* ---------- تب‌ها ---------- */
document.querySelectorAll('.ni').forEach((b) => {
  b.addEventListener('click', () => {
    document.querySelectorAll('.ni').forEach((x) => x.classList.remove('on'));
    document.querySelectorAll('.screen').forEach((x) => x.classList.remove('on'));
    b.classList.add('on');
    document.getElementById('screen-' + b.dataset.tab).classList.add('on');
    if (b.dataset.tab === 'tools') loadTools();
    if (b.dataset.tab === 'memory') loadMemory();
    if (b.dataset.tab === 'skills') loadSkills();
    if (b.dataset.tab === 'providers') loadProviders();
    if (b.dataset.tab === 'tasks') loadTasks();
    if (b.dataset.tab === 'workspace' && window.KaixiWS) KaixiWS.load();
  });
});

/* ---------- چت ---------- */
const messagesEl = document.getElementById('messages');
const chatInput = document.getElementById('chat-input');
const btnSend = document.getElementById('btn-send');
const chatSub = document.getElementById('chat-sub');
let busy = false;
let imageMode = false;

function nowTime() {
  const d = new Date();
  return fa(String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0'));
}
function toolCardHtml(content) {
  /* «✅ نتیجهٔ ابزار X:» → کارت ابزار طراحی */
  const m = content.match(/^✅\s*نتیجهٔ ابزار\s*([^\s:]*)[:：]?\s*\n?([\s\S]*)$/);
  const name = m ? m[1] : 'result';
  const body = m ? m[2].trim() : content;
  return `<div class="toolcard">
    <div class="tch"><span class="tcb">✅ نتیجهٔ ابزار</span><span class="tcn">
      <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg>
      <code dir="ltr">${esc(name)}</code></span></div>
    <div class="tcr">${esc(body)}</div>
  </div>`;
}
/* «[پیوست: نام]» داخل متن ذخیره‌شده → چیپ کلیک‌خور */
function splitAttachTags(content) {
  const names = [];
  const text = String(content || '').replace(/\[پیوست:\s*([^\]]+)\]/g, (_, n) => { names.push(n.trim()); return ''; }).trim();
  return { text, names };
}
function renderMsg(role, content) {
  let attNames = [];
  if (role === 'user') { const sp = splitAttachTags(content); content = sp.text; attNames = sp.names; }
  const d = document.createElement('div');
  d.className = 'msg ' + (role === 'user' ? 'out' : 'in');
  const bub = document.createElement('div');
  bub.className = 'bub';
  let useBub = true;
  if (role === 'user') bub.textContent = content;
  else if (/^✅\s*نتیجهٔ ابزار/.test(content)) { bub.style.padding = '0'; bub.style.background = 'none'; bub.style.border = '0'; bub.style.boxShadow = 'none'; bub.innerHTML = toolCardHtml(content); }
  else if (/^https?:\/\/\S+\.(png|jpe?g|gif|webp)(\?\S*)?$/i.test(content.trim())) { const im = document.createElement('img'); im.src = content.trim(); im.alt = 'تصویر'; d.appendChild(im); useBub = false; }
  else bub.textContent = content;
  if (useBub) d.appendChild(bub);
  const ts = document.createElement('div');
  ts.className = 'ts';
  ts.textContent = nowTime() + (role === 'user' ? ' ✓✓' : '');
  d.appendChild(ts);
  messagesEl.appendChild(d);
  if (attNames.length) {
    if (window.KaixiAgent) KaixiAgent.decorate(d, attNames);
    else d.dataset.att = JSON.stringify(attNames); /* agent.js هنگام بارگذاری چیپ‌ها را می‌سازد */
  }
  messagesEl.scrollTop = messagesEl.scrollHeight;
  return d;
}
function setBusy(v) {
  busy = v;
  btnSend.disabled = v;
  chatSub.textContent = v ? 'در حال پردازش…' : chatSub.dataset.base || 'آنلاین · kaixi';
}

document.getElementById('btn-image').addEventListener('click', () => {
  imageMode = !imageMode;
  document.getElementById('btn-image').classList.toggle('on', imageMode);
  chatInput.placeholder = imageMode ? 'توضیح تصویر مورد نظر…' : 'پیام خود را بنویسید…';
  chatInput.focus();
});

document.getElementById('chat-form').addEventListener('submit', async (e) => {
  e.preventDefault();
  const text = chatInput.value.trim();
  const hasAtt = !!(window.KaixiAgent && KaixiAgent.hasPending());
  if ((!text && !hasAtt) || busy) return;
  chatInput.value = '';

  if (imageMode && text) {
    renderMsg('user', '🖼 ' + text);
    const holder = renderMsg('bot', 'در حال ساخت تصویر… (تا ۴۵ ثانیه)');
    setBusy(true);
    try {
      const r = await call('image', 'POST', { prompt: text });
      const url = r.image || r.imageUrl;
      if (!url) throw new Error('پاسخ تصویر خالی بود');
      holder.querySelector('.bub').innerHTML = `<img src="${esc(url)}" alt="تصویر">`;
    } catch (err) {
      const b = holder.querySelector('.bub'); b.classList.add('err'); b.textContent = errMsg(err);
    }
    setBusy(false);
    return;
  }

  const userEl = renderMsg('user', text || '📎');
  const holder = renderMsg('bot', '…');
  setBusy(true);
  try {
    if (window.KaixiAgent) {
      /* حلقهٔ ایجنتی: action=agent (+ agent_step برای ابزارهای گوشی) */
      const pendingNames = [...document.querySelectorAll('#att-chips .an')].map((x) => x.textContent);
      if (pendingNames.length) KaixiAgent.decorate(userEl, pendingNames);
      await KaixiAgent.send(text, holder);
    } else {
      const r = await call('chat', 'POST', { text });
      const reply = r.reply || JSON.stringify(r);
      const b = holder.querySelector('.bub');
      if (/^✅\s*نتیجهٔ ابزار/.test(reply)) { b.style.padding = '0'; b.style.background = 'none'; b.style.border = '0'; b.style.boxShadow = 'none'; b.innerHTML = toolCardHtml(reply); }
      else b.textContent = reply;
    }
    messagesEl.scrollTop = messagesEl.scrollHeight;
  } catch (err) {
    const b = holder.querySelector('.bub'); b.classList.add('err'); b.textContent = errMsg(err);
  }
  setBusy(false);
  chatInput.focus();
});

chatInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); document.getElementById('chat-form').requestSubmit(); }
});

/* پیشنهادها */
document.querySelectorAll('#sugg span').forEach((s) => {
  s.addEventListener('click', () => { chatInput.value = s.textContent; chatInput.focus(); });
});

/* دکمهٔ هدر چت: کلیک = تاریخچه · نگه‌داشتن = پاک کردن */
const histBtn = document.getElementById('btn-history');
let histTimer = null, histLong = false;
async function loadHistory() {
  try {
    const r = await call('history');
    const h = r.history || [];
    [...messagesEl.querySelectorAll('.msg')].forEach((x) => x.remove());
    if (!h.length) { renderMsg('bot', 'تاریخچه خالی است — اولین پیام را بفرستید ✍️'); return; }
    h.forEach((m) => renderMsg(m.role === 'user' ? 'user' : 'bot', m.content));
  } catch (e) { toast(errMsg(e), 'error'); }
}
histBtn.addEventListener('pointerdown', () => {
  histLong = false;
  histTimer = setTimeout(() => {
    histLong = true;
    toast('برای پاک کردن چت دوباره بزنید', 'error');
    histBtn.dataset.armed = '1';
    setTimeout(() => { histBtn.dataset.armed = ''; }, 3000);
  }, 650);
});
histBtn.addEventListener('pointerup', async () => {
  clearTimeout(histTimer);
  if (histBtn.dataset.armed === '1') {
    histBtn.dataset.armed = '';
    try { await call('reset', 'POST', {}); if (window.KaixiAgent) KaixiAgent.resetSession(); [...messagesEl.querySelectorAll('.msg')].forEach((x) => x.remove()); renderMsg('bot', 'چت پاک شد ✓'); toast('چت پاک شد', 'ok'); }
    catch (e) { toast(errMsg(e), 'error'); }
    return;
  }
  if (histLong) { histLong = false; return; }
  await loadHistory();
  toast('تاریخچه بارگذاری شد', 'ok');
});
histBtn.addEventListener('pointerleave', () => clearTimeout(histTimer));

/* ---------- ابزارها ---------- */
const TOOLS = [
  { k: 'search', name: 'جستجوی وب', desc: 'جستجو در اینترنت برای پاسخ‌های به‌روز', c: '#3B82F6',
    svg: '<circle cx="11" cy="11" r="7"/><path d="m20 20-4-4"/>' },
  { k: 'time', name: 'ساعت', desc: 'زمان و تاریخ دقیق در هر منطقهٔ زمانی', c: '#10B981',
    svg: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>' },
  { k: 'fetch', name: 'خواندن صفحه', desc: 'خواندن محتوای لینک و صفحهٔ وب', c: '#8B5CF6',
    svg: '<path d="M7 18a4 4 0 0 1-.5-8 6 6 0 0 1 11.6 1.5A3.3 3.3 0 0 1 17.5 18z"/>' },
];
let toolsState = {};
function renderTools() {
  const list = document.getElementById('tools-list');
  list.innerHTML = '';
  let on = 0;
  TOOLS.forEach((t) => {
    const v = !!toolsState[t.k];
    if (v) on++;
    const row = document.createElement('div');
    row.className = 'row' + (v ? '' : ' off');
    row.innerHTML = `
      <div class="ric" style="--c:${t.c}"><svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${t.svg}</svg></div>
      <div class="rt"><b>${t.name}</b><span>${t.desc}</span></div>
      <button type="button" class="tg${v ? ' on' : ''}"><i></i></button>`;
    row.querySelector('.tg').addEventListener('click', () => {
      toolsState[t.k] = !toolsState[t.k];
      saveTools();
    });
    list.appendChild(row);
  });
  const pct = Math.round((on / TOOLS.length) * 100);
  document.getElementById('tools-count').textContent = `${fa(on)} از ${fa(TOOLS.length)} ابزار فعال است`;
  document.getElementById('tools-bar').style.width = pct + '%';
  document.getElementById('tools-dot').className = 'dot ' + (on ? 'g' : 'r');
  document.getElementById('tools-master').classList.toggle('on', on === TOOLS.length);
}
async function loadTools() {
  try {
    const r = await call('tools');
    toolsState = r.tools || {};
    renderTools();
  } catch (e) { toast(errMsg(e), 'error'); }
}
async function saveTools() {
  renderTools();
  try {
    await call('tools', 'POST', { ...toolsState });
    toast('ابزارها ذخیره شد', 'ok');
  } catch (e) { toast(errMsg(e), 'error'); loadTools(); }
}
document.getElementById('tools-master').addEventListener('click', () => {
  const allOn = TOOLS.every((t) => toolsState[t.k]);
  TOOLS.forEach((t) => { toolsState[t.k] = !allOn; });
  saveTools();
});
document.getElementById('tools-refresh').addEventListener('click', loadTools);

/* ---------- حافظه ---------- */
function memCount(taId, nId, barId, cap) {
  const n = document.getElementById(taId).value.length;
  document.getElementById(nId).textContent = fa(n);
  document.getElementById(barId).style.width = Math.min(100, Math.round((n / cap) * 100)) + '%';
  document.getElementById(barId).style.background = n > cap ? 'var(--r)' : 'var(--ac)';
}
async function loadMemory() {
  try {
    const r = await call('memory');
    document.getElementById('mem-memory').value = r.memory || '';
    document.getElementById('mem-user').value = r.user_profile || '';
    memCount('mem-memory', 'mem-memory-n', 'mem-memory-bar', 2200);
    memCount('mem-user', 'mem-user-n', 'mem-user-bar', 1375);
    document.getElementById('mem-memory-edit').textContent = 'آخرین ویرایش: —';
    document.getElementById('mem-user-edit').textContent = 'آخرین ویرایش: —';
  } catch (e) { toast(errMsg(e), 'error'); }
}
['mem-memory', 'mem-user'].forEach((id, i) => {
  document.getElementById(id).addEventListener('input', () =>
    memCount(id, id + '-n', id + '-bar', i === 0 ? 2200 : 1375));
});
document.getElementById('mem-save').addEventListener('click', async () => {
  try {
    await call('memory', 'POST', {
      memory: document.getElementById('mem-memory').value,
      user_profile: document.getElementById('mem-user').value,
    });
    document.getElementById('mem-memory-edit').textContent = 'آخرین ویرایش: همین حالا';
    document.getElementById('mem-user-edit').textContent = 'آخرین ویرایش: همین حالا';
    toast('حافظه ذخیره شد', 'ok');
  } catch (e) { toast(errMsg(e), 'error'); }
});
document.getElementById('mem-reset').addEventListener('click', loadMemory);
document.getElementById('memory-reload').addEventListener('click', loadMemory);

/* ---------- مهارت‌ها ---------- */
const SK_EMO = ['📝', '🌐', '🦀', '🗓️', '📚', '⚙️', '🧩', '✉️', '🧠', '🎯'];
let skillsAll = [], skillsFilter = 'all', skillsQuery = '';
function skillCard(s) {
  const on = !!s.enabled;
  const d = document.createElement('div');
  d.className = 'card' + (on ? '' : ' off');
  d.innerHTML = `
    <div class="ch">
      <div class="emo">${SK_EMO[(Number(s.id) || 0) % SK_EMO.length]}</div>
      <div class="cht"><b>${esc(s.name)}</b>
        <span class="chip ${on ? 'g' : 'r'}"><span class="dot ${on ? 'g' : 'r'}"></span>${on ? 'فعال' : 'غیرفعال'}</span></div>
      <button type="button" class="tg sm${on ? ' on' : ''}"><i></i></button>
    </div>
    <p>${esc(s.description || String(s.content || '').slice(0, 140))}</p>
    <div class="cf"><span class="muted">${s.last_used ? 'استفاده: ' + esc(String(s.last_used).slice(0, 10)) : 'استفاده: —'}</span>
      <div class="acts">
        <button type="button" class="ia" title="ویرایش"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m13.5 6.5 4 4"/></svg></button>
        <button type="button" class="ia del" title="حذف"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg></button>
      </div></div>`;
  d.querySelector('.tg').addEventListener('click', async () => {
    try { await call('skills', 'POST', { op: 'update', id: s.id, enabled: !s.enabled }); loadSkills(); }
    catch (e) { toast(errMsg(e), 'error'); }
  });
  const [btnEdit, btnDel] = d.querySelectorAll('.ia');
  btnEdit.addEventListener('click', () => editSkill(s));
  btnDel.addEventListener('click', () => armIa(btnDel, async () => {
    try { await call('skills', 'POST', { op: 'delete', id: s.id }); loadSkills(); toast('حذف شد', 'ok'); }
    catch (e) { toast(errMsg(e), 'error'); }
  }));
  return d;
}
function renderSkills() {
  const list = document.getElementById('skills-list');
  list.innerHTML = '';
  const onN = skillsAll.filter((s) => s.enabled).length;
  const seg = document.getElementById('skills-seg');
  seg.children[0].textContent = `همه (${fa(skillsAll.length)})`;
  seg.children[1].textContent = `فعال (${fa(onN)})`;
  seg.children[2].textContent = `غیرفعال (${fa(skillsAll.length - onN)})`;
  let rows = skillsAll;
  if (skillsFilter === 'on') rows = rows.filter((s) => s.enabled);
  if (skillsFilter === 'off') rows = rows.filter((s) => !s.enabled);
  if (skillsQuery) rows = rows.filter((s) => (s.name + ' ' + (s.description || '')).includes(skillsQuery));
  rows.forEach((s) => list.appendChild(skillCard(s)));
  if (!rows.length) list.innerHTML = '<div class="hint">مهارتی پیدا نشد.</div>';
}
async function loadSkills() {
  try {
    const r = await call('skills');
    skillsAll = r.skills || [];
    renderSkills();
  } catch (e) { toast(errMsg(e), 'error'); }
}
document.getElementById('skills-seg').addEventListener('click', (e) => {
  const sp = e.target.closest('span'); if (!sp) return;
  document.querySelectorAll('#skills-seg span').forEach((x) => x.classList.remove('on'));
  sp.classList.add('on');
  skillsFilter = sp.dataset.f;
  renderSkills();
});
document.getElementById('skills-search').addEventListener('click', () => {
  const q = prompt('جستجو در مهارت‌ها:', skillsQuery);
  if (q === null) return;
  skillsQuery = q.trim();
  renderSkills();
});
function editSkill(s) {
  const name = prompt('نام مهارت:', s.name);
  if (name === null) return;
  const desc = prompt('توضیح:', s.description || '');
  if (desc === null) return;
  const content = prompt('متن مهارت (SKILL.md):', s.content || '');
  if (content === null) return;
  if (!name.trim() || !content) return;
  call('skills', 'POST', { op: 'update', id: s.id, name: name.trim(), description: desc.trim(), content })
    .then(() => { toast('ذخیره شد', 'ok'); loadSkills(); })
    .catch((e) => toast(errMsg(e), 'error'));
}
document.getElementById('skills-add').addEventListener('click', () => {
  const name = prompt('نام مهارت جدید:');
  if (!name || !name.trim()) return;
  const desc = prompt('توضیح (اختیاری):', '') || '';
  const content = prompt('متن مهارت (SKILL.md):');
  if (!content || !content.trim()) return;
  call('skills', 'POST', { op: 'create', name: name.trim(), description: desc.trim(), content })
    .then(() => { toast('مهارت ساخته شد', 'ok'); loadSkills(); })
    .catch((e) => toast(errMsg(e), 'error'));
});

/* ---------- providers ---------- */
let provs = [], provTest = { ms: null, ok: 0, total: 0 };
function renderProviders() {
  const list = document.getElementById('prov-list');
  list.innerHTML = '';
  provs.forEach((p, i) => {
    const on = !!p.enabled;
    const row = document.createElement('div');
    row.className = 'prow' + (on ? '' : ' off');
    row.dataset.id = p.id;
    row.innerHTML = `
      <div class="drag" title="بکشید"><svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="9" cy="6" r="1.2" fill="currentColor"/><circle cx="15" cy="6" r="1.2" fill="currentColor"/><circle cx="9" cy="12" r="1.2" fill="currentColor"/><circle cx="15" cy="12" r="1.2" fill="currentColor"/><circle cx="9" cy="18" r="1.2" fill="currentColor"/><circle cx="15" cy="18" r="1.2" fill="currentColor"/></svg></div>
      <div class="prio${i === 0 ? ' first' : ''}">${fa(i + 1)}</div>
      <div class="pt"><b><span class="dot ${on ? 'g' : 'r'}"></span>${esc(p.name)}${p.vision ? ' 👁' : ''}</b><span class="mchip" dir="ltr">${esc(p.model || '—')}</span></div>
      <button type="button" class="test"><svg width="11" height="11" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M7 5v14l12-7z"/></svg> تست</button>`;
    row.querySelector('.test').addEventListener('click', (e) => { e.stopPropagation(); testProv(row.querySelector('.test'), p); });
    row.querySelector('.pt').addEventListener('click', () => fillProv(p));
    row.querySelector('.prio').addEventListener('click', async (e) => {
      e.stopPropagation();
      try { await call('providers', 'POST', { op: 'update', id: p.id, enabled: !p.enabled }); loadProviders(); }
      catch (err) { toast(errMsg(err), 'error'); }
    });
    list.appendChild(row);
  });
  /* کارت provider فعال */
  const act = provs.find((p) => p.enabled) || null;
  document.getElementById('active-name').textContent = act ? act.name : 'legacy (Apinex)';
  document.getElementById('active-model').textContent = act ? (act.model || '—') : 'پیش‌فرض';
  document.getElementById('st-lat').innerHTML = provTest.ms != null ? fa(provTest.ms) + '<small>ms</small>' : '—';
  document.getElementById('st-ok').textContent = provTest.total ? fa(Math.round((provTest.ok / provTest.total) * 100)) + '٪' : '—';
  document.getElementById('st-backup').textContent = fa(provs.filter((p) => p.enabled).length);
  if (act) { chatSub.dataset.base = 'آنلاین · ' + (act.model || act.name); if (!busy) chatSub.textContent = chatSub.dataset.base; }
  if (!provs.length) list.innerHTML = '<div class="hint" style="margin:10px">جدول خالی است — پیش‌فرض legacy (Apinex) استفاده می‌شود.</div>';
}
async function loadProviders() {
  try {
    const r = await call('providers');
    provs = r.providers || [];
    renderProviders();
  } catch (e) { toast(errMsg(e), 'error'); }
}
async function testProv(btn, p) {
  const old = btn.innerHTML;
  btn.innerHTML = '… تست';
  btn.style.pointerEvents = 'none';
  try {
    const r = await call('providers', 'POST', { op: 'test', id: p.id });
    provTest.total++;
    if (r.result && r.result.ok) {
      provTest.ok++; provTest.ms = r.result.ms;
      toast(`✅ سالم (${fa(r.result.ms)}ms): ${(r.result.sample || '').slice(0, 40)}`, 'ok');
    } else toast('❌ ' + ((r.result && r.result.error) || 'ناموفق'), 'error');
  } catch (e) { provTest.total++; toast(errMsg(e), 'error'); }
  btn.innerHTML = old;
  btn.style.pointerEvents = '';
  loadProviders();
}
/* درگ برای تغییر ترتیب */
let dragRow = null;
document.getElementById('prov-list').addEventListener('pointerdown', (e) => {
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
  const ids = [...document.getElementById('prov-list').querySelectorAll('.prow')].map((r) => Number(r.dataset.id));
  try { await call('providers', 'POST', { op: 'reorder', ids }); toast('ترتیب ذخیره شد', 'ok'); loadProviders(); }
  catch (e) { toast(errMsg(e), 'error'); }
});
/* فرم */
const provForm = document.getElementById('prov-form');
const provVision = document.getElementById('prov-vision');
provVision.addEventListener('click', () => provVision.classList.toggle('on'));
function fillProv(p) {
  document.getElementById('prov-id-holder') || (() => { const h = document.createElement('input'); h.type = 'hidden'; h.id = 'prov-id-holder'; provForm.appendChild(h); })();
  document.getElementById('prov-id-holder').value = p.id;
  document.getElementById('prov-name').value = p.name || '';
  document.getElementById('prov-base').value = p.base_url || '';
  document.getElementById('prov-key').value = p.api_key || '';
  document.getElementById('prov-model').value = p.model || '';
  provVision.classList.toggle('on', !!p.vision);
  document.getElementById('prov-submit-t').textContent = 'ذخیرهٔ تغییرات';
  document.getElementById('prov-editrow').hidden = false;
  provForm.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}
function provResetForm() {
  provForm.reset();
  provVision.classList.remove('on');
  const h = document.getElementById('prov-id-holder');
  if (h) h.value = '';
  document.getElementById('prov-submit-t').textContent = 'افزودن provider';
  document.getElementById('prov-editrow').hidden = true;
}
document.getElementById('prov-cancel').addEventListener('click', provResetForm);
document.getElementById('prov-del').addEventListener('click', function () {
  armIa(this, async () => {
    const h = document.getElementById('prov-id-holder');
    if (!h || !h.value) return;
    try { await call('providers', 'POST', { op: 'delete', id: Number(h.value) }); provResetForm(); loadProviders(); toast('حذف شد', 'ok'); }
    catch (e) { toast(errMsg(e), 'error'); }
  });
});
provForm.addEventListener('submit', async (e) => {
  e.preventDefault();
  const h = document.getElementById('prov-id-holder');
  const id = h ? h.value : '';
  const body = {
    name: document.getElementById('prov-name').value.trim(),
    base_url: document.getElementById('prov-base').value.trim(),
    api_key: document.getElementById('prov-key').value.trim(),
    model: document.getElementById('prov-model').value.trim(),
    vision: provVision.classList.contains('on'),
  };
  if (!body.name || !body.base_url || !body.model) { toast('نام، base_url و مدل لازم است', 'error'); return; }
  try {
    if (id) await call('providers', 'POST', { op: 'update', id: Number(id), ...body });
    else await call('providers', 'POST', { op: 'create', ...body });
    provResetForm();
    toast('ذخیره شد', 'ok');
    loadProviders();
  } catch (e2) { toast(errMsg(e2), 'error'); }
});
document.getElementById('prov-refresh').addEventListener('click', loadProviders);

/* ---------- تسک‌ها ---------- */
const TK_EMO = ['📰', '🔋', '💧', '📊', '⏰', '🗓️', '📬', '⚙️', '🌙', '📈'];
let tasksAll = [];
function taskStatus(t) {
  if (!t.last_run) return { cls: 'n', icon: '<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>', text: 'هنوز اجرا نشده' };
  const bad = /❌|خطا|error/i.test(String(t.last_output || ''));
  const when = String(t.last_run).slice(5, 16).replace('T', ' ');
  return bad
    ? { cls: 'r', icon: '<path d="M6 6l12 12M18 6 6 18"/>', text: 'خطا · ' + when }
    : { cls: 'g', icon: '<path d="m5 12 5 5 9-10"/>', text: 'موفق · ' + when };
}
function renderTasks() {
  const list = document.getElementById('tasks-list');
  list.innerHTML = '';
  const today = new Date().toISOString().slice(0, 10);
  document.getElementById('tk-on').textContent = fa(tasksAll.filter((t) => t.enabled).length);
  document.getElementById('tk-today').textContent = fa(tasksAll.filter((t) => String(t.last_run || '').startsWith(today)).length);
  document.getElementById('tk-err').textContent = fa(tasksAll.filter((t) => /❌|خطا|error/i.test(String(t.last_output || '')) && t.last_run).length);
  tasksAll.forEach((t, i) => {
    const on = !!t.enabled;
    const st = taskStatus(t);
    const d = document.createElement('div');
    d.className = 'card task' + (on ? '' : ' off');
    d.innerHTML = `
      <div class="ch">
        <div class="emo">${TK_EMO[i % TK_EMO.length]}</div>
        <div class="cht"><b>${esc(t.name)}</b>
          <span class="schip" title="اجرای الان"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></svg> ${esc(t.schedule)}</span></div>
        <button type="button" class="tg${on ? ' on' : ''}"><i></i></button>
      </div>
      <div class="cf">
        <span class="run ${st.cls}"><svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round">${st.icon}</svg> ${st.text}</span>
        <div class="acts">
          <button type="button" class="ia" title="ویرایش"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 20h4L19 9l-4-4L4 16z"/><path d="m13.5 6.5 4 4"/></svg></button>
          <button type="button" class="ia del" title="حذف"><svg width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="5" r="1.4" fill="currentColor"/><circle cx="12" cy="12" r="1.4" fill="currentColor"/><circle cx="12" cy="19" r="1.4" fill="currentColor"/></svg></button>
        </div>
      </div>`;
    d.querySelector('.tg').addEventListener('click', async () => {
      try { await call('tasks', 'POST', { op: 'update', id: t.id, enabled: !t.enabled }); loadTasks(); }
      catch (e) { toast(errMsg(e), 'error'); }
    });
    d.querySelector('.schip').addEventListener('click', async () => {
      try {
        const r = await call('tasks', 'POST', { op: 'run', id: t.id });
        toast('✅ اجرا شد', 'ok');
        if (window.KaixiAgent) KaixiAgent.notify('⏰ ' + t.name, String(r.output || '').slice(0, 160));
        loadTasks();
      }
      catch (e) { toast(errMsg(e), 'error'); }
    });
    const [btnEdit, btnDel] = d.querySelectorAll('.ia');
    btnEdit.addEventListener('click', () => editTask(t));
    btnDel.addEventListener('click', () => armIa(btnDel, async () => {
      try { await call('tasks', 'POST', { op: 'delete', id: t.id }); loadTasks(); toast('حذف شد', 'ok'); }
      catch (e) { toast(errMsg(e), 'error'); }
    }));
    list.appendChild(d);
  });
  if (!tasksAll.length) list.innerHTML = '<div class="hint">وظیفه‌ای ثبت نشده — با + اضافه کن.</div>';
}
async function loadTasks() {
  try {
    const r = await call('tasks');
    tasksAll = r.tasks || [];
    renderTasks();
  } catch (e) { toast(errMsg(e), 'error'); }
}
function editTask(t) {
  const name = prompt('نام تسک:', t.name);
  if (name === null) return;
  const schedule = prompt('زمان‌بندی (مثلاً: هر ۵ دقیقه):', t.schedule);
  if (schedule === null) return;
  const instruction = prompt('دستور اجرا:', t.instruction || '');
  if (instruction === null) return;
  if (!name.trim() || !schedule.trim() || !instruction.trim()) return;
  call('tasks', 'POST', { op: 'update', id: t.id, name: name.trim(), schedule: schedule.trim(), instruction: instruction.trim() })
    .then(() => { toast('ذخیره شد', 'ok'); loadTasks(); })
    .catch((e) => toast(errMsg(e), 'error'));
}
document.getElementById('tasks-add').addEventListener('click', () => {
  const name = prompt('نام تسک جدید:');
  if (!name || !name.trim()) return;
  const schedule = prompt('زمان‌بندی (مثلاً: هر ۵ دقیقه):');
  if (!schedule || !schedule.trim()) return;
  const instruction = prompt('دستور اجرا (مثلاً: سطح باتری را گزارش کن):');
  if (!instruction || !instruction.trim()) return;
  call('tasks', 'POST', { op: 'create', name: name.trim(), schedule: schedule.trim(), instruction: instruction.trim() })
    .then(() => { toast('تسک ساخته شد', 'ok'); loadTasks(); })
    .catch((e) => toast(errMsg(e), 'error'));
});
document.getElementById('tasks-refresh').addEventListener('click', loadTasks);

/* ---------- شروع ---------- */
(async function boot() {
  renderMsg('bot', 'سلام کامیاب! 👋 من کیکسی‌ام. هر سؤالی داری بپرس، یا با دکمهٔ تصویر یه عکس بساز.');
  try {
    const r = await call('history');
    const h = r.history || [];
    if (h.length) {
      [...messagesEl.querySelectorAll('.msg')].forEach((x) => x.remove());
      h.forEach((m) => renderMsg(m.role === 'user' ? 'user' : 'bot', m.content));
    }
  } catch (e) { /* بدون شبکه — پیام خوش‌آمد می‌ماند */ }
  try {
    const r = await call('providers');
    provs = r.providers || [];
    const act = provs.find((p) => p.enabled);
    if (act) { chatSub.dataset.base = 'آنلاین · ' + (act.model || act.name); chatSub.textContent = chatSub.dataset.base; }
  } catch (e) { /* بی‌صدا */ }
})();
