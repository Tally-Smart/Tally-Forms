/* Callout card: find a submitted job card (Sign-off & Handover) by reference and link it (v0.1.78). */
(function () {
  document.querySelectorAll('.co-jobsearch').forEach(box => {
    const input = box.querySelector('input');
    const out = box.querySelector('.co-results');
    let timer = 0, last = '';
    const esc = s => String(s || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    async function search() {
      const q = input.value.trim();
      if (q === last) return;
      last = q;
      if (q.length < 2) { out.innerHTML = ''; return; }
      const res = await fetch(box.dataset.search + '?q=' + encodeURIComponent(q));
      const data = await res.json().catch(() => ({}));
      if (q !== last) return;
      const list = data.results || [];
      out.innerHTML = list.length
        ? list.map(j => `<li><div class="grow"><b>${esc(j.reference)}</b><small class="muted s-what">${esc([j.client, j.site, j.technician].filter(Boolean).join(' · '))}</small></div>
            <button type="button" class="btn btn-primary sm" data-id="${esc(j.id)}">Link</button></li>`).join('')
        : `<li class="muted">${res.ok ? 'No submitted job card matches.' : esc(data.error || 'Search failed')}</li>`;
    }
    input.addEventListener('input', () => { clearTimeout(timer); timer = setTimeout(search, 250); });
    out.addEventListener('click', async e => {
      const b = e.target.closest('button[data-id]');
      if (!b) return;
      b.disabled = true;
      const res = await fetch(box.dataset.link, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jobcard_id: b.dataset.id }) });
      if (res.ok) { location.hash = 'jobcards'; location.reload(); return; }
      const data = await res.json().catch(() => ({}));
      b.disabled = false;
      alert(data.error || 'Could not link the job card');
    });
  });
})();

/* "Reminder set" button on a callout (v0.1.115, like Tasks): opens the Remind me box; quick picks fill the time. */
(function () {
  const btn = document.querySelector('[data-remind-toggle]');
  const box = document.getElementById('co-remind-box');
  if (!btn || !box) return;
  const input = box.querySelector('input[name=remind_at]');
  btn.addEventListener('click', () => {
    box.hidden = !box.hidden;
    btn.setAttribute('aria-expanded', String(!box.hidden));
    if (!box.hidden && input) input.focus();
  });
  const pad = n => String(n).padStart(2, '0');
  const local = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  box.addEventListener('click', e => {
    const b = e.target.closest('[data-remind-in],[data-remind-at]');
    if (!b || !input) return;
    let d = new Date();
    if (b.dataset.remindIn) { d = new Date(d.getTime() + Number(b.dataset.remindIn) * 60000); d.setSeconds(0, 0); }
    else {
      const add = b.dataset.remindAt === 'monday' ? ((8 - d.getDay()) % 7 || 7) : 1;
      d.setDate(d.getDate() + add); d.setHours(8, 0, 0, 0);
    }
    input.value = local(d);
    input.focus();
  });
})();
