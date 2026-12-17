/* Tally Smart Portal: the Credit card slip form (fuel or other items, photos of invoice and card slip). Needs admin.js first. */
(function () {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const TF = window.TF;

  /* ---------- Manager: Card holders (several cards per employee) ---------- */
  $$('.holders tbody tr').forEach(tr => {
    const more = $('.card-more', tr), tick = $('input[type=checkbox]', tr);
    const update = () => { more.hidden = !$$('.card-box[hidden]', tr).length; };
    more.addEventListener('click', () => {
      const next = $('.card-box[hidden]', tr);
      if (next) { next.hidden = false; $('input', next).focus(); }
      tick.checked = true;
      update();
    });
    $$('.card-box input', tr).forEach(i => i.addEventListener('input', () => {
      i.value = i.value.replace(/[^0-9]/g, '').slice(0, 4);
      if (i.value) tick.checked = true;
    }));
    update();
  });

  const form = $('form.slip-form');
  if (!form) return;

  const MAX_SIDE = 1800;
  const MAX_PDF = 5 * 1024 * 1024;
  const editing = form.dataset.method === 'PUT';

  /* ---------- Fuel or normal transaction. Fuel: project + TALQ are "Fuel" (filled in by the server too) ---------- */
  const project = form.elements.project, jobRef = form.elements.job_ref, hint = $('.proj-hint', form);
  const FUEL = 'Fuel';
  let wasFuel = null;
  function kindChanged() {
    const picked = $('input[name=kind]:checked', form);
    const fuel = !!picked && picked.value === 'fuel';
    $('[data-for=fuel]', form).hidden = !fuel;
    $$('[data-for=job]', form).forEach(el => { el.hidden = fuel; });
    $('[data-for=fuel-job]', form).hidden = !fuel;
    form.elements.vehicle.required = fuel;
    form.elements.odo.required = fuel;
    form.elements.items.required = !fuel;
    project.required = !fuel;
    if (fuel) { project.value = FUEL; jobRef.value = FUEL; closeMenu(); }
    else if (wasFuel !== false) {
      if (project.value === FUEL) project.value = '';
      if (jobRef.value === FUEL) jobRef.value = '';
    }
    wasFuel = fuel;
    $('[data-for=other] span', form).textContent = fuel ? 'Notes (optional)' : 'What did you buy or do?';
  }

  /* ---------- Project name: loose search of Projects & small jobs; picking one fills the TALQ number ---------- */
  const menu = $('#project-menu');
  let projects = [];
  try { projects = JSON.parse(menu.dataset.projects || '[]'); } catch { /* none */ }
  const norm = t => String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  projects.forEach(p => {
    p.hay = norm(`${p.name} ${p.ref} ${p.job_ref}`);
    p.flat = p.hay.replace(/ /g, '');
  });
  /* Loose match: every word typed appears somewhere (name, PRJ/SJ ref or TALQ; spaces and dashes ignored).
     If nothing matches, fall back to the letters in order (e.g. "lilies" finds "Lilongwe IES"). */
  function search(q) {
    const first = norm(q);
    const words = first.split(' ').filter(Boolean);
    if (!words.length) return projects.slice(0, 8);
    const score = p => (p.hay.startsWith(first) ? 0 : (' ' + p.hay).includes(' ' + words[0]) ? 1 : 2);
    let hits = projects.filter(p => words.every(w => p.hay.includes(w) || p.flat.includes(w)));
    if (!hits.length) {
      const sq = first.replace(/ /g, '');
      hits = projects.filter(p => { let i = 0; for (const ch of p.flat) if (ch === sq[i]) i++; return i === sq.length; });
    }
    return hits.sort((x, y) => score(x) - score(y) || x.name.localeCompare(y.name)).slice(0, 8);
  }
  let shown = [], active = -1;
  function closeMenu() { menu.hidden = true; project.setAttribute('aria-expanded', 'false'); active = -1; }
  function openMenu() {
    if (!projects.length || project.value === FUEL) return;
    shown = search(project.value);
    menu.textContent = '';
    if (!shown.length) {
      const none = document.createElement('div');
      none.className = 'combo-none';
      none.textContent = 'No project matches. You can keep this name and fill in the TALQ number yourself.';
      menu.append(none);
    }
    shown.forEach((p, i) => {
      const o = document.createElement('div');
      o.className = 'combo-opt'; o.setAttribute('role', 'option'); o.id = `proj-opt-${i}`;
      const b = document.createElement('b'); b.textContent = p.name;
      const sm = document.createElement('small'); sm.textContent = [p.ref, p.job_ref].filter(Boolean).join(' · ');
      o.append(b, sm);
      o.addEventListener('mousedown', e => { e.preventDefault(); pick(p); });
      menu.append(o);
    });
    active = -1;
    menu.hidden = false;
    project.setAttribute('aria-expanded', 'true');
  }
  function highlight(i) {
    const opts = $$('.combo-opt', menu);
    if (!opts.length) return;
    active = (i + opts.length) % opts.length;
    opts.forEach((o, k) => o.classList.toggle('on', k === active));
    project.setAttribute('aria-activedescendant', opts[active].id);
    opts[active].scrollIntoView({ block: 'nearest' });
  }
  const hintText = hint.textContent;
  // TALQ / TS number is a hidden field: it follows the picked project (the server checks it again).
  // A project typed in by hand saves no TALQ; an edited slip keeps its own until the project changes.
  const startProject = project.value, startRef = jobRef.value;
  function setProject(p) {
    if (p) {
      jobRef.value = p.job_ref || '';
      hint.textContent = `${p.ref} picked.`;
      hint.classList.add('ok');
    } else {
      jobRef.value = project.value === startProject ? startRef : '';
      hint.textContent = hintText; hint.classList.remove('ok');
    }
  }
  function pick(p) { project.value = p.name; setProject(p); closeMenu(); }
  const exact = () => projects.find(x => x.name.trim().toLowerCase() === project.value.trim().toLowerCase());
  project.addEventListener('input', () => { setProject(exact()); openMenu(); });
  project.addEventListener('focus', openMenu);
  project.addEventListener('blur', () => setTimeout(closeMenu, 120));
  project.addEventListener('keydown', e => {
    if (e.key === 'ArrowDown') { e.preventDefault(); if (menu.hidden) openMenu(); highlight(active + 1); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); highlight(active - 1); }
    else if (e.key === 'Enter' && !menu.hidden && active >= 0) { e.preventDefault(); pick(shown[active]); }
    else if (e.key === 'Escape') closeMenu();
  });

  $$('input[name=kind]', form).forEach(r => r.addEventListener('change', kindChanged));
  kindChanged();
  if (exact()) setProject(exact());

  /* ---------- Amount: tidy to 2 decimals when leaving the box ---------- */
  const amount = form.elements.amount;
  amount.addEventListener('blur', () => {
    let s = amount.value.replace(/^\s*R\s*/i, '').replace(/\s/g, '');
    if (s.includes(',') && s.includes('.')) s = s.replace(/,/g, '');
    else if (/^\d+,\d{1,2}$/.test(s)) s = s.replace(',', '.');
    if (/^\d+(\.\d{1,2})?$/.test(s)) amount.value = Number(s).toFixed(2);
  });

  /* ---------- Photos / PDFs ---------- */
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
        let data = c.toDataURL('image/jpeg', 0.85);
        if (data.length > 3_000_000) data = c.toDataURL('image/jpeg', 0.65);
        resolve(data);
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error(`${file.name || 'That file'} could not be read as a picture`)); };
      img.src = url;
    });
  }
  const readPdf = file => new Promise((resolve, reject) => {
    if (file.size > MAX_PDF) return reject(new Error(`${file.name} is too large (5 MB at most)`));
    const r = new FileReader();
    r.onload = () => resolve(r.result);
    r.onerror = () => reject(new Error(`${file.name} could not be read`));
    r.readAsDataURL(file);
  });

  // Each box holds files already saved (on an edit: { id, url }) and new ones ({ data }).
  const boxes = {};
  $$('.slip-files', form).forEach(wrap => {
    const kind = wrap.dataset.kind, max = Number(wrap.dataset.max) || 4;
    const shots = $('.shots', wrap), add = $('.shot-add', wrap), input = $('input[type=file]', add);
    let items = [];
    try { items = JSON.parse(wrap.dataset.existing || '[]'); } catch { items = []; }
    function render() {
      $$('.shot', shots).forEach(el => el.remove());
      items.forEach((f, i) => {
        const el = document.createElement(f.url ? 'a' : 'figure'); el.className = 'shot' + (f.id ? ' kept' : '');
        if (f.url) { el.href = f.url; el.target = '_blank'; el.rel = 'noopener'; }
        if (f.pdf) { const d = document.createElement('div'); d.className = 'pdf-ico'; d.textContent = 'PDF'; el.append(d); }
        else { const img = document.createElement('img'); img.src = f.url || f.data; img.alt = f.name; el.append(img); }
        const cap = document.createElement('figcaption'); cap.textContent = f.name;
        const del = document.createElement('button');
        del.type = 'button'; del.className = 'shot-del'; del.title = 'Remove'; del.setAttribute('aria-label', 'Remove ' + f.name); del.textContent = '×';
        del.addEventListener('click', e => { e.preventDefault(); items.splice(i, 1); form.dataset.dirty = '1'; render(); });
        el.append(cap, del);
        shots.insertBefore(el, add);
      });
      add.hidden = items.length >= max;
      if (items.length) wrap.classList.remove('bad');
    }
    async function addFiles(files) {
      for (const f of [...files]) {
        if (items.length >= max) { TF.toast(`At most ${max} files here`); break; }
        try {
          if (f.type === 'application/pdf' || /\.pdf$/i.test(f.name)) items.push({ name: f.name || 'Document.pdf', data: await readPdf(f), pdf: true });
          else if (/^image\//.test(f.type)) items.push({ name: (f.name || 'Photo').replace(/\.[a-z0-9]+$/i, '') + '.jpg', data: await shrink(f) });
          else TF.toast(`${f.name}: only photos or PDF files`);
        } catch (err) { TF.toast(err.message); }
      }
      form.dataset.dirty = '1';
      render();
    }
    input.addEventListener('change', () => { addFiles(input.files); input.value = ''; });
    add.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } });
    ['dragenter', 'dragover'].forEach(ev => shots.addEventListener(ev, e => { e.preventDefault(); shots.classList.add('drop'); }));
    ['dragleave', 'drop'].forEach(ev => shots.addEventListener(ev, () => shots.classList.remove('drop')));
    shots.addEventListener('drop', e => { e.preventDefault(); addFiles(e.dataTransfer.files); });
    boxes[kind] = { wrap, items: () => items };
    render();
  });

  /* ---------- Submit (new: POST, edit: PUT) ---------- */
  form.addEventListener('submit', async e => {
    e.preventDefault();
    const msg = $('.form-msg', form); msg.textContent = '';
    const fail = (text, el) => { msg.textContent = text; (el || msg).scrollIntoView({ behavior: 'smooth', block: 'center' }); };
    if (!boxes.invoice.items().length) { boxes.invoice.wrap.classList.add('bad'); return fail('Add a photo of the invoice.', boxes.invoice.wrap); }
    const el = form.elements;
    const picked = $('input[name=kind]:checked', form);
    const fresh = k => boxes[k].items().filter(f => f.data).map(f => ({ name: f.name, data: f.data }));
    const out = {
      card_last4: el.card_last4 ? el.card_last4.value : '',
      tx_date: el.tx_date.value,
      job_ref: el.job_ref.value,
      project: el.project.value,
      amount: el.amount.value,
      supplier: el.supplier.value,
      kind: picked ? picked.value : '',
      vehicle: el.vehicle.value,
      odo: el.odo.value,
      items: el.items.value,
      invoice_files: fresh('invoice'),
      slip_files: fresh('slip'),
      keep_files: [...boxes.invoice.items(), ...boxes.slip.items()].filter(f => f.id).map(f => f.id),
    };
    const btn = $('[type=submit]', form), label = btn.textContent;
    btn.disabled = true; btn.textContent = 'Sending…';
    try {
      const res = await TF.call(form.dataset.api, form.dataset.method || 'POST', out);
      delete form.dataset.dirty;
      TF.toast(`${res.reference} ${editing ? 'saved' : 'submitted'}. ${res.message || ''}`.trim(), true);
      setTimeout(() => { location.href = form.dataset.done.replace('{id}', encodeURIComponent(res.id)); }, 800);
    } catch (err) {
      fail(err.message);
      btn.disabled = false; btn.textContent = label;
    }
  });
})();
