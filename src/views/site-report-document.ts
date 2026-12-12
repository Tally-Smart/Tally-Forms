import { config } from '../config.js';
import type { FormDef } from '../forms/types.js';
import { displayValue } from '../forms/validate.js';
import { html, raw, type Raw } from '../lib/html.js';
import type { ReportFile, ReportFileWithBytes } from '../site-report/model.js';
import { CSS, docBrand, docThemeCss, type DocSubmission } from './document.js';

// The Site Report as a document (PDF and backend view): site details, each drawing with every
// photo's numbered marker, then every photo with its number, description and a close-up of the
// drawing around where it was taken. Each drawing is embedded once (as a CSS background) and
// reused for its close-ups, so the PDF stays a sensible size.

const SNIP_W = 300;
const SNIP_H = 200;
/** A close-up shows about this share of the drawing's longer side. */
const SNIP_ZOOM = 0.38;

export interface Snippet {
  /** Background size and position, in CSS px, for a SNIP_W × SNIP_H box. */
  bgW: number;
  bgH: number;
  bgX: number;
  bgY: number;
  /** Marker centre inside the box. */
  mx: number;
  my: number;
}

/** The part of a dw × dh drawing around point (x, y) (0..1) shown in a w × h box. */
export function snippetBox(dw: number, dh: number, x: number, y: number, w = SNIP_W, h = SNIP_H, zoom = SNIP_ZOOM): Snippet {
  const rw = Math.min(Math.max(dw, dh) * zoom, dw, (dh * w) / h);
  const rh = (rw * h) / w;
  const s = w / rw;
  const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
  const left = clamp(x * dw - rw / 2, 0, dw - rw);
  const top = clamp(y * dh - rh / 2, 0, Math.max(0, dh - rh));
  const r = (n: number) => Math.round(n * 10) / 10 + 0; // + 0 turns -0 into 0
  return { bgW: r(dw * s), bgH: r(dh * s), bgX: r(-left * s), bgY: r(-top * s), mx: r((x * dw - left) * s), my: r((y * dh - top) * s) };
}

/** A, B, C… for drawings, so they are not mixed up with photo numbers. */
export function drawingLetter(i: number): string {
  let s = '';
  let n = i;
  do {
    s = String.fromCharCode(65 + (n % 26)) + s;
    n = Math.floor(n / 26) - 1;
  } while (n >= 0);
  return s;
}

const SR_CSS = `
.plan-wrap{break-inside:avoid;margin:0 0 12px}
.plan-cap{display:flex;align-items:center;gap:8px;font-weight:700;font-size:9.5pt;margin:0 0 5px}
.letter{background:var(--head);color:#fff;font-size:8pt;font-weight:800;padding:2px 6px}
.plan{position:relative;width:100%;border:1px solid #D9D9DE;background-size:100% 100%;background-repeat:no-repeat;margin:0 auto}
.mk{position:absolute;transform:translate(-50%,-50%);min-width:18px;height:18px;padding:0 4px;border-radius:9px;background:var(--accent);color:#fff;font-size:7.5pt;font-weight:800;display:flex;align-items:center;justify-content:center;border:1.5px solid #fff;box-shadow:0 0 0 1px rgba(0,0,0,.35)}
.mk.big{min-width:24px;height:24px;border-radius:12px;font-size:9.5pt;border-width:2px}
.photos{display:grid;gap:10px}
.ph{display:grid;grid-template-columns:1.25fr 1fr;gap:12px;border:1px solid #D9D9DE;padding:10px;break-inside:avoid}
.ph-img{display:flex;align-items:center;justify-content:center;background:#F6F6F7;min-height:120px}
.ph-img img{max-width:100%;max-height:330px;display:block}
.ph-side{display:flex;flex-direction:column;gap:8px;min-width:0}
.ph-h{display:flex;align-items:center;gap:8px;font-size:7pt;font-weight:800;letter-spacing:.17em;text-transform:uppercase;color:#6B6B74}
.ph-num{background:var(--accent);color:#fff;font-size:11pt;letter-spacing:0;min-width:26px;height:26px;display:inline-flex;align-items:center;justify-content:center;padding:0 5px}
.ph-desc{white-space:pre-wrap;word-break:break-word;line-height:1.4}
.ph-stamp{font-size:8pt;color:#3F3F46;line-height:1.45;border-left:2px solid var(--accent);padding-left:7px}
.ph-stamp a{color:#3F3F46}
.ph-stamp small{color:#8A8A93;font-size:7pt}
.snip{position:relative;width:${SNIP_W}px;max-width:100%;height:${SNIP_H}px;border:1px solid #BDBDC4;overflow:hidden;background-color:#fff;background-repeat:no-repeat;margin-top:auto}
.snip-cap{font-size:7.5pt;color:#6B6B74}
.nopin{font-size:8.5pt;color:#9A9AA2;font-style:italic;margin-top:auto}
`;

const SOURCE: Record<string, string> = { photo: 'from the photo', device: 'phone, when added', file: 'file date' };

/** "10 Dec 2026, 08:41:05" in South African time. */
export function fmtTaken(d: Date): string {
  return d.toLocaleString('en-ZA', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false, timeZone: 'Africa/Johannesburg' });
}

/** OpenStreetMap at street level with a marker on the spot (Jandre's choice, v0.1.20). */
export function osmUrl(lat: number, lng: number): string {
  const a = lat.toFixed(6), b = lng.toFixed(6);
  return `https://www.openstreetmap.org/?mlat=${a}&mlon=${b}#map=18/${a}/${b}`;
}

/** When and where a photo was taken, under its description. */
export function stampHtml(p: Pick<ReportFile, 'taken_at' | 'taken_source' | 'lat' | 'lng' | 'geo_accuracy' | 'geo_source'>): Raw {
  const time = p.taken_at
    ? html`<div>Taken ${fmtTaken(new Date(p.taken_at))} <small>(${SOURCE[p.taken_source ?? 'device']})</small></div>`
    : html`<div>Time not available</div>`;
  const place =
    p.lat != null && p.lng != null
      ? html`<div>Location <a href="${osmUrl(p.lat, p.lng)}" target="_blank" rel="noopener">${p.lat.toFixed(6)}, ${p.lng.toFixed(6)}</a>${p.geo_accuracy != null ? ` ±${Math.round(p.geo_accuracy)} m` : ''} <small>(${SOURCE[p.geo_source ?? 'device']})</small></div>`
      : html`<div>Location not available</div>`;
  return html`<div class="ph-stamp">${time}${place}</div>`;
}

export function siteReportHtml(def: FormDef, sub: DocSubmission, files: ReportFileWithBytes[]): string {
  const d = sub.data;
  const drawings = files.filter((f) => f.kind === 'drawing').sort((a, b) => a.position - b.position);
  const photos = files.filter((f) => f.kind === 'photo').sort((a, b) => a.position - b.position);
  const letter = new Map(drawings.map((dr, i) => [dr.id, drawingLetter(i)]));
  const byId = new Map(drawings.map((dr) => [dr.id, dr]));
  const dataUri = (f: ReportFileWithBytes) => `data:${f.mime};base64,${f.bytes.toString('base64')}`;
  // One CSS class per drawing holds the picture; the plan and every close-up use it.
  const drawingCss = drawings.map((dr, i) => `.dw${i}{background-image:url("${dataUri(dr)}")}`).join('\n');
  const cls = new Map(drawings.map((dr, i) => [dr.id, `dw${i}`]));
  const submitted = sub.created_at.toLocaleString('en-ZA', {
    day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Africa/Johannesburg',
  });

  const detail = (label: string, value: string): Raw => html`<div class="cell"><span class="lbl">${label}</span>${value ? html`<div class="val">${value}</div>` : html`<div class="val empty">—</div>`}</div>`;

  const plans = drawings.map((dr) => {
    // Keep tall drawings on one page: no taller than about 900 px.
    const width = Math.min(100, ((900 * dr.width) / dr.height / 734) * 100);
    const pins = photos.map((p, i) => ({ p, n: i + 1 })).filter(({ p }) => p.pin_drawing === dr.id && p.pin_x !== null && p.pin_y !== null);
    return html`<div class="plan-wrap"><div class="plan-cap"><span class="letter">${letter.get(dr.id)}</span>${dr.name || 'Drawing'}<span class="snip-cap">· ${pins.length} photo${pins.length === 1 ? '' : 's'} marked</span></div>
      <div class="plan ${cls.get(dr.id)}" style="width:${width.toFixed(2)}%;aspect-ratio:${dr.width} / ${dr.height}">${pins.map(
        ({ p, n }) => html`<span class="mk" style="left:${((p.pin_x ?? 0) * 100).toFixed(3)}%;top:${((p.pin_y ?? 0) * 100).toFixed(3)}%">${n}</span>`,
      )}</div></div>`;
  });

  const photoItems = photos.map((p, i) => {
    const dr = p.pin_drawing ? byId.get(p.pin_drawing) : undefined;
    let where: Raw;
    if (dr && p.pin_x !== null && p.pin_y !== null) {
      const s = snippetBox(dr.width, dr.height, p.pin_x, p.pin_y);
      where = html`<div class="snip-cap">Taken here on drawing ${letter.get(dr.id)}${dr.name ? html` · ${dr.name}` : ''}</div>
        <div class="snip ${cls.get(dr.id)}" style="background-size:${s.bgW}px ${s.bgH}px;background-position:${s.bgX}px ${s.bgY}px"><span class="mk big" style="left:${s.mx}px;top:${s.my}px">${i + 1}</span></div>`;
    } else {
      where = html`<div class="nopin">Not marked on a drawing</div>`;
    }
    return html`<div class="ph"><div class="ph-img"><img src="${dataUri(p)}" alt="Photo ${i + 1}"></div>
      <div class="ph-side"><div class="ph-h"><span class="ph-num">${i + 1}</span>Photo ${i + 1} of ${photos.length}</div>
      ${p.description ? html`<div class="ph-desc">${p.description}</div>` : html`<div class="val empty">No description</div>`}
      ${stampHtml(p)}
      ${where}</div></div>`;
  });

  const sec = (n: number, title: string, body: Raw | Raw[] | string) =>
    html`<section class="sec"><h2 class="sec-h"><span class="badge">${String(n).padStart(2, '0')}</span>${title}</h2>${body}</section>`;

  return html`<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${sub.reference} – ${def.title}</title><style>${raw(CSS)}${raw(SR_CSS)}${raw(drawingCss)}${raw(docThemeCss(sub.company))}</style></head>
<body><div class="doc">
  <header class="head">
    <div class="brand">${docBrand(sub.company).brand}</div>
    <div class="title"><span class="kicker">${docBrand(sub.company).kicker}</span><h1>${def.title}</h1><div class="no">NO.<b>${sub.reference}</b></div></div>
  </header>
  <div class="bar"></div>
  ${sub.status === 'draft' ? html`<div class="draft">Draft · the technician is still working on this report · not final</div>` : ''}
  ${sub.status === 'review' ? html`<div class="draft">First draft · waiting for project manager review · not final</div>` : ''}
  <div class="meta"><span>Started ${submitted}</span><span>${config.publicUrl.replace(/^https?:\/\//, '')}</span></div>
  <div class="body">
    ${sec(1, 'Site details', html`<div class="cells">${detail('Site name', displayValue('text', d.site_name))}${detail('Client', displayValue('text', d.client))}${detail('Technician', displayValue('text', d.technician_name))}${detail('Report date', displayValue('date', d.report_date))}</div>`)}
    ${sec(2, 'Drawings', drawings.length ? plans : html`<div class="cells c1"><div class="cell"><span class="val empty">No drawings uploaded</span></div></div>`)}
    ${sec(3, 'Photos', photos.length ? html`<div class="photos">${photoItems}</div>` : html`<div class="cells c1"><div class="cell"><span class="val empty">No photos</span></div></div>`)}
  </div>
</div></body></html>`.value;
}
