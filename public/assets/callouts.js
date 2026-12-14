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
