/* Tally Smart Portal backend: push notifications on this phone or computer (core since v0.1.115, used by
   Callouts and Tasks), and the count on the Callouts tab. Loaded on every backend page. */
(function () {
  function say(m) { if (window.TF) window.TF.toast(m); }

  // ---------------------------------------------------------------- count on the Callouts tab
  // Callouts with something new for me (a new callout, or a change since I last opened it). Same red badge as Tasks.
  var co = document.querySelector('.nav a[href="/admin/callouts"]');
  if (co && !document.body.hasAttribute('data-preview')) {
    fetch('/api/admin/callouts/badge', { credentials: 'same-origin' }).then(function (r) { return r.ok ? r.json() : null; }).then(function (out) {
      if (!out || !out.count) return;
      var b = document.createElement('span');
      b.className = 'tk-count';
      b.textContent = out.count > 99 ? '99+' : String(out.count);
      b.title = out.count + ' callout' + (out.count === 1 ? '' : 's') + ' with something new';
      co.appendChild(b);
    }).catch(function () {});
  }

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
      fetch('/api/admin/push/unsubscribe', { method: 'POST', headers: { 'content-type': 'application/json' }, body: body, credentials: 'same-origin', keepalive: true }).catch(function () {}),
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
    var br = /Edg\//.test(ua) ? 'Edge' : /SamsungBrowser/.test(ua) ? 'Samsung Internet' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'browser';
    return os + ' · ' + (standalone ? 'app' : br);
  }
  function sendSub(sub) {
    var j = sub.toJSON();
    return post('/api/admin/push/subscribe', { endpoint: j.endpoint, keys: j.keys, device: pushDeviceName() });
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
        return post('/api/admin/push/check', sub ? { endpoint: sub.endpoint } : {}).then(function (st) {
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
            else show('off', 'Off for this device', 'Turn it on to hear about callouts and tasks, even when Tally Smart Portal is closed.');
          });
        }
        show('off', 'Off for this device', 'Turn it on to hear about callouts and tasks, even when Tally Smart Portal is closed.');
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
      post('/api/admin/push/test').then(function () { say('Test sent. It should pop up in a few seconds.'); }, function (err) { say(err.message); })
        .then(function () { bTest.disabled = false; });
    });
    refresh();
  }
})();
