/* Tally Forms backend: the draw-or-type signature box used by the Employee portal forms (leave, overtime).
   window.TFSig(box, form) -> { signed(), value(), invalid() } */
(function () {
  window.TFSig = function (box, form) {
    const $ = (s, r) => r.querySelector(s);
    const pad = $('.lsig-pad', box), cv = $('canvas', pad), ctx = cv.getContext('2d'), typed = $('.lsig-typed', box);
    const st = { mode: 'draw', drawn: false };
    function size() {
      const r = pad.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
      const prev = st.drawn ? cv.toDataURL() : null;
      cv.width = Math.max(1, r.width * dpr); cv.height = Math.max(1, r.height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.lineCap = ctx.lineJoin = 'round'; ctx.strokeStyle = '#09090B'; ctx.fillStyle = '#09090B'; ctx.lineWidth = 2.6;
      if (prev) { const img = new Image(); img.onload = () => ctx.drawImage(img, 0, 0, r.width, r.height); img.src = prev; }
    }
    const signed = () => st.mode === 'draw' ? st.drawn : typed.value.trim().length > 1;
    const mark = () => { box.classList.toggle('signed', signed()); if (signed()) box.classList.remove('invalid'); };
    let last = null;
    const pt = e => { const r = cv.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    cv.addEventListener('pointerdown', e => { try { cv.setPointerCapture(e.pointerId); } catch (_) {} last = pt(e); ctx.beginPath(); ctx.arc(last[0], last[1], 1.1, 0, 7); ctx.fill(); });
    cv.addEventListener('pointermove', e => {
      if (!last) return;
      const p = pt(e);
      ctx.beginPath(); ctx.moveTo(last[0], last[1]); ctx.lineTo(p[0], p[1]); ctx.stroke(); last = p;
      if (!st.drawn) { st.drawn = true; if (form) form.dataset.dirty = '1'; mark(); }
    });
    ['pointerup', 'pointerleave', 'pointercancel'].forEach(t => cv.addEventListener(t, () => { last = null; }));
    typed.addEventListener('input', mark);
    $('.lsig-clear', box).addEventListener('click', () => { ctx.clearRect(0, 0, cv.width, cv.height); st.drawn = false; typed.value = ''; mark(); });
    box.querySelectorAll('.seg button').forEach(b => b.addEventListener('click', () => {
      st.mode = b.dataset.m;
      box.querySelectorAll('.seg button').forEach(x => x.classList.toggle('on', x === b));
      box.classList.toggle('type-mode', st.mode === 'type');
      if (st.mode === 'type') typed.focus();
      mark();
    }));
    new ResizeObserver(size).observe(pad);
    return {
      signed,
      value: () => st.mode === 'draw'
        ? (st.drawn ? { type: 'drawn', image: cv.toDataURL('image/png') } : null)
        : (typed.value.trim() ? { type: 'typed', text: typed.value.trim() } : null),
      invalid: () => { box.classList.add('invalid'); box.scrollIntoView({ behavior: 'smooth', block: 'center' }); },
    };
  };
})();
