/* Tally Smart Portal: pick a person in the Technician / Trainer boxes of the forms (v0.1.117).
   When the form is opened by someone signed in to the portal, the names of everyone with a portal login
   (Tally employees and service providers) are offered as you type, so a service provider can pick
   themselves exactly and the submission shows under their Submissions. Any other name can still be typed.
   Not signed in: nothing is loaded and the boxes stay plain text boxes. */
(function () {
  const FIELDS = ['technician_name', 'trainer_name', 'training_given_by'];
  function attach(names) {
    if (!names.length) return;
    const list = document.createElement('datalist');
    list.id = 'tf-people';
    names.forEach(n => { const o = document.createElement('option'); o.value = n; list.append(o); });
    document.body.append(list);
    const hook = () => FIELDS.forEach(f => document.querySelectorAll(`input[name="${f}"]`).forEach(i => {
      if (i.getAttribute('list')) return;
      i.setAttribute('list', list.id);
      i.setAttribute('autocomplete', 'off');
    }));
    hook();
    // The site report editor draws its boxes later; hook those too.
    new MutationObserver(hook).observe(document.body, { childList: true, subtree: true });
  }
  function load() {
    fetch('/api/people', { credentials: 'same-origin', headers: { accept: 'application/json' } })
      .then(r => (r.ok ? r.json() : { names: [] }))
      .then(d => attach(Array.isArray(d.names) ? d.names : []))
      .catch(() => { /* offline or signed out: plain text boxes */ });
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', load); else load();
})();
