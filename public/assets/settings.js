/* Settings page: appearance (light/dark). */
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
})();
