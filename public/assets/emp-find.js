// Employees / Subcontractors lists: "Find" box filters the cards, "Open all" / "Close all" toggles them.
(function () {
  var i = document.querySelector('.emp-find'), b = document.querySelector('.emp-all');
  if (!i) return;
  i.addEventListener('input', function () {
    var q = i.value.trim().toLowerCase();
    document.querySelectorAll('.emp').forEach(function (c) { c.hidden = q && c.dataset.name.indexOf(q) < 0; });
  });
  if (b) b.addEventListener('click', function () {
    var o = b.dataset.open === '1';
    document.querySelectorAll('.emp').forEach(function (c) { c.open = o; });
    b.dataset.open = o ? '0' : '1';
    b.textContent = o ? 'Close all' : 'Open all';
  });
})();
