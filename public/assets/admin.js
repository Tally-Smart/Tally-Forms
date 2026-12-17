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
    if (res.status === 403 && out.details && out.details.includes('password')) {
      // Password due (asked at sign-in every 30 days): choose a new one first, then come back here.
      location.href = '/admin/change-password?next=' + encodeURIComponent(location.pathname + location.search);
      throw new Error(out.error);
    }
    if (!res.ok) throw new Error((out.error || 'Something went wrong') + (out.details && out.details.length ? ': ' + out.details.join('; ') : ''));
    return out;
  }

  // A confirmation carried over from the page before (see finish()).
  try { const f = sessionStorage.getItem('tf-flash'); if (f) { sessionStorage.removeItem('tf-flash'); setTimeout(() => { if ($('#toast')) toast(f, true); }, 50); } } catch { /* blocked */ }

  function finish(el, out) {
    const done = el.dataset.done && out && out.id ? el.dataset.done.replace('{id}', encodeURIComponent(out.id)) : el.dataset.done;
    const msg = el.dataset.ok ? (out && out.total !== undefined ? `${el.dataset.ok}: ${out.sent} of ${out.total}` : el.dataset.ok) : '';
    if (done === 'reload') { if (msg) toast(msg, true); setTimeout(() => location.reload(), msg ? 700 : 0); }
    else if (done) {
      // Going to another page (e.g. back to the list after Accept): show the confirmation there.
      if (msg) try { sessionStorage.setItem('tf-flash', msg + (out && out.message ? ` ${out.message}` : '')); } catch { /* blocked */ }
      location.href = done;
    } else if (msg) toast(msg, true);
  }

  /* ---------- Developer "View as": preview the portal as another role (the server refuses changes meanwhile) ---------- */
  async function switchView(view) {
    try {
      const out = await call('/api/auth/view-as', 'POST', { view });
      location.href = out.home || '/admin/portal';
    } catch (err) { toast(err.message); }
  }
  $$('select[data-view-as]').forEach(s => s.addEventListener('change', () => switchView(s.value)));
  $$('[data-view-as-back]').forEach(b => b.addEventListener('click', () => switchView('developer')));

  /* ---------- News: opening the dropdown marks the posts shown in it as read for this person ---------- */
  $$('details[data-news-read]').forEach(d => {
    const send = () => {
      if (!d.open || d.dataset.newsSent === '1') return;
      d.dataset.newsSent = '1';
      const ids = d.dataset.newsRead.split(',').filter(Boolean);
      // Quietly: the "New" pills stay for this visit and are gone next time. Refused while previewing (View as).
      fetch('/api/admin/portal/news/read', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ids }) })
        .catch(() => { d.dataset.newsSent = ''; });
    };
    d.addEventListener('toggle', send);
    send();
  });

  /* ---------- Passwords: an eye button to show what was typed, and "confirm" boxes that must match ---------- */
  const EYE = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' +
    '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/><path class="eye-slash" d="M4 4l16 16"/></svg>';
  function addEye(input) {
    if (input.dataset.eye) return;
    input.dataset.eye = '1';
    const wrap = document.createElement('span'); wrap.className = 'pw-wrap';
    input.replaceWith(wrap); wrap.append(input);
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'pw-eye'; b.innerHTML = EYE;
    const show = on => {
      input.type = on ? 'text' : 'password';
      b.classList.toggle('on', on);
      b.setAttribute('aria-pressed', String(on));
      b.setAttribute('aria-label', on ? 'Hide password' : 'Show password'); b.title = on ? 'Hide password' : 'Show password';
    };
    show(false);
    b.addEventListener('click', e => { e.preventDefault(); show(input.type === 'password'); input.focus(); });
    if (input.form) input.form.addEventListener('reset', () => show(false));
    wrap.append(b);
  }
  function wirePasswords(root) {
    $$('input[type=password]', root).forEach(addEye);
    $$('input[data-match]', root).forEach(c => {
      const other = c.form && c.form.elements[c.dataset.match];
      if (!other || c.dataset.matchWired) return;
      c.dataset.matchWired = '1';
      const check = () => c.setCustomValidity(c.value && c.value !== other.value ? 'The two passwords do not match' : '');
      c.addEventListener('input', check); other.addEventListener('input', check);
    });
  }
  const mismatch = form => $$('input[data-match]', form).some(c => c.form.elements[c.dataset.match] && c.value !== c.form.elements[c.dataset.match].value);
  wirePasswords(document);

  // A small box asking for a new password twice (used by Reset password on the Users page).
  function askNewPassword(title) {
    return new Promise(resolve => {
      const back = document.createElement('div'); back.className = 'idle-warn';
      back.innerHTML = '<form class="idle-box pw-box stack-form" role="dialog" aria-modal="true" aria-labelledby="pw-h" novalidate>' +
        '<h2 id="pw-h"></h2>' +
        '<label class="fld"><span>New password</span><input name="next" type="password" required minlength="10" autocomplete="new-password"></label>' +
        '<label class="fld"><span>Confirm new password</span><input type="password" data-match="next" required autocomplete="new-password"></label>' +
        '<p class="hint">At least 10 characters. Type it twice to make sure it is right.</p><p class="form-msg"></p>' +
        '<div class="pw-actions"><button type="button" class="btn btn-ghost" data-cancel>Cancel</button><button type="submit" class="btn btn-primary">Set password</button></div></form>';
      const f = $('form', back);
      $('h2', f).textContent = title;
      wirePasswords(f);
      const done = v => { back.remove(); document.removeEventListener('keydown', esc, true); resolve(v); };
      const esc = e => { if (e.key === 'Escape') { e.preventDefault(); done(null); } };
      document.addEventListener('keydown', esc, true);
      back.addEventListener('mousedown', e => { if (e.target === back) done(null); });
      $('[data-cancel]', f).addEventListener('click', () => done(null));
      f.addEventListener('submit', e => {
        e.preventDefault();
        const msg = $('.form-msg', f);
        if (f.next.value.length < 10) { msg.textContent = 'The password must be at least 10 characters.'; return f.next.focus(); }
        if (mismatch(f)) { msg.textContent = 'The two passwords do not match. Type them again.'; return $('[data-match]', f).focus(); }
        done(f.next.value);
      });
      document.body.append(back);
      f.next.focus();
    });
  }

  // Filter and Sort dropdowns on the Submissions list apply as soon as a choice is made (back to page 1).
  $$('select[data-autosubmit],input[data-autosubmit]').forEach(sel => sel.addEventListener('change', () => sel.form && sel.form.submit()));

  // <form data-api="/api/..." data-method data-done data-ok>
  // A submit button can carry its own data-api / data-confirm / data-ok / data-done.
  $$('form[data-api]:not([data-custom])').forEach(form => form.addEventListener('submit', async e => {
    e.preventDefault();
    const sub = e.submitter && e.submitter.dataset.api ? e.submitter : null;
    const opts = sub || form;
    if (opts.dataset.confirm && !confirm(opts.dataset.confirm)) return;
    const msg = $('.form-msg', form); if (msg) msg.textContent = '';
    if (mismatch(form)) {
      const m = 'The two passwords do not match. Type them again.';
      if (msg) msg.textContent = m; else toast(m);
      return $('input[data-match]', form).focus();
    }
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
      const v = b.dataset.promptType === 'password' ? await askNewPassword(b.dataset.prompt) : prompt(b.dataset.prompt);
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
  // Refresh button on the top bar: reloads the page (the installed app has no browser reload button).
  $$('[data-refresh]').forEach(b => b.addEventListener('click', e => {
    e.preventDefault(); b.classList.add('spin'); location.reload();
  }));
  $$('[data-copy]').forEach(b => b.addEventListener('click', () => copy(b.dataset.copy)));

  // Pre-filled link builder on Forms & Links
  $$('.prefill').forEach(box => {
    const out = $('.pf-out', box), wa = $('.pf-wa', box), mail = $('.pf-mail', box);
    const update = () => {
      // Group company (Tally Solutions, Amabutho, TS Networking): each has its own link.
      const co = $('[data-co]', box);
      const url = new URL(co ? co.value : box.dataset.base);
      const coName = co ? co.selectedOptions[0].textContent : 'Tally Solutions';
      $$('input,select', box).forEach(i => { if (i.name && i.value.trim()) url.searchParams.set(i.name, i.value.trim()); });
      out.value = url.toString();
      const text = `Please complete the ${coName} ${box.dataset.title} form: ${out.value}`;
      wa.href = 'https://wa.me/?text=' + encodeURIComponent(text);
      mail.href = `mailto:?subject=${encodeURIComponent(coName + ' – ' + box.dataset.title)}&body=${encodeURIComponent(text)}`;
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
  const keepable = el => el.name && !el.disabled && !el.dataset.eye && !['password', 'file', 'submit', 'button', 'hidden'].includes(el.type);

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
      document.title = '(' + left + ') Signing out – Tally Smart Portal';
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

  // Rows a project manager can add and take out when reviewing (work days on a Sign-off).
  $$('[data-repeat]').forEach(box => {
    const body = $('tbody', box), tpl = $('template', box), none = $('.repeat-none', box);
    const max = Number(box.dataset.max) || 31;
    let next = body.rows.length + 1;
    const sync = () => { if (none) none.hidden = body.rows.length > 0; };
    $('[data-repeat-add]', box).addEventListener('click', () => {
      if (body.rows.length >= max) return toast(`No more than ${max} rows`);
      body.insertAdjacentHTML('beforeend', tpl.innerHTML.replace(/__N__/g, String(next++)));
      const first = $('input', body.rows[body.rows.length - 1]); if (first) first.focus();
      sync();
    });
    box.addEventListener('click', e => {
      const b = e.target.closest('[data-repeat-remove]');
      if (b) { body.deleteRow(b.closest('tr').sectionRowIndex); sync(); }
    });
  });

  window.TF = { call, toast, finish };

  // Whole table row opens the submission
  $$('tr[data-href]').forEach(tr => tr.addEventListener('click', e => { if (!e.target.closest('a,button,select,input,label')) location.href = tr.dataset.href; }));
})();
