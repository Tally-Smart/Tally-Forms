/* Tally Forms backend: Service Provider portal, upload a certificate (PDF) as the raw request body. Needs admin.js first. */
(function () {
  const form = document.querySelector('form.cert-up');
  if (!form) return;
  const TF = window.TF;
  const max = Number(form.dataset.max) || 10 * 1024 * 1024;
  const file = form.elements.file, title = form.elements.title, msg = form.querySelector('.form-msg');

  // Suggest a name from the file name when none is typed.
  file.addEventListener('change', () => {
    const f = file.files[0];
    if (f && !title.value.trim()) title.value = f.name.replace(/\.pdf$/i, '').replace(/[_-]+/g, ' ').trim();
  });

  form.addEventListener('submit', async e => {
    e.preventDefault();
    msg.textContent = '';
    const f = file.files[0];
    if (!f) { msg.textContent = 'Choose a PDF file.'; return; }
    if (!/\.pdf$/i.test(f.name) && f.type !== 'application/pdf') { msg.textContent = 'Only PDF files can be uploaded.'; return; }
    if (f.size > max) { msg.textContent = `That file is ${(f.size / 1048576).toFixed(1)} MB. The limit is ${Math.round(max / 1048576)} MB.`; return; }
    const q = new URLSearchParams({ title: title.value.trim(), expires: form.elements.expires.value, name: f.name });
    const btn = form.querySelector('[type=submit]'); btn.disabled = true;
    try {
      const r = await fetch(`/api/admin/subcontractor/certificates?${q}`, { method: 'POST', headers: { 'content-type': 'application/pdf' }, body: f, credentials: 'same-origin' });
      const out = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(out.error || out.message || `Upload failed (${r.status})`);
      TF.toast('Certificate uploaded', true);
      setTimeout(() => location.reload(), 600);
    } catch (err) {
      msg.textContent = err.message;
      btn.disabled = false;
    }
  });
})();

/* Service Provider portal dropdowns (v0.1.120): a tile (#certification, #passport, #medicals) opens its dropdown and the
   Summary around it, and the open dropdowns stay open after an upload or remove reloads the page. */
(function () {
  const drops = [...document.querySelectorAll('details.pdrop[id]')];
  if (!drops.length) return;
  const KEY = 'tf_sp_open';
  const openWith = el => { for (let d = el; d; d = d.parentElement && d.parentElement.closest('details')) d.open = true; };
  const save = () => { try { sessionStorage.setItem(KEY, JSON.stringify(drops.filter(d => d.open).map(d => d.id))); } catch {} };
  try { (JSON.parse(sessionStorage.getItem(KEY) || '[]') || []).forEach(id => { const d = document.getElementById(id); if (d) d.open = true; }); } catch {}
  const show = id => {
    const d = id && document.getElementById(id);
    if (!d || !drops.includes(d)) return false;
    openWith(d); save();
    d.scrollIntoView({ behavior: 'smooth', block: 'start' });
    return true;
  };
  document.addEventListener('click', e => {
    const a = e.target.closest('a[href^="#"]');
    if (a && show(a.getAttribute('href').slice(1))) e.preventDefault();
  });
  drops.forEach(d => d.addEventListener('toggle', save));
  if (location.hash) show(location.hash.slice(1));
})();
