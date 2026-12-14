/* Tally Forms — "Add work days" on Sign-off & Handover.
   The technician picks the other days they worked on this job from a calendar and fills in time in and
   time out for each. Rows are sent as wd_<n>_work_date / wd_<n>_time_in / wd_<n>_time_out. Time in and
   Time out in the table above stay the handover day's. */
(function () {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const MAX = 31;
  const WEEK = ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su'];

  const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  const parse = s => { const [y, m, d] = s.split('-').map(Number); return new Date(y, m - 1, d); };
  const nice = (s, opts) => parse(s).toLocaleDateString('en-ZA', opts);
  const mins = t => { if (!/^\d{2}:\d{2}$/.test(t || '')) return null; const [h, m] = t.split(':').map(Number); return h * 60 + m; };
  const diff = (a, b) => { const x = mins(a), y = mins(b); if (x === null || y === null) return null; let d = y - x; if (d < 0) d += 1440; return d; };
  const hm = m => `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;

  function setup(opts) {
    const box = $(opts.box), rows = $('.wd-rows', box), addBtn = $(opts.add), total = $('.wd-total', box);
    const hdate = $(opts.handover), tin = $(opts.timeIn), tout = $(opts.timeOut);
    let days = []; // [{ date, tin, tout }]

    // Keep what has been typed before redrawing.
    function read() {
      $$('.wd-row', rows).forEach((r, i) => {
        if (!days[i]) return;
        days[i].tin = $('[data-in]', r).value; days[i].tout = $('[data-out]', r).value;
      });
    }

    function totals() {
      let sum = 0, any = false;
      const main = diff(tin.value, tout.value);
      if (main !== null) { sum += main; any = true; }
      $$('.wd-row', rows).forEach(r => {
        const d = diff($('[data-in]', r).value, $('[data-out]', r).value);
        const out = $('.out', r);
        out.className = d === null ? 'out empty' : 'out'; out.textContent = d === null ? 'Auto' : hm(d);
        if (d !== null) { sum += d; any = true; }
      });
      $('b', total).textContent = any ? hm(sum) : '—';
      $('span', total).textContent = `${days.length + 1} days on site, handover day included`;
    }

    function render() {
      days.sort((a, b) => a.date.localeCompare(b.date));
      rows.innerHTML = '';
      days.forEach((d, i) => {
        const n = i + 1;
        const r = document.createElement('div');
        r.className = 'wd-row';
        r.innerHTML = `
          <div class="wd-date"><b></b><small></small><input type="hidden" name="wd_${n}_work_date"></div>
          <div class="field"><span class="lbl">Time in<span class="req">*</span></span><input class="input" type="time" name="wd_${n}_time_in" data-in required><div class="err">Enter time in.</div></div>
          <div class="field"><span class="lbl">Time out<span class="req">*</span></span><input class="input" type="time" name="wd_${n}_time_out" data-out required><div class="err">Enter time out.</div></div>
          <div class="wd-hours"><span class="lbl">Hours</span><div class="out empty">Auto</div></div>
          <button type="button" class="wd-del" aria-label="Take this day off">✕</button>`;
        $('b', r).textContent = nice(d.date, { weekday: 'short', day: 'numeric', month: 'short' });
        $('small', r).textContent = nice(d.date, { year: 'numeric' });
        $('[type=hidden]', r).value = d.date;
        $('[data-in]', r).value = d.tin || ''; $('[data-out]', r).value = d.tout || '';
        $('[data-in]', r).setAttribute('aria-label', `Time in on ${nice(d.date, { day: 'numeric', month: 'long' })}`);
        $('[data-out]', r).setAttribute('aria-label', `Time out on ${nice(d.date, { day: 'numeric', month: 'long' })}`);
        $('.wd-del', r).addEventListener('click', () => { read(); days.splice(i, 1); render(); });
        rows.append(r);
      });
      box.hidden = days.length === 0;
      addBtn.lastChild.textContent = days.length ? ' Change work days' : ' Add work days';
      totals();
      document.dispatchEvent(new Event('tally:change'));
    }

    // ---------- Calendar ----------
    const modal = document.createElement('div');
    modal.className = 'modal'; modal.hidden = true;
    modal.innerHTML = `<div class="modal-box cal-box" role="dialog" aria-modal="true" aria-labelledby="wd-t">
      <div class="modal-h"><h2 id="wd-t">Pick the days you worked</h2><button type="button" class="icon-btn" data-close aria-label="Close">✕</button></div>
      <p class="modal-p">Tap every other day you worked on this job. The handover action date is already on the form.</p>
      <div class="cal-nav"><button type="button" class="icon-btn" data-prev aria-label="Previous month">‹</button><b aria-live="polite"></b><button type="button" class="icon-btn" data-next aria-label="Next month">›</button></div>
      <div class="cal-grid" role="grid"></div>
      <div class="cal-legend"><span><i class="k-pick"></i>Picked</span><span><i class="k-hand"></i>Handover day</span></div>
      <div class="share-actions cal-actions"><button type="button" class="btn btn-ghost" data-close>Cancel</button><button type="button" class="btn btn-primary" data-done></button></div>
    </div>`;
    document.body.append(modal);
    const grid = $('.cal-grid', modal), title = $('.cal-nav b', modal), doneBtn = $('[data-done]', modal);
    let month, picked;

    function drawMonth() {
      title.textContent = month.toLocaleDateString('en-ZA', { month: 'long', year: 'numeric' });
      grid.innerHTML = WEEK.map(w => `<span class="cal-wd">${w}</span>`).join('');
      const first = new Date(month.getFullYear(), month.getMonth(), 1);
      const lead = (first.getDay() + 6) % 7; // Monday first
      for (let i = 0; i < lead; i++) grid.append(document.createElement('span'));
      const today = iso(new Date());
      const count = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
      for (let d = 1; d <= count; d++) {
        const s = iso(new Date(month.getFullYear(), month.getMonth(), d));
        const b = document.createElement('button');
        b.type = 'button'; b.textContent = d; b.dataset.d = s;
        b.className = 'cal-day' + (s === today ? ' today' : '');
        if (s === hdate.value) { b.classList.add('hand'); b.disabled = true; b.title = 'Handover action date (times go in Time in / Time out)'; }
        else if (s > today) { b.disabled = true; }
        if (picked.has(s)) b.classList.add('on');
        b.setAttribute('aria-pressed', picked.has(s) ? 'true' : 'false');
        grid.append(b);
      }
      const n = picked.size;
      doneBtn.textContent = n ? `Use ${n} work day${n > 1 ? 's' : ''}` : (days.length ? 'Take all work days off' : 'Done');
    }
    grid.addEventListener('click', e => {
      const b = e.target.closest('.cal-day');
      if (!b || b.disabled) return;
      const s = b.dataset.d;
      if (picked.has(s)) picked.delete(s);
      else if (picked.size >= MAX) return;
      else picked.add(s);
      drawMonth();
    });
    $('[data-prev]', modal).addEventListener('click', () => { month = new Date(month.getFullYear(), month.getMonth() - 1, 1); drawMonth(); });
    $('[data-next]', modal).addEventListener('click', () => { month = new Date(month.getFullYear(), month.getMonth() + 1, 1); drawMonth(); });
    const close = () => { modal.hidden = true; addBtn.focus(); };
    modal.addEventListener('click', e => { if (e.target === modal || e.target.closest('[data-close]')) close(); });
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && !modal.hidden) close(); });
    doneBtn.addEventListener('click', () => {
      read();
      const keep = new Map(days.map(d => [d.date, d]));
      days = [...picked].map(s => keep.get(s) || { date: s, tin: '', tout: '' });
      modal.hidden = true;
      render();
      const firstEmpty = $$('[data-in]', rows).find(i => !i.value);
      if (firstEmpty) firstEmpty.focus();
    });
    addBtn.addEventListener('click', () => {
      read();
      picked = new Set(days.map(d => d.date));
      // Open on the month of the latest picked day, else the handover date's month.
      const base = days.length ? days[days.length - 1].date : (hdate.value || iso(new Date()));
      const d = parse(base); month = new Date(d.getFullYear(), d.getMonth(), 1);
      drawMonth();
      modal.hidden = false;
      const first = $('.cal-day:not(:disabled)', grid); if (first) first.focus({ preventScroll: true });
    });

    // The handover date can't also be an extra work day.
    hdate.addEventListener('change', () => {
      read();
      const i = days.findIndex(d => d.date === hdate.value);
      if (i < 0) return;
      days.splice(i, 1); render();
      if (opts.toast) opts.toast('That day is now the handover date, so its times go in Time in / Time out.');
    });
    box.closest('form').addEventListener('input', totals);
    box.closest('form').addEventListener('change', totals);

    return {
      // A saved draft: build the rows first, the draft then fills in their times by name.
      restore(data) {
        const found = new Map();
        Object.keys(data).forEach(k => {
          const m = /^wd_(\d+)_work_date$/.exec(k);
          if (m && /^\d{4}-\d{2}-\d{2}$/.test(data[k])) found.set(Number(m[1]), data[k]);
        });
        days = [...found.keys()].sort((a, b) => a - b).map(n => ({ date: found.get(n), tin: data[`wd_${n}_time_in`] || '', tout: data[`wd_${n}_time_out`] || '' }));
        // Rows are renumbered in date order, so put the draft's values under the new names.
        render();
        Object.keys(data).forEach(k => { if (/^wd_\d+_/.test(k)) delete data[k]; });
      },
    };
  }

  window.TallyWorkDays = { setup };
})();
