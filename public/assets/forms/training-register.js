// Page script for the training-register form (kept out of the HTML so the Content-Security-Policy can block inline scripts).
(function(){
  const MAX = 20, people = document.getElementById('people'), addBtn = document.getElementById('add'), count = document.getElementById('count');
  let seq = 0;
  function renumber(){
    [...people.children].forEach((p,i)=>{ p.querySelector('h3 i').textContent = String(i+1).padStart(2,'0'); });
    const n = people.children.length;
    count.textContent = n + (n === 1 ? ' attendee' : ' attendees');
    addBtn.disabled = n >= MAX;
    people.querySelectorAll('.icon-btn').forEach(b => b.hidden = n === 1);
  }
  function addPerson(){
    const id = ++seq, el = document.createElement('div');
    el.className = 'person';
    el.innerHTML = `
      <div class="person-h"><h3><i></i>Attendee</h3>
        <button type="button" class="icon-btn" aria-label="Remove attendee"><svg width="16" height="16" viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"/></svg></button></div>
      <div class="cells c3">
        <div class="field"><label for="p${id}n">Full name</label><input class="input" id="p${id}n" name="attendee_${id}_name" placeholder="Full name"></div>
        <div class="field"><label for="p${id}p">Position</label><input class="input" id="p${id}p" name="attendee_${id}_position" placeholder="e.g. Control room operator"></div>
        <div class="field"><label for="p${id}c">Company</label><input class="input" id="p${id}c" name="attendee_${id}_company" placeholder="Company"></div>
        <div class="span" data-sig="attendee_${id}_signature" data-label="Signature"></div>
      </div>`;
    el.querySelector('.icon-btn').onclick = () => { el.remove(); renumber(); document.dispatchEvent(new Event('tally:change')); };
    people.appendChild(el);
    TallyForms.buildSig(el.querySelector('[data-sig]'));
    renumber();
    return el;
  }
  addBtn.onclick = () => { const el = addPerson(); el.querySelector('input').focus(); document.dispatchEvent(new Event('tally:change')); };
  addPerson(); // one row to start; "Add attendee" adds more
  document.getElementById('tdate').valueAsDate = new Date();

  // Sign-off names follow the fields above as they are typed, until someone changes them by hand.
  const follow = (src, dst) => {
    const s = document.getElementById(src), d = document.getElementById(dst);
    let last = s.value.trim();
    const run = () => {
      const v = s.value.trim();
      if (!d.value.trim() || d.value.trim() === last) { d.value = v; d.dispatchEvent(new Event('input', { bubbles: true })); }
      last = v;
    };
    s.addEventListener('input', run); s.addEventListener('change', run); return run;
  };
  const m1 = follow('trainer', 'trainerName');
  const m2 = follow('contact', 'clientRep');
  const m3 = follow('company', 'clientName');

  TallyForms.init({
    form: '#form', key: 'training-register', prefix: 'TR', refInHeader: false, talq: 'digits',
    beforeRestore(data){
      const ids = [...new Set(Object.keys(data).map(k => (k.match(/^attendee_(\d+)_/)||[])[1]).filter(Boolean))].map(Number);
      if (!ids.length) return;
      people.innerHTML = ''; seq = Math.min(...ids) - 1;
      const max = Math.max(...ids); while (seq < max) addPerson();
      [...people.children].forEach(p => { const n = +p.querySelector('input').name.split('_')[1]; if (!ids.includes(n)) p.remove(); });
      renumber();
    }
  });
  m1(); m2(); m3();
  document.querySelector('[data-tbc]').addEventListener('click', () => {
    const t = document.getElementById('ts'); t.value = 'TBC';
    t.dispatchEvent(new Event('input', { bubbles: true })); t.dispatchEvent(new Event('change', { bubbles: true }));
  });
})();
