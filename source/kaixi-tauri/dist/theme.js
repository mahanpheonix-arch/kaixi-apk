/* Kaixi v3 — theme bootstrap.
 * Loaded synchronously in <head> so the correct theme is applied before first paint (no flash).
 * Preference is stored in localStorage('kaixi.theme') as 'system' | 'dark' | 'light'. */
(function () {
  'use strict';
  var KEY = 'kaixi.theme';
  var mq = window.matchMedia ? window.matchMedia('(prefers-color-scheme: light)') : null;

  function pref() {
    try { var v = localStorage.getItem(KEY); return v === 'dark' || v === 'light' ? v : 'system'; }
    catch (e) { return 'system'; }
  }
  function resolved(p) {
    p = p || pref();
    if (p === 'system') return mq && mq.matches ? 'light' : 'dark';
    return p;
  }
  function apply(p) {
    var t = resolved(p);
    var root = document.documentElement;
    root.setAttribute('data-theme', t);
    root.style.colorScheme = t;
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', t === 'light' ? '#F5F6FA' : '#0A0C11');
    return t;
  }
  function set(p) {
    try { localStorage.setItem(KEY, p); } catch (e) { /* storage unavailable */ }
    var t = apply(p);
    document.dispatchEvent(new CustomEvent('kaixi:theme', { detail: { pref: p, theme: t } }));
    return t;
  }

  apply();
  if (mq) {
    var onChange = function () { if (pref() === 'system') set('system'); };
    if (mq.addEventListener) mq.addEventListener('change', onChange); else if (mq.addListener) mq.addListener(onChange);
  }
  window.KaixiTheme = { pref: pref, resolved: resolved, set: set, apply: apply };
})();
