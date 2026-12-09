/* Tally Forms: installable app. Registers the service worker, shows an "Install app" button when the browser allows it,
   and makes [data-share] buttons share a link (share sheet on phones, copy to clipboard on computers). */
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

  function flash(btn, text) {
    if (!btn.dataset.label) btn.dataset.label = btn.textContent;
    btn.textContent = text;
    clearTimeout(btn._t);
    btn._t = setTimeout(() => { btn.textContent = btn.dataset.label; }, 2500);
  }

  async function copy(text) {
    if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text);
    const ta = document.createElement('textarea');
    ta.value = text; ta.setAttribute('readonly', ''); ta.style.position = 'fixed'; ta.style.opacity = '0';
    document.body.appendChild(ta); ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    if (!ok) throw new Error('copy failed');
  }

  document.addEventListener('click', async (e) => {
    const btn = e.target.closest && e.target.closest('[data-share]');
    if (!btn) return;
    const url = new URL(btn.dataset.share || location.pathname, location.origin).href;
    const title = btn.dataset.shareTitle || document.title;
    // Phones and tablets get their share sheet (WhatsApp, email, ...). Computers copy the link.
    const touch = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
    if (touch && navigator.share) {
      try { await navigator.share({ title, url }); } catch (err) { /* closed the share sheet */ }
      return;
    }
    try { await copy(url); flash(btn, 'Link copied'); } catch (err) { window.prompt('Copy this link:', url); }
  });
})();
