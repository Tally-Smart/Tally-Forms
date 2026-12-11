// Page script for the signoff-handover form (kept out of the HTML so the Content-Security-Policy can block inline scripts).
(function(){
  const $ = id => document.getElementById(id);
  $('hdate').valueAsDate = new Date();
  function hours(){
    const tin = $('tin').value, tout = $('tout').value, out = $('hours');
    if (!tin || !tout) { out.className = 'out empty'; out.textContent = 'Auto'; return; }
    const m = s => { const [h, mi] = s.split(':').map(Number); return h * 60 + mi; };
    let d = m(tout) - m(tin); if (d < 0) d += 1440;
    out.className = 'out';
    out.textContent = Math.floor(d / 60) + 'h ' + String(d % 60).padStart(2, '0') + 'm';
  }
  $('tin').addEventListener('input', hours); $('tout').addEventListener('input', hours);
  $('form').addEventListener('change', hours);
  TallyForms.init({ form: '#form', key: 'signoff-handover', prefix: 'SO', refInHeader: false, talq: 'digits' });
  document.querySelector('[data-tbc]').addEventListener('click', () => {
    const t = $('ts'); t.value = 'TBC';
    t.dispatchEvent(new Event('input', { bubbles: true })); t.dispatchEvent(new Event('change', { bubbles: true }));
  });
})();
