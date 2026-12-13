/* Kaixi v3 — motion layer (loaded last).
 *  - Material-style ripple waves on every tappable element (origin = pointer position,
 *    centred for keyboard activation), transform/opacity only.
 *  - Haptic tick on press (navigator.vibrate, respects the «لرزش لمسی» setting).
 *  - Drag-to-dismiss for bottom sheets.
 *  - Everything is skipped under prefers-reduced-motion. */
(function () {
  'use strict';

  const RIPPLE_SEL = [
    'button', '[role="button"]', '.sg', '.row-btn', '.devc', '.wsrow', '.achip', '.set-link',
    '.ni', '.conv-main', '.hit', '.crumbs button', 'a.gbtn', 'a.pbtn',
  ].join(',');
  const NO_RIPPLE = '[data-noripple], .tg, input, textarea, select, .drag, summary';
  const mqReduce = window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null;
  const reduced = () => !!(mqReduce && mqReduce.matches);

  /* Elements whose ripple should be light (on coloured backgrounds). */
  const LIGHT_ON = '.pbtn, .sendb, .fab, .out .achip, .pbtn.danger';

  function host(el) {
    let h = el.querySelector(':scope > .rpl-host');
    if (!h) {
      if (getComputedStyle(el).position === 'static') el.style.position = 'relative';
      h = document.createElement('span');
      h.className = 'rpl-host';
      h.setAttribute('aria-hidden', 'true');
      el.appendChild(h);
    }
    return h;
  }

  /** Spawns a ripple in `el` at client point (x, y). Returns a release() function. */
  function ripple(el, x, y, centered) {
    if (reduced()) return () => {};
    const r = el.getBoundingClientRect();
    if (!r.width || !r.height) return () => {};
    const h = host(el);
    const cx = centered ? r.width / 2 : x - r.left;
    const cy = centered ? r.height / 2 : y - r.top;
    const radius = Math.hypot(Math.max(cx, r.width - cx), Math.max(cy, r.height - cy));
    const w = document.createElement('span');
    w.className = 'rpl' + (el.matches(LIGHT_ON) ? ' light' : '');
    const d = radius * 2;
    w.style.width = w.style.height = d + 'px';
    w.style.left = cx - radius + 'px';
    w.style.top = cy - radius + 'px';
    /* slower, softer wave on big surfaces */
    w.style.setProperty('--rpl-dur', Math.min(720, 380 + radius * 1.2) + 'ms');
    h.appendChild(w);
    const born = performance.now();
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      const minShow = 220; /* let the wave grow a little even on quick taps */
      const wait = Math.max(0, minShow - (performance.now() - born));
      setTimeout(() => {
        w.classList.add('out');
        setTimeout(() => w.remove(), 420);
      }, wait);
    };
    setTimeout(release, 2600); /* safety: never leave a wave behind */
    return release;
  }

  function haptic(ms) {
    try {
      if (window.Prefs && Prefs.get().haptics === false) return;
      if (navigator.vibrate) navigator.vibrate(ms || 8);
    } catch (_) { /* unsupported */ }
  }

  let active = null;
  document.addEventListener('pointerdown', (e) => {
    if (e.button && e.button !== 0) return;
    const el = e.target.closest && e.target.closest(RIPPLE_SEL);
    if (!el || el.closest(NO_RIPPLE) === el || el.disabled || el.getAttribute('aria-disabled') === 'true') return;
    if (e.target.closest('.tg') && el.contains(e.target.closest('.tg')) && el !== e.target.closest('.tg')) return;
    el.classList.add('is-pressed');
    const release = ripple(el, e.clientX, e.clientY, false);
    active = { el, release, x: e.clientX, y: e.clientY };
    if (e.pointerType === 'touch') haptic(6);
  }, { passive: true });
  const end = () => {
    if (!active) return;
    active.el.classList.remove('is-pressed');
    active.release();
    active = null;
  };
  document.addEventListener('pointerup', end, { passive: true });
  document.addEventListener('pointercancel', end, { passive: true });
  document.addEventListener('pointermove', (e) => {
    if (active && (Math.abs(e.clientX - active.x) > 14 || Math.abs(e.clientY - active.y) > 14)) end(); /* scrolling, not tapping */
  }, { passive: true });
  document.addEventListener('keydown', (e) => {
    if (e.repeat || (e.key !== 'Enter' && e.key !== ' ')) return;
    const el = document.activeElement;
    if (!el || !el.matches || !el.matches(RIPPLE_SEL) || el.matches(NO_RIPPLE)) return;
    const release = ripple(el, 0, 0, true);
    setTimeout(release, 120);
  });

  /* Toggle switches: a short haptic + spring is enough (no ripple). */
  document.addEventListener('click', (e) => {
    if (e.target.closest && e.target.closest('.tg')) haptic(10);
  });

  /* ---------------- drag-to-dismiss bottom sheets ---------------- */
  const modal = document.getElementById('modal');
  const card = document.getElementById('modal-card');
  let drag = null;
  card.addEventListener('pointerdown', (e) => {
    if (window.matchMedia('(min-width: 600px)').matches) return; /* dialogs on wide screens */
    const r = card.getBoundingClientRect();
    if (e.clientY - r.top > 40 || card.scrollTop > 0) return; /* only the handle zone */
    drag = { y: e.clientY, dy: 0, id: e.pointerId, t: performance.now() };
    card.setPointerCapture(e.pointerId);
    card.classList.add('dragging');
  });
  card.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    drag.dy = Math.max(0, e.clientY - drag.y);
    card.style.transform = `translateY(${drag.dy}px)`;
    modal.style.setProperty('--scrim-o', String(Math.max(0, 1 - drag.dy / 400)));
  });
  const dragEnd = (e) => {
    if (!drag || (e && e.pointerId !== drag.id)) return;
    const v = drag.dy / Math.max(1, performance.now() - drag.t);
    const close = drag.dy > 110 || v > 0.9;
    card.classList.remove('dragging');
    card.style.transform = '';
    modal.style.removeProperty('--scrim-o');
    drag = null;
    if (close && window.UI) UI.close(false);
  };
  card.addEventListener('pointerup', dragEnd);
  card.addEventListener('pointercancel', dragEnd);

  /* ---------------- composer: animate send <-> stop morph + haptic ---------------- */
  const send = document.getElementById('btn-send');
  new MutationObserver(() => {
    if (reduced()) return;
    send.classList.remove('morph');
    void send.offsetWidth;
    send.classList.add('morph');
  }).observe(send, { attributes: true, attributeFilter: ['aria-label'] });
  send.addEventListener('click', () => haptic(send.classList.contains('stop') ? 18 : 10));

  window.KaixiFx = { ripple, haptic };
})();
