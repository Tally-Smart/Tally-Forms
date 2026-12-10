/* Tally Forms backend: the Leave application form (day count, notice warning, signature). Needs admin.js and sigpad.js first. */
(function () {
  const $ = (s, r = document) => r.querySelector(s);
    const TF = window.TF;
  const form = $('form.leave-form');
  if (!form) return;

  const today = form.dataset.today;
  const notice = Number(form.dataset.notice) || 2;
  const start = form.elements.start_date, end = form.elements.end_date, reason = form.elements.reason;
  const daysOut = $('[data-days]', form), offOut = $('.off-out', form), warn = $('.notice-warn', form), reasonReq = $('.reason-req', form), holOut = $('.hol-out', form);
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
  // The start date is the last day at work and the end date the day back at work: the days off are in between.
  function update() {
    const type = form.elements.leave_type.value;
    if (start.value && end.value && end.value <= start.value) end.value = '';
    end.min = start.value ? addDays(start.value, 1) : '';
    const from = start.value ? addDays(start.value, 1) : '', to = end.value ? addDays(end.value, -1) : '';
    const { n, hols } = working(from, to);
    daysOut.textContent = !start.value || !end.value ? '—' : n ? `${n} working day${n === 1 ? '' : 's'}` : 'No working days in between (weekend or public holidays only)';
    // Show the first and last working day off, as the server stores them.
    const isWork = d => { const w = new Date(d + 'T00:00:00Z').getUTCDay(); return w !== 0 && w !== 6 && !HOL[d]; };
    let f = from, t = to;
    if (n) { while (!isWork(f)) f = addDays(f, 1); while (!isWork(t)) t = addDays(t, -1); }
    offOut.textContent = n ? (f === t ? `off on ${fmt(f)}` : `off ${fmt(f)} to ${fmt(t)}`) : '';
    holOut.hidden = !hols.length;
    holOut.textContent = hols.length ? `Public holiday${hols.length === 1 ? '' : 's'} not counted: ${hols.join(', ')}` : '';
    warn.hidden = !(type && type !== 'sick' && start.value && addDays(start.value, 1) < addDays(today, notice));
    reasonReq.hidden = type !== 'other';
    reason.required = type === 'other';
    reason.placeholder = type === 'other' ? 'Please explain the reason for this absence' : 'Optional, except for Other';
  }
  form.addEventListener('input', update);
  form.addEventListener('change', update);

  // ---------------------------------------------------------------- signature (draw or type), from sigpad.js
  const sig = window.TFSig($('.lsig', form), form);

  update();

  form.addEventListener('submit', async e => {
    e.preventDefault();
    const msg = $('.form-msg', form); msg.textContent = '';
    update();
    if (!sig.signed()) { sig.invalid(); msg.textContent = 'Please sign the form.'; return; }
    const body = {
      leave_type: form.elements.leave_type.value,
      start_date: start.value, end_date: end.value,
      reason: reason.value, signature: sig.value(),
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
