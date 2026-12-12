import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config.js';
import type { PoolClient } from 'pg';
import { one, query, tx } from '../db.js';
import { getForm } from '../forms/registry.js';
import { companyOf, DEFAULT_COMPANY } from '../companies.js';
import { displayValue, searchText } from '../forms/validate.js';
import type { FormData, FormDef } from '../forms/types.js';
import { documentHtml } from '../views/document.js';
import { siteReportHtml } from '../views/site-report-document.js';
import { listFilesWithBytes } from '../site-report/model.js';
import { esc } from './html.js';
import { shortCode } from './crypto.js';
import { rebuildExcel, type ExcelRow } from './excel.js';
import { mailConfigured, sendMail } from './mailer.js';
import { renderPdf } from './pdf.js';
import { getRecipients } from './settings.js';

export interface SubmissionRow {
  id: string;
  form_slug: string;
  /** Which company in the group the form belongs to (src/companies.ts). */
  company: string;
  reference: string;
  data: FormData;
  created_at: Date;
  pdf_file: string | null;
  /**
   * 'review': waiting for a project manager (no PDF or email yet); 'draft': a site report the
   * technician is still working on; 'final': done.
   */
  status: string;
  finalised_at: Date | null;
  finalised_by: string | null;
  /** Site reports started from the old public link (before v0.1.17). No longer used. */
  edit_token: string | null;
  /** Site reports: the backend user (technician or project manager) who started it. */
  owner_id: string | null;
  email_status: string;
  email_error: string | null;
  emailed_at: Date | null;
  emailed_to: string[] | null;
  /** Copies emailed to the technician (Sign-off, Training Register). */
  tech_emails: TechEmail[];
}

export interface TechEmail {
  kind: 'draft' | 'final';
  to: string;
  status: 'sent' | 'failed' | 'not_configured';
  error?: string;
  at: string;
}

type Log = { info: (m: string) => void; error: (o: unknown, m?: string) => void };
let log: Log = { info: console.log, error: (o, m) => console.error(m ?? '', o) };
export function setLogger(l: Log) {
  log = l;
}

const pdfDir = () => path.join(config.dataDir, 'pdf');

export async function getSubmission(id: string): Promise<SubmissionRow | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  return one<SubmissionRow>('SELECT * FROM submissions WHERE id = $1', [id]);
}

export function submissionTitle(def: FormDef, data: FormData): string {
  return displayValue('text', data[def.titleField]) || def.title;
}

/** "SO-TALQ8250" + 1 -> "SO-TALQ8250-01" (three digits from 100 on). */
export function numberedReference(base: string, n: number): string {
  return `${base}-${String(n).padStart(2, '0')}`;
}

const ymd = () => new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Johannesburg' }).slice(2).replace(/-/g, '');

/** Hand out the next reference for this form and data (inside a transaction). */
export async function nextReference(def: FormDef, data: FormData, c: PoolClient, attempt: number): Promise<string> {
  const keyed = def.referenceField ? String(data[def.referenceField] ?? '') : '';
  if (!keyed) return `${def.prefix}-${ymd()}-${shortCode()}`;
  // Next number for this quote, handed out atomically (two sign-offs at once get 01 and 02).
  const base = `${def.prefix}-${def.referenceKey ? def.referenceKey(keyed) : keyed}`;
  const r = await one<{ last: number }>(
    `INSERT INTO reference_counters (base, last)
     VALUES ($1, (SELECT count(*)::int FROM submissions WHERE reference LIKE $1 || '-%') + 1 + $2)
     ON CONFLICT (base) DO UPDATE SET last = reference_counters.last + 1 + $2, updated_at = now()
     RETURNING last`,
    [base, attempt],
    c,
  );
  return numberedReference(base, r!.last);
}

/** Provisional reference for a submission waiting for review: SO-DRAFT-261209-AB12. */
export function draftReference(def: FormDef): string {
  return `${def.prefix}-DRAFT-${ymd()}-${shortCode()}`;
}

export function isDraftReference(ref: string): boolean {
  return /^[A-Z]+-DRAFT-/.test(ref);
}

/** Retry when a reference is already taken (unique violation). */
export async function withUniqueRetry<T>(fn: (attempt: number) => Promise<T>): Promise<T> {
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      return await fn(attempt);
    } catch (e: any) {
      if (e.code !== '23505') throw e; // reference already taken: try the next one
    }
  }
  throw new Error('Could not create a unique reference');
}

export async function createSubmission(def: FormDef, data: FormData, meta: { ip: string; userAgent: string }, company = DEFAULT_COMPANY): Promise<{ id: string; reference: string; review: boolean }> {
  const review = !!def.review;
  return withUniqueRetry((attempt) =>
    tx(async (c) => {
      const reference = review ? draftReference(def) : await nextReference(def, data, c, attempt);
      const row = await one<{ id: string }>(
        `INSERT INTO submissions (form_slug, reference, data, search_text, ip, user_agent, status, email_status, company)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
        [def.slug, reference, JSON.stringify(data), searchText(def, data, reference), meta.ip, meta.userAgent.slice(0, 300),
          review ? 'review' : 'final', review ? 'awaiting_review' : 'pending', company],
        c,
      );
      return { id: row!.id, reference, review };
    }),
  );
}

/** A project manager saves edits to a submission that is still waiting for review. */
export async function updateDraft(sub: SubmissionRow, def: FormDef, data: FormData): Promise<void> {
  await query(`UPDATE submissions SET data = $2, search_text = $3 WHERE id = $1 AND status = 'review'`, [
    sub.id, JSON.stringify(data), searchText(def, data, sub.reference),
  ]);
  sub.data = data;
}

/**
 * Final submit by a project manager: save the reviewed data, give it its real reference
 * (SO-TALQ8250-01), make the PDF and add it to Excel. Email is a separate step ("Email now").
 */
export async function finaliseSubmission(sub: SubmissionRow, def: FormDef, data: FormData, by: string): Promise<SubmissionRow> {
  const reference = await withUniqueRetry((attempt) =>
    tx(async (c) => {
      const ref = await nextReference(def, data, c, attempt);
      const r = await c.query(
        `UPDATE submissions SET data = $2, reference = $3, search_text = $4, status = 'final', email_status = 'not_sent',
            finalised_at = now(), finalised_by = $5, pdf_file = NULL
          WHERE id = $1 AND status = 'review'`,
        [sub.id, JSON.stringify(data), ref, searchText(def, data, ref), by],
      );
      if (r.rowCount !== 1) throw Object.assign(new Error('This submission was already finalised'), { code: 'ALREADY_FINAL' });
      return ref;
    }),
  );
  const fresh = (await getSubmission(sub.id))!;
  try {
    await ensurePdf(fresh);
  } catch (e) {
    log.error(e, `PDF for ${reference} failed (it will be made again when opened)`);
  }
  await refreshExcel();
  return fresh;
}

/** The submission as a document (HTML), for the PDF and the backend view. */
export async function renderDocument(def: FormDef, sub: SubmissionRow): Promise<string> {
  if (def.kind === 'site-report') {
    return siteReportHtml(def, sub, await listFilesWithBytes(sub.id));
  }
  if (def.kind === 'callout') {
    const photos = await query<{ name: string; mime: string; bytes: Buffer }>(
      `SELECT name, mime, bytes FROM submission_files WHERE submission_id = $1 AND kind = 'photo' ORDER BY position`,
      [sub.id],
    );
    return documentHtml(def, sub, { photos: photos.rows });
  }
  return documentHtml(def, sub);
}

/** The PDF for a submission, made on first use and kept on disk. */
export async function ensurePdf(sub: SubmissionRow): Promise<Buffer> {
  if (sub.status !== 'final') throw new Error('No PDF yet: this submission is not final');
  if (sub.pdf_file) {
    try {
      return await fs.readFile(path.join(pdfDir(), sub.pdf_file));
    } catch {
      /* missing: render again */
    }
  }
  const def = getForm(sub.form_slug);
  if (!def) throw new Error(`Unknown form ${sub.form_slug}`);
  const pdf = await renderPdf(await renderDocument(def, sub), `${sub.reference} · ${def.title}`, companyOf(sub.company).footer);
  await fs.mkdir(pdfDir(), { recursive: true });
  const file = `${sub.reference}.pdf`;
  await fs.writeFile(path.join(pdfDir(), file), pdf);
  await query('UPDATE submissions SET pdf_file = $2 WHERE id = $1', [sub.id, file]);
  sub.pdf_file = file;
  return pdf;
}

export function pdfFileName(def: FormDef, sub: SubmissionRow): string {
  const title = submissionTitle(def, sub.data).replace(/[\\/:*?"<>|]+/g, ' ').trim().slice(0, 60);
  return `${sub.reference} - ${def.title.replace(/&/g, 'and')} - ${title}.pdf`;
}

/**
 * SQL for a submission's `data` with each drawn signature's picture swapped for an empty data: URL.
 * Lists and the Excel workbook only need to know a signature is there ("Signed"), and the pictures are
 * most of the size (up to 20 attendee signatures on a training register).
 */
export const dataWithoutSignatureImages = (col = 'data') => `regexp_replace(${col}::text, '"image": "data:[^"]*"', '"image": "data:,"', 'g')::jsonb`;

export async function refreshExcel(): Promise<void> {
  await rebuildExcel(
    async () =>
      (
        await query<ExcelRow>(
          `SELECT s.id, s.form_slug, s.company, s.reference, s.created_at, ${dataWithoutSignatureImages('s.data')} AS data, s.email_status,
                  c.status AS callout_status, to_char(c.scheduled_date, 'YYYY-MM-DD') AS scheduled_date, c.scheduled_time, c.technician
             FROM submissions s LEFT JOIN callouts c ON c.submission_id = s.id
            WHERE s.status = 'final' ORDER BY s.created_at`,
        )
      ).rows,
    (e) => log.error(e, 'Excel rebuild failed'),
  );
}

/** Email the PDF to the people set for this form type. Records the outcome on the submission. */
export async function emailSubmission(sub: SubmissionRow): Promise<string> {
  const def = getForm(sub.form_slug);
  if (!def) return 'failed';
  if (sub.status === 'review') return 'awaiting_review';
  if (sub.status !== 'final') return sub.email_status;
  // The technician (if they gave their email) gets the final copy in the same email.
  const tech = technicianEmail(sub);
  const recipients = await getRecipients(def.slug);
  const to = tech && !recipients.includes(tech) ? [...recipients, tech] : recipients;
  let status: string;
  let error: string | null = null;
  if (!to.length) status = 'no_recipients';
  else if (!mailConfigured()) status = 'not_configured';
  else {
    try {
      const pdf = await ensurePdf(sub);
      const title = submissionTitle(def, sub.data);
      const company = companyOf(sub.company);
      // Other group companies' forms say whose they are in the subject; Tally Solutions' stay as before.
      const formName = company.id === DEFAULT_COMPANY ? def.title : `${company.name} ${def.title}`;
      const link = `${config.publicUrl}/admin/submissions/${sub.id}`;
      const lines = def.listColumns
        .filter((c) => c !== def.repeat?.name)
        .map((c) => {
          const f = def.fields.find((x) => x.name === c);
          return f ? [f.label, displayValue(f.type, sub.data[c])] : null;
        })
        .filter((x): x is [string, string] => !!x && !!x[1]);
      await sendMail({
        to,
        subject: `${formName} ${sub.reference} – ${title}`,
        text: `A new ${formName} form was submitted.\n\n${lines.map(([k, v]) => `${k}: ${v}`).join('\n')}\n\nThe completed form is attached as a PDF.\nView it online (sign-in needed): ${link}\n`,
        html: `<div style="font-family:Arial,sans-serif;font-size:14px;color:#18181B">
          <div style="background:#1E1E21;color:#fff;padding:14px 18px;border-bottom:5px solid #D60000">
            <div style="color:#FF1A1A;font-size:11px;letter-spacing:4px;font-weight:bold">${esc(company.name.toUpperCase())}</div>
            <div style="font-size:20px;font-weight:bold;text-transform:uppercase">${esc(def.title)}</div>
            <div style="color:#A1A1AA;font-size:12px">NO. ${esc(sub.reference)}</div></div>
          <p>A new <b>${esc(formName)}</b> form was submitted. The completed form is attached as a PDF.</p>
          <table style="border-collapse:collapse">${lines
            .map(([k, v]) => `<tr><td style="padding:3px 14px 3px 0;color:#6B6B74;font-size:12px;text-transform:uppercase">${esc(k)}</td><td style="padding:3px 0;font-weight:bold">${esc(v)}</td></tr>`)
            .join('')}</table>
          <p><a href="${esc(link)}" style="color:#D60000">View it online</a> (sign-in needed)</p></div>`,
        attachments: [{ filename: pdfFileName(def, sub), content: pdf, contentType: 'application/pdf' }],
      });
      status = 'sent';
    } catch (e) {
      status = 'failed';
      error = (e as Error).message.slice(0, 500);
      log.error(e, `Email for ${sub.reference} failed`);
    }
  }
  await query(
    `UPDATE submissions SET email_status = $2, email_error = $3,
       emailed_at = CASE WHEN $2 = 'sent' THEN now() ELSE emailed_at END,
       emailed_to = CASE WHEN $2 = 'sent' THEN $4::text[] ELSE emailed_to END
     WHERE id = $1`,
    [sub.id, status, error, to],
  );
  sub.email_status = status;
  if (tech && status !== 'no_recipients') {
    const entry: TechEmail = { kind: 'final', to: tech, status: status === 'sent' ? 'sent' : status === 'not_configured' ? 'not_configured' : 'failed', at: new Date().toISOString() };
    if (error) entry.error = error.slice(0, 300);
    await query(`UPDATE submissions SET tech_emails = tech_emails || $2::jsonb WHERE id = $1`, [sub.id, JSON.stringify([entry])]).catch((e) =>
      log.error(e, 'Could not record the technician email'),
    );
  }
  return status;
}

// ------------------------------------------------------------------ copies for the technician

/** The technician's own email address, if they filled it in (Sign-off, Training Register). */
export function technicianEmail(sub: { data: FormData }): string | null {
  const v = sub.data.technician_email;
  return typeof v === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v) ? v : null;
}

function techMail(def: FormDef, sub: SubmissionRow, kind: 'draft' | 'final') {
  const title = submissionTitle(def, sub.data);
  const company = companyOf(sub.company);
  const draft = kind === 'draft';
  const what = def.slug === 'training-register' ? 'training register' : 'sign-off';
  const intro = draft
    ? `Thank you, your ${def.title} for ${title} was received. Attached is a DRAFT copy for your records. It is not final yet: a project manager will check it, add the TALQ number and make the final submit, and you will then get the final copy by email.`
    : `The project manager has made the final submit of your ${what} for ${title}. The final copy is attached as a PDF.`;
  const subject = draft ? `DRAFT – ${def.title} ${sub.reference} – ${title} (pending review)` : `${def.title} ${sub.reference} – ${title} (final copy)`;
  const t = company.theme; // the company's own colours: the technician email goes with its PDF
  const html = `<div style="font-family:Arial,sans-serif;font-size:14px;color:#18181B">
    <div style="background:${t.head};color:#fff;padding:14px 18px;border-bottom:5px solid ${t.accent}">
      <div style="color:${t.kicker};font-size:11px;letter-spacing:4px;font-weight:bold">${esc(company.name.toUpperCase())}</div>
      <div style="font-size:20px;font-weight:bold;text-transform:uppercase">${esc(def.title)}${draft ? ' · DRAFT' : ''}</div>
      <div style="color:#A1A1AA;font-size:12px">${draft ? 'PROVISIONAL NO.' : 'NO.'} ${esc(sub.reference)}</div></div>
    ${draft ? '<p style="background:#FEF3C7;color:#92400E;padding:8px 12px;font-weight:bold">DRAFT · waiting for project manager review · not final</p>' : ''}
    <p>${esc(intro)}</p></div>`;
  return { subject, text: `${intro}\n`, html };
}

/**
 * Email the technician their own copy: 'draft' after they submit; 'final' only when sent again from
 * the backend (normally the final copy goes with Email now, see emailSubmission). Never throws.
 */
export async function emailTechnician(id: string, kind: 'draft' | 'final'): Promise<TechEmail | null> {
  const sub = await getSubmission(id);
  const def = sub && getForm(sub.form_slug);
  const to = sub && technicianEmail(sub);
  if (!sub || !def || !to) return null;
  if (kind === 'draft' ? sub.status !== 'review' : sub.status !== 'final') return null;
  const entry: TechEmail = { kind, to, status: 'sent', at: new Date().toISOString() };
  if (!mailConfigured()) entry.status = 'not_configured';
  else {
    try {
      const pdf = kind === 'draft' ? await renderPdf(await renderDocument(def, sub), `DRAFT ${sub.reference} · ${def.title}`, companyOf(sub.company).footer) : await ensurePdf(sub);
      await sendMail({ to: [to], ...techMail(def, sub, kind), attachments: [{ filename: pdfFileName(def, sub), content: pdf, contentType: 'application/pdf' }] });
    } catch (e) {
      entry.status = 'failed';
      entry.error = (e as Error).message.slice(0, 300);
      log.error(e, `${kind} copy of ${sub.reference} to the technician failed`);
    }
  }
  await query(`UPDATE submissions SET tech_emails = tech_emails || $2::jsonb WHERE id = $1`, [id, JSON.stringify([entry])]).catch((e) =>
    log.error(e, 'Could not record the technician email'),
  );
  if (entry.status === 'sent') log.info(`${kind} copy of ${sub.reference} emailed to the technician`);
  return entry;
}

/** Everything that happens after a public submission is saved. Never throws. */
export async function processSubmission(id: string): Promise<void> {
  const sub = await getSubmission(id);
  if (!sub) return;
  try {
    await ensurePdf(sub);
  } catch (e) {
    log.error(e, `PDF for ${sub.reference} failed (it will be made again when opened)`);
  }
  await emailSubmission(sub).catch((e) => log.error(e, 'Email step failed'));
  await refreshExcel();
}

export async function deleteSubmission(sub: Pick<SubmissionRow, 'id' | 'pdf_file'>): Promise<void> {
  await query('DELETE FROM submissions WHERE id = $1', [sub.id]);
  if (sub.pdf_file) await fs.rm(path.join(pdfDir(), sub.pdf_file), { force: true });
}

/**
 * Submissions are kept until someone deletes them: there is no automatic clean-up.
 * "Clear submissions" on Settings deletes every submission made between two dates
 * (inclusive, South African time), with its PDF and Excel row.
 */
const RANGE_SQL = `created_at >= ($1::date)::timestamp AT TIME ZONE 'Africa/Johannesburg'
  AND created_at < (($2::date) + 1)::timestamp AT TIME ZONE 'Africa/Johannesburg'`;

export async function countSubmissionsBetween(from: string, to: string): Promise<{ total: number; byForm: { form_slug: string; n: number }[] }> {
  const rows = (
    await query<{ form_slug: string; n: number }>(
      `SELECT form_slug, count(*)::int AS n FROM submissions WHERE ${RANGE_SQL} GROUP BY form_slug ORDER BY form_slug`,
      [from, to],
    )
  ).rows;
  return { total: rows.reduce((a, r) => a + r.n, 0), byForm: rows };
}

export async function deleteSubmissionsBetween(from: string, to: string): Promise<string[]> {
  // Only what deleting needs: the form data (with its signatures) can be large.
  const rows = (await query<Pick<SubmissionRow, 'id' | 'reference' | 'pdf_file'>>(`SELECT id, reference, pdf_file FROM submissions WHERE ${RANGE_SQL} ORDER BY created_at`, [from, to])).rows;
  for (const s of rows) await deleteSubmission(s);
  if (rows.length) await refreshExcel();
  return rows.map((r) => r.reference);
}
