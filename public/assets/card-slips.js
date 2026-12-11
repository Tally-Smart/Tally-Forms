/* Tally Portal: the Credit card slip form (fuel or other items, photos of invoice and card slip). Needs admin.js first. */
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

  /* ---------- Fuel or other ---------- */
  function kindChanged() {
    const fuel = form.elements.kind.value === 'fuel';
    $('[data-for=fuel]', form).hidden = !fuel;
    form.elements.vehicle.required = fuel;
    form.elements.odo.required = fuel;
    form.elements.items.required = !fuel;
    const items = $('[data-for=other] span', form);
    items.textContent = fuel ? 'Notes (optional)' : 'What did you buy or do?';
  }
  $$('input[name=kind]', form).forEach(r => r.addEventListener('change', kindChanged));
  kindChanged();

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

  const boxes = {};
  $$('.slip-files', form).forEach(wrap => {
    const kind = wrap.dataset.kind, max = Number(wrap.dataset.max) || 4;
    const shots = $('.shots', wrap), add = $('.shot-add', wrap), input = $('input[type=file]', add);
    const list = [];
    function render() {
      $$('.shot', shots).forEach(el => el.remove());
      list.forEach((f, i) => {
        const el = document.createElement('figure'); el.className = 'shot';
        if (f.pdf) { const d = document.createElement('div'); d.className = 'pdf-ico'; d.textContent = 'PDF'; el.append(d); }
        else { const img = document.createElement('img'); img.src = f.data; img.alt = f.name; el.append(img); }
        const cap = document.createElement('figcaption'); cap.textContent = f.name;
        const del = document.createElement('button');
        del.type = 'button'; del.className = 'shot-del'; del.title = 'Remove'; del.setAttribute('aria-label', 'Remove ' + f.name); del.textContent = '×';
        del.addEventListener('click', () => { list.splice(i, 1); render(); });
        el.append(cap, del);
        shots.insertBefore(el, add);
      });
      add.hidden = list.length >= max;
      if (list.length) wrap.classList.remove('bad');
    }
    async function addFiles(files) {
      for (const f of [...files]) {
        if (list.length >= max) { TF.toast(`At most ${max} files here`); break; }
        try {
          if (f.type === 'application/pdf' || /\.pdf$/i.test(f.name)) list.push({ name: f.name || 'Document.pdf', data: await readPdf(f), pdf: true });
          else if (/^image\//.test(f.type)) list.push({ name: (f.name || 'Photo').replace(/\.[a-z0-9]+$/i, '') + '.jpg', data: await shrink(f) });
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
    boxes[kind] = { wrap, list };
    render();
  });

  const noSlip = form.elements.no_card_slip;
  noSlip.addEventListener('change', () => { boxes.slip.wrap.style.opacity = noSlip.checked ? '.45' : ''; });

  /* ---------- Submit ---------- */
  form.addEventListener('submit', async e => {
    e.preventDefault();
    const msg = $('.form-msg', form); msg.textContent = '';
    const fail = (text, el) => { msg.textContent = text; (el || msg).scrollIntoView({ behavior: 'smooth', block: 'center' }); };
    if (!boxes.invoice.list.length) { boxes.invoice.wrap.classList.add('bad'); return fail('Add a photo of the invoice.', boxes.invoice.wrap); }
    if (!noSlip.checked && !boxes.slip.list.length) { boxes.slip.wrap.classList.add('bad'); return fail('Add a photo of the card machine slip, or tick that there is none.', boxes.slip.wrap); }
    const el = form.elements;
    const out = {
      card_last4: el.card_last4.value,
      tx_date: el.tx_date.value,
      job_ref: el.job_ref.value,
      project: el.project.value,
      amount: el.amount.value,
      supplier: el.supplier.value,
      kind: el.kind.value,
      vehicle: el.vehicle.value,
      odo: el.odo.value,
      items: el.items.value,
      no_card_slip: noSlip.checked,
      invoice_files: boxes.invoice.list.map(f => ({ name: f.name, data: f.data })),
      slip_files: noSlip.checked ? [] : boxes.slip.list.map(f => ({ name: f.name, data: f.data })),
    };
    const btn = $('[type=submit]', form); btn.disabled = true; btn.textContent = 'Sending…';
    try {
      const res = await TF.call(form.dataset.api, 'POST', out);
      delete form.dataset.dirty;
      TF.toast(`Slip ${res.reference} submitted`, true);
      setTimeout(() => { location.href = form.dataset.done.replace('{id}', encodeURIComponent(res.id)); }, 800);
    } catch (err) {
      fail(err.message);
      btn.disabled = false; btn.textContent = 'Submit slip';
    }
  });
})();
