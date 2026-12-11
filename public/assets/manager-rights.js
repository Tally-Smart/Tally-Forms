/* Manager Portal Rights: tick boxes per Portal Admin, and who each card's emails go to. Saved together. */
(function () {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const { call, toast } = window.TF;
  const form = $('#rights-form');
  if (!form) return;
  const dirty = $('.mr-dirty');
  const changed = () => { dirty.hidden = false; };

  const cell = card => $(`td.mr-mail[data-card="${card}"]`);
  const ids = td => $$('.mr-chip', td).map(c => c.dataset.user);
  const showNone = td => { $('.mr-none', td).hidden = ids(td).length > 0; };

  function addChip(td, id, name, email) {
    if (!td || ids(td).includes(id)) return;
    const chip = document.createElement('span');
    chip.className = 'mr-chip'; chip.dataset.user = id; chip.title = email;
    chip.textContent = name;
    const x = document.createElement('button');
    x.type = 'button'; x.className = 'mr-x'; x.dataset.remove = ''; x.textContent = '×';
    x.setAttribute('aria-label', `Stop emailing ${name}`);
    chip.append(x);
    $('.mr-chips', td).insertBefore(chip, $('.mr-none', td));
    showNone(td);
  }
  function removeChip(td, id) {
    const c = td && $(`.mr-chip[data-user="${id}"]`, td);
    if (c) c.remove();
    if (td) showNone(td);
  }

  // Ticking a Portal Admin for a card adds their email; unticking takes it away (they lose the card).
  form.addEventListener('change', e => {
    const b = e.target;
    if (!b.classList.contains('mr-tick')) return;
    const th = $(`th[data-mgr="${b.dataset.mgr}"]`);
    const td = cell(b.value);
    if (b.checked) addChip(td, b.dataset.mgr, th.dataset.name, th.dataset.email);
    else removeChip(td, b.dataset.mgr);
    changed();
  });

  // × takes someone off the card's emails.
  form.addEventListener('click', e => {
    const x = e.target.closest('[data-remove]');
    if (!x) return;
    const td = x.closest('td.mr-mail');
    removeChip(td, x.closest('.mr-chip').dataset.user);
    changed();
  });

  // Add a user: a small button that opens the list of users.
  $$('td.mr-mail[data-card]').forEach(td => {
    const btn = $('[data-add]', td), pick = $('[data-pick]', td);
    btn.addEventListener('click', () => {
      const have = ids(td);
      $$('option', pick).forEach(o => { if (o.value) o.hidden = have.includes(o.value); });
      btn.hidden = true; pick.hidden = false; pick.value = ''; pick.focus();
    });
    const close = () => { pick.hidden = true; btn.hidden = false; };
    pick.addEventListener('change', () => {
      const o = pick.selectedOptions[0];
      if (o && o.value) { addChip(td, o.value, o.dataset.name, o.dataset.email); changed(); }
      close();
    });
    pick.addEventListener('blur', close);
    pick.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });
  });

  form.addEventListener('submit', async e => {
    e.preventDefault();
    const rights = {};
    $$('input.mr-tick').forEach(b => {
      if (!rights[b.dataset.mgr]) rights[b.dataset.mgr] = [];
      if (b.checked) rights[b.dataset.mgr].push(b.value);
    });
    const recipients = {};
    $$('td.mr-mail[data-card]').forEach(td => { recipients[td.dataset.card] = ids(td); });
    const btn = $('button[type=submit]', form); btn.disabled = true;
    const msg = $('.mr-save-msg', form); msg.textContent = '';
    try { await call('/api/admin/manager-rights', 'POST', { rights, recipients }); dirty.hidden = true; toast('Rights saved', true); }
    catch (err) { msg.textContent = err.message; }
    finally { btn.disabled = false; }
  });
})();
