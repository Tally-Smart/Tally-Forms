/* Tally Forms backend: the Overtime request form (days, hours, rate, signature). Needs admin.js and sigpad.js first. */
(function () {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const TF = window.TF;
  const form = $('form.ot-form');
  if (!form) return;

  const max = Number(form.dataset.max) || 31;
  const body = $('.ot-days tbody', form), tmpl = $('tr.ot-day', body).cloneNode(true);
  const sumOut = $('.ot-sum', form), addBtn = $('.ot-add', form);
  // South African public holidays from the server, as { date: name }; the server works the rate out the same way.
  const HOL = {};
  try { JSON.parse(form.dataset.holidays || '[]').forEach(h => { HOL[h.date] = h.name; }); } catch { /* none */ }

  const toMin = t => /^\d{2}:\d{2}$/.test(t) ? Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5)) : null;
  const fmtH = m => `${Math.round(m / 60 * 100) / 100} h`;
  const addDays = (iso, n) => { const d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); };
  function kind(iso) {
    if (!iso) return null;
    if (HOL[iso]) return { rate: '2x', label: HOL[iso] };
    const w = new Date(iso + 'T00:00:00Z').getUTCDay();
    return w === 0 ? { rate: '2x', label: 'Sunday' } : w === 6 ? { rate: '1.5x', label: 'Saturday' } : { rate: '1.5x', label: 'Weekday' };
  }
  function minutes(tr) {
    const a = toMin(tr.querySelector('[name=start]').value), b = toMin(tr.querySelector('[name=end]').value);
    if (a === null || b === null || a === b) return null;
    const brk = Math.max(0, Number(tr.querySelector('[name=break_minutes]').value) || 0);
    return { m: Math.max(0, (b - a + 1440) % 1440 - brk), overnight: b < a };
  }

  function update() {
    let total = 0, n = 0;
    const rows = $$('tr.ot-day', body);
    rows.forEach(tr => {
      const h = minutes(tr), k = kind(tr.querySelector('[name=date]').value);
      const hOut = $('.ot-h', tr), rOut = $('.ot-r', tr);
      hOut.innerHTML = '';
      const b = document.createElement('b');
      b.textContent = h ? fmtH(h.m) : '—';
      hOut.append(b);
      if (h && h.overnight) { const s = document.createElement('small'); s.className = 'muted'; s.textContent = ' past midnight'; hOut.append(s); }
      if (h && h.m === 0) { b.className = 'bad'; b.textContent = 'Break too long'; }
      rOut.innerHTML = '';
      if (k) {
        const p = document.createElement('span'); p.className = 'pill' + (k.rate === '2x' ? ' warn' : ''); p.textContent = k.rate;
        const s = document.createElement('small'); s.className = 'muted'; s.textContent = ' ' + k.label;
        rOut.append(p, s);
      } else rOut.innerHTML = '<span class="muted">—</span>';
      if (h && h.m) { total += h.m; n++; }
    });
    sumOut.textContent = n ? `Total ${fmtH(total)} over ${n} day${n === 1 ? '' : 's'}` : '';
    $$('.ot-del', body).forEach(b => { b.hidden = rows.length === 1; });
    addBtn.disabled = rows.length >= max;
  }

  addBtn.addEventListener('click', () => {
    const rows = $$('tr.ot-day', body), prev = rows[rows.length - 1];
    const tr = tmpl.cloneNode(true);
    // Start from the day after the last line, with the same times: the usual way overtime runs.
    const pd = prev.querySelector('[name=date]').value;
    tr.querySelector('[name=date]').value = pd ? addDays(pd, 1) : '';
    ['start', 'end', 'break_minutes'].forEach(k => { tr.querySelector(`[name=${k}]`).value = prev.querySelector(`[name=${k}]`).value; });
    body.append(tr);
    update();
    tr.querySelector('[name=date]').focus();
  });
  body.addEventListener('click', e => {
    const del = e.target.closest('.ot-del');
    if (!del || $$('tr.ot-day', body).length === 1) return;
    del.closest('tr').remove();
    update();
  });
  form.addEventListener('input', update);
  form.addEventListener('change', update);

  const sig = window.TFSig($('.lsig', form), form);
  update();

  form.addEventListener('submit', async e => {
    e.preventDefault();
    const msg = $('.form-msg', form); msg.textContent = '';
    update();
    if (!sig.signed()) { sig.invalid(); msg.textContent = 'Please sign the form.'; return; }
    const out = {
      project: form.elements.project.value,
      job_ref: form.elements.job_ref.value,
      work_done: form.elements.work_done.value,
      days: $$('tr.ot-day', body).map(tr => ({
        date: tr.querySelector('[name=date]').value,
        start: tr.querySelector('[name=start]').value,
        end: tr.querySelector('[name=end]').value,
        break_minutes: Number(tr.querySelector('[name=break_minutes]').value) || 0,
      })),
      signature: sig.value(),
    };
    const btn = $('[type=submit]', form); btn.disabled = true;
    try {
      const res = await TF.call(form.dataset.api, 'POST', out);
      delete form.dataset.dirty;
      TF.toast(`Overtime request ${res.reference} submitted. ${res.message || ''}`.trim(), true);
      setTimeout(() => { location.href = form.dataset.done.replace('{id}', encodeURIComponent(res.id)); }, 900);
    } catch (err) {
      msg.textContent = err.message; msg.scrollIntoView({ behavior: 'smooth', block: 'center' });
      btn.disabled = false;
    }
  });
})();
