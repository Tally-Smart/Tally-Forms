/* Tally Forms backend: employee documents. CV and contract uploads (raw PDF/Word body), and adding a warning
   (JSON, then the optional signed PDF). Passport copies and medicals take a PDF, JPG or PNG. Needs admin.js first. */
(function () {
  const TF = window.TF;
  const MIME = { pdf: 'application/pdf', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', doc: 'application/msword', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png' };
  const PASSPORT = ['pdf', 'jpg', 'jpeg', 'png'];
  const WORD = ['pdf', 'doc', 'docx'];
  const typeOf = f => MIME[(f.name.split('.').pop() || '').toLowerCase()] || f.type || 'application/octet-stream';

  async function send(url, file) {
    const r = await fetch(url, { method: 'POST', headers: { 'content-type': typeOf(file) }, body: file, credentials: 'same-origin' });
    const out = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(out.error || `Upload failed (${r.status})`);
    return out;
  }
  function checkFile(form, f, pdfOnly, passport) {
    const max = Number(form.dataset.max) || 10485760;
    const ext = (f.name.split('.').pop() || '').toLowerCase();
    if (passport) { if (!PASSPORT.includes(ext)) return 'Only a PDF, JPG or PNG can be uploaded.'; }
    else if (pdfOnly ? ext !== 'pdf' : !WORD.includes(ext)) return pdfOnly ? 'Only a PDF can be attached.' : 'Only PDF or Word files can be uploaded.';
    if (f.size > max) return `That file is ${(f.size / 1048576).toFixed(1)} MB. The limit is ${Math.round(max / 1048576)} MB.`;
    return '';
  }

  document.querySelectorAll('form.doc-up').forEach(form => form.addEventListener('submit', async e => {
    e.preventDefault();
    const msg = form.querySelector('.form-msg'); msg.textContent = '';
    const f = form.elements.file.files[0];
    if (!f) { msg.textContent = 'Choose a file.'; return; }
    const passport = form.dataset.kind === 'passport';
    const photoOk = passport || form.dataset.kind === 'medical';
    if (passport && !form.elements.expires.value) { msg.textContent = 'Give the expiry date.'; return; }
    const bad = checkFile(form, f, false, photoOk);
    if (bad) { msg.textContent = bad; return; }
    const q = new URLSearchParams({ name: f.name });
    if (form.elements.title) q.set('title', form.elements.title.value.trim());
    if (form.elements.expires) q.set('expires', form.elements.expires.value);
    const btn = form.querySelector('[type=submit]'); btn.disabled = true;
    try {
      await send(`${form.dataset.url}?${q}`, f);
      TF.toast('Uploaded', true);
      setTimeout(() => location.reload(), 600);
    } catch (err) { msg.textContent = err.message; btn.disabled = false; }
  }));

  document.querySelectorAll('form.warn-add').forEach(form => form.addEventListener('submit', async e => {
    e.preventDefault();
    const msg = form.querySelector('.form-msg'); msg.textContent = '';
    const f = form.elements.file.files[0];
    if (f) { const bad = checkFile(form, f, true); if (bad) { msg.textContent = bad; return; } }
    if (!confirm('Add this official warning? The employee will see it in their portal.')) return;
    const btn = form.querySelector('[type=submit]'); btn.disabled = true;
    try {
      const out = await TF.call(form.dataset.url, 'POST', {
        level: form.elements.level.value, issued_on: form.elements.issued_on.value,
        title: form.elements.title.value, details: form.elements.details.value,
      });
      if (f) await send(`${form.dataset.url}/${encodeURIComponent(out.id)}/file?${new URLSearchParams({ name: f.name })}`, f);
      TF.toast('Warning added', true);
      setTimeout(() => location.reload(), 600);
    } catch (err) { msg.textContent = err.message; btn.disabled = false; }
  }));
})();
