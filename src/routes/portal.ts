import type { FastifyInstance } from 'fastify';
import { TECH_HOME } from '../auth.js';
import { query } from '../db.js';
import { html, type Raw } from '../lib/html.js';
import { BALANCE_TYPES, TYPES, listManagers, joinNames, datesText, fmtDay, todaySA, reference, type LeaveRow } from '../leave/model.js';
import { addonIcon, adminPage, fmtDateTime, icon, statCard } from '../views/layout.js';
import { MONTHLY_ACCRUAL, NO_BALANCE, fmtDays, leaveBalances } from '../employees/model.js';
import { leavePill, shortFlag } from './leave.js';
import { BIRTHDAY_DAYS, dayMonth, upcomingBirthdays, weekday, whenText, type Birthday } from '../employees/birthdays.js';
import { LIST_SELECT, datesText as otDates, daysCountText, fmtHours, projectText, reference as otRef, type OvertimeRow } from '../overtime/model.js';
import { toLogin } from '../lib/pages.js';
import { cardsOf, fmtRand } from '../card-slips/model.js';
import { portalBoxes } from './card-slips.js';
import { newsCard } from './news.js';
import { mySuggestionsBox } from './suggestion-box.js';
import { addonTilesFor } from '../addons/state.js';

// Employee portal: each signed-in employee's own forms (leave, overtime, suggestion box, personal information).
// Everything here is the signed-in person's own: nobody else's requests are listed. The one shared card is
// Upcoming birthdays: colleagues' names and day/month only (never the year or age). Beside it, News:
// announcements the manager posts for everyone (routes/news.ts).

/** One birthday tile: day/month + weekday, name, and how soon. Never the year or age. */
const bdayItem = (b: Birthday, meId: string) => html`<li class="${b.inDays === 0 ? 'today' : ''}">
  <span class="bday-date"><b>${dayMonth(b.date)}</b><small>${weekday(b.date)}</small></span>
  <span class="bday-name"><b>${b.name}</b>${b.userId === meId ? html` <span class="pill">You</span>` : ''}${b.technician ? html` <span class="pill">Service Provider</span>` : ''}</span>
  <span class="pill ${b.inDays === 0 ? 'ok' : b.inDays <= 7 ? 'wait' : ''}">${whenText(b.inDays)}</span></li>`;

export default async function portalRoutes(app: FastifyInstance) {
  // Every colleague's birthday (same people and same day/month-only rule as the Upcoming birthdays card), by month,
  // starting from today, so the coming ones are on top and the ones just past are at the end.
  app.get('/admin/portal/birthdays', async (req, reply) => {
    const user = req.user;
    if (!user) return toLogin(req, reply);
    if (user.isTechnician) return reply.redirect(TECH_HOME);
    const all = await upcomingBirthdays(todaySA(), 366);
    const months: { label: string; items: Birthday[] }[] = [];
    for (const b of all) {
      const label = new Date(`${b.date.slice(0, 7)}-01T00:00:00Z`).toLocaleDateString('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' }); // the year of the coming birthday, not of birth
      if (months.at(-1)?.label !== label) months.push({ label, items: [] });
      months.at(-1)!.items.push(b);
    }
    const body = html`
      <div class="toolbar"><a class="btn btn-ghost" href="/admin/portal">← Employee portal</a><span class="right muted">${all.length} birthday${all.length === 1 ? '' : 's'}</span></div>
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
    if (user.isTechnician) return reply.redirect(TECH_HOME);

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
    // Names follow Manager Portal Rights: who handles leave.
    const managers = await listManagers('leave');
    const mgrNames = joinNames(managers.map((m) => m.name));
    const bal = (await leaveBalances([user.id], BALANCE_TYPES)).get(user.id) ?? NO_BALANCE;
    const left = bal.left;
    const bdays = await upcomingBirthdays(todaySA());

    const myCards = await cardsOf(user.id);

    // Summary card at the top of the Summary dropdown: one line per section with its key numbers.
    const sm = (
      await query<{ cards: number; card_month: number; card_month_sum: string; unchecked: number; cl_review: number; cl_to_pay: number; box_sent: number; box_replies: number }>(
        `SELECT count(*) FILTER (WHERE record_type = 'card')::int AS cards,
                count(*) FILTER (WHERE record_type = 'card' AND to_char(tx_date, 'YYYY-MM') = $2)::int AS card_month,
                coalesce(sum(amount_cents) FILTER (WHERE record_type = 'card' AND to_char(tx_date, 'YYYY-MM') = $2), 0)::bigint AS card_month_sum,
                count(*) FILTER (WHERE record_type = 'card' AND NOT checked)::int AS unchecked,
                count(*) FILTER (WHERE record_type = 'claim' AND status = 'in_review')::int AS cl_review,
                count(*) FILTER (WHERE record_type = 'claim' AND status = 'approved')::int AS cl_to_pay,
                (SELECT count(*)::int FROM box_suggestions WHERE user_id = $1) AS box_sent,
                (SELECT count(*)::int FROM box_comments c JOIN box_suggestions b ON b.id = c.suggestion_id WHERE b.user_id = $1 AND c.body <> '') AS box_replies
           FROM card_slips WHERE user_id = $1`,
        [user.id, todaySA().slice(0, 7)],
      )
    ).rows[0];
    const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
    const sumRow = (ico: string, name: string, facts: (string | Raw | false)[], wait = false) =>
      html`<li${wait ? html` class="wait"` : ''}>${icon(ico)}<b>${name}</b><span>${facts.filter(Boolean).map((f, i) => html`${i ? ' · ' : ''}${f}`)}</span></li>`;
    const summaryCard = html`<ul class="psum-list">
          ${sumRow('leave', 'Leave', [left === null ? 'Days left not set yet' : `${fmtDays(left)} days left`, `${fmtDays(c.days)} taken in ${year}`, c.review ? html`<b class="hot">${c.review} in review</b>` : '', c.upcoming ? `${c.upcoming} coming up` : ''], c.review > 0)}
          ${sumRow('overtime', 'Overtime', [`${fmtHours(otc.month_min)} accepted in ${monthName}`, otc.review ? html`<b class="hot">${otc.review} in review</b>` : ''], otc.review > 0)}
          ${myCards || sm.cards ? sumRow('card', 'Credit Card', [`${plural(sm.card_month, 'slip')} in ${monthName}`, fmtRand(Number(sm.card_month_sum)), sm.unchecked ? `${sm.unchecked} not checked yet` : 'all checked']) : ''}
          ${sumRow('wallet', 'Claims', [sm.cl_review ? html`<b class="hot">${sm.cl_review} in review</b>` : 'nothing in review', sm.cl_to_pay ? `${sm.cl_to_pay} to be paid` : ''], sm.cl_review > 0)}
          ${sumRow('box', 'Suggestion Box', [`${sm.box_sent} sent`, sm.box_replies ? html`<b class="hot">${plural(sm.box_replies, 'comment')} back</b>` : ''])}
        </ul>`;

    const body = html`
      <nav class="ptiles" aria-label="Employee forms">
        ${addonTilesFor(user).map((t) => html`<a class="ptile" href="${t.href}">${addonIcon(t.icon)}<span>${t.label}</span></a>`)}
        ${myCards ? html`<a class="ptile" href="/admin/portal/card-slips/new">${icon('card')}<span>Credit Card</span></a>` : ''}
        <a class="ptile" href="/admin/portal/claims/new">${icon('wallet')}<span>Personal Claim</span></a>
        <a class="ptile" href="/admin/portal/leave/new">${icon('leave')}<span>Apply for Leave</span></a>
        <a class="ptile" href="/admin/portal/overtime/new">${icon('overtime')}<span>Request Overtime</span></a>
        <a class="ptile" href="/admin/portal/suggestion-box">${icon('box')}<span>Suggestion Box</span></a>
        <a class="ptile" href="/admin/suggestions">${icon('suggestions')}<span>Development Suggestions</span></a>
        <a class="ptile" href="/admin/portal/documents">${icon('docs')}<span>My Documents</span></a>
        <a class="ptile" href="/admin/portal/profile">${icon('profile')}<span>Personal Information</span></a>
      </nav>

      <section class="card bdays bdays-mini">
        <div class="card-h"><h2>${icon('cake')} Upcoming birthdays</h2><span class="muted">next ${BIRTHDAY_DAYS} days</span><a class="right" href="/admin/portal/birthdays">All birthdays</a></div>
        ${
          bdays.length
            ? html`<ul class="bday-chips">${bdays.map(
                (b) => html`<li class="${b.inDays === 0 ? 'today' : ''}"><b>${dayMonth(b.date)}</b> ${b.name}${b.userId === user.id ? ' (you)' : ''} <span class="muted">· ${whenText(b.inDays)}</span></li>`,
              )}</ul>`
            : html`<p class="muted">No birthdays in the next ${BIRTHDAY_DAYS} days.</p>`
        }
      </section>
      ${await newsCard(user)}

      <details class="card pdrop psum">
        <summary class="card-h pdrop-h"><h2>Summary</h2><span class="pdrop-chev" aria-hidden="true"></span></summary>
        <div class="pdrop-b">
        ${summaryCard}
      <details class="card pdrop">
        <summary class="card-h pdrop-h"><h2>Leave</h2><span class="pdrop-chev" aria-hidden="true"></span></summary>
        <div class="pdrop-b">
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
      </div>
      </details>

      <details class="card pdrop">
        <summary class="card-h pdrop-h"><h2>Overtime</h2><span class="pdrop-chev" aria-hidden="true"></span></summary>
        <div class="pdrop-b">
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
      </div>
      </details>
      ${await portalBoxes(user, !!myCards)}
      ${await mySuggestionsBox(user.id)}
        </div>
      </details>`;
    return reply.type('text/html; charset=utf-8').header('cache-control', 'no-store').send(adminPage({ title: 'Employee portal', active: 'portal', user, body }));
  });
}
