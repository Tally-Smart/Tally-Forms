import fs from 'node:fs/promises';
import path from 'node:path';
import { config } from '../config.js';
import { one, query, tx } from '../db.js';
import { getForm } from '../forms/registry.js';
import { displayValue, searchText } from '../forms/validate.js';
import type { FormData, FormDef } from '../forms/types.js';
import { documentHtml } from '../views/document.js';
import { esc } from './html.js';
import { audit } from './audit.js';
import { shortCode } from './crypto.js';
import { rebuildExcel, type ExcelRow } from './excel.js';
import { mailConfigured, sendMail } from './mailer.js';
import { renderPdf } from './pdf.js';
import { getRecipients, getRetentionDays } from './settings.js';

export interface SubmissionRow {
  id: string;
  form_slug: string;
  reference: string;
  data: FormData;
  created_at: Date;
  pdf_file: string | null;
  email_status: string;
  email_error: string | null;
  emailed_at: Date | null;
  emailed_to: string[] | null;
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

export async function createSubmission(def: FormDef, data: FormData, meta: { ip: string; userAgent: string }): Promise<{ id: string; reference: string }> {
  const ymd = new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Johannesburg' }).slice(2).replace(/-/g, '');
  const keyed = def.referenceField ? String(data[def.referenceField] ?? '') : '';
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      return await tx(async (c) => {
        let reference: string;
        if (keyed) {
          // Next number for this quote, handed out atomically (two sign-offs at once get 01 and 02).
          const base = `${def.prefix}-${keyed}`;
          const r = await one<{ last: number }>(
            `INSERT INTO reference_counters (base, last)
             VALUES ($1, (SELECT count(*)::int FROM submissions WHERE reference LIKE $1 || '-%') + 1 + $2)
             ON CONFLICT (base) DO UPDATE SET last = reference_counters.last + 1 + $2, updated_at = now()
             RETURNING last`,
            [base, attempt],
            c,
          );
          reference = numberedReference(base, r!.last);
        } else {
          reference = `${def.prefix}-${ymd}-${shortCode()}`;
        }
        const row = await one<{ id: string }>(
          `INSERT INTO submissions (form_slug, reference, data, search_text, ip, user_agent)
           VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
          [def.slug, reference, JSON.stringify(data), searchText(def, data, reference), meta.ip, meta.userAgent.slice(0, 300)],
          c,
        );
        return { id: row!.id, reference };
      });
    } catch (e: any) {
      if (e.code !== '23505') throw e; // reference already taken: try the next one
    }
  }
  throw new Error('Could not create a unique reference');
}

/** The PDF for a submission, made on first use and kept on disk. */
export async function ensurePdf(sub: SubmissionRow): Promise<Buffer> {
  if (sub.pdf_file) {
    try {
      return await fs.readFile(path.join(pdfDir(), sub.pdf_file));
    } catch {
      /* missing: render again */
    }
  }
  const def = getForm(sub.form_slug);
  if (!def) throw new Error(`Unknown form ${sub.form_slug}`);
  const pdf = await renderPdf(documentHtml(def, sub), `${sub.reference} · ${def.title}`);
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

export async function refreshExcel(): Promise<void> {
  await rebuildExcel(
    async () => (await query<ExcelRow>('SELECT id, form_slug, reference, created_at, data, email_status FROM submissions ORDER BY created_at')).rows,
    (e) => log.error(e, 'Excel rebuild failed'),
  );
}

/** Email the PDF to the people set for this form type. Records the outcome on the submission. */
export async function emailSubmission(sub: SubmissionRow): Promise<string> {
  const def = getForm(sub.form_slug);
  if (!def) return 'failed';
  const to = await getRecipients(def.slug);
  let status: string;
  let error: string | null = null;
  if (!to.length) status = 'no_recipients';
  else if (!mailConfigured()) status = 'not_configured';
  else {
    try {
      const pdf = await ensurePdf(sub);
      const title = submissionTitle(def, sub.data);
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
        subject: `${def.title} ${sub.reference} – ${title}`,
        text: `A new ${def.title} form was submitted.\n\n${lines.map(([k, v]) => `${k}: ${v}`).join('\n')}\n\nThe completed form is attached as a PDF.\nView it online (sign-in needed): ${link}\n`,
        html: `<div style="font-family:Arial,sans-serif;font-size:14px;color:#18181B">
          <div style="background:#1E1E21;color:#fff;padding:14px 18px;border-bottom:5px solid #D60000">
            <div style="color:#FF1A1A;font-size:11px;letter-spacing:4px;font-weight:bold">TALLY SOLUTIONS</div>
            <div style="font-size:20px;font-weight:bold;text-transform:uppercase">${esc(def.title)}</div>
            <div style="color:#A1A1AA;font-size:12px">NO. ${esc(sub.reference)}</div></div>
          <p>A new <b>${esc(def.title)}</b> form was submitted. The completed form is attached as a PDF.</p>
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
  return status;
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

export async function deleteSubmission(sub: SubmissionRow): Promise<void> {
  await query('DELETE FROM submissions WHERE id = $1', [sub.id]);
  if (sub.pdf_file) await fs.rm(path.join(pdfDir(), sub.pdf_file), { force: true });
}

/** Delete submissions older than the retention setting. */
export async function retentionSweep(): Promise<number> {
  const days = await getRetentionDays();
  const old = await query<SubmissionRow>(`SELECT * FROM submissions WHERE created_at < now() - make_interval(days => $1)`, [days]);
  for (const s of old.rows) await deleteSubmission(s);
  if (old.rows.length) {
    await audit(null, {
      action: 'submission.retention_delete',
      summary: `Deleted ${old.rows.length} submission(s) older than ${days} days`,
      detail: { references: old.rows.map((r) => r.reference) },
    });
    await refreshExcel();
    log.info(`Retention: deleted ${old.rows.length} submission(s) older than ${days} days`);
  }
  return old.rows.length;
}
