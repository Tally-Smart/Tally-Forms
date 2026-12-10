/* Settings page: appearance (light/dark) and clearing submissions by date range. */
(function () {
  const $ = (s, r = document) => r.querySelector(s);
  const { call, toast } = window.TF;

  // ---------------------------------------------------------------- appearance
  const KEY = 'tf_theme';
  const media = matchMedia('(prefers-color-scheme: dark)');
  const stored = () => { try { return localStorage.getItem(KEY) || 'light'; } catch { return 'light'; } };
  const apply = pick => { document.documentElement.dataset.theme = pick === 'system' ? (media.matches ? 'dark' : 'light') : pick; };
  const pickBox = $('[data-theme-pick]');
  if (pickBox) {
    const current = pickBox.querySelector(`input[value="${stored()}"]`);
    if (current) current.checked = true;
    pickBox.addEventListener('change', e => {
      const v = e.target.value;
      try { localStorage.setItem(KEY, v); } catch { /* private mode: applies to this page only */ }
      apply(v);
    });
  }
  media.addEventListener('change', () => { if (stored() === 'system') apply('system'); });

  // ---------------------------------------------------------------- clear submissions
  const rangeForm = $('#clear-form'), box = $('#clear-confirm'), authForm = $('#clear-auth');
  if (!rangeForm) return;
  let checked = null; // { from, to, total }

  const fmt = d => new Date(d + 'T12:00:00').toLocaleDateString('en-ZA', { day: 'numeric', month: 'long', year: 'numeric' });
  const hide = () => { box.hidden = true; checked = null; authForm.reset(); $('.form-msg', authForm).textContent = ''; };
  rangeForm.addEventListener('input', hide);
  box.querySelector('[data-cancel]').addEventListener('click', hide);

  rangeForm.addEventListener('submit', async e => {
    e.preventDefault();
    const msg = $('.form-msg', rangeForm); msg.textContent = '';
    const from = rangeForm.from.value, to = rangeForm.to.value;
    hide();
    try {
      const out = await call('/api/admin/settings/clear/preview', 'POST', { from, to });
      if (!out.total) { msg.textContent = `No submissions were made from ${fmt(from)} to ${fmt(to)}. Nothing to delete.`; return; }
      checked = { from, to, total: out.total };
      $('.confirm-what', box).textContent = `${out.total} submission${out.total === 1 ? '' : 's'} made from ${fmt(from)} to ${fmt(to)} will be deleted permanently:`;
      const list = $('.confirm-list', box); list.textContent = '';
      out.byForm.forEach(f => { const li = document.createElement('li'); li.textContent = `${f.title}: ${f.n}`; list.append(li); });
      $('[data-go]', box).textContent = `Delete ${out.total} submission${out.total === 1 ? '' : 's'}`;
      box.hidden = false;
      authForm.password.focus();
    } catch (err) { msg.textContent = err.message; }
  });

  authForm.addEventListener('submit', async e => {
    e.preventDefault();
    if (!checked) return;
    const msg = $('.form-msg', authForm); msg.textContent = '';
    const btns = [...authForm.querySelectorAll('button')]; btns.forEach(b => { b.disabled = true; });
    try {
      const out = await call('/api/admin/settings/clear', 'POST', { ...checked, expected: checked.total, password: authForm.password.value });
      toast(`Deleted ${out.deleted} submission${out.deleted === 1 ? '' : 's'}`, true);
      setTimeout(() => location.reload(), 900);
    } catch (err) {
      msg.textContent = err.message;
      authForm.password.value = ''; authForm.password.focus();
    } finally { btns.forEach(b => { b.disabled = false; }); }
  });
})();
