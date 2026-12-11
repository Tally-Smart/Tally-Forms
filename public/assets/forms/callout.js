// Page script for the callout form (kept out of the HTML so the Content-Security-Policy can block inline scripts).
(function(){
  const MAX = 6, EDGE = 1600;
  const form = document.getElementById('form');
  const box = document.getElementById('photos');
  const add = box.querySelector('.co-add');
  const file = add.querySelector('input');
  const photos = []; // { name, data }

  // Your details and site are remembered on this device after a callout, so the next one is quicker.
  const ME = 'tally-callout-me';
  const KEEP = ['company', 'contact_name', 'contact_phone', 'contact_email', 'site_name', 'site_address'];
  const hasDraft = !!localStorage.getItem('tally-draft:callout');
  const fromLink = [...new URLSearchParams(location.search).keys()].length > 0;
  if (!hasDraft && !fromLink) {
    try {
      const me = JSON.parse(localStorage.getItem(ME) || 'null');
      if (me) KEEP.forEach(n => { const i = form.querySelector(`[name="${n}"]`); if (i && !i.value && typeof me[n] === 'string') i.value = me[n]; });
    } catch (e) { localStorage.removeItem(ME); }
  }

  // Phone photos are shrunk before sending (longest side 1600 px, JPEG), so they upload quickly on mobile data.
  function shrink(f) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(f);
      const img = new Image();
      img.onload = () => {
        const k = Math.min(1, EDGE / Math.max(img.naturalWidth, img.naturalHeight));
        const c = document.createElement('canvas');
        c.width = Math.round(img.naturalWidth * k); c.height = Math.round(img.naturalHeight * k);
        const g = c.getContext('2d'); g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
        g.drawImage(img, 0, 0, c.width, c.height);
        URL.revokeObjectURL(url);
        resolve(c.toDataURL('image/jpeg', 0.82));
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error(`${f.name} could not be read as a picture`)); };
      img.src = url;
    });
  }
  function render() {
    box.querySelectorAll('.co-ph').forEach(el => el.remove());
    photos.forEach((p, i) => {
      const el = document.createElement('div');
      el.className = 'co-ph';
      el.innerHTML = '<img alt=""><span class="n"></span><button type="button" class="x" aria-label="Remove photo">✕</button>';
      el.querySelector('img').src = p.data;
      el.querySelector('.n').textContent = i + 1;
      el.querySelector('.x').addEventListener('click', () => { photos.splice(i, 1); render(); });
      add.before(el);
    });
    add.hidden = photos.length >= MAX;
  }
  async function addFiles(list) {
    for (const f of [...list]) {
      if (photos.length >= MAX) { alertMsg(`You can add up to ${MAX} photos.`); break; }
      if (!/^image\//.test(f.type)) continue;
      try { photos.push({ name: f.name || `Photo ${photos.length + 1}`, data: await shrink(f) }); render(); }
      catch (e) { alertMsg(e.message); }
    }
  }
  function alertMsg(m) { const n = box.parentElement.querySelector('.co-photo-note'); n.textContent = m; n.classList.add('warn'); }
  file.addEventListener('change', () => { addFiles(file.files); file.value = ''; });
  add.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); file.click(); } });

  TallyForms.init({
    form: '#form', key: 'callout', prefix: 'CO', refInHeader: false,
    extraBody: () => ({ photos }),
    onSubmitted: data => {
      const me = {}; KEEP.forEach(n => { me[n] = data[n] || ''; });
      localStorage.setItem(ME, JSON.stringify(me));
    },
  });
})();
