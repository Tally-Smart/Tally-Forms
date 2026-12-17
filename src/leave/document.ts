import { config } from '../config.js';
import { html, raw, type Raw } from '../lib/html.js';
import { CSS, logoDataUri } from '../views/document.js';
import { NOTICE_DAYS, STATUSES, TYPES, daysText, fmtDay, reference, type LeaveRow, type LeaveType } from './model.js';

// The leave application as a document, laid out like the paper form. Used for the PDF.

const EXTRA = `
.ticks{display:grid;grid-template-columns:repeat(3,1fr);gap:6px 18px;padding:8px 8px 6px;background:#fff}
.tick{display:flex;align-items:center;gap:8px;font-weight:600}
.tick i{width:14px;height:14px;border:1.5px solid #52525B;display:inline-grid;place-items:center;font-style:normal;font-size:11px;line-height:1;font-weight:800}
.tick.on i{background:#1E1E21;border-color:#1E1E21;color:#fff}
.tick.off{color:#8A8A93}
.rule{font-style:italic;font-size:8.5pt;color:#52525B;margin:8px 0 0}
.status{margin:12px 24px 0;padding:8px 12px;font-weight:800;font-size:10pt;letter-spacing:.14em;text-transform:uppercase;text-align:center}
.status.in_review{background:#E0F2FE;color:#075985}
.status.accepted{background:#DCFCE7;color:#166534}
.status.denied{background:#FEE2E2;color:#991B1B}
.status.cancelled{background:#E4E4E7;color:#3F3F46}
.flag{display:inline-block;background:#FEF3C7;color:#92400E;font-size:7.5pt;font-weight:800;letter-spacing:.1em;text-transform:uppercase;padding:2px 6px;margin-left:6px}
`;

function val(v: string, long = false): Raw {
  return v ? html`<div class="val ${long ? 'long' : ''}">${v}</div>` : html`<div class="val empty">—</div>`;
}

function c(label: string, value: Raw, span = false): Raw {
  return html`<div class="cell ${span ? 'span' : ''}"><span class="lbl">${label}</span>${value}</div>`;
}

export function leaveDocumentHtml(l: LeaveRow): string {
  const ref = reference(l.number);
  const when = (d: Date) => d.toLocaleString('en-ZA', { day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Johannesburg' });
  const sig = l.signature.type === 'drawn'
    ? html`<div class="sig"><img src="${l.signature.image}" alt="Signature"></div>`
    : html`<div class="sig"><span class="typed">${l.signature.text}</span></div><span class="sig-note">Typed signature</span>`;
  const statusText =
    l.status === 'in_review' ? 'In review · waiting for the manager' : l.status === 'cancelled' ? 'Cancelled by the employee' : `${STATUSES[l.status]} by ${l.decided_by_name}`;

  return html`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${ref} – Leave application</title><style>${raw(CSS + EXTRA)}</style></head>
<body><div class="doc">
  <header class="head">
    <div class="brand">${logoDataUri() ? html`<img src="${logoDataUri()}" alt="Tally Solutions">` : html`<b>TALLY SOLUTIONS</b>`}</div>
    <div class="title"><span class="kicker">TALLY SOLUTIONS</span><h1>Leave application</h1><div class="no">NO.<b>${ref}</b></div></div>
  </header>
  <div class="bar"></div>
  <div class="status ${l.status}">${statusText}</div>
  <div class="meta"><span>Applied ${when(l.created_at)}</span><span>${config.publicUrl.replace(/^https?:\/\//, '')}</span></div>
  <div class="body">
    <section class="sec"><h2 class="sec-h"><span class="badge">01</span>Leave information</h2>
      <div class="cells">
        ${c('Employee name', val(l.employee_name), true)}
        <div class="cell span"><span class="lbl">Type of absence requested</span>
          <div class="ticks">${(Object.keys(TYPES) as LeaveType[]).map(
            (t) => html`<span class="tick ${t === l.leave_type ? 'on' : 'off'}"><i>${t === l.leave_type ? '✓' : ''}</i>${TYPES[t]}</span>`,
          )}</div></div>
        ${c('First day of leave', val(fmtDay(l.date_rule === 'between' ? l.off_start : l.start_date)))}${c('Last day of leave', val(fmtDay(l.date_rule === 'between' ? l.off_end : l.end_date)))}
        ${c('No. of days', html`<div class="val">${daysText(l.days)}${l.short_notice ? html`<span class="flag">Less than ${NOTICE_DAYS} days' notice</span>` : ''}</div>`, true)}
        ${c('Reason for absence', val(l.reason, true), true)}
      </div>
      <p class="rule">You must submit requests for absences, other than sick leave, two days prior to the first day you will be absent. The days counted are the working days from the first to the last day of leave, both included (weekdays, less South African public holidays).</p>
    </section>
    <section class="sec"><h2 class="sec-h"><span class="badge">02</span>${l.added_by_name ? 'Signature, on behalf of the employee' : 'Employee signature'}</h2>
      <div class="cells">
        ${c(l.added_by_name ? `Signed by ${l.added_by_name} on behalf of the employee` : 'Employee signature', sig)}
        ${c('Date', val(fmtDay(l.created_at)))}
      </div>
    </section>
    <section class="sec"><h2 class="sec-h"><span class="badge">03</span>Manager decision</h2>
      <div class="cells">
        ${c('Status', val(STATUSES[l.status]))}
        ${c('Decided by', val(l.decided_by_name))}
        ${c('Date', val(l.decided_at ? when(l.decided_at) : ''), true)}
        ${c('Manager note', val(l.manager_note, true), true)}
      </div>
    </section>
  </div>
</div></body></html>`.value;
}

export const leavePdfName = (l: LeaveRow) => `${reference(l.number)} - Leave - ${l.employee_name.replace(/[^\w .-]/g, '')}.pdf`;
