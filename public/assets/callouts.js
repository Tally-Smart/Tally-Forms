/* Callouts tracker: show the schedule fields only when they apply, and the client message/email
   option only for the statuses that email the client (Scheduled, Completed). */
(function () {
  document.querySelectorAll('form.co-tracker').forEach(form => {
    const status = form.querySelector('[name=status]');
    const sched = form.querySelector('.co-sched');
    const msg = form.querySelector('.co-msg');
    const check = form.querySelector('.co-check');
    const date = form.querySelector('[name=scheduled_date]');
    const start = status.value;
    function update() {
      const s = status.value;
      sched.hidden = s === 'new';
      date.required = s === 'scheduled';
      const emails = s === 'scheduled' || (s === 'completed' && start !== 'completed');
      msg.hidden = !emails; check.hidden = !emails;
    }
    status.addEventListener('change', update);
    update();
  });
})();
