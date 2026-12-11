/* Manager Portal Rights: save the tick boxes, show who each card's emails go to, and change those addresses. */
(function () {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const { call, toast } = window.TF;
  const form = $('#rights-form');
  if (!form) return;

  // Default addresses for a card: the Super Manager plus every manager ticked for it (live, as boxes change).
  const superTh = $('th.mr-super[data-email]');
  const superEmail = superTh ? superTh.dataset.email : '';
  const mgrEmail = id => { const th = $(`th[data-mgr="${id}"]`); return th ? th.dataset.email : ''; };
  function defaults(card) {
    const list = superEmail ? [superEmail] : [];
    $$(`input.mr-tick[value="${card}"]:checked`).forEach(b => { const e = mgrEmail(b.dataset.mgr); if (e && !list.includes(e)) list.push(e); });
    return list;
  }
  function showMails() {
    $$('td.mr-mail[data-card]').forEach(td => {
      if (td.dataset.custom) return;
      const d = defaults(td.dataset.card);
      $('.mr-list', td).textContent = d.length ? d.join(', ') : 'Nobody ticked: goes to every manager';
    });
  }
  showMails();

  const dirty = $('.mr-dirty');
  form.addEventListener('change', e => { if (e.target.classList.contains('mr-tick')) { showMails(); dirty.hidden = false; } });

  form.addEventListener('submit', async e => {
    e.preventDefault();
    const rights = {};
    $$('input.mr-tick').forEach(b => {
      if (!rights[b.dataset.mgr]) rights[b.dataset.mgr] = [];
      if (b.checked) rights[b.dataset.mgr].push(b.value);
    });
    const btn = $('button[type=submit]', form); btn.disabled = true;
    const msg = $('.mr-save-msg', form); msg.textContent = '';
    try { await call('/api/admin/manager-rights', 'POST', { rights }); dirty.hidden = true; toast('Rights saved', true); }
    catch (err) { msg.textContent = err.message; }
    finally { btn.disabled = false; }
  });

  // Emails go to: Edit opens a box with the addresses; "Add a user" appends their address.
  $$('td.mr-mail[data-card]').forEach(td => {
    const box = $('.mr-edit', td), input = $('input[name=emails]', td), view = $('.mr-to', td), msg = $('.form-msg', td);
    const open = on => { box.hidden = !on; view.hidden = on; if (on) input.focus(); };
    $('[data-mail-edit]', td).addEventListener('click', () => { if (!input.value) input.value = defaults(td.dataset.card).join(', '); open(true); });
    $('[data-mail-cancel]', td).addEventListener('click', () => open(false));
    $('[data-add-user]', td).addEventListener('change', e => {
      const v = e.target.value; e.target.value = '';
      if (!v) return;
      const list = input.value.split(/[\s,;]+/).filter(Boolean);
      if (!list.includes(v)) list.push(v);
      input.value = list.join(', ');
    });
    async function save(emails) {
      msg.textContent = '';
      try {
        await call(`/api/admin/manager-rights/emails/${td.dataset.card}`, 'POST', { emails });
        toast(emails ? 'Email addresses saved' : 'Back to the default', true);
        setTimeout(() => location.reload(), 600);
      } catch (err) { msg.textContent = err.message; }
    }
    $('[data-mail-save]', td).addEventListener('click', () => save(input.value.trim()));
    $('[data-mail-default]', td).addEventListener('click', () => save(''));
    input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); save(input.value.trim()); } });
  });
})();
