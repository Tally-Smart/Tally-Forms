/* Tally Forms: installable app. Registers the service worker and shows an "Install app" button when the browser allows it. */
(function () {
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(() => {});
    });
  }

  let prompt = null;
  const buttons = () => Array.from(document.querySelectorAll('[data-install]'));
  const show = (on) => buttons().forEach((b) => { b.hidden = !on; });

  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    prompt = e;
    show(true);
  });
  window.addEventListener('appinstalled', () => { prompt = null; show(false); });

  document.addEventListener('click', async (e) => {
    const btn = e.target.closest && e.target.closest('[data-install]');
    if (!btn || !prompt) return;
    const p = prompt;
    prompt = null;
    show(false);
    await p.prompt();
  });
})();
