/* Tally Solutions — Site Report: drawings, photos pinned on them, saved as you go */
(function () {
  'use strict';
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const SLUG = 'site-report';
  // Only in the backend (signed in). tech: a technician's own report (Submit sends a first draft,
  // and they can keep changing it until the final submit); pm: a project manager (Final submit).
  const CFG = window.TALLY_FORM || {};
  const PM = CFG.mode === 'pm';
  const PHOTO_MAX = 1600; // longest side of a photo, px
  const DRAWING_MAX = 3600; // longest side of a drawing page, px
  const PIN_ICON = '<svg width="14" height="14" viewBox="0 0 24 24" fill="currentColor"><path d="M12 2a7 7 0 0 0-7 7c0 5.2 7 13 7 13s7-7.8 7-13a7 7 0 0 0-7-7zm0 9.6A2.6 2.6 0 1 1 12 6.4a2.6 2.6 0 0 1 0 5.2z"/></svg>';

  function toast(msg) {
    let t = $('.toast');
    if (!t) { t = document.createElement('div'); t.className = 'toast'; document.body.appendChild(t); }
    t.textContent = msg; t.classList.add('show');
    clearTimeout(t._h); t._h = setTimeout(() => t.classList.remove('show'), 2800);
  }
  const letter = i => { let s = '', n = i; do { s = String.fromCharCode(65 + (n % 26)) + s; n = Math.floor(n / 26) - 1; } while (n >= 0); return s; };
  const today = () => { const d = new Date(); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 10); };
  const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };

  async function api(method, url, body, type) {
    const opts = { method, headers: {} };
    if (body instanceof Blob) { opts.body = body; opts.headers['content-type'] = type || body.type; }
    else if (body !== undefined) { opts.body = JSON.stringify(body); opts.headers['content-type'] = 'application/json'; }
    let res;
    try { res = await fetch(url, opts); } catch (e) { const err = new Error('No connection to the server'); err.offline = true; throw err; }
    const out = await res.json().catch(() => ({}));
    if (res.status === 401 && !url.startsWith('/api/auth/login')) {
      // Signed out (e.g. after 5 minutes without activity). Nothing on screen is lost: saving and
      // uploads wait, and carry on as soon as they sign in again here.
      signedOut(out.details && out.details.includes('idle'));
      const err = new Error('Signed out. Sign in again to carry on.'); err.auth = true; err.status = 401; throw err;
    }
    if (!res.ok) { const err = new Error(out.error || `The server said ${res.status}`); err.details = out.details; err.status = res.status; throw err; }
    return out;
  }

  /* ---------- Signed out: sign in again on this page, without losing anything ---------- */
  let authBox = null, needAuth = false;
  function signedOut(idle) {
    needAuth = true; showState();
    if (authBox) return;
    authBox = el('div', 'auth-wrap');
    authBox.innerHTML = '<form class="auth-box" novalidate><h2>Sign in again</h2><p></p>' +
      '<label class="field"><span>Email</span><input class="input" name="email" type="email" autocomplete="username" required></label>' +
      '<label class="field"><span>Password</span><input class="input" name="password" type="password" autocomplete="current-password" required></label>' +
      '<div class="form-errors" hidden></div><button type="submit" class="btn btn-primary">Sign in and carry on</button></form>';
    $('p', authBox).textContent = (idle ? 'You were signed out because nothing happened for a while. ' : 'You are signed out. ') +
      'Your report is safe: anything not saved yet stays on this screen and is saved once you sign in.';
    const f = $('form', authBox);
    // Eye button to show/hide the password.
    const pw = f.password, wrap = el('span', 'pw-wrap'), eye = el('button', 'pw-eye');
    pw.replaceWith(wrap); wrap.append(pw, eye);
    eye.type = 'button';
    eye.innerHTML = '<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">' +
      '<path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/><path class="eye-slash" d="M4 4l16 16"/></svg>';
    const showPw = on => { pw.type = on ? 'text' : 'password'; eye.classList.toggle('on', on); eye.setAttribute('aria-pressed', String(on)); eye.setAttribute('aria-label', on ? 'Hide password' : 'Show password'); eye.title = on ? 'Hide password' : 'Show password'; };
    showPw(false);
    eye.addEventListener('click', () => { showPw(pw.type === 'password'); pw.focus(); });
    if (CFG.email) f.email.value = CFG.email;
    f.addEventListener('submit', async e => {
      e.preventDefault();
      const box = $('.form-errors', f); box.hidden = true;
      const btn = $('button', f); btn.disabled = true;
      try {
        const out = await api('POST', '/api/auth/login', { email: f.email.value.trim(), password: f.password.value });
        // Password due (every 30 days): choose a new one right here, so nothing on screen is lost.
        if (out.mustChangePassword) return newPassword(f.password.value);
        carryOn('Signed in again');
      } catch (err) {
        box.textContent = err.offline ? 'No connection to the server. Try again when you have signal.' : err.message; box.hidden = false;
      } finally { btn.disabled = false; }
    });
    document.body.append(authBox);
    setTimeout(() => (f.email.value ? f.password : f.email).focus(), 50);
  }

  function carryOn(msg) {
    if (authBox) authBox.remove();
    authBox = null; needAuth = false; lastPing = Date.now();
    toast(msg);
    if (S.id) { dirty = true; save(); pumpUploads(); } else showState();
  }

  /** Signed in again but the password is due: new password + confirm in the same box, then carry on saving. */
  function newPassword(current) {
    authBox.innerHTML = '<form class="auth-box" novalidate><h2>Choose a new password</h2>' +
      '<p>Your password is due for a change (every 30 days). Choose a new one to carry on. Your report is safe and is saved as soon as you are done.</p>' +
      '<label class="field"><span>New password</span><input class="input" name="next" type="password" autocomplete="new-password" minlength="10" required></label>' +
      '<label class="field"><span>Confirm new password</span><input class="input" name="confirm" type="password" autocomplete="new-password" required></label>' +
      '<p class="muted small">At least 10 characters, different from your current password.</p>' +
      '<div class="form-errors" hidden></div><button type="submit" class="btn btn-primary">Change password and carry on</button></form>';
    const f = $('form', authBox);
    f.addEventListener('submit', async e => {
      e.preventDefault();
      const box = $('.form-errors', f); box.hidden = true;
      const fail = m => { box.textContent = m; box.hidden = false; };
      if (f.next.value.length < 10) return fail('The new password must be at least 10 characters.');
      if (f.next.value !== f.confirm.value) return fail('The two passwords do not match. Type them again.');
      const btn = $('button', f); btn.disabled = true;
      try {
        const out = await api('POST', '/api/auth/password', { current, next: f.next.value });
        carryOn('Password changed. ' + (out.message || ''));
      } catch (err) {
        fail(err.offline ? 'No connection to the server. Try again when you have signal.' : err.message);
      } finally { btn.disabled = false; }
    });
    setTimeout(() => f.next.focus(), 50);
  }

  // While someone is using the page, tell the server now and then, so they stay signed in.
  let lastPing = Date.now();
  ['pointerdown', 'keydown', 'input'].forEach(t => document.addEventListener(t, () => {
    if (needAuth || Date.now() - lastPing < 60000) return;
    lastPing = Date.now();
    api('POST', '/api/auth/ping').catch(() => { /* offline or signed out: handled */ });
  }, { passive: true }));

  /* ---------- Pictures: shrink before upload ---------- */
  async function decode(file) {
    if (window.createImageBitmap) {
      try { return await createImageBitmap(file, { imageOrientation: 'from-image' }); } catch (e) { /* fall back */ }
    }
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('This picture could not be opened'));
      img.src = URL.createObjectURL(file);
    });
  }
  function canvasBlob(canvas, quality) {
    return new Promise((resolve, reject) => canvas.toBlob(b => b ? resolve(b) : reject(new Error('Could not prepare the picture')), 'image/jpeg', quality));
  }
  async function shrink(file, max, quality) {
    const img = await decode(file);
    const w0 = img.width, h0 = img.height;
    const s = Math.min(1, max / Math.max(w0, h0));
    const w = Math.max(1, Math.round(w0 * s)), h = Math.max(1, Math.round(h0 * s));
    const c = document.createElement('canvas'); c.width = w; c.height = h;
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, w, h);
    ctx.drawImage(img, 0, 0, w, h);
    if (img.close) img.close();
    return { blob: await canvasBlob(c, quality), width: w, height: h };
  }
  let pdfjs = null;
  async function pdfPages(file, room, onPage) {
    if (!pdfjs) {
      pdfjs = await import('/assets/vendor/pdfjs/pdf.min.mjs');
      pdfjs.GlobalWorkerOptions.workerSrc = '/assets/vendor/pdfjs/pdf.worker.min.mjs';
    }
    const doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
    const n = Math.min(doc.numPages, room);
    for (let i = 1; i <= n; i++) {
      const page = await doc.getPage(i);
      const v1 = page.getViewport({ scale: 1 });
      const scale = DRAWING_MAX / Math.max(v1.width, v1.height);
      const v = page.getViewport({ scale });
      const c = document.createElement('canvas'); c.width = Math.round(v.width); c.height = Math.round(v.height);
      const ctx = c.getContext('2d'); ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
      await page.render({ canvasContext: ctx, viewport: v }).promise;
      await onPage({ blob: await canvasBlob(c, 0.85), width: c.width, height: c.height }, i, doc.numPages);
      c.width = c.height = 0; page.cleanup();
    }
    const skipped = doc.numPages - n;
    await doc.destroy();
    return skipped;
  }

  /* ---------- When and where a photo was taken ---------- */
  // From the photo's own EXIF data where it has it (cameras, Android). iPhones and most browsers
  // strip the location from photos picked in a web page, so then the phone's own GPS is used, but
  // only for a photo just taken: an old photo from the gallery gets no location rather than a wrong one.
  async function readExif(file) {
    try {
      const v = new DataView(await file.slice(0, 256 * 1024).arrayBuffer());
      if (v.getUint16(0) !== 0xFFD8) return null; // JPEG only
      let off = 2;
      while (off + 10 < v.byteLength) {
        const marker = v.getUint16(off);
        if ((marker & 0xFF00) !== 0xFF00 || marker === 0xFFDA) return null;
        const len = v.getUint16(off + 2);
        if (marker === 0xFFE1 && v.getUint32(off + 4) === 0x45786966) return parseTiff(v, off + 10);
        off += 2 + len;
      }
    } catch (e) { /* not readable: no stamp from the photo */ }
    return null;
  }
  function parseTiff(v, t) {
    const le = v.getUint16(t) === 0x4949;
    const u16 = o => v.getUint16(t + o, le), u32 = o => v.getUint32(t + o, le);
    const SIZE = { 1: 1, 2: 1, 3: 2, 4: 4, 5: 8, 7: 1, 9: 4, 10: 8 };
    const ifd = o => {
      const tags = {}, n = u16(o);
      for (let i = 0; i < n; i++) {
        const e = o + 2 + i * 12, type = u16(e + 2), count = u32(e + 4);
        tags[u16(e)] = { type, count, at: (SIZE[type] || 1) * count > 4 ? u32(e + 8) : e + 8 };
      }
      return tags;
    };
    const text = tag => { if (!tag) return ''; let s = ''; for (let i = 0; i < tag.count; i++) { const c = v.getUint8(t + tag.at + i); if (!c) break; s += String.fromCharCode(c); } return s; };
    const rat = o => { const d = u32(o + 4); return d ? u32(o) / d : NaN; };
    const out = {};
    const ifd0 = ifd(u32(4));
    const exif = ifd0[0x8769] ? ifd(u32(ifd0[0x8769].at)) : {};
    const when = text(exif[0x9003]) || text(exif[0x9004]) || text(ifd0[0x0132]);
    const m = /^(\d{4}):(\d\d):(\d\d) (\d\d):(\d\d):(\d\d)/.exec(when);
    if (m && m[1] !== '0000') {
      const zone = text(exif[0x9011]) || text(exif[0x9010]);
      const d = /^[+-]\d\d:\d\d$/.test(zone)
        ? new Date(`${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}${zone}`)
        : new Date(+m[1], +m[2] - 1, +m[3], +m[4], +m[5], +m[6]); // no zone: the phone's own time
      if (!isNaN(d)) out.time = d;
    }
    if (ifd0[0x8825]) {
      const g = ifd(u32(ifd0[0x8825].at));
      const dms = tag => tag && tag.count >= 3 ? rat(tag.at) + rat(tag.at + 8) / 60 + rat(tag.at + 16) / 3600 : NaN;
      let lat = dms(g[2]), lng = dms(g[4]);
      if (text(g[1]) === 'S') lat = -lat;
      if (text(g[3]) === 'W') lng = -lng;
      if (isFinite(lat) && isFinite(lng) && !(lat === 0 && lng === 0)) { out.lat = lat; out.lng = lng; }
    }
    return out;
  }

  let geoP = null, geoAt = 0;
  // Ask for the position as soon as they reach for the camera, so it is ready when the photo is.
  function startGeo() {
    if (!navigator.geolocation || (geoP && Date.now() - geoAt < 30000)) return;
    geoAt = Date.now();
    geoP = new Promise(res => navigator.geolocation.getCurrentPosition(
      p => res({ lat: p.coords.latitude, lng: p.coords.longitude, acc: p.coords.accuracy }),
      () => res(null),
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 60000 }));
  }
  function devicePosition() {
    startGeo();
    if (!geoP) return Promise.resolve(null);
    return Promise.race([geoP, new Promise(r => setTimeout(() => r(null), 16000))]);
  }
  // fresh: taken with "Take photo", or a gallery file made in the last 30 minutes.
  async function stampFor(file, camera, addedAt) {
    const ex = (await readExif(file)) || {};
    const fresh = camera || (file.lastModified && addedAt - file.lastModified < 30 * 60000);
    const st = {};
    if (ex.time) { st.taken_at = ex.time.toISOString(); st.taken_src = 'photo'; }
    else if (fresh) { st.taken_at = new Date(camera ? addedAt : (file.lastModified || addedAt)).toISOString(); st.taken_src = 'device'; }
    else if (file.lastModified) { st.taken_at = new Date(file.lastModified).toISOString(); st.taken_src = 'file'; }
    if (ex.lat !== undefined) { st.lat = ex.lat.toFixed(6); st.lng = ex.lng.toFixed(6); st.geo_src = 'photo'; }
    else if (fresh) {
      const pos = await devicePosition();
      if (pos) { st.lat = pos.lat.toFixed(6); st.lng = pos.lng.toFixed(6); st.acc = Math.round(pos.acc); st.geo_src = 'device'; }
    }
    return st;
  }
  // As the server keeps it, for showing on the card before the upload is done.
  const asStamp = st => ({
    taken_at: st.taken_at || null, taken_source: st.taken_src || null,
    lat: st.lat !== undefined ? +st.lat : null, lng: st.lng !== undefined ? +st.lng : null,
    accuracy: st.acc !== undefined ? +st.acc : null, geo_source: st.geo_src || null,
  });
  const fmtTaken = iso => new Date(iso).toLocaleString('en-ZA', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false, timeZone: 'Africa/Johannesburg' });
  function stampLine(p, box) {
    box.innerHTML = '';
    const s = p.stamp;
    if (!s) { box.append(el('span', 'muted', 'Getting time and location…')); return; }
    box.append(el('span', '', s.taken_at ? `🕒 ${fmtTaken(s.taken_at)}` : '🕒 Time not available'));
    if (s.lat !== null && s.lng !== null) {
      const a = el('a', '', `📍 ${s.lat.toFixed(5)}, ${s.lng.toFixed(5)}${s.accuracy !== null ? ` ±${Math.round(s.accuracy)} m` : ''}`);
      a.href = `https://www.openstreetmap.org/?mlat=${s.lat.toFixed(6)}&mlon=${s.lng.toFixed(6)}#map=18/${s.lat.toFixed(6)}/${s.lng.toFixed(6)}`; a.target = '_blank'; a.rel = 'noopener'; // OpenStreetMap with a marker
      a.title = s.geo_source === 'photo' ? 'Location from the photo' : "The phone's location when the photo was added";
      box.append(a);
    } else box.append(el('span', 'none', '📍 Location not available'));
  }

  /* ---------- State ---------- */
  const S = { id: null, reference: '', status: 'draft', editable: true, drawings: [], photos: [], limits: { drawings: 12, photos: 80 } };
  let nextKey = 1;
  const base = () => `/api/admin/site-reports/${S.id}`;
  const fileUrl = id => `${base()}/files/${id}`;
  const photoNumber = p => S.photos.indexOf(p) + 1;
  const drawingIndex = id => S.drawings.findIndex(d => d.id === id);

  /* ---------- Saving: details, drawing names, descriptions and positions ---------- */
  const saveState = $('#save-state');
  let dirty = false, saving = false, saveTimer = null, lastSaved = null;
  function showState() {
    const waiting = S.photos.filter(p => !p.id).length + uploadsBusy;
    let text = '', cls = '';
    if (!S.editable) text = S.status === 'final' ? 'Final' : 'Submitted for review';
    else if (needAuth) { text = 'Signed out · sign in to save'; cls = 'bad'; }
    else if (offline) { text = waiting ? `No connection · ${waiting} waiting to upload` : 'No connection · changes kept on screen'; cls = 'bad'; }
    else if (waiting) text = `Uploading ${waiting}…`;
    else if (saving || dirty) text = 'Saving…';
    else if (lastSaved) { text = 'All changes saved'; cls = 'ok'; }
    saveState.textContent = text; saveState.className = cls;
  }
  let offline = false;
  function markDirty() { dirty = true; showState(); clearTimeout(saveTimer); saveTimer = setTimeout(save, 900); }
  function payload() {
    const details = {};
    $$('#details [name]').forEach(i => { details[i.name] = i.value.trim(); });
    return {
      details,
      drawings: S.drawings.filter(d => d.id).map(d => ({ id: d.id, name: d.name })),
      photos: S.photos.filter(p => p.id).map(p => ({ id: p.id, description: p.description, pin: p.pin })),
    };
  }
  async function save() {
    if (!S.id || !S.editable || needAuth) return;
    if (saving) { clearTimeout(saveTimer); saveTimer = setTimeout(save, 700); return; }
    if (!dirty) return;
    saving = true; dirty = false; showState();
    try {
      await api('PUT', base(), payload());
      offline = false; lastSaved = Date.now();
    } catch (e) {
      dirty = true;
      if (e.auth) return; // saved after signing in again
      if (e.offline) offline = true;
      else if (e.status === 409) return reload();
      else toast(e.message);
      clearTimeout(saveTimer); saveTimer = setTimeout(save, 8000);
    } finally { saving = false; showState(); }
  }
  window.addEventListener('online', () => { offline = false; save(); pumpUploads(); });
  window.addEventListener('beforeunload', e => {
    if (!leaving && S.editable && (dirty || saving || S.photos.some(p => !p.id) || uploadsBusy)) { save(); e.preventDefault(); e.returnValue = ''; }
  });
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') save(); });

  /* ---------- Save and continue later: save everything, then leave the report ---------- */
  async function saveAndLeave() {
    const btn = $('#save-later'); const label = btn.textContent;
    btn.disabled = true; btn.textContent = 'Saving…';
    clearTimeout(saveTimer); dirty = true;
    const pending = () => S.photos.some(p => !p.id) || uploadsBusy > 0 || S.drawings.some(d => d.busy);
    const until = Date.now() + 90000;
    try {
      while (Date.now() < until && !needAuth) {
        if (dirty && !saving) { await save(); if (dirty) break; } // could not save: say why below
        if (!dirty && !saving && !pending()) {
          leaving = true;
          location.href = CFG.back || '/admin';
          return;
        }
        if (offline) break;
        if (S.photos.some(p => !p.id && p.state !== 'uploading') && !pumping) pumpUploads();
        await new Promise(r => setTimeout(r, 400));
      }
      toast(needAuth ? 'Sign in again first, then press Save and continue later.'
        : offline ? 'No signal: not everything is saved yet. Stay on this page until it says All changes saved.'
        : 'Not everything could be saved yet. Wait until it says All changes saved, then try again.');
    } finally { if (!leaving) { btn.disabled = false; btn.textContent = label; } }
  }
  let leaving = false;

  /* ---------- Upload queue: photos keep their place while they upload ---------- */
  let uploadsBusy = 0, pumping = false, retryTimer = null;
  async function pumpUploads() {
    if (pumping) return;
    pumping = true;
    try {
      for (const p of S.photos) {
        if (p.id || !p.blob) continue;
        p.state = 'uploading'; updatePhotoCard(p); showState();
        try {
          const st = await p.stampP; // time and place travel with the photo
          const q = new URLSearchParams({ kind: 'photo', name: p.name || '', ...st });
          const out = await api('POST', `${base()}/files?${q}`, p.blob, 'image/jpeg');
          p.id = out.id; p.blob = null; p.state = 'done'; offline = false;
          if (out.stamp) p.stamp = out.stamp;
          if (p.description || p.pin) markDirty();
        } catch (e) {
          p.state = 'failed'; p.error = e.message;
          if (e.auth) { p.state = 'waiting'; updatePhotoCard(p); break; } // uploads after signing in again
          if (e.offline) offline = true;
          else if (e.status === 400 || e.status === 409) { // will never work: drop it
            toast(e.message); S.photos.splice(S.photos.indexOf(p), 1); renderPhotos(); break;
          }
          clearTimeout(retryTimer); retryTimer = setTimeout(pumpUploads, 8000);
          updatePhotoCard(p);
          break;
        }
        updatePhotoCard(p);
      }
    } finally { pumping = false; showState(); renderDrawings(); }
  }

  async function addPhotos(files, { pinAfter } = {}) {
    files = [...files].filter(f => /^image\//.test(f.type) || /\.(jpe?g|png|webp|heic|heif)$/i.test(f.name));
    const room = S.limits.photos - S.photos.length;
    if (!room) return toast(`No more than ${S.limits.photos} photos per report`);
    if (files.length > room) toast(`Only ${room} more photo${room === 1 ? '' : 's'} can be added`);
    let last = null;
    const addedAt = Date.now();
    for (const f of files.slice(0, room)) {
      try {
        // Read the time and place before shrinking: the smaller copy loses the photo's EXIF data.
        const stampP = stampFor(f, !!pinAfter, addedAt).catch(() => ({}));
        const { blob, width, height } = await shrink(f, PHOTO_MAX, 0.82);
        const p = { key: nextKey++, id: null, blob, url: URL.createObjectURL(blob), width, height, description: '', pin: null, state: 'waiting', name: f.name, stampP, stamp: null };
        stampP.then(st => { if (!p.id) { p.stamp = asStamp(st); updatePhotoCard(p); } });
        S.photos.push(p); last = p;
      } catch (e) { toast(`${f.name}: ${e.message}`); }
    }
    renderPhotos(); pumpUploads();
    if (last) {
      $(`[data-key="${last.key}"]`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      if (pinAfter && S.drawings.some(d => d.id)) openPinner(last);
      else setTimeout(() => $(`[data-key="${last.key}"] textarea`)?.focus({ preventScroll: true }), 300);
    }
  }

  async function addDrawings(files) {
    const btn = $('#add-drawing');
    btn.classList.add('disabled');
    try {
      for (const f of [...files]) {
        const room = S.limits.drawings - S.drawings.length;
        if (room <= 0) { toast(`No more than ${S.limits.drawings} drawings per report`); break; }
        const stem = f.name.replace(/\.[^.]+$/, '');
        const upload = async ({ blob, width, height }, name) => {
          const temp = { key: nextKey++, id: null, name, width, height, busy: true };
          S.drawings.push(temp); renderDrawings();
          try {
            const out = await api('POST', `${base()}/files?kind=drawing&name=${encodeURIComponent(name)}`, blob, 'image/jpeg');
            Object.assign(temp, { id: out.id, busy: false });
          } catch (e) {
            S.drawings.splice(S.drawings.indexOf(temp), 1);
            toast(e.offline ? 'No connection: the drawing was not added. Try again when you have signal.' : e.message);
          }
          renderDrawings();
        };
        try {
          if (f.type === 'application/pdf' || /\.pdf$/i.test(f.name)) {
            toast(`Reading ${f.name}…`);
            const skipped = await pdfPages(f, room, (pic, i, total) => upload(pic, total > 1 ? `${stem} – page ${i}` : stem));
            if (skipped > 0) toast(`${skipped} page${skipped === 1 ? '' : 's'} left out: no more than ${S.limits.drawings} drawings per report`);
          } else {
            await upload(await shrink(f, DRAWING_MAX, 0.88), stem);
          }
        } catch (e) { toast(`${f.name}: ${e.message || 'could not be read'}`); }
      }
    } finally { btn.classList.remove('disabled'); renderPhotos(); }
  }

  /* ---------- Drawings list ---------- */
  function renderDrawings() {
    const list = $('.dw-list'); list.innerHTML = '';
    S.drawings.forEach((d, i) => {
      const card = el('div', 'dw-card' + (d.busy ? ' busy' : ''));
      if (d.busy) { card.append(el('div', 'dw-body', `Uploading ${d.name}…`)); list.append(card); return; }
      const pins = S.photos.filter(p => p.pin && p.pin.drawing === d.id).length;
      const thumb = el('button', 'dw-thumb'); thumb.type = 'button'; thumb.title = 'Open the drawing';
      const img = el('img'); img.src = fileUrl(d.id); img.alt = d.name; img.loading = 'lazy';
      thumb.append(img, el('span', 'dw-letter', letter(i)));
      if (pins) thumb.append(el('span', 'dw-pins', `${pins} photo${pins === 1 ? '' : 's'}`));
      thumb.addEventListener('click', () => openViewer(d.id));
      const body = el('div', 'dw-body');
      const name = el('input', 'input'); name.value = d.name; name.placeholder = 'Drawing name'; name.maxLength = 120; name.setAttribute('aria-label', `Name of drawing ${letter(i)}`);
      name.addEventListener('input', () => { d.name = name.value; markDirty(); });
      const rm = el('button', 'icon-btn'); rm.type = 'button'; rm.title = 'Remove drawing'; rm.setAttribute('aria-label', `Remove drawing ${letter(i)}`);
      rm.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>';
      rm.addEventListener('click', async () => {
        if (!confirm(`Remove drawing ${letter(i)}${d.name ? ` (${d.name})` : ''}?${pins ? ` ${pins} photo${pins === 1 ? ' is' : 's are'} marked on it and will lose ${pins === 1 ? 'its' : 'their'} position.` : ''}`)) return;
        try {
          await api('DELETE', fileUrl(d.id));
          S.drawings.splice(S.drawings.indexOf(d), 1);
          S.photos.forEach(p => { if (p.pin && p.pin.drawing === d.id) p.pin = null; });
          renderDrawings(); renderPhotos();
        } catch (e) { toast(e.message); }
      });
      body.append(name, rm);
      card.append(thumb, body);
      list.append(card);
    });
    $('#dw-count').textContent = S.drawings.length ? `${S.drawings.length} of up to ${S.limits.drawings}` : '';
    $('#add-drawing').hidden = S.drawings.length >= S.limits.drawings;
  }

  /* ---------- Photo cards ---------- */
  function whereText(p) {
    if (!p.pin) return S.drawings.some(d => d.id) ? 'Not marked on a drawing yet' : 'No drawing to mark on';
    const i = drawingIndex(p.pin.drawing);
    if (i < 0) return 'Not marked on a drawing yet';
    return `On drawing ${letter(i)}${S.drawings[i].name ? ` · ${S.drawings[i].name}` : ''}`;
  }
  function photoCard(p) {
    const n = photoNumber(p);
    const card = el('div', 'ph-card'); card.dataset.key = p.key;
    const pic = el('div', 'ph-pic');
    const img = el('img'); img.alt = `Photo ${n}`; img.src = p.url || fileUrl(p.id); img.loading = 'lazy';
    pic.append(img, el('span', 'ph-n', String(n)), el('div', 'ph-up'));
    const main = el('div', 'ph-main');
    const lab = el('label', 'lbl', `Photo ${n} · description`); lab.htmlFor = `desc-${p.key}`;
    const ta = el('textarea', 'input'); ta.id = `desc-${p.key}`; ta.maxLength = 2000; ta.value = p.description; ta.placeholder = 'What does this photo show? e.g. Camera position above gate 3, cable route to IDF';
    ta.addEventListener('input', () => { p.description = ta.value; if (ta.value.trim()) card.classList.remove('invalid'); markDirty(); });
    const err = el('div', 'err', 'Add a description.');
    const where = el('div', 'ph-where');
    const w = el('span', 'where'); where.append(w);
    const mark = el('button', 'btn btn-ghost btn-sm'); mark.type = 'button';
    mark.addEventListener('click', () => openPinner(p));
    const rm = el('button', 'icon-btn rm'); rm.type = 'button'; rm.title = 'Remove photo';
    rm.innerHTML = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></svg>';
    rm.addEventListener('click', async () => {
      if (!confirm(`Remove photo ${photoNumber(p)}? The photos after it move up one number.`)) return;
      try {
        if (p.id) await api('DELETE', fileUrl(p.id));
        S.photos.splice(S.photos.indexOf(p), 1);
        renderPhotos(); renderDrawings(); showState();
      } catch (e) { toast(e.message); }
    });
    where.append(mark, rm);
    const stampBox = el('div', 'ph-stamp');
    main.append(lab, ta, err, stampBox, where);
    card.append(pic, main);
    card._update = () => {
      const has = S.drawings.some(d => d.id);
      w.className = 'where' + (p.pin ? '' : ' none');
      w.innerHTML = PIN_ICON; w.append(document.createTextNode(whereText(p)));
      mark.textContent = p.pin ? 'Move mark' : 'Mark on drawing';
      mark.hidden = !has;
      stampLine(p, stampBox);
      const up = $('.ph-up', pic);
      up.hidden = !!p.id;
      up.className = 'ph-up' + (p.state === 'failed' ? ' failed' : '');
      up.textContent = p.state === 'failed' ? (offline ? 'Waiting for signal to upload…' : 'Upload failed, retrying…') : p.state === 'uploading' ? 'Uploading…' : 'Waiting to upload…';
    };
    card._update();
    return card;
  }
  function updatePhotoCard(p) { const c = $(`.ph-card[data-key="${p.key}"]`); if (c && c._update) c._update(); }
  function renderPhotos() {
    const list = $('.ph-list');
    const active = document.activeElement;
    const keep = active && active.closest && active.closest('.ph-card') ? { key: active.closest('.ph-card').dataset.key, start: active.selectionStart, end: active.selectionEnd } : null;
    list.innerHTML = '';
    S.photos.forEach(p => list.append(photoCard(p)));
    if (keep) { const ta = $(`.ph-card[data-key="${keep.key}"] textarea`); if (ta) { ta.focus({ preventScroll: true }); try { ta.setSelectionRange(keep.start, keep.end); } catch (e) {} } }
    $('#ph-count').textContent = S.photos.length ? `${S.photos.length} photo${S.photos.length === 1 ? '' : 's'}` : '';
    const full = S.photos.length >= S.limits.photos;
    $('#take-photo').classList.toggle('disabled', full); $('#add-photos').classList.toggle('disabled', full);
  }

  /* ---------- Picker: mark where a photo was taken, or look at a drawing ---------- */
  const P = { photo: null, drawing: null, pin: null, zoom: 1, mode: 'pin', views: {} };
  const pinner = $('#pinner'), pz = $('.pz', pinner), inner = $('.pz-inner', pinner), pimg = $('.pz-img', pinner);
  let lastDrawing = null;

  function fitWidth(d) {
    const W = pz.clientWidth, H = pz.clientHeight;
    return Math.min(W, H * d.width / d.height);
  }
  function layout(keepCenter) {
    const d = S.drawings.find(x => x.id === P.drawing);
    if (!d) return;
    const cx = keepCenter ? (pz.scrollLeft + pz.clientWidth / 2) / inner.offsetWidth : null;
    const cy = keepCenter ? (pz.scrollTop + pz.clientHeight / 2) / inner.offsetHeight : null;
    const w = fitWidth(d) * P.zoom, h = w * d.height / d.width;
    inner.style.width = w + 'px'; inner.style.height = h + 'px';
    inner.style.marginTop = h < pz.clientHeight ? (pz.clientHeight - h) / 2 + 'px' : '0';
    if (keepCenter && Number.isFinite(cx)) { pz.scrollLeft = cx * w - pz.clientWidth / 2; pz.scrollTop = cy * h - pz.clientHeight / 2; }
  }
  function drawMarkers() {
    $$('.pm', inner).forEach(m => m.remove());
    S.photos.forEach(p => {
      const isMe = P.mode === 'pin' && p === P.photo;
      const pin = isMe ? P.pin : p.pin;
      if (!pin || pin.drawing !== P.drawing) return;
      const m = el('span', 'pm' + (isMe ? ' on' : ''), String(photoNumber(p)));
      m.style.left = pin.x * 100 + '%'; m.style.top = pin.y * 100 + '%';
      inner.append(m);
    });
    if (P.mode === 'pin' && P.pin && P.pin.drawing !== P.drawing) {
      const i = drawingIndex(P.pin.drawing);
      $('.pin-hint', pinner).textContent = `Marked on drawing ${letter(i)}. Tap here to move it to this drawing.`;
    } else if (P.mode === 'pin') {
      $('.pin-hint', pinner).textContent = P.pin ? 'Tap again to move the mark, then Save position.' : 'Tap the drawing where you are standing. Zoom in with two fingers or the + button.';
    }
  }
  function remember() { if (P.drawing) P.views[P.drawing] = { zoom: P.zoom, x: pz.scrollLeft, y: pz.scrollTop }; }
  function showDrawing(id) {
    remember();
    P.drawing = id; lastDrawing = id;
    const d = S.drawings.find(x => x.id === id);
    $$('.pin-tabs button', pinner).forEach(b => b.classList.toggle('on', b.dataset.id === id));
    pimg.src = fileUrl(d.id);
    const v = P.views[id];
    P.zoom = v ? v.zoom : 1;
    layout(false);
    if (v) { pz.scrollLeft = v.x; pz.scrollTop = v.y; }
    else if (P.mode === 'pin' && P.pin && P.pin.drawing === id && P.zoom > 1) centerOn(P.pin);
    drawMarkers();
  }
  function centerOn(pin) { pz.scrollLeft = pin.x * inner.offsetWidth - pz.clientWidth / 2; pz.scrollTop = pin.y * inner.offsetHeight - pz.clientHeight / 2; }
  function setZoom(z, keep = true) { P.zoom = Math.max(1, Math.min(10, z)); layout(keep); }

  function openPicker(mode, photo, drawingId) {
    const ready = S.drawings.filter(d => d.id);
    if (!ready.length) return toast('Add a drawing first');
    P.mode = mode; P.photo = photo; P.pin = photo && photo.pin ? { ...photo.pin } : null;
    pinner.classList.toggle('view', mode === 'view');
    const tabs = $('.pin-tabs', pinner); tabs.innerHTML = '';
    if (ready.length > 1) ready.forEach(d => {
      const b = el('button', '', `${letter(S.drawings.indexOf(d))} · ${d.name || 'Drawing'}`); b.type = 'button'; b.dataset.id = d.id;
      b.addEventListener('click', () => showDrawing(d.id)); tabs.append(b);
    });
    const thumb = $('.pin-thumb', pinner);
    if (photo) { thumb.src = photo.url || fileUrl(photo.id); $('#pin-title').textContent = `Where was photo ${photoNumber(photo)} taken?`; }
    else { thumb.src = ''; thumb.removeAttribute('src'); }
    if (mode === 'view') {
      const d = S.drawings.find(x => x.id === drawingId);
      $('#pin-title').textContent = `Drawing ${letter(S.drawings.indexOf(d))}${d.name ? ' · ' + d.name : ''}`;
      $('.pin-hint', pinner).textContent = 'Red numbers show where each photo was taken.';
    }
    $('[data-pin-clear]', pinner).hidden = !(photo && photo.pin);
    $$('[data-pin-close]', pinner)[1].textContent = mode === 'pin' && photo && !photo.pin ? 'Skip' : 'Cancel';
    pinner.hidden = false;
    document.body.style.overflow = 'hidden';
    const start = drawingId || (P.pin && ready.some(d => d.id === P.pin.drawing) ? P.pin.drawing : null) || (ready.some(d => d.id === lastDrawing) ? lastDrawing : ready[0].id);
    P.drawing = null;
    requestAnimationFrame(() => showDrawing(start));
  }
  const openPinner = p => openPicker('pin', p);
  const openViewer = id => openPicker('view', null, id);
  function closePicker() {
    remember();
    pinner.hidden = true; document.body.style.overflow = '';
    const p = P.photo; P.photo = null;
    if (p && P.mode === 'pin') setTimeout(() => { const ta = $(`.ph-card[data-key="${p.key}"] textarea`); if (ta && !ta.value) ta.focus({ preventScroll: false }); }, 50);
  }
  inner.addEventListener('click', e => {
    if (P.mode !== 'pin' || pinchMoved) return;
    const r = inner.getBoundingClientRect();
    const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
    if (x < 0 || x > 1 || y < 0 || y > 1) return;
    P.pin = { drawing: P.drawing, x: Math.round(x * 10000) / 10000, y: Math.round(y * 10000) / 10000 };
    drawMarkers();
  });
  $('[data-pin-save]', pinner).addEventListener('click', () => {
    if (!P.pin) return toast('Tap the drawing to mark the spot first');
    P.photo.pin = P.pin; markDirty(); updatePhotoCard(P.photo); renderDrawings(); closePicker();
  });
  $('[data-pin-clear]', pinner).addEventListener('click', () => {
    P.photo.pin = null; markDirty(); updatePhotoCard(P.photo); renderDrawings(); closePicker();
  });
  $$('[data-pin-close]', pinner).forEach(b => b.addEventListener('click', closePicker));
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !pinner.hidden) closePicker(); });
  $$('[data-zoom]', pinner).forEach(b => b.addEventListener('click', () => {
    const z = Number(b.dataset.zoom);
    if (z === 0) setZoom(1, false); else setZoom(z > 0 ? P.zoom * 1.6 : P.zoom / 1.6);
  }));
  window.addEventListener('resize', () => { if (!pinner.hidden) layout(true); });
  // Ctrl + mouse wheel (and trackpad pinch) zooms on a computer.
  pz.addEventListener('wheel', e => {
    if (!e.ctrlKey) return;
    e.preventDefault();
    setZoom(P.zoom * (e.deltaY < 0 ? 1.15 : 1 / 1.15));
  }, { passive: false });
  // Two-finger pinch on phones and tablets, zooming around the fingers.
  let pinch = null, pinchMoved = false;
  const dist = t => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  pz.addEventListener('touchstart', e => {
    if (e.touches.length === 2) {
      const r = pz.getBoundingClientRect();
      const mx = (e.touches[0].clientX + e.touches[1].clientX) / 2 - r.left, my = (e.touches[0].clientY + e.touches[1].clientY) / 2 - r.top;
      pinch = { d: dist(e.touches), zoom: P.zoom, fx: (pz.scrollLeft + mx) / inner.offsetWidth, fy: (pz.scrollTop + my) / inner.offsetHeight, mx, my };
      pinchMoved = true;
    } else if (e.touches.length === 1) pinchMoved = false;
  }, { passive: true });
  pz.addEventListener('touchmove', e => {
    if (!pinch || e.touches.length !== 2) return;
    e.preventDefault();
    P.zoom = Math.max(1, Math.min(10, pinch.zoom * dist(e.touches) / pinch.d));
    layout(false);
    pz.scrollLeft = pinch.fx * inner.offsetWidth - pinch.mx; pz.scrollTop = pinch.fy * inner.offsetHeight - pinch.my;
  }, { passive: false });
  pz.addEventListener('touchend', e => { if (e.touches.length < 2) pinch = null; if (!e.touches.length) setTimeout(() => { pinchMoved = false; }, 350); });

  /* ---------- Final submit ---------- */
  async function finalSubmit() {
    const box = $('#submit-errors'); box.hidden = true;
    const problems = [];
    let first = null;
    $$('#details [required]').forEach(i => {
      const ok = i.value.trim() !== ''; i.closest('.field').classList.toggle('invalid', !ok);
      if (!ok) { problems.push(`${i.labels[0].firstChild.textContent} is required`); first = first || i.closest('.field'); }
    });
    if (!S.photos.length) problems.push('Add at least one photo');
    S.photos.forEach(p => {
      const c = $(`.ph-card[data-key="${p.key}"]`);
      const ok = !!p.description.trim(); if (c) c.classList.toggle('invalid', !ok);
      if (!ok) { problems.push(`Photo ${photoNumber(p)}: add a description`); first = first || c; }
    });
    if (S.photos.some(p => !p.id)) problems.push('Some photos are still uploading. Wait until they are all uploaded.');
    if (problems.length) return showProblems(problems, first);
    const unpinned = S.drawings.some(d => d.id) ? S.photos.filter(p => !p.pin).length : 0;
    const notMarked = unpinned ? `\n\n${unpinned} photo${unpinned === 1 ? ' is' : 's are'} not marked on a drawing.` : '';
    const question = PM
      ? `Make the final submit?${notMarked}\n\nThe reference is fixed, the PDF is made and the report can no longer be edited. You then check the PDF and press Email now.`
      : `Submit this report to the project manager?${notMarked}\n\nThe project manager checks it and makes the final submit. Until then you can still make changes.`;
    if (!confirm(question)) return;
    const btn = $('#final-submit'); btn.disabled = true; const label = btn.innerHTML; btn.textContent = PM ? 'Making the PDF…' : 'Submitting…';
    clearTimeout(saveTimer);
    try {
      const out = await api('POST', `${base()}/${PM ? 'finalise' : 'submit'}`, payload());
      dirty = false;
      if (PM) { S.editable = false; location.href = `/admin/submissions/${S.id}`; return; }
      S.status = 'review'; S.reference = out.reference;
      showDone();
    } catch (e) {
      showProblems(e.details && e.details.length ? e.details : [e.offline ? 'No connection to the server. Your report is safe: try again when you have signal.' : e.message]);
    } finally { btn.disabled = false; btn.innerHTML = label; }
  }
  function showProblems(list, first) {
    const box = $('#submit-errors'); box.innerHTML = '';
    box.append(el('b', '', PM ? 'The report is not ready for the final submit yet.' : 'The report is not ready to submit yet.'));
    const ul = el('ul'); list.forEach(t => ul.append(el('li', '', t))); box.append(ul);
    box.hidden = false;
    (first || box).scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  /* ---------- Views ---------- */
  function setRef() { $('#ref').textContent = S.reference; }

  // Technician: after Submit the report waits for the project manager, but stays editable.
  function showSubmittedState() {
    const submitted = !PM && S.status === 'review';
    $('#final-submit').hidden = submitted;
    $('#review-note').hidden = !submitted;
    $('#editor .actions .note').innerHTML = PM
      ? 'Changes save automatically. <b>Save and continue later</b> closes the report without submitting it. <b>Final submit</b> fixes the reference and makes the PDF; then press <b>Email now</b> on the submission page.'
      : submitted
        ? 'Changes save automatically and the project manager sees them straight away. <b>Save and continue later</b> closes the report.'
        : '<b>Save and continue later</b> closes the report; carry on any time from <b>My site reports</b>. When you are done, <b>Submit to project manager</b>: they check it and make the final submit.';
  }

  function showDone() {
    $('#start').hidden = true; $('#editor').hidden = true;
    setRef(); showState();
    const done = $('#done'); done.classList.add('show');
    $('.ref', done).textContent = S.reference;
    const final = S.status === 'final';
    $('#done-title').textContent = final ? 'Site report completed' : 'Site report submitted';
    $('#done-text').textContent = final
      ? 'The project manager has made the final submit. The PDF report is ready.'
      : 'Thank you. The project manager will check the report and make the final submit, which creates the PDF report. Until then you can still make changes.';
    $('#done-ref-label').textContent = final ? 'Reference' : 'Provisional reference';
    $('#pdf-open').hidden = $('#pdf-download').hidden = !final;
    $('#pdf-open').href = `${base()}/pdf`;
    $('#pdf-download').href = `${base()}/pdf?download=1`;
    $('#keep-editing').hidden = final;
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function showEditor() {
    $('#done').classList.remove('show');
    $('#start').hidden = true; $('#editor').hidden = false;
    showSubmittedState(); showState();
  }

  function showStart() {
    $('#start').hidden = false;
    const f = $('#new-report');
    if (f.dataset.ready) return;
    f.dataset.ready = 1;
    $('#n-date').value = today();
    $('#n-tech').value = CFG.technician || '';
    f.addEventListener('input', e => { const fld = e.target.closest('.field'); if (fld && e.target.value.trim()) fld.classList.remove('invalid'); });
    f.addEventListener('submit', async e => {
      e.preventDefault();
      let first = null;
      $$('[required]', f).forEach(i => { const ok = i.value.trim() !== ''; i.closest('.field').classList.toggle('invalid', !ok); if (!ok && !first) first = i; });
      if (first) { first.focus(); return; }
      const details = {}; $$('[required]', f).forEach(i => { details[i.name] = i.value.trim(); });
      const btn = $('[type=submit]', f); btn.disabled = true;
      const box = $('.form-errors', f); box.hidden = true;
      try {
        const out = await api('POST', '/api/admin/site-reports', { details, company: CFG.company });
        history.replaceState(null, '', `/admin/site-reports/${out.id}`);
        await openReport(out.id, true);
      } catch (err) {
        if (err.auth) return; // the sign-in box is showing; press Start again afterwards
        box.textContent = err.offline ? 'No connection to the server. Check your signal and try again.' : [err.message, ...(err.details || [])].join('. ');
        box.hidden = false;
      } finally { btn.disabled = false; }
    });
  }

  async function reload() { await openReport(S.id); }

  async function openReport(id, fresh) {
    let st;
    S.id = id;
    try { st = await api('GET', base()); }
    catch (e) {
      $('#start').hidden = true;
      const box = $('#submit-errors'); box.textContent = e.offline ? 'No connection to the server. Check your signal and reload the page.' : e.message; box.hidden = false;
      $('#editor').hidden = false; $$('#editor .sec, #editor .actions').forEach(x => { x.hidden = true; });
      return;
    }
    S.reference = st.reference; S.status = st.status; S.editable = st.editable; S.limits = st.limits || S.limits;
    S.drawings = st.drawings.map(d => ({ ...d, key: nextKey++ }));
    S.photos = st.photos.map(p => ({ ...p, key: nextKey++, state: 'done' }));
    lastSaved = Date.now();
    if (!st.editable) {
      if (PM) { location.href = `/admin/submissions/${S.id}`; return; }
      return showDone();
    }
    Object.entries(st.details).forEach(([k, v]) => { const i = $(`#details [name="${k}"]`); if (i) i.value = v; });
    setRef(); renderDrawings(); renderPhotos(); showEditor();
    if (fresh) toast('Report started. It saves as you go: carry on any time from My site reports.');
  }

  /* ---------- Wiring ---------- */
  $('#details').addEventListener('input', e => { const f = e.target.closest('.field'); if (f && e.target.value.trim()) f.classList.remove('invalid'); markDirty(); });
  $('#add-drawing input').addEventListener('change', e => { const files = [...e.target.files]; e.target.value = ''; if (files.length) addDrawings(files); });
  $('#take-photo input').addEventListener('change', e => { const files = [...e.target.files]; e.target.value = ''; if (files.length) addPhotos(files, { pinAfter: true }); });
  $('#add-photos input').addEventListener('change', e => { const files = [...e.target.files]; e.target.value = ''; if (files.length) addPhotos(files); });
  $('#final-submit').addEventListener('click', finalSubmit);
  $('#save-later').addEventListener('click', saveAndLeave);
  ['#take-photo', '#add-photos'].forEach(id => $(id).addEventListener('click', startGeo));
  $('#keep-editing').addEventListener('click', () => { showEditor(); window.scrollTo({ top: 0 }); });

  // Top bar: back to the backend, and who is signed in.
  const back = CFG.back || '/admin';
  $('.brand').href = back;
  const coName = CFG.company && CFG.company !== 'tally-solutions' ? CFG.companyName + ' · ' : '';
  $('.crumb').textContent = `${coName}${PM ? 'Site Report' : 'My site reports'} · ${CFG.user || ''}`;
  const backBtn = el('a', 'btn btn-ghost bar-btn', PM ? '← Back to backend' : '← My site reports'); backBtn.href = back;
  $('.topbar-actions').append(backBtn);
  $$('[data-my-reports]').forEach(a => { a.href = back; });
  if (PM) {
    $('#final-submit').firstChild.textContent = 'Final submit ';
    if (CFG.id) { document.title = 'Review site report – Tally Smart Portal'; $('.title h1').textContent = 'Review site report'; }
  }
  if (CFG.id) openReport(CFG.id); else showStart();
})();
