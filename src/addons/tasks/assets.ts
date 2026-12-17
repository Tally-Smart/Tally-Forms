// The Tasks add-on's stylesheet and script, kept inside the add-on folder and served by its own routes.
// Colours come from the core theme variables, so light and dark mode both work.

export const TASKS_CSS = `
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.pill.tk-fb{background:#3F3F46;color:#fff}
.pill.tk-rem{background:#FEF3C7;color:#92400E}
:root[data-theme="dark"] .pill.tk-rem{background:#78350F;color:#FDE68A}
:root[data-theme="dark"] .pill.tk-fb{background:#E4E4E7;color:#18181B}
.tk-private-note{display:inline-flex;gap:6px;align-items:center;font-size:12.5px}
/* Box on its own line, Add + Cancel always underneath it (Jandre: on phones Add sat beside the box, off screen). */
.tk-quick{display:grid;grid-template-columns:minmax(0,1fr);gap:10px;padding:14px 16px}
.tk-quick-actions{display:flex;gap:10px;flex-wrap:wrap}
.tk-quick[hidden]{display:none}
/* Quick add: plain card with a light red border (Jandre: no red shading), red label. */
.tk-quick{border:1.5px solid rgba(214,0,0,.4)}
.tk-quick .fld>span{color:var(--red);font-weight:800}
:root[data-theme="dark"] .tk-quick{border-color:rgba(255,43,43,.45)}
:root[data-theme="dark"] .tk-quick .fld>span{color:var(--red-bright)}
.tk-quick .grow{min-width:0;width:100%;max-width:520px}
.tk-quick .grow input{min-width:0;max-width:100%}
.tk-quick .form-msg{margin:0}
.tk-quick .form-msg:empty{display:none}
/* Keeps the hidden "Messages" header label inside the table's scroll box; without it the label sat past the
   right edge and made the whole Tasks page scroll sideways on phones. */
.tk-list{position:relative}
.tk-list .tk-title b{display:block}
.tk-list .tk-title small{display:block;color:var(--label);font-size:12.5px}
.tk-list tr.tk-unread .tk-title b::before{content:"";display:inline-block;width:8px;height:8px;border-radius:50%;background:var(--red);margin-right:7px;vertical-align:middle}
.tk-who{display:inline-flex;gap:8px;align-items:center}
.tk-av{width:26px;height:26px;border-radius:50%;display:inline-grid;place-items:center;font:800 11px var(--font-head);background:var(--ink);color:#fff;flex:none}
.tk-av.me{background:var(--grey);color:var(--grey-text)}
.tk-av.red{background:var(--red)}
.tk-av.dark{background:var(--ink)}
.tk-dl.late{color:var(--bad);font-weight:700}
.tk-dl.soon{color:var(--warn);font-weight:600}
.tk-prio.high{color:var(--bad);font-weight:700}
.tk-prio.low{color:var(--label)}
.tk-chat{display:inline-flex;gap:5px;align-items:center;color:var(--label);font-weight:600}
.tk-chat.new{color:var(--red)}
.tk-new{max-width:860px}
.tk-assign-box{border-top:1px solid var(--line-2);padding-top:12px;display:grid;gap:12px}
.tk-cols{display:grid;grid-template-columns:minmax(0,1.5fr) minmax(300px,1fr);gap:18px;align-items:start}
@media (max-width:980px){.tk-cols{grid-template-columns:1fr}}
.tk-meta{color:var(--label);font-size:12.5px;margin:0 0 6px}
.tk-meta .ico{vertical-align:-2px}
.tk-meta b{color:var(--text)}
.card h2.tk-h{font:800 21px var(--font-head);line-height:1.25;margin:0 0 14px}
.tk-status{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));gap:8px;margin-bottom:6px}
.tk-st{font:700 13px var(--font-head);padding:11px 8px;border-radius:var(--radius-sm);border:1px solid var(--line);background:var(--card);color:var(--text);cursor:pointer;min-height:44px}
.tk-st:hover{background:var(--hover)}
.tk-st.wait{color:var(--info)}.tk-st.warn{color:var(--warn)}.tk-st.ok{color:var(--ok)}
.tk-st.on{cursor:default;border:2px solid var(--text)}
.tk-st.on.wait{background:var(--info-bg)}.tk-st.on.warn{background:var(--warn-bg)}.tk-st.on.ok{background:var(--ok-bg)}.tk-st.on.tk-fb{background:#3F3F46;color:#fff}
.tk-st.on:not(.wait):not(.warn):not(.ok):not(.tk-fb):not(.tk-rem){background:var(--grey)}
.tk-st.tk-rem{color:#B45309}.tk-st.on.tk-rem{background:#FEF3C7;color:#92400E}
:root[data-theme="dark"] .tk-st.tk-rem{color:#FBBF24}:root[data-theme="dark"] .tk-st.on.tk-rem{background:#78350F;color:#FDE68A}
.tk-st.tk-rem[aria-expanded=true]{border:2px solid #B45309}
.tk-remind-box.tk-remind-via-status>summary{display:none}
.tk-remind-box.tk-remind-via-status[open]{margin-top:4px;padding:12px;border:1px solid var(--line);border-radius:var(--radius-sm)}
.tk-status-ro{display:flex;gap:8px;align-items:center;flex-wrap:wrap}
.tk-details{display:grid;gap:12px;margin:14px 0 4px;padding-top:14px;border-top:1px solid var(--line-2)}
.tk-facts{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:10px;margin-top:14px}
.tk-facts>div{background:var(--soft);border:1px solid var(--line-2);border-radius:var(--radius-sm);padding:9px 12px;display:flex;flex-direction:column;gap:2px}
.tk-facts span{font:700 11px var(--font-head);letter-spacing:.06em;text-transform:uppercase;color:var(--label)}
.tk-instruction{background:var(--soft);border:1px solid var(--line-2);border-radius:var(--radius-sm);padding:10px 12px}
.tk-late{border-color:var(--bad)!important;color:var(--bad)!important}
.tk-updates{list-style:none;margin:0 0 10px;padding:0;display:grid;gap:8px}
.tk-updates li{display:grid;grid-template-columns:150px minmax(0,1fr);gap:10px;font-size:13.5px}
@media (max-width:600px){.tk-updates li{grid-template-columns:1fr;gap:0}.tk-facts{grid-template-columns:1fr}}
.tk-inline{display:flex;gap:8px;align-items:flex-end;flex-wrap:wrap;margin:6px 0}
.tk-inline .grow{flex:1 1 220px}
.tk-inline .form-msg{flex-basis:100%;margin:0}
.tk-files{list-style:none;margin:0 0 8px;padding:0;display:grid;gap:6px}
.tk-files li{display:flex;gap:10px;align-items:baseline;flex-wrap:wrap}
.tk-res-grid{display:grid;grid-template-columns:minmax(0,1fr) 180px;gap:12px}
@media (max-width:600px){.tk-res-grid{grid-template-columns:1fr}}
.tk-resolve{display:grid;gap:10px}
.tk-side .card{margin-bottom:16px}
.tk-people{list-style:none;margin:8px 0 12px;padding:0;display:grid;gap:8px}
.tk-people li{display:flex;gap:10px;align-items:center}
.tk-people .grow{flex:1}
.tk-reassign{margin-top:6px}
.tk-reassign summary{list-style:none;display:inline}
.tk-msgs{list-style:none;margin:0 0 12px;padding:0;display:flex;flex-direction:column;gap:10px;max-height:560px;overflow-y:auto}
.tk-ev{text-align:center;color:var(--label);font-size:12px}
.tk-m{margin-right:36px}
.tk-m small{color:var(--label);font-size:12px}
.tk-m small b{color:var(--text)}
.tk-m p{background:var(--soft);border:1px solid var(--line-2);border-radius:10px;padding:8px 11px;margin-top:3px;font-size:13.5px}
.tk-m.mine{margin:0 0 0 36px}
.tk-m.mine p{background:var(--red);border-color:var(--red);color:#fff}
.tk-say{display:grid;gap:8px;border-top:1px solid var(--line-2);padding-top:12px}
.tk-say-go{display:flex;justify-content:flex-end}
.tk-assign .warn-text{margin:0}
.tk-mic-wrap{position:relative;display:block}
.tk-mic-wrap>input{width:100%;box-sizing:border-box;padding-right:44px}
.tk-mic-wrap>textarea{width:100%;box-sizing:border-box;padding-right:44px;display:block}
.tk-mic{position:absolute;right:5px;top:50%;transform:translateY(-50%);width:34px;height:34px;border:0;border-radius:50%;background:transparent;color:var(--label);cursor:pointer;display:grid;place-items:center;padding:0}
.tk-mic-wrap>textarea+.tk-mic{top:auto;bottom:6px;transform:none}
.tk-mic:hover{background:var(--grey);color:var(--text)}
.tk-mic.on{background:var(--red);color:#fff;animation:tk-pulse 1.2s ease-in-out infinite}
@keyframes tk-pulse{0%,100%{box-shadow:0 0 0 0 rgba(214,0,0,.45)}50%{box-shadow:0 0 0 7px rgba(214,0,0,0)}}
@media (prefers-reduced-motion:reduce){.tk-mic.on{animation:none}}
.tk-jump{display:none;margin:0 0 12px}
@media (max-width:980px){.tk-jump{display:inline-flex}}
/* Tasks tab count badge: styled in public/assets/admin.css (.nav .tk-count) so it shows on every page. */
.tk-bell{display:inline-flex;gap:6px;align-items:center}
.tk-np [hidden]{display:none!important}
.tk-np{display:grid;gap:16px;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));align-items:start}
.tk-np-check{display:grid;grid-template-columns:18px 1fr;gap:10px;align-items:start;margin:0 0 12px;font-size:14px;cursor:pointer}
.tk-np-check input{width:16px;height:16px;margin:2px 0 0;accent-color:var(--red)}
.tk-np-check small{display:block;font-size:12.5px;margin-top:2px}
.tk-np hr{border:0;border-top:1px solid var(--line);margin:14px 0}
.tk-np-state{display:flex;gap:8px;align-items:center;font-size:15px;margin:4px 0 6px}
.tk-np-dot{width:10px;height:10px;border-radius:50%;background:var(--muted, #888)}
.tk-np-state[data-state=on] .tk-np-dot{background:#16a34a}
.tk-np-state[data-state=denied] .tk-np-dot,.tk-np-state[data-state=na] .tk-np-dot{background:var(--red)}
.tk-np-actions{display:flex;gap:8px;flex-wrap:wrap;margin:10px 0}
.tk-np-ios{background:var(--grey);border-radius:10px;padding:10px 14px;margin:8px 0}
.tk-np-ios ol{margin:6px 0 6px 18px;padding:0}
.tk-np-note{border-top:1px solid var(--line);padding-top:10px;margin-top:12px}
.tk-np-devs{list-style:none;margin:0;padding:0}
.tk-np-devs li{display:flex;gap:10px;align-items:flex-start;padding:10px 0;border-top:1px solid var(--line)}
.tk-np-devs li:first-child{border-top:0}
.tk-np-devs small{display:block}
@media (max-width:640px){.tk-bell span{display:none}}
/* Reminders */
.tk-remind{margin:0 0 14px}
.tk-remind .ico{vertical-align:-3px}
.tk-remind-on{margin:0 0 8px;padding:8px 12px;border:1px solid var(--line);border-left:3px solid var(--red);border-radius:8px;font-size:14px}
.tk-remind-on .link{margin-left:6px}
.tk-remind-box>summary{list-style:none;cursor:pointer;display:inline-flex;gap:6px;align-items:center}
.tk-remind-box>summary::-webkit-details-marker{display:none}
.tk-remind-box[open]>summary{margin-bottom:10px}
.tk-remind-box form{align-items:flex-end}
.tk-remind-quick{display:flex;flex-wrap:wrap;gap:6px;margin:8px 0 0}
.tk-remind-quick .chip{border:1px solid var(--line);background:var(--card, transparent);color:var(--text);border-radius:999px;padding:4px 11px;font-size:13px;cursor:pointer}
.tk-remind-quick .chip:hover{border-color:var(--red);color:var(--red)}
`;

export const TASKS_JS = `/* Tasks add-on: count on the Tasks tab, microphone (dictation) in text boxes, file uploads on a task, push notifications. */
(function () {
  // Quick add: hidden until the "+ Quick add" button is clicked (Jandre). It stays open after adding one, so
  // several to-dos can go in one after the other; Cancel or Esc closes it.
  var qBox = document.getElementById('tk-quick'), qBtn = document.querySelector('[data-quick-toggle]');
  if (qBox && qBtn) {
    var qInput = qBox.querySelector('input[name=title]');
    var setQuick = function (open) {
      qBox.hidden = !open; qBtn.setAttribute('aria-expanded', String(open));
      if (open && qInput) qInput.focus();
      try { if (open) sessionStorage.setItem('tk-quick-open', '1'); else sessionStorage.removeItem('tk-quick-open'); } catch (e) {}
    };
    qBtn.addEventListener('click', function () { setQuick(qBox.hidden); });
    var qClose = qBox.querySelector('[data-quick-close]');
    if (qClose) qClose.addEventListener('click', function () { setQuick(false); });
    qBox.addEventListener('keydown', function (e) { if (e.key === 'Escape') setQuick(false); });
    var reopen = false;
    try { reopen = sessionStorage.getItem('tk-quick-open') === '1'; } catch (e) {}
    if (reopen) setQuick(true);
  }

  // "Reminder set" status button opens (or closes) the reminder picker under the status buttons.
  document.querySelectorAll('[data-remind-open]').forEach(function (b) {
    var box = document.getElementById(b.getAttribute('aria-controls'));
    if (!box) return;
    var sync = function () { b.setAttribute('aria-expanded', String(box.open)); };
    b.addEventListener('click', function () {
      box.open = !box.open; sync();
      if (box.open) { var i = box.querySelector('input[name=remind_at]'); if (i) i.focus(); }
    });
    box.addEventListener('toggle', sync);
    sync();
  });

  // Reminder quick picks fill the date-and-time box (the person still presses Set reminder).
  document.querySelectorAll('.tk-remind-box').forEach(function (box) {
    var input = box.querySelector('input[name=remind_at]');
    if (!input) return;
    var pad = function (n) { return (n < 10 ? '0' : '') + n; };
    var local = function (d) { return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + 'T' + pad(d.getHours()) + ':' + pad(d.getMinutes()); };
    var now = new Date();
    input.min = local(now);
    box.addEventListener('click', function (e) {
      var b = e.target.closest && e.target.closest('[data-remind-in],[data-remind-at]');
      if (!b) return;
      var d = new Date();
      if (b.dataset.remindIn) { d = new Date(d.getTime() + Number(b.dataset.remindIn) * 60000); d.setSeconds(0, 0); }
      else {
        var add = b.dataset.remindAt === 'monday' ? ((8 - d.getDay()) % 7 || 7) : 1;
        d.setDate(d.getDate() + add); d.setHours(8, 0, 0, 0);
      }
      input.value = local(d);
      input.focus();
    });
  });

  var link = document.querySelector('.nav a[href="/admin/tasks"]');
  if (link) {
    fetch('/api/admin/tasks/badge', { credentials: 'same-origin' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (out) {
      if (!out || !out.count) return;
      var b = document.createElement('span');
      b.className = 'tk-count';
      b.textContent = String(out.count);
      b.title = out.count + ' task' + (out.count === 1 ? '' : 's') + ' with something new';
      link.appendChild(b);
    }).catch(function () {});
  }

  // Microphone button in text boxes: speak instead of typing (browser speech-to-text). Only shown where the
  // browser supports it (Chrome, Edge, Safari); Firefox has no speech-to-text, so no button there.
  var SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  var MIC = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>';
  var active = null;
  function say(m) { if (window.TF) window.TF.toast(m); }
  function stop() { if (active) { try { active.rec.stop(); } catch (e) {} } }
  if (SR) document.querySelectorAll('[data-dictate]').forEach(function (el) {
    var wrap = document.createElement('span');
    wrap.className = 'tk-mic-wrap';
    el.parentNode.insertBefore(wrap, el);
    wrap.appendChild(el);
    var b = document.createElement('button');
    b.type = 'button';
    b.className = 'tk-mic';
    b.innerHTML = MIC;
    b.title = 'Speak instead of typing';
    b.setAttribute('aria-label', 'Dictate: speak instead of typing');
    b.setAttribute('aria-pressed', 'false');
    wrap.appendChild(b);
    b.addEventListener('click', function (e) {
      e.preventDefault();
      if (active && active.el === el) { stop(); return; }
      stop();
      var rec = new SR();
      rec.lang = 'en-ZA';
      rec.interimResults = true;
      rec.continuous = true;
      var base = el.value;
      var sep = base && !/\\s$/.test(base) ? ' ' : '';
      var done = '';
      active = { el: el, rec: rec };
      b.classList.add('on'); b.setAttribute('aria-pressed', 'true'); b.title = 'Stop dictating';
      rec.onresult = function (ev) {
        var interim = '';
        for (var i = ev.resultIndex; i < ev.results.length; i++) {
          var t = ev.results[i][0].transcript;
          if (ev.results[i].isFinal) done += t; else interim += t;
        }
        var text = (done + interim).replace(/^\\s+/, '');
        if (text && (!base || /[.!?]\\s*$/.test(base))) text = text.charAt(0).toUpperCase() + text.slice(1);
        var v = base + (text ? sep + text : '');
        if (el.maxLength > 0) v = v.slice(0, el.maxLength);
        el.value = v;
        el.dispatchEvent(new Event('input', { bubbles: true }));
      };
      rec.onerror = function (ev) {
        if (ev.error === 'not-allowed' || ev.error === 'service-not-allowed') say('Allow the microphone for this site to dictate (click the lock or camera icon in the address bar).');
        else if (ev.error === 'no-speech') say('No speech heard. Tap the microphone and try again.');
        else if (ev.error === 'network') say('Dictation needs an internet connection.');
        else if (ev.error !== 'aborted') say('Dictation stopped: ' + ev.error);
      };
      rec.onend = function () {
        b.classList.remove('on'); b.setAttribute('aria-pressed', 'false'); b.title = 'Speak instead of typing';
        if (active && active.rec === rec) active = null;
        el.focus();
      };
      try { rec.start(); } catch (err) { rec.onend(); say('Dictation could not start.'); }
    });
  });
  document.addEventListener('submit', stop, true);

  document.querySelectorAll('form.tk-upload').forEach(function (form) {
    form.addEventListener('submit', function (e) {
      e.preventDefault();
      var msg = form.querySelector('.form-msg');
      msg.textContent = '';
      var f = form.elements.file.files[0];
      if (!f) { msg.textContent = 'Choose a file.'; return; }
      var max = Number(form.dataset.max) || 10485760;
      if (f.size > max) { msg.textContent = 'That file is ' + (f.size / 1048576).toFixed(1) + ' MB. The limit is ' + Math.round(max / 1048576) + ' MB.'; return; }
      var btn = form.querySelector('[type=submit]');
      btn.disabled = true;
      fetch(form.dataset.url + '?name=' + encodeURIComponent(f.name), { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: f, credentials: 'same-origin' })
        .then(function (r) { return r.json().catch(function () { return {}; }).then(function (out) { if (!r.ok) throw new Error(out.error || ('Upload failed (' + r.status + ')')); return out; }); })
        .then(function () { if (window.TF) window.TF.toast('Uploaded', true); setTimeout(function () { location.reload(); }, 500); })
        .catch(function (err) { msg.textContent = err.message; btn.disabled = false; });
    });
  });
  // ---------------------------------------------------------------- push notifications
  // Signing out (by the button or after idle minutes) leaves notifications on for this device (Jandre, v0.1.113).
  // Only "Turn off on this device" or Remove switches them off.
  //
  // The browser can drop or swap this device's push address by itself. The service worker reports a swap
  // (sw.js), and this quiet check-in on every backend page adds the device back if the server lost it.
  // FLAG remembers who switched notifications on here, so a colleague signing in on the same computer
  // doesn't take the device over without pressing Turn on themselves.
  var FLAG = 'tk-push-user', CHECKED = 'tk-push-checked';
  function store(k, v) { try { if (v == null) localStorage.removeItem(k); else localStorage.setItem(k, v); } catch (e) {} }
  function stored(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function pushSub() {
    if (!('serviceWorker' in navigator) || !('PushManager' in window)) return Promise.resolve(null);
    return navigator.serviceWorker.getRegistration('/').then(function (reg) { return reg ? reg.pushManager.getSubscription() : null; }).catch(function () { return null; });
  }
  function forget(sub, reason) {
    store(FLAG, null);
    if (!sub) return Promise.resolve();
    var body = JSON.stringify({ endpoint: sub.endpoint, reason: reason || 'off' });
    return Promise.all([
      fetch('/api/admin/tasks/push/unsubscribe', { method: 'POST', headers: { 'content-type': 'application/json' }, body: body, credentials: 'same-origin', keepalive: true }).catch(function () {}),
      sub.unsubscribe().catch(function () {}),
    ]);
  }
  function post(url, body) {
    return fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}), credentials: 'same-origin' })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (o) { if (!r.ok) throw new Error(o.error || ('Failed (' + r.status + ')')); return o; }); });
  }
  function keyBytes(s) {
    var pad = '='.repeat((4 - s.length % 4) % 4), raw = atob((s + pad).replace(/-/g, '+').replace(/_/g, '/')), out = new Uint8Array(raw.length);
    for (var i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
    return out;
  }
  function pushDeviceName() {
    var ua = navigator.userAgent;
    var ios = /iPad|iPhone|iPod/.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    var standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
    var os = /Android/.test(ua) ? 'Android' : ios ? (/iPad/.test(ua) || !/iPhone|iPod/.test(ua) ? 'iPad' : 'iPhone') : /Windows/.test(ua) ? 'Windows' : /Mac/.test(ua) ? 'Mac' : /Linux/.test(ua) ? 'Linux' : 'Device';
    var br = /Edg\\//.test(ua) ? 'Edge' : /SamsungBrowser/.test(ua) ? 'Samsung Internet' : /Firefox\\//.test(ua) ? 'Firefox' : /Chrome\\//.test(ua) ? 'Chrome' : /Safari\\//.test(ua) ? 'Safari' : 'browser';
    return os + ' · ' + (standalone ? 'app' : br);
  }
  function sendSub(sub) {
    var j = sub.toJSON();
    return post('/api/admin/tasks/push/subscribe', { endpoint: j.endpoint, keys: j.keys, device: pushDeviceName() });
  }
  /** Quiet check-in. Resolves true when it put this device back on the server. Never asks for anything. */
  function heal(force) {
    if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) return Promise.resolve(false);
    if (Notification.permission !== 'granted' || document.body.hasAttribute('data-preview')) return Promise.resolve(false);
    var last = +(stored(CHECKED) || 0);
    if (!force && Date.now() - last < 15 * 60 * 1000) return Promise.resolve(false);
    store(CHECKED, String(Date.now()));
    return navigator.serviceWorker.register('/sw.js', { scope: '/' }).then(function () { return navigator.serviceWorker.ready; }).then(function (reg) {
      return reg.pushManager.getSubscription().then(function (sub) {
        return post('/api/admin/tasks/push/check', sub ? { endpoint: sub.endpoint } : {}).then(function (st) {
          if (st.known) { store(FLAG, st.user); return false; }
          if (stored(FLAG) !== st.user || !st.key) return false;
          // Switched on here by this person, but the server lost it (or the browser dropped it): put it back.
          return (sub ? Promise.resolve(sub) : reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(st.key) }))
            .then(sendSub).then(function () { return true; });
        });
      });
    }).catch(function () { return false; });
  }

  var box = document.getElementById('tk-push');
  if (!box) { heal(false); }
  else {
    var key = box.getAttribute('data-key');
    var me = box.getAttribute('data-user');
    var state = box.querySelector('.tk-np-state');
    var text = box.querySelector('[data-push-text]');
    var hint = box.querySelector('[data-push-hint]');
    var bOn = box.querySelector('[data-push-on]'), bOff = box.querySelector('[data-push-off]'), bTest = box.querySelector('[data-push-test]');
    var ios = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    var standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
    var known = Array.prototype.map.call(document.querySelectorAll('.tk-np-devs [data-endpoint]'), function (li) { return li.getAttribute('data-endpoint'); });
    function show(s, t, h) {
      state.setAttribute('data-state', s); text.textContent = t; hint.textContent = h || '';
      bOn.hidden = s !== 'off'; bOff.hidden = s !== 'on'; bTest.hidden = s !== 'on';
    }
    function refresh() {
      if (!('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
        if (ios && !standalone) { box.querySelector('[data-push-ios]').hidden = false; return show('na', 'Add Tally Smart Portal to your Home Screen first'); }
        return show('na', 'This browser can’t show notifications', 'Use Chrome or Edge on Android or a computer, or the Home Screen app on an iPhone.');
      }
      if (Notification.permission === 'denied') return show('denied', 'Notifications are blocked for this site',
        ios ? 'Open Settings > Notifications > Tally Smart Portal and allow them, then come back here.' : 'Click the lock (or settings) icon next to the web address, allow Notifications, then reload this page.');
      if (!key) return show('na', 'Notifications are not ready yet', 'Try again in a minute.');
      pushSub().then(function (sub) {
        if (sub && known.indexOf(sub.endpoint) >= 0) {
          store(FLAG, me);
          document.querySelectorAll('.tk-np-devs [data-endpoint]').forEach(function (li) { if (li.getAttribute('data-endpoint') === sub.endpoint) li.querySelector('[data-this-device]').hidden = false; });
          return show('on', 'On for this device');
        }
        // Not on the list. If this person switched it on here, the server lost it: put it back quietly.
        // (A device someone else switched on is left alone; Turn on moves it to you.)
        if (stored(FLAG) === me) {
          show('loading', 'Checking…');
          return heal(true).then(function (back) {
            if (back) { say('Notifications were back on for this device'); setTimeout(function () { location.reload(); }, 600); }
            else show('off', 'Off for this device', 'Turn it on to get a notification when you get a task, even when Tally Smart Portal is closed.');
          });
        }
        show('off', 'Off for this device', 'Turn it on to get a notification when you get a task, even when Tally Smart Portal is closed.');
      });
    }
    bOn.addEventListener('click', function () {
      bOn.disabled = true;
      // Must come straight from the tap: iPhones only ask for permission after a button press.
      Notification.requestPermission().then(function (p) {
        if (p !== 'granted') { refresh(); throw new Error(p === 'denied' ? 'Notifications were blocked.' : 'Notifications were not allowed.'); }
        return navigator.serviceWorker.register('/sw.js', { scope: '/' }).then(function () { return navigator.serviceWorker.ready; });
      }).then(function (reg) {
        return reg.pushManager.getSubscription().then(function (old) {
          return old || reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) });
        });
      }).then(sendSub)
        .then(function () { store(FLAG, me); say('Notifications are on for this device'); setTimeout(function () { location.reload(); }, 600); })
        .catch(function (err) { say(err.message || 'Could not turn notifications on'); })
        .then(function () { bOn.disabled = false; });
    });
    bOff.addEventListener('click', function () {
      bOff.disabled = true;
      pushSub().then(function (sub) { return forget(sub, 'off'); }).then(function () { say('Notifications are off for this device'); setTimeout(function () { location.reload(); }, 600); });
    });
    bTest.addEventListener('click', function () {
      bTest.disabled = true;
      post('/api/admin/tasks/push/test').then(function () { say('Test sent. It should pop up in a few seconds.'); }, function (err) { say(err.message); })
        .then(function () { bTest.disabled = false; });
    });
    refresh();
  }
})();
`;
