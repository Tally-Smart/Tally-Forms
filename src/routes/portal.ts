import type { FastifyInstance } from 'fastify';
import { can } from '../auth.js';
import { query } from '../db.js';
import { html } from '../lib/html.js';
import { BALANCE_TYPES, NOTICE_DAYS, TYPES, listManagers, joinNames, managersLabel, datesText, fmtDay, todaySA, reference, type LeaveRow } from '../leave/model.js';
import { adminPage, fmtDateTime, icon, statCard } from '../views/layout.js';
import { MONTHLY_ACCRUAL, NO_BALANCE, completeness, fmtDays, getProfile, leaveBalances, savedBy } from '../employees/model.js';
import { leavePill, shortFlag } from './leave.js';
import { listDocs } from '../employees/documents.js';
import { BIRTHDAY_DAYS, dayMonth, upcomingBirthdays, weekday, whenText, type Birthday } from '../employees/birthdays.js';
import { LIST_SELECT, datesText as otDates, daysCountText, fmtHours, projectText, reference as otRef, type OvertimeRow } from '../overtime/model.js';
import { OPEN_STATUSES } from '../suggestions/model.js';
import { toLogin } from '../lib/pages.js';
import { cardText, cardsOf, fmtRand } from '../card-slips/model.js';
import { portalBoxes } from './card-slips.js';
import { newsCard } from './news.js';

// Employee portal: each signed-in employee's own forms (leave, overtime, suggestion box, personal information).
// Everything here is the signed-in person's own: nobody else's requests are listed. The one shared card is
// Upcoming birthdays: colleagues' names and day/month only (never the year or age). Beside it, News of the week:
// announcements the manager posts for everyone (routes/news.ts).

/** One birthday tile: day/month + weekday, name, and how soon. Never the year or age. */
const bdayItem = (b: Birthday, meId: string) => html`<li class="${b.inDays === 0 ? 'today' : ''}">
  <span class="bday-date"><b>${dayMonth(b.date)}</b><small>${weekday(b.date)}</small></span>
  <span class="bday-name"><b>${b.name}</b>${b.userId === meId ? html` <span class="pill">You</span>` : ''}${b.technician ? html` <span class="pill">Subcontractor</span>` : ''}</span>
  <span class="pill ${b.inDays === 0 ? 'ok' : b.inDays <= 7 ? 'wait' : ''}">${whenText(b.inDays)}</span></li>`;

export default async function portalRoutes(app: FastifyInstance) {
  // Every colleague's birthday (same people and same day/month-only rule as the Upcoming birthdays card), by month,
  // starting from today, so the coming ones are on top and the ones just past are at the end.
  app.get('/admin/portal/birthdays', async (req, reply) => {
    const user = req.user;
    if (!user) return toLogin(req, reply);
    if (user.isTechnician) return reply.redirect('/admin/site-reports');
    const all = await upcomingBirthdays(todaySA(), 366);
    const months: { label: string; items: Birthday[] }[] = [];
    for (const b of all) {
      const label = new Date(`${b.date.slice(0, 7)}-01T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }); // the year of the coming birthday, not of birth
      if (months.at(-1)?.label !== label) months.push({ label, items: [] });
      months.at(-1)!.items.push(b);
    }
    const body = html`
      <div class="toolbar"><a class="btn btn-ghost" href="/admin/portal">← Employee portal</a><span class="right muted">${all.length} birthday${all.length === 1 ? '' : 's'}</span></div>
      <p class="hint">Everyone who filled in their date of birth under Personal information, starting from today. Only the day and month are shown.</p>
      ${
        months.length
          ? months.map(
              (m) => html`<section class="card bdays">
                <div class="card-h"><h2>${icon('cake')} ${m.label}</h2><span class="right muted">${m.items.length}</span></div>
                <ul class="bday-list">${m.items.map((b) => bdayItem(b, user.id))}</ul>
              </section>`,
            )
          : html`<section class="card"><p class="muted">Nobody has filled in a date of birth yet.</p></section>`
      }`;
    return reply.type('text/html; charset=utf-8').header('cache-control', 'no-store').send(adminPage({ title: 'All birthdays', kicker: 'Employee portal', active: 'portal', user, body }));
  });


  app.get('/admin/portal', async (req, reply) => {
    const user = req.user;
    if (!user) return toLogin(req, reply);
    if (user.isTechnician) return reply.redirect('/admin/site-reports');

    const year = todaySA().slice(0, 4);
    const rows = (await query<LeaveRow>('SELECT * FROM leave_requests WHERE user_id = $1 ORDER BY (status = $2) DESC, off_start DESC, number DESC LIMIT 200', [user.id, 'in_review'])).rows;
    const c = (
      await query<{ days: number; review: number; upcoming: number; total: number }>(
        `SELECT coalesce(sum(days) FILTER (WHERE status = 'accepted' AND extract(year FROM off_start) = $2), 0)::int AS days,
                count(*) FILTER (WHERE status = 'in_review')::int AS review,
                count(*) FILTER (WHERE status = 'accepted' AND off_end >= $3::date)::int AS upcoming,
                count(*)::int AS total
           FROM leave_requests WHERE user_id = $1`,
        [user.id, Number(year), todaySA()],
      )
    ).rows[0];
    const ot = (await query<OvertimeRow>(`SELECT ${LIST_SELECT} WHERE o.user_id = $1 ORDER BY (o.status = 'in_review') DESC, d.last_date DESC NULLS LAST, o.number DESC LIMIT 200`, [user.id])).rows;
    const otc = (
      await query<{ month_min: number; review: number; review_min: number }>(
        `SELECT (SELECT coalesce(sum(d.minutes), 0)::int FROM overtime_days d JOIN overtime_requests r ON r.id = d.overtime_id
                  WHERE r.user_id = $1 AND r.status = 'accepted' AND to_char(d.work_date, 'YYYY-MM') = $2) AS month_min,
                count(*) FILTER (WHERE status = 'in_review')::int AS review,
                coalesce(sum(minutes) FILTER (WHERE status = 'in_review'), 0)::int AS review_min
           FROM overtime_requests WHERE user_id = $1`,
        [user.id, todaySA().slice(0, 7)],
      )
    ).rows[0];
    const monthName = new Date(`${todaySA().slice(0, 7)}-01T00:00:00Z`).toLocaleDateString('en-ZA', { month: 'long', timeZone: 'UTC' });
    const myDocs = (await listDocs([user.id])).get(user.id) ?? [];
    const docCount = { cv: myDocs.filter((d) => d.kind === 'cv').length, warning: myDocs.filter((d) => d.kind === 'warning').length, passport: myDocs.filter((d) => d.kind === 'passport').length };
    // Names follow Manager Portal Rights: who handles leave, and who reads the suggestion box.
    const [managers, boxManagers] = await Promise.all([listManagers('leave'), listManagers('suggestion_box')]);
    const mgrNames = joinNames(managers.map((m) => m.name));
    const boxNames = joinNames(boxManagers.map((m) => m.name));
    const profile = await getProfile(user.id);
    const done = profile?.info_updated_at ? completeness(profile.info) : null;
    const bal = (await leaveBalances([user.id], BALANCE_TYPES)).get(user.id) ?? NO_BALANCE;
    const left = bal.left;
    const bdays = await upcomingBirthdays(todaySA());
    const myBox = (await query<{ n: number; replies: number }>(
      `SELECT count(*)::int AS n, (SELECT count(*)::int FROM box_comments c JOIN box_suggestions b ON b.id = c.suggestion_id WHERE b.user_id = $1 AND c.body <> '') AS replies
         FROM box_suggestions WHERE user_id = $1`, [user.id])).rows[0];
    const devSugg = (await query<{ open: number; mine: number }>(
      `SELECT count(*) FILTER (WHERE status = ANY($1::text[]))::int AS open,
              count(*) FILTER (WHERE status = ANY($1::text[]) AND submitted_by = $2)::int AS mine FROM suggestions`, [OPEN_STATUSES, user.id])).rows[0];

    const myCards = await cardsOf(user.id);
    const slips = (await query<{ n: number; month_n: number; month_sum: string }>(
      `SELECT count(*)::int AS n, count(*) FILTER (WHERE to_char(tx_date, 'YYYY-MM') = $2)::int AS month_n,
              coalesce(sum(amount_cents) FILTER (WHERE to_char(tx_date, 'YYYY-MM') = $2), 0)::bigint AS month_sum
         FROM card_slips WHERE user_id = $1`, [user.id, todaySA().slice(0, 7)])).rows[0];

    const body = html`
      <p class="hint">Your own forms. What you submit here is only seen by you and <b>${managersLabel(managers)}</b>.</p>
      <div class="portal-forms">
        ${myCards || slips.n ? html`<a class="pcard" href="${myCards ? '/admin/portal/card-slips/new' : '/admin/portal/card-slips'}">
          <span class="pcard-ico">${icon('card')}</span>
          <span><b>Credit card slips</b><small>Log each purchase on your company card${myCards?.length ? ` (${myCards.map(cardText).join(', ')})` : ''} with a photo of the invoice.
            <span class="pill">${slips.n ? `${slips.month_n} this month · ${fmtRand(Number(slips.month_sum))}` : 'None yet'}</span></small></span>
          ${myCards ? html`<span class="btn btn-primary">${icon('plus')}Add slip</span>` : html`<span class="btn btn-ghost">Open</span>`}
        </a>` : ''}
        <a class="pcard" href="/admin/portal/overtime/new">
          <span class="pcard-ico">${icon('overtime')}</span>
          <span><b>Request overtime</b><small>Claim overtime you worked, or ask ahead for planned overtime: project or job, dates and hours.</small></span>
          <span class="btn btn-primary">${icon('plus')}Request</span>
        </a>
        <a class="pcard" href="/admin/portal/leave/new">
          <span class="pcard-ico">${icon('leave')}</span>
          <span><b>Apply for leave</b><small>Sick, vacation, family responsibility, unpaid or other leave. Non-sick leave at least ${NOTICE_DAYS} days ahead.</small></span>
          <span class="btn btn-primary">${icon('plus')}Apply</span>
        </a>
        <a class="pcard" href="/admin/portal/claims/new">
          <span class="pcard-ico">${icon('wallet')}</span>
          <span><b>Personal claim</b><small>Spent your own money on work (fuel, materials, tolls…)? Claim it back with a photo of the invoice.</small></span>
          <span class="btn btn-primary">${icon('plus')}Claim</span>
        </a>
        <a class="pcard" href="/admin/portal/suggestion-box">
          <span class="pcard-ico">${icon('box')}</span>
          <span><b>Suggestion box</b><small>An idea or a concern? Only ${boxNames} ${boxManagers.length > 1 ? 'read' : 'reads'} it, and you can send it anonymously.
            ${myBox.n ? html`<span class="pill">${myBox.n} sent</span>` : ''}${myBox.replies ? html` <span class="pill wait">${myBox.replies} comment${myBox.replies === 1 ? '' : 's'} back</span>` : ''}</small></span>
          <span class="btn btn-primary">${icon('plus')}Suggest</span>
        </a>
        <a class="pcard" href="/admin/suggestions">
          <span class="pcard-ico">${icon('suggestions')}</span>
          <span><b>Development suggestions</b><small>Ideas, changes or problems with Tally Smart Portal and the forms. The developer tracks each one; everyone can see them.
            ${devSugg.open ? html`<span class="pill">${devSugg.open} open</span>` : html`<span class="pill ok">Nothing open</span>`}${devSugg.mine ? html` <span class="pill wait">${devSugg.mine} of yours open</span>` : ''}</small></span>
          <span class="btn btn-ghost">Open</span>
        </a>
        <a class="pcard" href="/admin/portal/documents">
          <span class="pcard-ico">${icon('docs')}</span>
          <span><b>My documents</b><small>Upload your CV and passport. See your employment contract and any official warnings.
            ${docCount.cv ? html`<span class="pill ok">CV uploaded</span>` : html`<span class="pill bad">No CV yet</span>`}${docCount.passport ? html` <span class="pill ok">Passport uploaded</span>` : html` <span class="pill bad">No passport yet</span>`}${docCount.warning ? html` <span class="pill warn">${docCount.warning} warning${docCount.warning === 1 ? '' : 's'}</span>` : ''}</small></span>
          <span class="btn btn-ghost">Open</span>
        </a>
        <a class="pcard" href="/admin/portal/profile">
          <span class="pcard-ico">${icon('profile')}</span>
          <span><b>Personal information</b><small>Contact details, date of birth, medical aid, next of kin and your medicals.
            ${done ? html`<span class="pill ${done.filled === done.total ? 'ok' : 'warn'}">${done.filled === done.total ? 'Complete' : `${done.filled} of ${done.total} filled in`}</span>` : html`<span class="pill bad">Not filled in yet</span>`}${profile && done && !savedBy(profile, user.name).self ? html` <span class="pill">Last saved by ${savedBy(profile, user.name).name}</span>` : ''}</small></span>
          <span class="btn btn-ghost">${done ? 'Update' : 'Fill in'}</span>
        </a>
      </div>

      <div class="portal-duo">
      <section class="card bdays">
        <div class="card-h"><h2>${icon('cake')} Upcoming birthdays</h2><a class="btn btn-ghost sm right" href="/admin/portal/birthdays">${icon('cake')}All birthdays</a><span class="muted">next ${BIRTHDAY_DAYS} days</span></div>
        ${
          bdays.length
            ? html`<ul class="bday-list">${bdays.map(
                (b) => bdayItem(b, user.id),
              )}</ul>`
            : html`<p class="muted">No birthdays in the next ${BIRTHDAY_DAYS} days.</p>`
        }
        <p class="hint">From the date of birth each person fills in under Personal information. Only the day and month are shown.</p>
      </section>
      ${await newsCard(can(user, 'news'))}
      </div>

      <section class="card">
        <div class="card-h"><h2>My leave</h2></div>
        <div class="stats">
          ${statCard({ value: left === null ? '0' : fmtDays(left), label: 'Leave days left', sub: left === null ? `not set yet by ${managers.length > 1 ? 'a manager' : mgrNames}` : `${bal.used || bal.accrued ? `${fmtDays(bal.set)} set by ${bal.setBy || 'the manager'}${bal.accrued ? `, plus ${fmtDays(bal.accrued)} added` : ''}${bal.used ? `, less ${fmtDays(bal.used)} taken` : ''}` : `set by ${bal.setBy || 'the manager'}`}${bal.nextAccrual ? `. Next +${fmtDays(MONTHLY_ACCRUAL)} on ${fmtDay(bal.nextAccrual)}` : ''}`, part: 1, whole: 1, tone: left === null ? 'grey' : left < 0 ? 'red' : 'green' })}
          ${statCard({ value: c.days, label: 'Days taken', sub: `accepted leave in ${year}`, part: c.days, whole: Math.max(c.days, 1), tone: 'green' })}
          ${statCard({ value: c.review, label: 'In review', sub: c.review ? `waiting for ${managers.length > 1 ? 'a manager' : mgrNames}` : 'nothing waiting', part: c.review, whole: Math.max(c.review, 1), tone: c.review ? 'amber' : 'grey' })}
          ${statCard({ value: c.upcoming, label: 'Coming up', sub: 'accepted, not over yet', part: c.upcoming, whole: Math.max(c.upcoming, 1), tone: 'grey' })}
        </div>
        <div class="table-wrap"><table class="grid leave">
          <thead><tr><th>Ref</th><th>Type</th><th>Leave dates</th><th>Days</th><th>Applied</th><th>Status</th><th>Manager note</th></tr></thead>
          <tbody>${
            rows.length
              ? rows.map(
                  (l) => html`<tr data-href="/admin/leave/${l.id}">
                    <td><a class="ref" href="/admin/leave/${l.id}">${reference(l.number)}</a></td>
                    <td>${TYPES[l.leave_type]}</td>
                    <td class="nowrap">${datesText(l)}</td>
                    <td>${l.days}</td>
                    <td class="nowrap">${fmtDateTime(l.created_at)}</td>
                    <td class="nowrap">${leavePill(l.status)} ${shortFlag(l)}</td>
                    <td>${l.manager_note ? html`<span class="clip">${l.manager_note}</span>` : html`<span class="muted">—</span>`}</td></tr>`,
                )
              : html`<tr><td colspan="7" class="empty">You haven't applied for leave yet. <a href="/admin/portal/leave/new">Apply for leave</a></td></tr>`
          }</tbody></table></div>
        <p class="muted">Open a request to see the decision, download the PDF, or change it. A changed request goes back to In review and needs a manager's approval again. You can cancel a request while it is still in review.</p>
      </section>

      <section class="card">
        <div class="card-h"><h2>My overtime</h2><span class="right muted">${fmtHours(otc.month_min)} accepted in ${monthName}${otc.review ? ` · ${fmtHours(otc.review_min)} in review` : ''}</span></div>
        <div class="table-wrap"><table class="grid leave">
          <thead><tr><th>Ref</th><th>Project / job</th><th>Dates</th><th>Hours</th><th>Submitted</th><th>Status</th><th>Manager note</th></tr></thead>
          <tbody>${
            ot.length
              ? ot.map(
                  (o) => html`<tr data-href="/admin/overtime/${o.id}">
                    <td><a class="ref" href="/admin/overtime/${o.id}">${otRef(o.number)}</a></td>
                    <td>${projectText(o)}</td>
                    <td class="nowrap">${otDates(o)}${(o.day_count ?? 0) > 1 ? html` <small class="muted">(${daysCountText(o.day_count)})</small>` : ''}</td>
                    <td class="nowrap">${fmtHours(o.minutes)}</td>
                    <td class="nowrap">${fmtDateTime(o.created_at)}</td>
                    <td class="nowrap">${leavePill(o.status)}</td>
                    <td>${o.manager_note ? html`<span class="clip">${o.manager_note}</span>` : html`<span class="muted">—</span>`}</td></tr>`,
                )
              : html`<tr><td colspan="7" class="empty">No overtime requests yet. <a href="/admin/portal/overtime/new">Request overtime</a></td></tr>`
          }</tbody></table></div>
      </section>
      ${await portalBoxes(user, !!myCards)}`;
    return reply.type('text/html; charset=utf-8').header('cache-control', 'no-store').send(adminPage({ title: 'Employee portal', active: 'portal', user, body }));
  });
}
