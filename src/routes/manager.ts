import type { FastifyInstance } from 'fastify';
import { can, canSetRights } from '../auth.js';
import { query } from '../db.js';
import type { CardId } from '../managers/rights.js';
import { superManager } from '../managers/rights.js';
import { html } from '../lib/html.js';
import { adminPage, icon } from '../views/layout.js';
import { boxCounts } from '../suggestion-box/model.js';
import { projectCounts } from '../projects/model.js';
import { toLogin } from '../lib/pages.js';
import { FORMS } from '../forms/registry.js';
import { getRecipients } from '../lib/settings.js';

// Manager portal: the manager's own tab (the developer has it too, for now). Cards open the
// Employees and Service Providers pages, the Leave and Overtime requests (accept or deny)
// and the Suggestion box (only the manager reads it and comments back). The Admin row holds
// Form settings, Users and the Audit log (moved off the top tabs, Jandre 2026-12-11).

export default async function managerRoutes(app: FastifyInstance) {
  app.get('/admin/manager', async (req, reply) => {
    const user = req.user;
    if (!user) return toLogin(req, reply);
    if (user.isTechnician) return reply.redirect('/admin/site-reports');
    if (!user.isManager) return reply.redirect('/admin/portal');

    const c = (
      await query<{ employees: number; filled: number; leave_review: number; leave_short: number; ot_review: number; ot_minutes: number; staff: number; subs: number; cc_unchecked: number; pc_review: number; pc_to_pay: number; cc_holders: number; audit_today: number }>(
        `SELECT (SELECT count(*)::int FROM users WHERE active AND role = 'user') AS employees,
                (SELECT count(*)::int FROM users u JOIN employee_profiles p ON p.user_id = u.id WHERE u.active AND u.role = 'user' AND p.info_updated_at IS NOT NULL) AS filled,
                (SELECT count(*)::int FROM leave_requests WHERE status = 'in_review') AS leave_review,
                (SELECT count(*)::int FROM leave_requests WHERE status = 'in_review' AND short_notice) AS leave_short,
                (SELECT count(*)::int FROM overtime_requests WHERE status = 'in_review') AS ot_review,
                (SELECT coalesce(sum(minutes), 0)::int FROM overtime_requests WHERE status = 'in_review') AS ot_minutes,
                (SELECT count(*)::int FROM users WHERE active AND role <> 'technician') AS staff,
                (SELECT count(*)::int FROM users WHERE active AND role = 'technician') AS subs,
                (SELECT count(*)::int FROM card_slips WHERE record_type = 'card' AND NOT checked) AS cc_unchecked,
                (SELECT count(*)::int FROM card_slips WHERE status = 'in_review') AS pc_review,
                (SELECT count(*)::int FROM card_slips WHERE status = 'approved') AS pc_to_pay,
                (SELECT count(*)::int FROM card_holders h JOIN users u ON u.id = h.user_id WHERE u.active) AS cc_holders,
                (SELECT count(*)::int FROM audit_log WHERE at >= date_trunc('day', now() AT TIME ZONE 'Africa/Johannesburg') AT TIME ZONE 'Africa/Johannesburg') AS audit_today`,
      )
    ).rows[0];
    const sup = await superManager();
    // Manager Portal Rights: each manager sees only the cards the Super Manager ticked for them.
    const show = (c: CardId) => can(user, c);
    const mainCards: CardId[] = ['projects', 'employees', 'subcontractors', 'leave', 'overtime', 'credit_cards', 'claims', 'suggestion_box', 'news'];
    const adminCards: CardId[] = ['form_settings', 'users', 'audit'];
    const box = await boxCounts();
    const pj = await projectCounts();
    const noRecipients = (await Promise.all(FORMS.filter((f) => f.kind !== 'callout').map((f) => getRecipients(f.slug)))).filter((r) => !r.length).length;
    // Tiles like the Employee portal (v0.1.99): they only open the lists; nothing new is filled in from here.
    // A small red number shows what needs a manager (waiting for a decision, not checked, overdue, unread).
    const tile = (href: string, ico: string, name: string, badge = 0, title = '') =>
      html`<a class="ptile${badge ? ' waits' : ''}" href="${href}"${title && badge ? html` title="${badge} ${title}"` : ''}>${icon(ico)}<span>${name}</span>${badge ? html`<em class="ptile-badge">${badge > 99 ? '99+' : badge}</em>` : ''}</a>`;
    const rightsCard = canSetRights(user) ? tile('/admin/manager-rights', 'manager', 'Manager Portal Rights') : '';

    const body = html`
      ${mainCards.some(show) || rightsCard ? '' : html`<p class="empty">No Manager portal cards are ticked for you yet. Ask the Manager${sup ? ` (${sup.name})` : ''} to give you rights under Manager Portal Rights.</p>`}
      <nav class="ptiles mgr-tiles" aria-label="Manager portal">
        ${show('projects') ? tile('/admin/projects', 'projects', 'Projects & Small Jobs', pj.overdue, 'overdue') : ''}
        ${show('employees') ? tile('/admin/employees', 'employees', 'Employees') : ''}
        ${show('subcontractors') ? tile('/admin/service-providers', 'subcontractor', 'Service Providers') : ''}
        ${show('leave') ? tile('/admin/leave', 'leave', 'Leave Requests', c.leave_review, 'waiting for you') : ''}
        ${show('overtime') ? tile('/admin/overtime', 'overtime', 'Overtime Requests', c.ot_review, 'waiting for you') : ''}
        ${show('credit_cards') ? tile('/admin/credit-cards', 'card', 'Credit Cards', c.cc_unchecked, 'not checked') : ''}
        ${show('claims') ? tile('/admin/claims', 'wallet', 'Personal Claims', c.pc_review, 'waiting for you') : ''}
        ${show('suggestion_box') ? tile('/admin/suggestion-box', 'box', 'Suggestion Box', box.unseen, 'new') : ''}
        ${show('news') ? tile('/admin/news', 'news', 'News') : ''}
      </nav>
      ${adminCards.some(show) || rightsCard ? html`<h2 class="mgr-sub">Admin</h2>` : ''}
      <nav class="ptiles mgr-tiles" aria-label="Admin">
        ${rightsCard}
        ${show('form_settings') ? tile('/admin/form-settings', 'forms', 'Form Settings', noRecipients, 'with nobody to email') : ''}
        ${show('users') ? tile('/admin/users', 'users', 'Users') : ''}
        ${show('audit') ? tile('/admin/audit', 'audit', 'Audit Log') : ''}
      </nav>`;
    return reply.type('text/html; charset=utf-8').header('cache-control', 'no-store').send(adminPage({ title: 'Manager portal', active: 'manager', user, body }));
  });
}
