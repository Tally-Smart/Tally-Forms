/* Tally Smart Portal: project search box shared by the Credit card slip / claim form and the Overtime form.
   Searches open Projects & small jobs (data-projects on the menu), loosely; picking one fills the hidden
   TALQ / job number (the server looks it up again). A project typed in by hand saves no TALQ. */
(function () {
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const norm = t => String(t || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

  window.TF = window.TF || {};
  /** opts: { input, menu, jobRef, hint, off?: () => boolean } -> { close, refresh } */
  window.TF.projectCombo = function (opts) {
    const project = opts.input, menu = opts.menu, jobRef = opts.jobRef, hint = opts.hint;
    const off = opts.off || (() => false);
    let projects = [];
    try { projects = JSON.parse(menu.dataset.projects || '[]'); } catch { /* none */ }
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
    function close() { menu.hidden = true; project.setAttribute('aria-expanded', 'false'); active = -1; }
    function open() {
      if (!projects.length || off()) return;
      shown = search(project.value);
      menu.textContent = '';
      if (!shown.length) {
        const none = document.createElement('div');
        none.className = 'combo-none';
        none.textContent = 'No project matches. You can keep this name.';
        menu.append(none);
      }
      shown.forEach((p, i) => {
        const o = document.createElement('div');
        o.className = 'combo-opt'; o.setAttribute('role', 'option'); o.id = `${menu.id}-opt-${i}`;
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
    const hintText = hint ? hint.textContent : '';
    // An edited record keeps its own TALQ until the project name changes.
    const startProject = project.value, startRef = jobRef.value;
    function setProject(p) {
      if (p) {
        jobRef.value = p.job_ref || '';
        if (hint) { hint.textContent = `${p.ref} picked.`; hint.classList.add('ok'); }
      } else {
        jobRef.value = project.value === startProject ? startRef : '';
        if (hint) { hint.textContent = hintText; hint.classList.remove('ok'); }
      }
    }
    function pick(p) { project.value = p.name; setProject(p); close(); }
    const exact = () => projects.find(x => x.name.trim().toLowerCase() === project.value.trim().toLowerCase());
    project.addEventListener('input', () => { setProject(exact()); open(); });
    project.addEventListener('focus', open);
    project.addEventListener('blur', () => setTimeout(close, 120));
    project.addEventListener('keydown', e => {
      if (e.key === 'ArrowDown') { e.preventDefault(); if (menu.hidden) open(); highlight(active + 1); }
      else if (e.key === 'ArrowUp') { e.preventDefault(); highlight(active - 1); }
      else if (e.key === 'Enter' && !menu.hidden && active >= 0) { e.preventDefault(); pick(shown[active]); }
      else if (e.key === 'Escape') close();
    });
    if (exact()) setProject(exact());
    return { close, refresh: () => setProject(exact()) };
  };
})();
