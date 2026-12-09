/* Tally Forms backend: small helpers driven by data- attributes. */
(function () {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];

  function toast(msg, ok) {
    const t = $('#toast');
    if (!t) return alert(msg);
    t.textContent = msg; t.classList.toggle('ok', !!ok); t.classList.add('show');
    clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('show'), 3200);
  }

  async function call(url, method, body) {
    const res = await fetch(url, {
      method: method || 'POST',
      headers: body !== undefined ? { 'content-type': 'application/json' } : {},
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    const out = await res.json().catch(() => ({}));
    if (res.status === 401 && !url.includes('/auth/login')) { location.href = '/admin/login?next=' + encodeURIComponent(location.pathname + location.search); throw new Error('Please sign in'); }
    if (!res.ok) throw new Error((out.error || 'Something went wrong') + (out.details && out.details.length ? ': ' + out.details.join('; ') : ''));
    return out;
  }

  function finish(el, out) {
    const done = el.dataset.done && out && out.id ? el.dataset.done.replace('{id}', encodeURIComponent(out.id)) : el.dataset.done;
    if (el.dataset.ok) toast(out && out.total !== undefined ? `${el.dataset.ok}: ${out.sent} of ${out.total}` : el.dataset.ok, true);
    if (done === 'reload') setTimeout(() => location.reload(), el.dataset.ok ? 700 : 0);
    else if (done) location.href = done;
  }

  // <form data-api="/api/..." data-method data-done data-ok>
  // A submit button can carry its own data-api / data-confirm / data-ok / data-done.
  $$('form[data-api]').forEach(form => form.addEventListener('submit', async e => {
    e.preventDefault();
    const sub = e.submitter && e.submitter.dataset.api ? e.submitter : null;
    const opts = sub || form;
    if (opts.dataset.confirm && !confirm(opts.dataset.confirm)) return;
    const msg = $('.form-msg', form); if (msg) msg.textContent = '';
    const body = {};
    new FormData(form).forEach((v, k) => { body[k] = v; });
    const btns = $$('[type=submit]', form); btns.forEach(b => { b.disabled = true; });
    try {
      const out = await call(opts.dataset.api, form.dataset.method, body);
      if (form.hasAttribute('data-reset')) form.reset();
      finish(opts, out);
    } catch (err) {
      if (msg) { msg.textContent = err.message; msg.scrollIntoView({ behavior: 'smooth', block: 'center' }); } else toast(err.message);
    } finally { btns.forEach(b => { b.disabled = false; }); }
  }));

  // <button data-api data-method data-body data-confirm data-prompt data-prompt-key data-done data-ok>
  $$('button[data-api]:not([type=submit])').forEach(b => b.addEventListener('click', async () => {
    if (b.dataset.confirm && !confirm(b.dataset.confirm)) return;
    let body = b.dataset.body ? JSON.parse(b.dataset.body) : (b.dataset.method === 'DELETE' ? undefined : {});
    if (b.dataset.prompt) {
      const v = prompt(b.dataset.prompt);
      if (v === null) return;
      body = { ...(body || {}), [b.dataset.promptKey || 'value']: v };
    }
    b.disabled = true;
    try { finish(b, await call(b.dataset.api, b.dataset.method, body)); }
    catch (err) { toast(err.message); }
    finally { b.disabled = false; }
  }));

  async function copy(text) {
    try { await navigator.clipboard.writeText(text); }
    catch { const t = document.createElement('textarea'); t.value = text; document.body.append(t); t.select(); document.execCommand('copy'); t.remove(); }
    toast('Link copied', true);
  }
  $$('[data-copy]').forEach(b => b.addEventListener('click', () => copy(b.dataset.copy)));

  // Pre-filled link builder on Forms & links
  $$('.prefill').forEach(box => {
    const out = $('.pf-out', box), wa = $('.pf-wa', box), mail = $('.pf-mail', box);
    const update = () => {
      const url = new URL(box.dataset.base);
      $$('input,select', box).forEach(i => { if (i.name && i.value.trim()) url.searchParams.set(i.name, i.value.trim()); });
      out.value = url.toString();
      const text = `Please complete the Tally Solutions ${box.dataset.title} form: ${out.value}`;
      wa.href = 'https://wa.me/?text=' + encodeURIComponent(text);
      mail.href = `mailto:?subject=${encodeURIComponent('Tally Solutions – ' + box.dataset.title)}&body=${encodeURIComponent(text)}`;
    };
    box.addEventListener('input', update); box.addEventListener('change', update); update();
    $('.pf-copy', box).addEventListener('click', () => copy(out.value));
  });

  // Whole table row opens the submission
  $$('tr[data-href]').forEach(tr => tr.addEventListener('click', e => { if (!e.target.closest('a,button')) location.href = tr.dataset.href; }));
})();
