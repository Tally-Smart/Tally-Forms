/* Tally Forms backend: the Leave application form (day count, notice warning, signature). Needs admin.js first. */
(function () {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const TF = window.TF;
  const form = $('form.leave-form');
  if (!form) return;

  const today = form.dataset.today;
  const notice = Number(form.dataset.notice) || 2;
  const start = form.elements.start_date, end = form.elements.end_date, reason = form.elements.reason;
  const daysOut = $('[data-days]', form), warn = $('.notice-warn', form), reasonReq = $('.reason-req', form), holOut = $('.hol-out', form);
  // South African public holidays from the server (same list it counts with), as { date: name }.
  const HOL = {};
  try { JSON.parse(form.dataset.holidays || '[]').forEach(h => { HOL[h.date] = h.name; }); } catch { /* none */ }
  const fmt = iso => new Date(iso + 'T00:00:00Z').toLocaleDateString('en-ZA', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });

  const addDays = (iso, n) => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  // Monday to Friday, less public holidays; the server counts the same way.
  function working(a, b) {
    const out = { n: 0, hols: [] };
    if (!a || !b || b < a) return out;
    for (let s = a; s <= b; s = addDays(s, 1)) {
      const w = new Date(s + 'T00:00:00Z').getUTCDay();
      if (w === 0 || w === 6) continue;
      if (HOL[s]) out.hols.push(`${fmt(s)} (${HOL[s]})`); else out.n++;
    }
    return out;
  }
  function update() {
    const type = form.elements.leave_type.value;
    if (start.value && (!end.value || end.value < start.value)) end.value = start.value;
    end.min = start.value || '';
    const { n, hols } = working(start.value, end.value);
    daysOut.textContent = !start.value || !end.value ? '—' : n ? `${n} working day${n === 1 ? '' : 's'}` : 'No working days (weekend or public holidays only)';
    holOut.hidden = !hols.length;
    holOut.textContent = hols.length ? `Public holiday${hols.length === 1 ? '' : 's'} not counted: ${hols.join(', ')}` : '';
    warn.hidden = !(type && type !== 'sick' && start.value && start.value < addDays(today, notice));
    reasonReq.hidden = type !== 'other';
    reason.required = type === 'other';
    reason.placeholder = type === 'other' ? 'Please explain the reason for this absence' : 'Optional, except for Other';
  }
  form.addEventListener('input', update);
  form.addEventListener('change', update);

  // ---------------------------------------------------------------- signature (draw or type)
  const box = $('.lsig', form), pad = $('.lsig-pad', box), cv = $('canvas', pad), ctx = cv.getContext('2d'), typed = $('.lsig-typed', box);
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
    if (!st.drawn) { st.drawn = true; form.dataset.dirty = '1'; mark(); }
  });
  ['pointerup', 'pointerleave', 'pointercancel'].forEach(t => cv.addEventListener(t, () => { last = null; }));
  typed.addEventListener('input', mark);
  $('.lsig-clear', box).addEventListener('click', () => { ctx.clearRect(0, 0, cv.width, cv.height); st.drawn = false; typed.value = ''; mark(); });
  $$('.seg button', box).forEach(b => b.addEventListener('click', () => {
    st.mode = b.dataset.m;
    $$('.seg button', box).forEach(x => x.classList.toggle('on', x === b));
    box.classList.toggle('type-mode', st.mode === 'type');
    if (st.mode === 'type') typed.focus();
    mark();
  }));
  new ResizeObserver(size).observe(pad);
  const signature = () => st.mode === 'draw'
    ? (st.drawn ? { type: 'drawn', image: cv.toDataURL('image/png') } : null)
    : (typed.value.trim() ? { type: 'typed', text: typed.value.trim() } : null);

  update();

  form.addEventListener('submit', async e => {
    e.preventDefault();
    const msg = $('.form-msg', form); msg.textContent = '';
    update();
    if (!signed()) { box.classList.add('invalid'); msg.textContent = 'Please sign the form.'; box.scrollIntoView({ behavior: 'smooth', block: 'center' }); return; }
    const body = {
      leave_type: form.elements.leave_type.value,
      start_date: start.value, end_date: end.value,
      reason: reason.value, signature: signature(),
    };
    const btn = $('[type=submit]', form); btn.disabled = true;
    try {
      const out = await TF.call(form.dataset.api, 'POST', body);
      delete form.dataset.dirty;
      TF.toast(`Leave request ${out.reference} submitted. ${out.message || ''}`.trim(), true);
      setTimeout(() => { location.href = form.dataset.done.replace('{id}', encodeURIComponent(out.id)); }, 900);
    } catch (err) {
      msg.textContent = err.message; msg.scrollIntoView({ behavior: 'smooth', block: 'center' });
      btn.disabled = false;
    }
  });
})();
