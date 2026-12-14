import type { FastifyInstance } from 'fastify';
import { can, canSetRights } from '../auth.js';
import { query } from '../db.js';
import type { CardId } from '../managers/rights.js';
import { superManager } from '../managers/rights.js';
import { html } from '../lib/html.js';
import { listManagers, joinNames } from '../leave/model.js';
import { fmtHours } from '../overtime/model.js';
import { adminPage, icon } from '../views/layout.js';
import { subcontractorCounts } from './subcontractors.js';
import { boxCounts } from '../suggestion-box/model.js';
import { projectCounts } from '../projects/model.js';
import { fmtPosted, newsCounts } from '../news/model.js';
import { toLogin } from '../lib/pages.js';
import { FORMS } from '../forms/registry.js';
import { getRecipients } from '../lib/settings.js';

// Manager portal: the manager's own tab (the developer has it too, for now). Cards open the
// Employees and Subcontractors pages, the Leave and Overtime requests (accept or deny)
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
    const mgrs = await listManagers();
    const sup = await superManager();
    const others = mgrs.filter((m) => m.id !== user.id);
    // Manager Portal Rights: each manager sees only the cards the Super Manager ticked for them.
    const show = (c: CardId) => can(user, c);
    const mainCards: CardId[] = ['projects', 'employees', 'subcontractors', 'leave', 'overtime', 'credit_cards', 'claims', 'suggestion_box', 'news'];
    const adminCards: CardId[] = ['form_settings', 'users', 'audit'];
    const supText = sup ? (sup.id === user.id ? html`You are the <b>Manager</b> and see every card. ` : html`<b>${sup.name}</b> is the Manager. `) : '';
    const rightsCard = canSetRights(user)
      ? html`<a class="pcard pcard-super" href="/admin/manager-rights">
          <span class="pcard-ico">${icon('manager')}</span>
          <span><b>Manager Portal Rights</b><small>Tick which cards each Portal Admin may open, and choose who each card's emails go to. Only the Manager and the developer see this.
            <span class="pill mgr">${mgrs.length} Portal Admin${mgrs.length === 1 ? '' : 's'}</span></small></span>
          <span class="btn btn-ghost">Open</span>
        </a>`
      : '';
    const sc = await subcontractorCounts();
    const box = await boxCounts();
    const pj = await projectCounts();
    const news = await newsCounts();
    const noRecipients = (await Promise.all(FORMS.filter((f) => f.kind !== 'callout').map((f) => getRecipients(f.slug)))).filter((r) => !r.length).length;
    const waiting = (n: number) => (n ? html`<span class="pill wait">${n} waiting for you</span>` : html`<span class="pill ok">Nothing waiting</span>`);

    const body = html`
      <p class="hint">${user.isSuperManager ? html`You are the <b>Manager</b> and see every card. Portal Admins: <b>${joinNames(mgrs.map((m) => m.name), 'none yet')}</b>; each sees only the cards you tick under Manager Portal Rights.` : mgrs.some((m) => m.id === user.id) ? html`Only the Portal Admins (${others.length ? html`you and <b>${joinNames(others.map((m) => m.name))}</b>` : 'you'})${sup ? html` and the Manager (<b>${sup.name}</b>)` : ''} see this. You see the cards ${sup ? 'the Manager' : 'the developer'} ticked for you.` : html`${supText}Only ${mgrs.length > 1 ? 'the Portal Admins' : 'the Portal Admin'}${mgrs.length ? html` (<b>${joinNames(mgrs.map((m) => m.name))}</b>)` : ''}${sup ? ', the Manager' : ''} and you (developer, with manager rights) see this.`} Open a card to review requests, read suggestions, see your employees and subcontractors, or manage form settings, users and the audit log.</p>
      ${mainCards.some(show) || rightsCard ? '' : html`<p class="empty">No Manager portal cards are ticked for you yet. Ask the Manager${sup ? ` (${sup.name})` : ''} to give you rights under Manager Portal Rights.</p>`}
      <div class="portal-forms mgr-cards">
        ${show('projects') ? html`<a class="pcard" href="/admin/projects">
          <span class="pcard-ico">${icon('projects')}</span>
          <span><b>Projects &amp; small jobs</b><small>Every project and small job, who is in charge and who helps.
            <span class="pill">${pj.projects} project${pj.projects === 1 ? '' : 's'} · ${pj.jobs} small job${pj.jobs === 1 ? '' : 's'} open</span>${pj.overdue ? html` <span class="pill bad">${pj.overdue} overdue</span>` : ''}${pj.unassigned ? html` <span class="pill warn">${pj.unassigned} with nobody in charge</span>` : ''}</small></span>
          <span class="btn btn-ghost">Open</span>
        </a>` : ''}
        ${show('employees') ? html`<a class="pcard" href="/admin/employees">
          <span class="pcard-ico">${icon('employees')}</span>
          <span><b>Employees</b><small>Personal information and leave days left for each employee.
            <span class="pill">${c.employees} employee${c.employees === 1 ? '' : 's'} · ${c.filled} filled in</span></small></span>
          <span class="btn btn-ghost">Open</span>
        </a>` : ''}
        ${show('subcontractors') ? html`<a class="pcard" href="/admin/subcontractors">
          <span class="pcard-ico">${icon('subcontractor')}</span>
          <span><b>Subcontractors</b><small>Subcontractors' personal information, certificates, passports and medicals.
            <span class="pill">${sc.techs} subcontractor${sc.techs === 1 ? '' : 's'} · ${sc.certs} certificate${sc.certs === 1 ? '' : 's'}</span>${sc.expired ? html` <span class="pill bad">${sc.expired} expired</span>` : ''}${sc.soon ? html` <span class="pill warn">${sc.soon} expiring soon</span>` : ''}</small></span>
          <span class="btn btn-ghost">Open</span>
        </a>` : ''}
        ${show('leave') ? html`<a class="pcard" href="/admin/leave">
          <span class="pcard-ico">${icon('leave')}</span>
          <span><b>Leave requests</b><small>Accept or deny leave. Excel report of days per person.
            ${waiting(c.leave_review)}${c.leave_short ? html` <span class="pill warn">${c.leave_short} short notice</span>` : ''}</small></span>
          <span class="btn ${c.leave_review ? 'btn-primary' : 'btn-ghost'}">Open</span>
        </a>` : ''}
        ${show('overtime') ? html`<a class="pcard" href="/admin/overtime">
          <span class="pcard-ico">${icon('overtime')}</span>
          <span><b>Overtime requests</b><small>Accept or deny overtime. Excel report of hours per person.
            ${waiting(c.ot_review)}${c.ot_review ? html` <span class="pill">${fmtHours(c.ot_minutes)}</span>` : ''}</small></span>
          <span class="btn ${c.ot_review ? 'btn-primary' : 'btn-ghost'}">Open</span>
        </a>` : ''}
        ${show('credit_cards') ? html`<a class="pcard" href="/admin/credit-cards">
          <span class="pcard-ico">${icon('card')}</span>
          <span><b>Credit cards</b><small>Everyone's credit card slips with photos. Filter, sort and export to Excel; choose who holds a card.
            <span class="pill">${c.cc_holders} card holder${c.cc_holders === 1 ? '' : 's'}</span>${c.cc_unchecked ? html` <span class="pill wait">${c.cc_unchecked} not checked</span>` : ''}</small></span>
          <span class="btn btn-ghost">Open</span>
        </a>` : ''}
        ${show('claims') ? html`<a class="pcard" href="/admin/claims">
          <span class="pcard-ico">${icon('wallet')}</span>
          <span><b>Personal claims</b><small>Money employees spent from their own account. Approve or decline, then mark paid. Filter, sort and Excel.
            ${waiting(c.pc_review)}${c.pc_to_pay ? html` <span class="pill">${c.pc_to_pay} to pay</span>` : ''}</small></span>
          <span class="btn ${c.pc_review ? 'btn-primary' : 'btn-ghost'}">Open</span>
        </a>` : ''}
        ${show('suggestion_box') ? html`<a class="pcard" href="/admin/suggestion-box">
          <span class="pcard-ico">${icon('box')}</span>
          <span><b>Suggestion box</b><small>Employees' suggestions. Only you read them; comment back or mark them planned or done.
            ${box.unseen ? html`<span class="pill wait">${box.unseen} new</span>` : html`<span class="pill ok">All read</span>`}${box.open ? html` <span class="pill">${box.open} open</span>` : ''}</small></span>
          <span class="btn ${box.unseen ? 'btn-primary' : 'btn-ghost'}">Open</span>
        </a>` : ''}
        ${show('news') ? html`<a class="pcard" href="/admin/news">
          <span class="pcard-ico">${icon('news')}</span>
          <span><b>News of the week</b><small>Post announcements for every employee. They show in the Employee portal; nobody is emailed.
            ${news.total ? html`<span class="pill">${news.week} this week</span> <span class="pill">Last posted ${fmtPosted(news.latest!)}</span>` : html`<span class="pill">Nothing posted yet</span>`}</small></span>
          <span class="btn btn-ghost">Open</span>
        </a>` : ''}
      </div>
      ${adminCards.some(show) || rightsCard ? html`<h2 class="mgr-sub">Admin</h2>` : ''}
      <div class="portal-forms mgr-cards">
        ${rightsCard}
        ${show('form_settings') ? html`<a class="pcard" href="/admin/form-settings">
          <span class="pcard-ico">${icon('forms')}</span>
          <span><b>Form settings</b><small>Who each form is emailed to, pre-filled links for clients and submission counts.
            ${noRecipients ? html`<span class="pill warn">${noRecipients} form${noRecipients === 1 ? '' : 's'} with nobody to email</span>` : html`<span class="pill ok">All forms have recipients</span>`}</small></span>
          <span class="btn ${noRecipients ? 'btn-primary' : 'btn-ghost'}">Open</span>
        </a>` : ''}
        ${show('users') ? html`<a class="pcard" href="/admin/users">
          <span class="pcard-ico">${icon('users')}</span>
          <span><b>Users</b><small>Add users, reset passwords, change access, disable or delete.
            <span class="pill">${c.staff} Tally Employee${c.staff === 1 ? '' : 's'} · ${c.subs} subcontractor${c.subs === 1 ? '' : 's'}</span></small></span>
          <span class="btn btn-ghost">Open</span>
        </a>` : ''}
        ${show('audit') ? html`<a class="pcard" href="/admin/audit">
          <span class="pcard-ico">${icon('audit')}</span>
          <span><b>Audit log</b><small>Who did what and when, newest first.
            <span class="pill">${c.audit_today} today</span></small></span>
          <span class="btn btn-ghost">Open</span>
        </a>` : ''}
      </div>`;
    return reply.type('text/html; charset=utf-8').header('cache-control', 'no-store').send(adminPage({ title: 'Manager portal', active: 'manager', user, body }));
  });
}
