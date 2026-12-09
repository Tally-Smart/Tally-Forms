/* Tally Forms backend: the Suggestions form (with screenshots) and the developer's tracker. Needs admin.js first. */
(function () {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const TF = window.TF;

  // ------------------------------------------------------------ tracker on the list (developer only)
  $$('select.track').forEach(sel => {
    let before = sel.value;
    sel.addEventListener('change', async () => {
      sel.disabled = true;
      try {
        const out = await TF.call(`/api/admin/suggestions/${sel.dataset.id}/status`, 'POST', { status: sel.value });
        sel.className = 'track tone-' + out.tone;
        before = sel.value;
        TF.toast(`Status set to ${out.label}`, true);
      } catch (err) {
        sel.value = before;
        TF.toast(err.message);
      } finally { sel.disabled = false; }
    });
  });

  // ------------------------------------------------------------ new suggestion form
  const form = $('form.sugg-form');
  if (!form) return;

  const target = $('.form-target', form);
  const targetSel = $('select', target);
  const showTarget = () => {
    const change = form.elements.kind.value === 'change';
    target.hidden = !change;
    targetSel.required = change;
  };
  $$('input[name=kind]', form).forEach(r => r.addEventListener('change', showTarget));
  form.addEventListener('input', showTarget); // also after unsaved edits are put back
  showTarget();

  // Screenshots are made smaller in the browser (at most 2000 px wide or high) before sending.
  const box = $('.shots', form);
  const add = $('.shot-add', box);
  const fileInput = $('input[type=file]', add);
  const MAX = Number(box.dataset.max) || 6;
  const MAX_SIDE = 2000;
  let shots = [];

  function render() {
    $$('.shot', box).forEach(el => el.remove());
    shots.forEach((s, i) => {
      const el = document.createElement('figure');
      el.className = 'shot';
      const img = document.createElement('img'); img.src = s.data; img.alt = s.name;
      const cap = document.createElement('figcaption'); cap.textContent = s.name;
      const del = document.createElement('button');
      del.type = 'button'; del.className = 'shot-del'; del.title = 'Remove'; del.setAttribute('aria-label', 'Remove ' + s.name); del.textContent = '×';
      del.addEventListener('click', () => { shots.splice(i, 1); render(); form.dataset.dirty = '1'; });
      el.append(img, cap, del);
      box.insertBefore(el, add);
    });
    add.hidden = shots.length >= MAX;
  }

  function shrink(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        const scale = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(img.naturalWidth * scale));
        c.height = Math.max(1, Math.round(img.naturalHeight * scale));
        const ctx = c.getContext('2d');
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
        ctx.drawImage(img, 0, 0, c.width, c.height);
        // PNG keeps screenshot text sharp; photos become JPEG so they stay small.
        let data = c.toDataURL('image/png');
        if (data.length > 2_000_000) data = c.toDataURL('image/jpeg', 0.85);
        if (data.length > 3_900_000) data = c.toDataURL('image/jpeg', 0.6);
        resolve(data);
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error(`${file.name || 'That file'} could not be read as a picture`)); };
      img.src = url;
    });
  }

  async function addFiles(files) {
    const pics = [...files].filter(f => /^image\//.test(f.type));
    if (!pics.length) return;
    for (const f of pics) {
      if (shots.length >= MAX) { TF.toast(`At most ${MAX} screenshots`); break; }
      try {
        const name = f.name && f.name !== 'image.png' ? f.name : `Screenshot ${shots.length + 1}.png`;
        shots.push({ name, data: await shrink(f) });
      } catch (err) { TF.toast(err.message); }
    }
    form.dataset.dirty = '1';
    render();
  }

  fileInput.addEventListener('change', () => { addFiles(fileInput.files); fileInput.value = ''; });
  add.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); } });
  ['dragenter', 'dragover'].forEach(ev => box.addEventListener(ev, e => { e.preventDefault(); box.classList.add('drop'); }));
  ['dragleave', 'drop'].forEach(ev => box.addEventListener(ev, () => box.classList.remove('drop')));
  box.addEventListener('drop', e => { e.preventDefault(); addFiles(e.dataTransfer.files); });
  // Paste a copied screenshot anywhere on the page (Ctrl+V / Cmd+V).
  document.addEventListener('paste', e => {
    const files = [...(e.clipboardData ? e.clipboardData.items : [])].filter(i => i.kind === 'file').map(i => i.getAsFile()).filter(Boolean);
    if (files.length) { e.preventDefault(); addFiles(files); }
  });

  // Idle sign-out: keep the screenshots in this tab with the typed fields and put them back after signing in.
  const KEY = 'tf_unsaved_shots:' + location.pathname;
  window.addEventListener('tf:keep-unsaved', () => {
    if (!shots.length) return;
    try { sessionStorage.setItem(KEY, JSON.stringify(shots)); } catch { /* too large for storage: typed fields are still kept */ }
  });
  try {
    const saved = JSON.parse(sessionStorage.getItem(KEY) || 'null');
    sessionStorage.removeItem(KEY);
    if (Array.isArray(saved) && saved.length) { shots = saved.slice(0, MAX); form.dataset.dirty = '1'; }
  } catch { /* ignore */ }
  render();

  form.addEventListener('submit', async e => {
    e.preventDefault();
    const msg = $('.form-msg', form); msg.textContent = '';
    const body = {};
    new FormData(form).forEach((v, k) => { if (typeof v === 'string') body[k] = v; });
    body.screenshots = shots;
    const btn = $('[type=submit]', form); btn.disabled = true;
    try {
      const out = await TF.call(form.dataset.api, 'POST', body);
      delete form.dataset.dirty;
      TF.finish(form, out);
    } catch (err) {
      msg.textContent = err.message; msg.scrollIntoView({ behavior: 'smooth', block: 'center' });
    } finally { btn.disabled = false; }
  });
})();
