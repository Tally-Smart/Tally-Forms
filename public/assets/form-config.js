// Reads the form's settings from its JSON data block (see formConfigScript in src/lib/html.ts).
(function () {
  var el = document.getElementById('tally-form-config');
  if (!el) return;
  try { window.TALLY_FORM = JSON.parse(el.textContent); } catch (e) { window.TALLY_FORM = null; }
})();
