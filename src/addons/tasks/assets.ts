// The Tasks add-on's stylesheet and script, kept inside the add-on folder and served by its own routes.
// Colours come from the core theme variables, so light and dark mode both work.

export const TASKS_CSS = `
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip:rect(0 0 0 0);white-space:nowrap}
.pill.tk-fb{background:#3F3F46;color:#fff}
:root[data-theme="dark"] .pill.tk-fb{background:#E4E4E7;color:#18181B}
.tk-private-note{display:inline-flex;gap:6px;align-items:center;font-size:12.5px}
.tk-quick{display:flex;gap:10px;align-items:flex-end;flex-wrap:wrap;padding:14px 16px}
.tk-quick .grow{flex:1 1 320px}
.tk-quick .form-msg{flex-basis:100%;margin:0}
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
.tk-st.on:not(.wait):not(.warn):not(.ok):not(.tk-fb){background:var(--grey)}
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
.tk-jump{display:none;margin:0 0 12px}
@media (max-width:980px){.tk-jump{display:inline-flex}}
.nav .tk-count{background:#fff;color:var(--red);border-radius:10px;padding:0 7px;font:800 11px var(--font-head);line-height:18px;margin-left:2px}
.nav a:not(.on) .tk-count{background:var(--red);color:#fff}
`;

export const TASKS_JS = `/* Tasks add-on: count on the Tasks tab, and file uploads on a task. */
(function () {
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
})();
`;
