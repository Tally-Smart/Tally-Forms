import type { FastifyInstance } from 'fastify';
import { query } from '../db.js';
import { html } from '../lib/html.js';
import { currentManager } from '../leave/model.js';
import { fmtHours } from '../overtime/model.js';
import { adminPage, icon } from '../views/layout.js';

// Manager portal: the manager's own tab (the developer has it too, for now). Cards open the
// Employees page and the Leave and Overtime requests, where the manager accepts or denies.

export default async function managerRoutes(app: FastifyInstance) {
  app.get('/admin/manager', async (req, reply) => {
    const user = req.user;
    if (!user) return reply.redirect(`/admin/login?next=${encodeURIComponent(req.url)}${req.sessionIdleExpired ? '&idle=1' : ''}`);
    if (user.isTechnician) return reply.redirect('/admin/site-reports');
    if (!user.isManager) return reply.redirect('/admin/portal');

    const c = (
      await query<{ employees: number; filled: number; leave_review: number; leave_short: number; ot_review: number; ot_minutes: number }>(
        `SELECT (SELECT count(*)::int FROM users WHERE active AND role = 'user') AS employees,
                (SELECT count(*)::int FROM users u JOIN employee_profiles p ON p.user_id = u.id WHERE u.active AND u.role = 'user' AND p.info_updated_at IS NOT NULL) AS filled,
                (SELECT count(*)::int FROM leave_requests WHERE status = 'in_review') AS leave_review,
                (SELECT count(*)::int FROM leave_requests WHERE status = 'in_review' AND short_notice) AS leave_short,
                (SELECT count(*)::int FROM overtime_requests WHERE status = 'in_review') AS ot_review,
                (SELECT coalesce(sum(minutes), 0)::int FROM overtime_requests WHERE status = 'in_review') AS ot_minutes`,
      )
    ).rows[0];
    const mgr = await currentManager();
    const waiting = (n: number) => (n ? html`<span class="pill wait">${n} waiting for you</span>` : html`<span class="pill ok">Nothing waiting</span>`);

    const body = html`
      <p class="hint">${mgr && mgr.id !== user.id ? html`Only the manager (<b>${mgr.name}</b>) and you (developer, with manager rights) see this.` : 'Only you (the manager) see this.'} Open a card to review requests or see your employees.</p>
      <div class="portal-forms">
        <a class="pcard" href="/admin/employees">
          <span class="pcard-ico">${icon('employees')}</span>
          <span><b>Employees</b><small>Personal information and leave days left for each employee.
            <span class="pill">${c.employees} employee${c.employees === 1 ? '' : 's'} · ${c.filled} filled in</span></small></span>
          <span class="btn btn-ghost">Open</span>
        </a>
        <a class="pcard" href="/admin/leave">
          <span class="pcard-ico">${icon('leave')}</span>
          <span><b>Leave requests</b><small>Accept or deny leave. Excel report of days per person.
            ${waiting(c.leave_review)}${c.leave_short ? html` <span class="pill warn">${c.leave_short} short notice</span>` : ''}</small></span>
          <span class="btn ${c.leave_review ? 'btn-primary' : 'btn-ghost'}">Open</span>
        </a>
        <a class="pcard" href="/admin/overtime">
          <span class="pcard-ico">${icon('overtime')}</span>
          <span><b>Overtime requests</b><small>Accept or deny overtime. Excel report of hours per person.
            ${waiting(c.ot_review)}${c.ot_review ? html` <span class="pill">${fmtHours(c.ot_minutes)}</span>` : ''}</small></span>
          <span class="btn ${c.ot_review ? 'btn-primary' : 'btn-ghost'}">Open</span>
        </a>
      </div>`;
    return reply.type('text/html; charset=utf-8').header('cache-control', 'no-store').send(adminPage({ title: 'Manager portal', active: 'manager', user, body }));
  });
}
