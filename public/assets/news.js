/* Tally Smart Portal: picture for a News of the week post (Manager portal). Needs admin.js first.
   The picture is shrunk here (longest side 1600 px, JPEG) and sent as a data: URL in the hidden "image" field;
   "image_remove" = 1 takes the saved picture off. The manager picks Banner (wide strip on top) or Picture (under the text). */
(function () {
  const $ = (s, r = document) => r.querySelector(s);
  const $$ = (s, r = document) => [...r.querySelectorAll(s)];
  const MAX_SIDE = 1600;

  function shrink(file) {
    return new Promise((resolve, reject) => {
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        URL.revokeObjectURL(url);
        const scale = Math.min(1, MAX_SIDE / Math.max(img.naturalWidth, img.naturalHeight));
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(img.naturalWidth * scale));
        c.height = Math.max(1, Math.round(img.naturalHeight * scale));
        const ctx = c.getContext('2d');
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
        ctx.drawImage(img, 0, 0, c.width, c.height);
        let data = c.toDataURL('image/jpeg', 0.85);
        if (data.length > 3_000_000) data = c.toDataURL('image/jpeg', 0.65);
        resolve(data);
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error(`${file.name || 'That file'} could not be read as a picture`)); };
      img.src = url;
    });
  }

  $$('.news-pic').forEach(box => {
    const form = box.closest('form');
    const prev = $('.news-pic-prev', box), pimg = $('img', prev), input = $('input[type=file]', box);
    const pick = $('.news-pic-pick', box), del = $('.news-pic-del', box), style = $('.news-style', box);
    const data = $('input[name=image]', box), remove = $('input[name=image_remove]', box);
    let current = box.dataset.current || '';

    function render() {
      const src = data.value || (remove.value ? '' : current);
      prev.hidden = !src; del.hidden = !src; style.hidden = !src;
      if (src) pimg.src = src;
      const banner = $('input[value=banner]', style).checked;
      prev.classList.toggle('banner', banner);
      $('span', pick).textContent = src ? 'Change picture' : 'Add a picture';
    }
    input.addEventListener('change', async () => {
      const f = input.files[0]; input.value = '';
      if (!f) return;
      if (!/^image\/(jpeg|png)$/.test(f.type) && !/\.(jpe?g|png)$/i.test(f.name)) return window.TF.toast('Only JPG or PNG pictures');
      try { data.value = await shrink(f); remove.value = ''; form.dataset.dirty = '1'; render(); }
      catch (err) { window.TF.toast(err.message); }
    });
    pick.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); input.click(); } });
    del.addEventListener('click', () => { data.value = ''; remove.value = current ? '1' : ''; form.dataset.dirty = '1'; render(); });
    $$('input[type=radio]', style).forEach(r => r.addEventListener('change', render));
    // A new post starts empty again after "Post to everyone".
    form.addEventListener('reset', () => setTimeout(() => { data.value = ''; remove.value = ''; render(); }));
    render();
  });
})();
