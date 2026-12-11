/* Tally Solutions — shared form behaviour (signatures, validation, drafts) */
(function () {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];

  /* ---------- Hero network decoration (brand dashed red lines) ---------- */
  function heroNet() {
    const hero = $('.hero');
    if (!hero) return;
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('class', 'hero-net');
    svg.setAttribute('viewBox', '0 0 1200 360');
    svg.setAttribute('preserveAspectRatio', 'xMaxYMid slice');
    svg.innerHTML =
      '<g fill="none" stroke="#FF1A1A" stroke-width="1.4" stroke-dasharray="7 7" opacity=".7">' +
      '<path d="M760 70 L980 40 L1150 120 L1100 260 L900 300 L820 190 Z"/>' +
      '<path d="M980 40 L900 300 M820 190 L1150 120"/></g>' +
      '<g fill="#FF2A2A">' +
      [[760,70],[980,40],[1150,120],[1100,260],[900,300],[820,190],[955,165]].map(([x,y]) =>
        `<circle cx="${x}" cy="${y}" r="4"/><circle cx="${x}" cy="${y}" r="10" opacity=".18"/>`).join('') +
      '</g>';
    hero.prepend(svg);
  }

  /* ---------- Signature pad ---------- */
  const sigs = new Map();
  function buildSig(el) {
    if (el.dataset.ready) return;
    el.dataset.ready = 1;
    const name = el.dataset.sig, label = el.dataset.label || 'Signature';
    const req = el.hasAttribute('data-required');
    el.classList.add('field');
    el.innerHTML = `
      <div class="sig-tools">
        <span class="label">${label}${req ? '<span class="req">*</span>' : ''}</span>
        <div class="sig-mode" role="tablist" aria-label="Signature mode">
          <button type="button" class="on" data-m="draw">Draw</button>
          <button type="button" data-m="type">Type</button>
        </div>
      </div>
      <div class="sig-pad">
        <canvas aria-label="${label} drawing area"></canvas>
        <div class="line"></div><div class="x">×</div>
        <div class="ph">Sign here with your finger, stylus or mouse</div>
        <input class="typed" type="text" placeholder="Type full name" aria-label="${label} (typed)">
        <span class="sig-meta"></span>
        <button type="button" class="sig-clear">Clear</button>
      </div>
      <div class="err">A signature is required.</div>`;
    const pad = $('.sig-pad', el), cv = $('canvas', el), ctx = cv.getContext('2d');
    const typed = $('.typed', el), meta = $('.sig-meta', el);
    const state = { mode: 'draw', drawn: false, data: null };

    function size() {
      const r = pad.getBoundingClientRect(), dpr = window.devicePixelRatio || 1;
      const prev = state.drawn ? cv.toDataURL() : null;
      cv.width = r.width * dpr; cv.height = r.height * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.lineCap = ctx.lineJoin = 'round'; ctx.strokeStyle = '#09090B'; ctx.lineWidth = 3;
      if (prev) drawImage(prev);
    }
    function drawImage(url) {
      const img = new Image();
      img.onload = () => { const r = pad.getBoundingClientRect(); ctx.drawImage(img, 0, 0, r.width, r.height); };
      img.src = url;
    }
    function stamp() {
      const d = new Date();
      meta.textContent = 'Signed ' + d.toLocaleDateString('en-ZA', { day: '2-digit', month: 'short', year: 'numeric' }) +
        ' · ' + d.toLocaleTimeString('en-ZA', { hour: '2-digit', minute: '2-digit' });
    }
    function mark() {
      const signed = state.mode === 'draw' ? state.drawn : typed.value.trim().length > 1;
      pad.classList.toggle('signed', signed);
      if (signed) { el.classList.remove('invalid'); if (!meta.textContent) stamp(); } else meta.textContent = '';
      document.dispatchEvent(new Event('tally:change'));
    }
    let last = null;
    const pt = e => { const r = cv.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    cv.addEventListener('pointerdown', e => { try { cv.setPointerCapture(e.pointerId); } catch (_) {} last = pt(e); ctx.beginPath(); ctx.arc(last[0], last[1], 1.1, 0, 7); ctx.fill(); });
    cv.addEventListener('pointermove', e => {
      if (!last) return;
      const p = pt(e);
      ctx.beginPath(); ctx.moveTo(last[0], last[1]);
      ctx.quadraticCurveTo(last[0], last[1], (last[0] + p[0]) / 2, (last[1] + p[1]) / 2);
      ctx.lineTo(p[0], p[1]); ctx.stroke(); last = p;
      if (!state.drawn) { state.drawn = true; mark(); }
    });
    ['pointerup', 'pointerleave', 'pointercancel'].forEach(t => cv.addEventListener(t, () => last = null));
    typed.addEventListener('input', mark);
    $('.sig-clear', el).addEventListener('click', () => {
      ctx.clearRect(0, 0, cv.width, cv.height); state.drawn = false; typed.value = ''; mark();
    });
    $$('.sig-mode button', el).forEach(b => b.addEventListener('click', () => {
      state.mode = b.dataset.m;
      $$('.sig-mode button', el).forEach(x => x.classList.toggle('on', x === b));
      pad.classList.toggle('type-mode', state.mode === 'type');
      if (state.mode === 'type') typed.focus();
      mark();
    }));
    new ResizeObserver(size).observe(pad);

    sigs.set(el, {
      name, req,
      isSigned: () => state.mode === 'draw' ? state.drawn : typed.value.trim().length > 1,
      value: () => state.mode === 'draw'
        ? (state.drawn ? { type: 'drawn', image: cv.toDataURL('image/png') } : null)
        : (typed.value.trim() ? { type: 'typed', text: typed.value.trim() } : null),
      restore: v => {
        if (!v) return;
        if (v.type === 'typed') { $('[data-m=type]', el).click(); typed.value = v.text; }
        else { state.drawn = true; setTimeout(() => drawImage(v.image), 60); }
        mark();
      }
    });
  }

  /* ---------- Collect / validate ---------- */
  function collect(form) {
    const out = {};
    $$('input,select,textarea', form).forEach(i => {
      if (!i.name || i.classList.contains('typed') || i.classList.contains('hp')) return;
      if (i.type === 'radio') { if (i.checked) out[i.name] = i.value; return; }
      out[i.name] = i.value.trim();
    });
    $$('[data-sig]', form).forEach(el => { const s = sigs.get(el); if (s) out[s.name] = s.value(); });
    return out;
  }
  function fieldOf(input) { return input.closest('.field'); }
  function validate(form) {
    let first = null;
    $$('[required]', form).forEach(i => {
      let ok;
      if (i.type === 'radio') ok = !!form.querySelector(`[name="${i.name}"]:checked`);
      else ok = i.value.trim() !== '' && i.checkValidity();
      const f = fieldOf(i); if (f) f.classList.toggle('invalid', !ok);
      if (!ok && !first) first = f || i;
    });
    $$('[data-sig][data-required]', form).forEach(el => {
      const ok = sigs.get(el).isSigned();
      el.classList.toggle('invalid', !ok);
      if (!ok && !first) first = el;
    });
    if (first) { first.scrollIntoView({ behavior: 'smooth', block: 'center' }); const inp = first.querySelector('input,textarea,select'); if (inp && !inp.classList.contains('typed')) setTimeout(() => inp.focus({ preventScroll: true }), 350); }
    return !first;
  }
  function progress(form) {
    const bar = $('.progress');
    if (!bar) return;
    const names = new Set(); let total = 0, done = 0;
    $$('[required]', form).forEach(i => {
      if (i.type === 'radio') { if (names.has(i.name)) return; names.add(i.name); total++; if (form.querySelector(`[name="${i.name}"]:checked`)) done++; return; }
      total++; if (i.value.trim() && i.checkValidity()) done++;
    });
    $$('[data-sig][data-required]', form).forEach(el => { total++; if (sigs.get(el).isSigned()) done++; });
    if (!total) { // no required fields: measure all fields filled instead
      $$('input:not(.typed):not(.hp),textarea,select', form).forEach(i => { if (!i.name || i.type === 'radio') return; total++; if (i.value.trim()) done++; });
    }
    const pct = total ? Math.round(done / total * 100) : 0;
    $('i', bar).style.width = pct + '%';
    $('[data-p]', bar).textContent = pct + '% complete';
    $('[data-c]', bar).textContent = `${done} of ${total} ${$$('[required]', form).length ? 'required ' : ''}fields`;
  }

  function toast(msg) {
    let t = $('.toast');
    if (!t) { t = document.createElement('div'); t.className = 'toast'; document.body.appendChild(t); }
    t.textContent = msg; t.classList.add('show');
    clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('show'), 2600);
  }

  /* ---------- Section list (desktop): jump to a section, see which are done ---------- */
  function sectionNav(form) {
    const nav = $('.secnav');
    if (!nav) return;
    const secs = $$('.sec', form);
    const links = secs.map((sec, i) => {
      sec.id = sec.id || `section-${i + 1}`;
      const h = $('.sec-h', sec);
      const num = h && $('.badge', h) ? $('.badge', h).textContent.replace(/^0/, '') : String(i + 1);
      const title = h ? [...h.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join('').trim() : `Section ${i + 1}`;
      const a = document.createElement('a');
      a.href = `#${sec.id}`;
      a.innerHTML = '<span class="n"></span><span class="t"></span>';
      $('.n', a).textContent = num; $('.t', a).textContent = title;
      nav.appendChild(a);
      return a;
    });

    // A section is done when everything required in it is filled in (or, with nothing
    // required, when something has been filled in).
    const isDone = sec => {
      const req = $$('[required]', sec);
      const sigReq = $$('[data-sig][data-required]', sec);
      if (req.length || sigReq.length) {
        return req.every(i => i.type === 'radio' ? !!form.querySelector(`[name="${i.name}"]:checked`) : i.value.trim() && i.checkValidity())
          && sigReq.every(el => sigs.get(el) && sigs.get(el).isSigned());
      }
      return $$('input:not(.typed):not(.hp):not([type=radio]),textarea,select', sec).some(i => i.value.trim())
        || $$('input[type=radio]:checked', sec).length > 0
        || $$('[data-sig]', sec).some(el => sigs.get(el) && sigs.get(el).isSigned());
    };
    const update = () => secs.forEach((sec, i) => links[i].classList.toggle('done', isDone(sec)));
    form.addEventListener('input', update);
    form.addEventListener('change', update);
    document.addEventListener('tally:change', update);
    setTimeout(update, 0);

    // Highlight the section on screen.
    const seen = new Map();
    const io = new IntersectionObserver(entries => {
      entries.forEach(e => seen.set(e.target, e.isIntersecting ? e.intersectionRatio : 0));
      let best = -1, bestRatio = 0;
      secs.forEach((s, i) => { const r = seen.get(s) || 0; if (r > bestRatio) { bestRatio = r; best = i; } });
      if (best >= 0) links.forEach((a, i) => a.classList.toggle('here', i === best));
    }, { threshold: [0, .25, .5, .75, 1] });
    secs.forEach(s => io.observe(s));
  }

  /* ---------- Share a pre-filled link (technician -> client) ---------- */
  function shareButton(form, cfg) {
    const nav = $('.topbar-actions');
    if (!nav || !cfg.prefill || !cfg.prefill.length) return;
    const btn = document.createElement('button');
    btn.type = 'button'; btn.className = 'share-btn';
    btn.innerHTML = '<svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><circle cx="18" cy="5" r="3"/><circle cx="6" cy="12" r="3"/><circle cx="18" cy="19" r="3"/><path d="M8.6 13.5l6.8 4M15.4 6.5l-6.8 4"/></svg>Share link';
    nav.appendChild(btn);

    const modal = document.createElement('div');
    modal.className = 'modal'; modal.hidden = true;
    modal.innerHTML = `<div class="modal-box" role="dialog" aria-modal="true" aria-labelledby="sh-t">
      <div class="modal-h"><h2 id="sh-t">Share a pre-filled link</h2><button type="button" class="icon-btn" data-close aria-label="Close">✕</button></div>
      <p class="modal-p">Send this to the client. These job details will already be filled in for them:</p>
      <ul class="share-list"></ul>
      <input class="share-url" readonly>
      <div class="share-actions">
        <button type="button" class="btn btn-primary" data-copy>Copy link</button>
        <a class="btn btn-ghost" data-wa target="_blank" rel="noopener">WhatsApp</a>
        <a class="btn btn-ghost" data-mail>Email</a>
      </div>
      <p class="modal-note">Signatures and everything else stay blank for the client.</p></div>`;
    document.body.appendChild(modal);
    const close = () => { modal.hidden = true; };
    modal.addEventListener('click', e => { if (e.target === modal || e.target.closest('[data-close]')) close(); });
    document.addEventListener('keydown', e => { if (e.key === 'Escape') close(); });

    btn.addEventListener('click', () => {
      const url = new URL(location.origin + location.pathname);
      const list = $('.share-list', modal); list.innerHTML = '';
      cfg.prefill.forEach(p => {
        const el = form.querySelector(`[name="${CSS.escape(p.name)}"]`);
        const v = el && el.value.trim();
        if (!v) return;
        url.searchParams.set(p.name, v);
        const li = document.createElement('li');
        const b = document.createElement('span'); b.textContent = p.label;
        const s = document.createElement('b'); s.textContent = v;
        li.append(b, s); list.append(li);
      });
      if (!list.children.length) list.innerHTML = '<li class="none">Nothing filled in yet — the client gets a blank form. Fill in the job details first to pre-fill them.</li>';
      const link = url.toString();
      $('.share-url', modal).value = link;
      const co = cfg.companyName || 'Tally Solutions';
      const text = `Please complete the ${co} ${cfg.title} form: ${link}`;
      $('[data-wa]', modal).href = 'https://wa.me/?text=' + encodeURIComponent(text);
      $('[data-mail]', modal).href = `mailto:?subject=${encodeURIComponent(co + ' – ' + cfg.title)}&body=${encodeURIComponent(text)}`;
      modal.hidden = false;
    });
    $('[data-copy]', modal).addEventListener('click', async () => {
      const inp = $('.share-url', modal);
      try { await navigator.clipboard.writeText(inp.value); } catch { inp.select(); document.execCommand('copy'); }
      toast('Link copied');
    });
  }

  /* ---------- Public init ---------- */
  window.TallyForms = {
    buildSig, heroNet,
    init(opts) {
      heroNet();
      const form = $(opts.form || 'form');
      $$('[data-sig]', form).forEach(buildSig);
      // live validation clean-up
      form.addEventListener('input', e => { const f = fieldOf(e.target); if (f && e.target.checkValidity() && e.target.value.trim()) f.classList.remove('invalid'); progress(form); });
      form.addEventListener('change', () => progress(form));
      document.addEventListener('tally:change', () => progress(form));
      const pb = $('.progress');
      progress(form);
      sectionNav(form);

      // Draft
      // Each group company's copy of a form keeps its own draft (Tally Solutions keeps the old key).
      const co = (window.TALLY_FORM || {}).company;
      const key = 'tally-draft:' + opts.key + (co && co !== 'tally-solutions' ? ':' + co : '');
      const saveBtn = $('[data-save]');
      if (saveBtn) saveBtn.addEventListener('click', () => {
        localStorage.setItem(key, JSON.stringify({ at: Date.now(), data: collect(form) }));
        toast('Draft saved on this device');
      });
      // A saved draft is filled in again when the form is opened, with a bar to clear it.
      // Not when the form is opened from a pre-filled link (that is a different job),
      // and drafts older than DRAFT_DAYS are dropped.
      const DRAFT_DAYS = 7;
      const fromLink = [...new URLSearchParams(location.search).keys()].length > 0;
      const raw = localStorage.getItem(key);
      let draft = null;
      try { draft = raw ? JSON.parse(raw) : null; } catch (e) { localStorage.removeItem(key); }
      if (draft && (!draft.at || Date.now() - draft.at > DRAFT_DAYS * 86400000)) { localStorage.removeItem(key); draft = null; }
      if (draft && !fromLink) {
        try {
          const { at, data } = draft;
          if (opts.beforeRestore) opts.beforeRestore(data);
          $$('[data-sig]', form).forEach(buildSig);
          Object.entries(data).forEach(([n, v]) => {
            const sigEl = $$('[data-sig]', form).find(el => el.dataset.sig === n);
            if (sigEl) return sigs.get(sigEl).restore(v);
            $$(`[name="${n}"]`, form).forEach(i => { if (i.type === 'radio') i.checked = i.value === v; else i.value = v; });
          });
          form.dispatchEvent(new Event('change'));
          const bar = document.createElement('div');
          bar.className = 'draft-bar';
          const when = new Date(at).toLocaleString('en-ZA', { dateStyle: 'medium', timeStyle: 'short' });
          bar.innerHTML = '<span></span><button type="button" class="btn btn-ghost">Clear draft and start a new form</button>';
          $('span', bar).textContent = `Filled in from the draft you saved on this device (${when}).`;
          $('button', bar).addEventListener('click', () => { localStorage.removeItem(key); location.reload(); });
          form.before(bar);
        } catch (e) { /* ignore broken drafts */ }
      }

      // The technician's own email is remembered on this device for the next form.
      const TECH_EMAIL_KEY = 'tally-tech-email';
      const techEmail = $('[data-tech-email]', form);
      if (techEmail && !techEmail.value) { try { techEmail.value = localStorage.getItem(TECH_EMAIL_KEY) || ''; } catch (e) { /* private mode */ } }

      // Pre-filled link: ?talq_number=TALQ8250&client=Acme fills those fields in (job details only).
      const cfg = window.TALLY_FORM || null;
      const allowed = new Set((cfg && cfg.prefill || []).map(p => p.name));
      const params = new URLSearchParams(location.search);
      let filled = 0;
      params.forEach((v, n) => {
        if (!allowed.has(n)) return;
        $$(`[name="${CSS.escape(n)}"]`, form).forEach(i => {
          if (i.type === 'radio') i.checked = i.value === v; else { i.value = v.slice(0, 300); filled++; }
          i.dispatchEvent(new Event('input', { bubbles: true }));
        });
      });
      if (filled) { form.dispatchEvent(new Event('change')); setTimeout(() => toast(`${filled} job detail${filled > 1 ? 's' : ''} filled in from your link`), 400); }

      // Line under the title: "TALQ8250 · Client name", kept up to date as people type.
      const talq = form.querySelector('[name="talq_number"]');
      const subField = form.querySelector('[data-sub]');
      const subTalq = document.getElementById('tsno'), subText = document.getElementById('subtitle');
      const dot = $('.title .sub .dot');
      const showSub = () => {
        const a = talq ? talq.value.trim() : '', b = subField ? subField.value.trim() : '';
        if (subTalq) subTalq.textContent = opts.talq === 'digits' && /^\d+$/.test(a) ? 'TALQ' + a : (a === 'TBC' ? 'TALQ TBC' : a);
        if (subText) subText.textContent = b;
        if (dot) dot.style.display = a && b ? '' : 'none';
      };
      if (subField) subField.addEventListener('input', showSub);
      form.addEventListener('change', showSub);
      // TALQ quote number: "talq 8250" / "8250" -> "TALQ8250" (the server does the same).
      if (talq) {
        // talq: 'digits' (Sign-off): keep just the number, or TBC: "TALQ8250" -> "8250".
        const tidy = () => {
          const s = talq.value.replace(/[\s-]+/g, '').toUpperCase();
          if (s && opts.talq === 'digits') { const m = /^(?:TALQ)?(\d{3,7})$/.exec(s); talq.value = m ? m[1] : s; }
          else if (s) talq.value = /^\d{3,7}$/.test(s) ? 'TALQ' + s : s;
          showSub();
        };
        talq.addEventListener('input', showSub);
        talq.addEventListener('blur', () => { tidy(); talq.dispatchEvent(new Event('change', { bubbles: true })); });
        tidy();
      }
      showSub();

      // Spam trap: a field people never see. Bots tend to fill it in.
      const hp = document.createElement('input');
      Object.assign(hp, { type: 'text', name: '_website', tabIndex: -1, autocomplete: 'off', className: 'hp' });
      hp.setAttribute('aria-hidden', 'true');
      form.appendChild(hp);
      const started = Date.now();

      if (cfg) shareButton(form, cfg);

      const submitBtn = $('[type=submit]', form);
      const errBox = document.createElement('div');
      errBox.className = 'form-errors'; errBox.hidden = true;
      $('.actions', form).before(errBox);

      form.addEventListener('submit', async e => {
        e.preventDefault();
        errBox.hidden = true;
        if (!validate(form)) { toast('Please complete the highlighted fields'); return; }
        if (!cfg) { toast('This page must be opened from the forms website to submit'); return; }
        const data = collect(form);
        delete data._website;
        // Forms with more than fields (e.g. callout photos) add them to the request here.
        let extra = {};
        if (opts.extraBody) {
          try { extra = await opts.extraBody(); }
          catch (err) { toast(err.message || 'Could not prepare the form'); return; }
        }
        submitBtn.disabled = true;
        const label = submitBtn.innerHTML;
        submitBtn.textContent = 'Submitting…';
        try {
          const res = await fetch(`/api/forms/${encodeURIComponent(cfg.slug)}/submissions`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ ...extra, data, company: cfg.company, hp: hp.value, ms: Date.now() - started }),
          });
          const out = await res.json().catch(() => ({}));
          if (!res.ok) {
            errBox.innerHTML = '';
            const h = document.createElement('b'); h.textContent = out.error || 'The form could not be submitted.'; errBox.append(h);
            if (out.details && out.details.length) {
              const ul = document.createElement('ul');
              out.details.forEach(d => { const li = document.createElement('li'); li.textContent = d; ul.append(li); });
              errBox.append(ul);
            }
            errBox.hidden = false;
            errBox.scrollIntoView({ behavior: 'smooth', block: 'center' });
            return;
          }
          const ref = out.reference;
          localStorage.removeItem(key);
          if (opts.onSubmitted) { try { opts.onSubmitted(data, out); } catch (e) { /* ignore */ } }
          form.hidden = true; const side = $('.sidenav'); if (side) side.remove(); else if (pb) pb.remove();
          const layout = $('.layout'); if (layout) layout.style.gridTemplateColumns = '1fr';
          const intro = $('.intro'); if (intro) intro.hidden = true;
          const no = $('.doc-no span'); if (no && opts.refInHeader !== false) no.textContent = ref;
          const done = $('.done'); $('.ref', done).textContent = ref; done.classList.add('show');
          if (techEmail) { try { if (data.technician_email) localStorage.setItem(TECH_EMAIL_KEY, data.technician_email); } catch (e) { /* private mode */ } }
          if (out.techEmail) {
            const p = document.createElement('p');
            p.className = 'tech-copy';
            p.textContent = `A draft copy is being emailed to ${out.techEmail}. You will get the final copy once the project manager submits it.`;
            $('.ref', done).after(p);
          }
          window.scrollTo({ top: 0, behavior: 'smooth' });
        } catch (err) {
          errBox.innerHTML = '<b>No connection to the server.</b> Your answers are still here — check your signal and press Submit again. You can also Save draft.';
          errBox.hidden = false;
        } finally {
          submitBtn.disabled = false; submitBtn.innerHTML = label;
        }
      });
    }
  };
})();
