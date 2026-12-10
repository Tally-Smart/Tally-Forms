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
    if (res.status === 401 && !url.includes('/auth/login')) {
      const idle = !!(out.details && out.details.includes('idle'));
      if (idle) keepUnsaved();
      location.href = '/admin/login?' + (idle ? 'idle=1&' : '') + 'next=' + encodeURIComponent(location.pathname + location.search);
      throw new Error('Please sign in');
    }
    if (!res.ok) throw new Error((out.error || 'Something went wrong') + (out.details && out.details.length ? ': ' + out.details.join('; ') : ''));
    return out;
  }

  function finish(el, out) {
    const done = el.dataset.done && out && out.id ? el.dataset.done.replace('{id}', encodeURIComponent(out.id)) : el.dataset.done;
    if (el.dataset.ok) toast(out && out.total !== undefined ? `${el.dataset.ok}: ${out.sent} of ${out.total}` : el.dataset.ok, true);
    if (done === 'reload') setTimeout(() => location.reload(), el.dataset.ok ? 700 : 0);
    else if (done) location.href = done;
  }

  // Filter and Sort dropdowns on the Submissions list apply as soon as a choice is made (back to page 1).
  $$('select[data-autosubmit]').forEach(sel => sel.addEventListener('change', () => sel.form && sel.form.submit()));

  // <form data-api="/api/..." data-method data-done data-ok>
  // A submit button can carry its own data-api / data-confirm / data-ok / data-done.
  $$('form[data-api]:not([data-custom])').forEach(form => form.addEventListener('submit', async e => {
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

  // ---------------------------------------------------------------- idle sign-out
  // After SESSION_IDLE_MINUTES (default 5) without a key press, click, scroll or mouse movement in
  // any open backend tab, the user is signed out. A warning with a countdown shows for the last
  // minute. Unsaved edits in a form on the page are kept in this tab and put back after signing in.
  const idleMinutes = Number(document.body.dataset.idleMinutes || 0);
  const DRAFT_KEY = 'tf_unsaved:' + location.pathname + location.search;
  const draftForms = () => $$('form[data-api]').filter(f => !f.closest('.login'));
  const keepable = el => el.name && !el.disabled && !['password', 'file', 'submit', 'button', 'hidden'].includes(el.type);

  draftForms().forEach(f => ['input', 'change'].forEach(ev => f.addEventListener(ev, () => { f.dataset.dirty = '1'; })));

  function keepUnsaved() {
    const forms = draftForms()
      .map((f, i) => f.dataset.dirty ? { i, fields: [...f.elements].filter(keepable).map(el => (el.type === 'radio' || el.type === 'checkbox') ? el.checked : el.value) } : null)
      .filter(Boolean);
    try { if (forms.length) sessionStorage.setItem(DRAFT_KEY, JSON.stringify(forms)); } catch { /* storage full or blocked */ }
    window.dispatchEvent(new CustomEvent('tf:keep-unsaved')); // page scripts keep what plain fields can't (e.g. screenshots)
  }

  (function restoreUnsaved() {
    let saved = null;
    try { saved = JSON.parse(sessionStorage.getItem(DRAFT_KEY) || 'null'); sessionStorage.removeItem(DRAFT_KEY); } catch { /* ignore */ }
    if (!saved || !idleMinutes) return;
    const forms = draftForms();
    let restored = false;
    saved.forEach(({ i, fields }) => {
      const f = forms[i]; if (!f) return;
      const els = [...f.elements].filter(keepable);
      if (els.length !== fields.length) return; // the page changed shape; don't guess
      els.forEach((el, k) => { if (el.type === 'radio' || el.type === 'checkbox') el.checked = !!fields[k]; else el.value = fields[k]; });
      f.dataset.dirty = '1';
      f.dispatchEvent(new Event('input', { bubbles: true }));
      restored = true;
    });
    if (restored) setTimeout(() => toast('Your unsaved changes were put back. Remember to save them.', true), 300);
  })();

  if (idleMinutes > 0) {
    const LIMIT = idleMinutes * 60000;
    const WARN = Math.min(60000, LIMIT / 2);
    const PING_EVERY = 30000;
    const ACT = 'tf_last_activity', PING = 'tf_last_ping';
    const read = k => { try { return Number(localStorage.getItem(k)) || 0; } catch { return 0; } };
    const write = (k, v) => { try { localStorage.setItem(k, String(v)); } catch { /* private mode */ } };
    let mine = Date.now(), pinged = Date.now(), leaving = false, box = null;
    const title = document.title;
    write(ACT, mine); write(PING, pinged); // loading this page was activity

    // Activity in any open backend tab keeps all of them signed in.
    const lastActivity = () => Math.max(mine, read(ACT));

    const signOut = () => {
      if (leaving) return;
      leaving = true;
      keepUnsaved();
      const go = () => { location.href = '/admin/login?idle=1&next=' + encodeURIComponent(location.pathname + location.search); };
      fetch('/api/auth/logout', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ reason: 'idle' }) }).then(go, go);
    };

    // Tell the server we're still here (it ends sign-ins it hasn't heard from in time).
    const ping = () => {
      pinged = Date.now(); write(PING, pinged);
      fetch('/api/auth/ping', { method: 'POST' }).then(r => { if (r.status === 401) signOut(); }, () => { /* offline: tries again on the next activity */ });
    };

    const warning = msLeft => {
      if (!box) {
        box = document.createElement('div');
        box.className = 'idle-warn';
        box.innerHTML = '<div class="idle-box" role="alertdialog" aria-modal="true" aria-labelledby="idle-h" aria-describedby="idle-p">' +
          '<h2 id="idle-h">Are you still there?</h2>' +
          '<p id="idle-p">You will be signed out in <b class="idle-left"></b> because nothing has happened for a while. ' +
          'Anything you have not saved on this page will be kept and put back when you sign in again.</p>' +
          '<button type="button" class="btn btn-primary">Stay signed in</button></div>';
        document.body.append(box);
        $('button', box).focus();
      }
      const s = Math.max(0, Math.ceil(msLeft / 1000));
      const left = Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
      $('.idle-left', box).textContent = left;
      document.title = '(' + left + ') Signing out – Tally Forms';
    };

    const tick = () => {
      if (leaving) return;
      const idle = Date.now() - lastActivity();
      if (idle >= LIMIT) return signOut();
      if (idle >= LIMIT - WARN) return warning(LIMIT - idle);
      if (box) { box.remove(); box = null; document.title = title; }
    };

    const activity = () => {
      if (leaving) return;
      const now = Date.now();
      if (now - mine < 1000) return;
      mine = now; write(ACT, now);
      if (now - Math.max(pinged, read(PING)) >= PING_EVERY) ping();
      tick();
    };

    ['mousedown', 'mousemove', 'keydown', 'wheel', 'scroll', 'touchstart', 'input'].forEach(ev => window.addEventListener(ev, activity, { capture: true, passive: true }));
    document.addEventListener('visibilitychange', () => { if (!document.hidden) tick(); });
    setInterval(tick, 1000);
  }

  window.TF = { call, toast, finish };

  // Whole table row opens the submission
  $$('tr[data-href]').forEach(tr => tr.addEventListener('click', e => { if (!e.target.closest('a,button,select,input,label')) location.href = tr.dataset.href; }));
})();
