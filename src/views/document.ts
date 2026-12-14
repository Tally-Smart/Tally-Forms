import fs from 'node:fs';
import path from 'node:path';
import { config } from '../config.js';
import { displayValue } from '../forms/validate.js';
import type { FieldDef, FormData, FormDef, Signature } from '../forms/types.js';
import { html, raw, type Raw } from '../lib/html.js';
import { companyOf, companyText } from '../companies.js';
import { hoursOnSite as hoursOf } from '../forms/signoff-handover.js';

// The submitted form as a job-card style document. Used for the PDF and the backend view.

const logos = new Map<string, string>();
/** A logo under public/ as a data: URL (PDFs load nothing from the network). Tally Solutions by default. */
export function logoDataUri(file = 'assets/tally-logo-light.png'): string {
  let logo = logos.get(file);
  if (logo === undefined) {
    try {
      logo = 'data:image/png;base64,' + fs.readFileSync(path.join(config.publicDir, file)).toString('base64');
    } catch {
      logo = '';
    }
    logos.set(file, logo);
  }
  return logo;
}

/** The dark header's left (logo) and kicker for the company whose form this is. */
export function docBrand(companyId: unknown): { brand: Raw; kicker: string } {
  const c = companyOf(companyId);
  const uri = logoDataUri(c.logo);
  return { brand: uri ? html`<img src="${uri}" alt="${c.name}">` : html`<b>${c.name.toUpperCase()}</b>`, kicker: c.name.toUpperCase() };
}

/** The company's colours as CSS variables for CSS below (goes in a <style> after it). */
export function docThemeCss(companyId: unknown): string {
  const t = companyOf(companyId).theme;
  return `:root{--head:${t.head};--accent:${t.accent};--kicker:${t.kicker};--bar:${t.bar};--wm:${t.watermark}}`;
}

export const CSS = `
@page{size:A4;margin:0}
*{box-sizing:border-box}
:root{--head:#1E1E21;--accent:#D60000;--kicker:#FF1A1A;--bar:#D60000;--wm:rgba(214,0,0,.07)}
body{margin:0;font-family:"Inter","Liberation Sans",Arial,sans-serif;font-size:10.5pt;color:#18181B;-webkit-print-color-adjust:exact;print-color-adjust:exact}
.doc{max-width:900px;margin:0 auto;padding:0 0 10px;background:#fff}
.head{display:grid;grid-template-columns:1.1fr 1fr;background:var(--head);color:#fff}
.head .brand{padding:12px 24px;border-right:1px solid #34343A;display:flex;align-items:center}
.head .brand img{height:56px}
.head .title{padding:12px 24px;text-align:right;display:flex;flex-direction:column;justify-content:center}
.kicker{color:var(--kicker);font-weight:700;font-size:8.5pt;letter-spacing:.42em}
.head h1{margin:6px 0 8px;font-size:21pt;font-weight:800;text-transform:uppercase;letter-spacing:.01em;line-height:1}
.no{font-size:8pt;letter-spacing:.2em;color:#A1A1AA;font-weight:600}
.no b{color:#fff;letter-spacing:.06em;font-size:10pt;border-bottom:1px solid #6B6B74;padding:0 4px 1px;margin-left:6px}
.bar{height:6px;background:var(--bar)}
.wm{position:fixed;top:42%;left:0;right:0;text-align:center;font-size:110pt;font-weight:800;letter-spacing:.12em;color:var(--wm);transform:rotate(-28deg);pointer-events:none;z-index:5}
.draft{margin:10px 24px 0;padding:7px 10px;background:#FEF3C7;color:#92400E;font-weight:800;font-size:8.5pt;letter-spacing:.14em;text-transform:uppercase;text-align:center}
.meta{display:flex;justify-content:space-between;font-size:8.5pt;color:#6B6B74;padding:8px 24px 0}
.body{padding:0 24px}
.sec{margin-top:12px;break-inside:auto}
.sec-h{display:flex;align-items:center;gap:10px;margin:0 0 6px;padding-bottom:3px;border-bottom:1px solid #D9D9DE;font-size:10.5pt;font-weight:800;letter-spacing:.24em;text-transform:uppercase;break-after:avoid}
.badge{background:var(--accent);color:#fff;font-size:8pt;letter-spacing:0;padding:2px 5px}
.cells{display:grid;grid-template-columns:1fr 1fr;gap:1px;background:#D9D9DE;border:1px solid #D9D9DE}
.cells.c1{grid-template-columns:1fr}
.cell{background:#fff;padding:5px 8px 6px;break-inside:avoid}
.cell.span{grid-column:1/-1}
.lbl{display:block;font-size:6.8pt;font-weight:700;letter-spacing:.17em;text-transform:uppercase;color:#6B6B74;margin-bottom:2px}
.val{font-weight:600;white-space:pre-wrap;word-break:break-word}
.val.empty{color:#B4B4BC;font-weight:400}
.val.long{font-weight:400;line-height:1.35}
.tbl{width:100%;border-collapse:collapse;border:1px solid #D9D9DE}
.tbl th{background:var(--head);color:#fff;font-size:7pt;font-weight:700;letter-spacing:.17em;text-transform:uppercase;text-align:left;padding:6px 8px}
.tbl td{border-top:1px solid #D9D9DE;border-left:1px solid #D9D9DE;padding:6px 8px;font-weight:600;vertical-align:middle}
.tbl td:first-child{border-left:0}
.tbl tr{break-inside:avoid}
.tbl td.num{width:34px;text-align:center;color:#6B6B74}
.tbl.days{margin-top:8px}
.day-tag{font-size:6.8pt;font-weight:700;letter-spacing:.12em;text-transform:uppercase;color:var(--accent);margin-left:6px}
.panels{display:grid;grid-template-columns:1fr 1fr;gap:14px;align-items:stretch}
.panel{border:1px solid #D9D9DE;break-inside:avoid;display:flex;flex-direction:column}
/* Same height side by side, signatures level: the cell above the signature takes up the slack. */
.panel .cells{flex:1;display:flex;flex-direction:column}
.panel .cells .cell:nth-last-child(2){flex:1}
.panel-h{background:#F6F6F7;border-left:4px solid var(--accent);border-bottom:1px solid #D9D9DE;padding:6px 9px;font-size:7.5pt;font-weight:800;letter-spacing:.2em;text-transform:uppercase}
.panel .cells{border:0}
.sig{height:110px;display:flex;align-items:flex-end;border-bottom:1px solid #BDBDC4;margin:2px 0 2px}
.sig img{max-height:108px;max-width:100%}
.sig .typed{font-family:"Brush Script MT","Segoe Script",cursive;font-style:italic;font-size:28pt;padding:0 4px 2px}
.sig.small{height:34px;border:0;margin:0}
.sig.small img{max-height:32px}
.sig.small .typed{font-size:13pt}
.sig-note{font-size:7pt;color:#6B6B74}
.note{font-size:8pt;color:#6B6B74;margin:6px 0 0}
.photos{display:grid;grid-template-columns:1fr 1fr;gap:10px}
.photo{margin:0;border:1px solid #D9D9DE;break-inside:avoid;background:#FAFAFB}
.photo img{display:block;width:100%;height:250px;object-fit:contain;background:#fff}
.photo figcaption{font-size:7.5pt;font-weight:700;letter-spacing:.12em;text-transform:uppercase;color:#6B6B74;padding:5px 8px;border-top:1px solid #D9D9DE}
.foot{display:flex;justify-content:space-between;margin:18px 24px 0;padding-top:8px;border-top:1px solid #D9D9DE;font-size:7.5pt;color:#6B6B74}
`;

function sigBlock(sig: Signature | null | undefined, small = false): Raw {
  if (!sig) return html`<div class="sig ${small ? 'small' : ''}"><span class="val empty">Not signed</span></div>`;
  if (sig.type === 'drawn') return html`<div class="sig ${small ? 'small' : ''}"><img src="${sig.image}" alt="Signature"></div>`;
  return html`<div class="sig ${small ? 'small' : ''}"><span class="typed">${sig.text}</span></div>${small ? '' : html`<span class="sig-note">Typed signature</span>`}`;
}

function valueBlock(f: Pick<FieldDef, 'type'>, v: unknown): Raw {
  if (f.type === 'signature') return sigBlock(v as Signature | null);
  const s = displayValue(f.type, v);
  if (!s) return html`<div class="val empty">—</div>`;
  return html`<div class="val ${f.type === 'textarea' ? 'long' : ''}">${s}</div>`;
}

const isWide = (f: Pick<FieldDef, 'span' | 'type'>) => !!f.span || f.type === 'textarea' || f.type === 'signature';

function cell(f: FieldDef, data: FormData, opts: { inPanel?: boolean; span?: boolean } = {}): Raw {
  const label = opts.inPanel ? f.panelLabel ?? f.label : f.label;
  return html`<div class="cell ${opts.span ? 'span' : ''}"><span class="lbl">${label}</span>${valueBlock(f, data[f.name])}</div>`;
}

/** Two-column cells; a field left alone on a row takes the full width (no empty grey half). */
function cellGrid(items: { field: Pick<FieldDef, 'span' | 'type'>; render: (span: boolean) => Raw }[]): Raw {
  const spans: boolean[] = [];
  let col = 0;
  items.forEach((it, i) => {
    if (isWide(it.field)) {
      if (col === 1) spans[i - 1] = true;
      spans[i] = true;
      col = 0;
    } else {
      spans[i] = false;
      col = col === 0 ? 1 : 0;
    }
  });
  if (col === 1) spans[items.length - 1] = true;
  return html`<div class="cells">${items.map((it, i) => it.render(spans[i]))}</div>`;
}

export interface DocSubmission {
  reference: string;
  /** Company in the group (src/companies.ts); missing = Tally Solutions. */
  company?: string;
  created_at: Date;
  data: FormData;
  /** 'review': not final yet, shown with a draft banner (never made into a PDF). */
  status?: string;
}

export interface DocPhoto {
  name: string;
  mime: string;
  bytes: Buffer;
}

/** Photos two per row, numbered, kept whole on a page. */
function photoGrid(photos: DocPhoto[]): Raw {
  if (!photos.length) return html`<div class="cells c1"><div class="cell"><span class="val empty">No photos were added</span></div></div>`;
  return html`<div class="photos">${photos.map(
    (p, i) => html`<figure class="photo"><img src="data:${p.mime};base64,${p.bytes.toString('base64')}" alt="Photo ${i + 1}"><figcaption>Photo ${i + 1} of ${photos.length}</figcaption></figure>`,
  )}</div>`;
}

/**
 * Travel & time when the job ran over more than one day: km's and the total first, then one row per
 * day (the handover day from Time in / Time out, plus each extra work day), in date order.
 */
function workDaysTable(def: FormDef, d: FormData, fields: FieldDef[], computed: NonNullable<FormDef['computed']>): Raw {
  const rep = def.repeat!;
  const items = (d[rep.name] as Record<string, unknown>[]) ?? [];
  const times = fields.filter((f) => f.type === 'time');
  const dateField = def.fields.find((f) => f.type === 'date'); // the handover action date
  const days = [
    { date: dateField ? String(d[dateField.name] ?? '') : '', tin: d[times[0]?.name ?? ''], tout: d[times[1]?.name ?? ''], hours: hoursOf(d[times[0]?.name ?? ''], d[times[1]?.name ?? '']), main: true },
    ...items.map((it) => ({ date: String(it.work_date ?? ''), tin: it.time_in, tout: it.time_out, hours: it.hours, main: false })),
  ].sort((a, b) => a.date.localeCompare(b.date));
  const others = fields.filter((f) => f.type !== 'time');
  const top = [
    ...others.map((f) => ({ label: f.label, value: displayValue(f.type, d[f.name]) + (f.name.startsWith('km') && d[f.name] !== '' ? ' km' : '') })),
    { label: 'Days on site', value: String(days.length) },
    ...computed.map((c) => ({ label: `Total ${c.label.toLowerCase()}`, value: displayValue('computed', d[c.name]) })),
  ];
  const dash = raw('<span class="val empty">—</span>');
  return html`<table class="tbl"><tr>${top.map((c) => html`<th>${c.label}</th>`)}</tr><tr>${top.map((c) => html`<td>${c.value || dash}</td>`)}</tr></table>
    <table class="tbl days"><tr><th>#</th><th>Date</th><th>Time in</th><th>Time out</th><th>Hours</th></tr>${days.map(
      (w, n) => html`<tr><td class="num">${String(n + 1).padStart(2, '0')}</td><td>${displayValue('date', w.date) || dash}${w.main ? html` <span class="day-tag">Handover day</span>` : ''}</td><td>${displayValue('time', w.tin) || dash}</td><td>${displayValue('time', w.tout) || dash}</td><td>${displayValue('computed', w.hours) || dash}</td></tr>`,
    )}</table>`;
}

export function documentHtml(def: FormDef, sub: DocSubmission, opts: { photos?: DocPhoto[] } = {}): string {
  const d = sub.data;
  const submitted = sub.created_at.toLocaleString('en-ZA', {
    day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Johannesburg',
  });

  const sections = def.sections.map((s, i) => {
    const fields = def.fields.filter((f) => f.section === s.id);
    const computed = (def.computed ?? []).filter((c) => c.section === s.id);
    let body: Raw;

    if (opts.photos && s.id === 'photos') {
      body = photoGrid(opts.photos);
    } else if (s.layout === 'table' && def.repeat?.section === s.id && ((d[def.repeat.name] as unknown[]) ?? []).length) {
      body = workDaysTable(def, d, fields, computed);
    } else if (s.layout === 'table') {
      const cols = [
        ...fields.map((f) => ({ label: f.label, value: displayValue(f.type, d[f.name]) + (f.name.startsWith('km') && d[f.name] !== '' ? ' km' : '') })),
        ...computed.map((c) => ({ label: c.label, value: displayValue('computed', d[c.name]) })),
      ];
      body = html`<table class="tbl"><tr>${cols.map((c) => html`<th>${c.label}</th>`)}</tr>
        <tr>${cols.map((c) => html`<td>${c.value || raw('<span class="val empty">—</span>')}</td>`)}</tr></table>`;
    } else if (s.panels) {
      body = html`<div class="panels">${s.panels.map(
        (p) => html`<div class="panel"><div class="panel-h">${companyText(p.title, sub.company)}</div><div class="cells c1">${fields
          .filter((f) => f.panel === p.id)
          .map((f) => cell(f, d, { inPanel: true }))}</div></div>`,
      )}</div>`;
    } else if (def.repeat && def.repeat.section === s.id) {
      const rep = def.repeat;
      const items = (d[rep.name] as Record<string, unknown>[]) ?? [];
      body = items.length
        ? html`<table class="tbl"><tr><th>#</th>${rep.fields.map((f) => html`<th>${f.label}</th>`)}</tr>${items.map(
            (it, n) => html`<tr><td class="num">${String(n + 1).padStart(2, '0')}</td>${rep.fields.map((f) =>
              f.type === 'signature'
                ? html`<td style="width:30%">${sigBlock(it[f.name] as Signature | null, true)}</td>`
                : html`<td>${displayValue(f.type, it[f.name]) || raw('<span class="val empty">—</span>')}</td>`,
            )}</tr>`,
          )}</table>`
        : html`<div class="cells c1"><div class="cell"><span class="val empty">No ${rep.label.toLowerCase()} listed</span></div></div>`;
    } else {
      body = cellGrid([
        ...fields.map((f) => ({ field: f, render: (span: boolean) => cell(f, d, { span }) })),
        ...computed.map((c) => ({
          field: { type: 'text' as const },
          render: (span: boolean) => html`<div class="cell ${span ? 'span' : ''}"><span class="lbl">${c.label}</span>${valueBlock({ type: 'text' }, d[c.name])}</div>`,
        })),
      ]);
    }

    return html`<section class="sec"><h2 class="sec-h"><span class="badge">${String(i + 1).padStart(2, '0')}</span>${s.title}</h2>${body}${
      s.note ? html`<p class="note">${s.note}</p>` : ''
    }</section>`;
  });

  return html`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${sub.reference} – ${def.title}</title><style>${raw(CSS)}${raw(docThemeCss(sub.company))}</style></head>
<body><div class="doc">
  <header class="head">
    <div class="brand">${docBrand(sub.company).brand}</div>
    <div class="title"><span class="kicker">${docBrand(sub.company).kicker}</span><h1>${def.title}</h1><div class="no">NO.<b>${sub.reference}</b></div></div>
  </header>
  <div class="bar"></div>
  ${sub.status === 'review' ? html`<div class="draft">Draft · waiting for project manager review · not final</div><div class="wm">DRAFT</div>` : ''}
  <div class="meta"><span>Submitted ${submitted}</span><span>${config.publicUrl.replace(/^https?:\/\//, '')}</span></div>
  <div class="body">${sections}</div>
</div></body></html>`.value;
}
