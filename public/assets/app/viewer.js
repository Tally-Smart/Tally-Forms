/* Tally Smart Portal: in-app viewer for PDFs and pictures (v0.1.84).
   In the installed app (Home Screen / desktop app) there is no browser back button, so a PDF or picture that opened
   on its own left people stuck and they had to close the portal. When the portal runs as an app, file links open
   in this viewer instead: a bar with "Back" (and Download) over the file. Back, Escape and the phone's own back
   gesture all close it and return to the same spot on the page. In a normal browser tab nothing changes. */
(function () {
  const standalone = () =>
    navigator.standalone === true ||
    ['standalone', 'fullscreen', 'minimal-ui', 'window-controls-overlay'].some((m) => window.matchMedia && matchMedia('(display-mode: ' + m + ')').matches);

  // Portal files only: links that open in a new tab, download links and PDF links under /admin/.
  function fileLink(a) {
    if (!a || !a.href || a.hasAttribute('data-no-viewer')) return null;
    let url;
    try { url = new URL(a.href, location.href); } catch (e) { return null; }
    if (url.origin !== location.origin || !url.pathname.startsWith('/admin/')) return null;
    const isFile = a.target === '_blank' || url.searchParams.has('download') || /\/pdf$/.test(url.pathname);
    return isFile ? url : null;
  }

  let box = null, blobUrl = null, open = false, task = 0;

  function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text) e.textContent = text; return e; }

  function build() {
    box = el('div', 'fv');
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-modal', 'true');
    box.innerHTML =
      '<div class="fv-bar">' +
      '<button type="button" class="fv-back" data-fv-back aria-label="Back"><svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M15 5l-7 7 7 7"/></svg><span>Back</span></button>' +
      '<b class="fv-name"></b>' +
      '<button type="button" class="fv-dl" data-fv-dl hidden><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v11M7 10l5 5 5-5M5 20h14"/></svg><span>Download</span></button>' +
      '</div><div class="fv-body"></div>';
    document.body.appendChild(box);
    box.querySelector('[data-fv-back]').addEventListener('click', () => history.back());
    box.querySelector('[data-fv-dl]').addEventListener('click', download);
  }

  let current = null; // { blob, name }

  function nameFrom(res, url) {
    const cd = res.headers.get('content-disposition') || '';
    const star = /filename\*=UTF-8''([^;]+)/i.exec(cd);
    if (star) { try { return decodeURIComponent(star[1]); } catch (e) { /* fall through */ } }
    const m = /filename="?([^";]+)"?/i.exec(cd);
    return m ? m[1] : decodeURIComponent(url.pathname.split('/').pop() || 'file');
  }

  async function download() {
    if (!current) return;
    const file = new File([current.blob], current.name, { type: current.blob.type });
    // Phones: the share sheet saves to Files / Photos or sends it on. Computers: a normal download.
    const touch = window.matchMedia && matchMedia('(pointer: coarse)').matches;
    if (touch && navigator.canShare && navigator.canShare({ files: [file] })) {
      try { await navigator.share({ files: [file], title: current.name }); } catch (e) { /* closed the share sheet */ }
      return;
    }
    const a = document.createElement('a');
    a.href = blobUrl; a.download = current.name;
    document.body.appendChild(a); a.click(); a.remove();
  }

  function clear() {
    if (blobUrl) URL.revokeObjectURL(blobUrl);
    blobUrl = null; current = null;
  }

  function msg(body, text, url) {
    body.innerHTML = '';
    const p = el('div', 'fv-msg', text);
    if (url) {
      const a = el('a', 'fv-open', 'Open it anyway');
      a.href = url.href; a.setAttribute('data-no-viewer', '');
      p.appendChild(document.createElement('br')); p.appendChild(a);
    }
    body.appendChild(p);
  }

  async function renderPdf(body, buf, my) {
    const pdfjs = await import('/assets/vendor/pdfjs/pdf.min.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc = '/assets/vendor/pdfjs/pdf.worker.min.mjs';
    const doc = await pdfjs.getDocument({ data: new Uint8Array(buf) }).promise;
    if (my !== task) return;
    body.innerHTML = '';
    const pages = el('div', 'fv-pages');
    body.appendChild(pages);
    const width = Math.min(body.clientWidth - 24, 1000);
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    for (let n = 1; n <= doc.numPages; n++) {
      const page = await doc.getPage(n);
      if (my !== task) return;
      const base = page.getViewport({ scale: 1 });
      const vp = page.getViewport({ scale: (width / base.width) * dpr });
      const c = el('canvas', 'fv-page');
      c.width = Math.floor(vp.width); c.height = Math.floor(vp.height);
      c.style.width = Math.floor(vp.width / dpr) + 'px';
      pages.appendChild(c);
      await page.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
    }
  }

  async function show(url) {
    if (!box) build();
    const my = ++task;
    clear();
    const body = box.querySelector('.fv-body');
    const dl = box.querySelector('[data-fv-dl]');
    dl.hidden = true;
    box.querySelector('.fv-name').textContent = '';
    msg(body, 'Opening…');
    box.classList.add('on');
    document.documentElement.classList.add('fv-open-page');
    if (!open) { open = true; history.pushState({ fv: 1 }, ''); }
    box.querySelector('[data-fv-back]').focus();

    const fetchUrl = new URL(url.href);
    fetchUrl.searchParams.delete('download');
    let res;
    try { res = await fetch(fetchUrl.href, { credentials: 'same-origin' }); } catch (e) { if (my === task) msg(body, 'Could not open the file. Check your connection and try again.'); return; }
    if (my !== task) return;
    const type = (res.headers.get('content-type') || '').toLowerCase();
    if (!res.ok || type.startsWith('text/html')) {
      // Signed out (login page) or not a file after all: go there like a normal link.
      close(true); location.href = url.href; return;
    }
    const blob = await res.blob();
    if (my !== task) return;
    current = { blob, name: nameFrom(res, url) };
    blobUrl = URL.createObjectURL(blob);
    box.querySelector('.fv-name').textContent = current.name;
    dl.hidden = false;

    if (type.startsWith('image/')) {
      body.innerHTML = '';
      const img = el('img', 'fv-img');
      img.alt = current.name; img.src = blobUrl;
      body.appendChild(img);
    } else if (type.includes('pdf')) {
      try { await renderPdf(body, await blob.arrayBuffer(), my); }
      catch (e) { if (my === task) msg(body, 'This PDF could not be shown here. Use Download to save it.'); }
    } else {
      msg(body, 'This file can’t be previewed here. Use Download to save it.');
    }
  }

  // fromHistory: the back step already happened (back gesture / Back button), so only hide the viewer.
  function close(fromHistory) {
    if (!open) return;
    open = false; task++;
    box.classList.remove('on');
    document.documentElement.classList.remove('fv-open-page');
    box.querySelector('.fv-body').innerHTML = '';
    clear();
    if (!fromHistory && history.state && history.state.fv) history.back();
  }

  window.addEventListener('popstate', () => { if (open) close(true); });
  document.addEventListener('keydown', (e) => { if (open && e.key === 'Escape') history.back(); });

  document.addEventListener('click', (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
    if (!standalone()) return;
    const a = e.target.closest && e.target.closest('a[href]');
    const url = fileLink(a);
    if (!url) return;
    e.preventDefault();
    show(url);
  });

  // A page reloaded while the viewer was open still has our history entry: step off it so Back works normally.
  if (history.state && history.state.fv) history.replaceState(null, '');
})();
