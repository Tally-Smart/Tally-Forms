import { config } from '../config.js';
import { html, raw, type Raw } from '../lib/html.js';
import { CSS, logoDataUri } from '../views/document.js';
import { fmtDay } from '../leave/model.js';
import { STATUSES, byRate, daysCountText, fmtHours, rateText, reference, type OvertimeDay, type OvertimeRow } from './model.js';

// The overtime request as a document, in the same style as the leave application. Used for the PDF.

const EXTRA = `
.status{margin:12px 24px 0;padding:8px 12px;font-weight:800;font-size:10pt;letter-spacing:.14em;text-transform:uppercase;text-align:center}
.status.in_review{background:#E0F2FE;color:#075985}
.status.accepted{background:#DCFCE7;color:#166534}
.status.denied{background:#FEE2E2;color:#991B1B}
.status.cancelled{background:#E4E4E7;color:#3F3F46}
.tbl td.num,.tbl th.num{text-align:right;white-space:nowrap}
.tbl tr.total td{background:#F4F4F5;font-weight:800}
.rule{font-style:italic;font-size:8.5pt;color:#52525B;margin:8px 0 0}
`;

function val(v: string, long = false): Raw {
  return v ? html`<div class="val ${long ? 'long' : ''}">${v}</div>` : html`<div class="val empty">—</div>`;
}

function c(label: string, value: Raw, span = false): Raw {
  return html`<div class="cell ${span ? 'span' : ''}"><span class="lbl">${label}</span>${value}</div>`;
}

export function overtimeDocumentHtml(o: OvertimeRow, days: OvertimeDay[]): string {
  const ref = reference(o.number);
  const when = (d: Date) => d.toLocaleString('en-ZA', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Johannesburg' });
  const sig = o.signature.type === 'drawn'
    ? html`<div class="sig"><img src="${o.signature.image}" alt="Signature"></div>`
    : html`<div class="sig"><span class="typed">${o.signature.text}</span></div><span class="sig-note">Typed signature</span>`;
  const statusText =
    o.status === 'in_review' ? 'In review · waiting for the manager' : o.status === 'cancelled' ? 'Cancelled by the employee' : `${STATUSES[o.status]} by ${o.decided_by_name}`;
  const split = byRate(days);

  return html`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${ref} – Overtime request</title><style>${raw(CSS + EXTRA)}</style></head>
<body><div class="doc">
  <header class="head">
    <div class="brand">${logoDataUri() ? html`<img src="${logoDataUri()}" alt="Tally Solutions">` : html`<b>TALLY SOLUTIONS</b>`}</div>
    <div class="title"><span class="kicker">TALLY SOLUTIONS</span><h1>Overtime request</h1><div class="no">NO.<b>${ref}</b></div></div>
  </header>
  <div class="bar"></div>
  <div class="status ${o.status}">${statusText}</div>
  <div class="meta"><span>Submitted ${when(o.created_at)}</span><span>${config.publicUrl.replace(/^https?:\/\//, '')}</span></div>
  <div class="body">
    <section class="sec"><h2 class="sec-h"><span class="badge">01</span>Overtime information</h2>
      <div class="cells">
        ${c('Employee name', val(o.employee_name), true)}
        ${c('Project or job', val(o.project))}
        ${c('TALQ / job number', val(o.job_ref))}
        ${c('Work to be done', val(o.work_done, true), true)}
      </div>
    </section>
    <section class="sec"><h2 class="sec-h"><span class="badge">02</span>Overtime hours</h2>
      <table class="tbl">
        <tr><th>#</th><th>Date</th><th>Start</th><th>End</th><th class="num">Break</th><th class="num">Hours</th><th>Rate</th></tr>
        ${days.map(
          (d) => html`<tr><td>${d.pos}</td><td>${fmtDay(d.work_date)}</td><td>${d.start_time}</td><td>${d.end_time}${d.end_time < d.start_time ? ' (next day)' : ''}</td>
            <td class="num">${d.break_minutes ? `${d.break_minutes} min` : '—'}</td><td class="num">${fmtHours(d.minutes)}</td><td>${rateText(d.rate)} · ${d.day_note}</td></tr>`,
        )}
        <tr class="total"><td colspan="5">Total · ${daysCountText(days.length)}${split['2'] ? ` · ${fmtHours(split['1.5'])} at 1.5x, ${fmtHours(split['2'])} at 2x` : ''}</td><td class="num">${fmtHours(o.minutes)}</td><td></td></tr>
      </table>
      <p class="rule">Breaks are taken off the hours. Rate is for information: 2x on Sundays and South African public holidays, 1.5x on other days.</p>
    </section>
    <section class="sec"><h2 class="sec-h"><span class="badge">03</span>Employee signature</h2>
      <div class="cells">
        ${c('Employee signature', sig)}
        ${c('Date', val(fmtDay(o.created_at)))}
      </div>
    </section>
    <section class="sec"><h2 class="sec-h"><span class="badge">04</span>Manager decision</h2>
      <div class="cells">
        ${c('Status', val(STATUSES[o.status]))}
        ${c('Decided by', val(o.decided_by_name))}
        ${c('Date', val(o.decided_at ? when(o.decided_at) : ''), true)}
        ${c('Manager note', val(o.manager_note, true), true)}
      </div>
    </section>
  </div>
</div></body></html>`.value;
}

export const overtimePdfName = (o: OvertimeRow) => `${reference(o.number)} - Overtime - ${o.employee_name.replace(/[^\w .-]/g, '')}.pdf`;
