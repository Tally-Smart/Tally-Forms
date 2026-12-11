// Applies the Light/Dark choice from Settings before the page is drawn, so there is no white flash.
(function () {
  var t = 'light';
  try { t = localStorage.getItem('tf_theme') || 'light'; } catch (e) { /* private mode */ }
  if (t === 'system') t = matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  document.documentElement.dataset.theme = t;
})();
