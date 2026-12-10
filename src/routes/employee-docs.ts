import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { requireManager, requireStaff, type SessionUser } from '../auth.js';
import { one } from '../db.js';
import { audit } from '../lib/audit.js';
import { HttpError } from '../lib/errors.js';
import { html, type Raw } from '../lib/html.js';
import { fmtDay, todaySA, validIsoDate } from '../leave/model.js';
import { fmtSize } from '../subcontractors/model.js';
import {
  DOC_MIMES, EMPLOYEE_SEES_OWN, MAX_DOCS_PER_KIND, MAX_DOC_BYTES, MAX_PASSPORTS, PASSPORT_MIMES, WARNING_LEVELS, addFileDoc, addPassport, addWarning, attachFile, cleanFileName,
  cleanWarning, countDocs, deleteDoc, getDoc, listDocs, passportState, sniffDoc, sniffPassport, type DocRow,
} from '../employees/documents.js';
import { adminPage, fmtDateTime, icon } from '../views/layout.js';

// Employee documents: CV and passport copies (employee), employment contract and official warnings (manager).

const send = (reply: FastifyReply, page: string) => reply.type('text/html; charset=utf-8').header('cache-control', 'no-store').send(page);

const docLink = (d: DocRow, label?: string | Raw): Raw =>
  d.file_name ? html`<a class="ref" href="/admin/documents/${d.id}" target="_blank" rel="noopener">${icon('download')} ${label ?? d.title ?? d.file_name}</a>` : html`<b>${label ?? d.title}</b>`;

const fileMeta = (d: DocRow) => (d.file_name ? html`<small class="muted">${d.file_name} · ${fmtSize(d.size ?? 0)}</small>` : html`<small class="muted">No copy attached</small>`);

const levelPill = (d: DocRow) => html`<span class="pill ${d.level === 'final' ? 'bad' : d.level === 'written' ? 'warn' : ''}">${d.level ? WARNING_LEVELS[d.level] : 'Warning'}</span>`;

const passportPill = (d: DocRow) => {
  const st = passportState(d.expires_on, todaySA());
  return st === 'expired'
    ? html`<span class="pill bad">Expired ${fmtDay(d.expires_on!)}</span>`
    : st === 'soon'
      ? html`<span class="pill warn">Expires ${fmtDay(d.expires_on!)}</span>`
      : st === 'ok'
        ? html`<span class="pill ok">Valid to ${fmtDay(d.expires_on!)}</span>`
        : html`<span class="pill">No expiry date</span>`;
};

/** The passport copies section. The employee adds and removes their own; the manager can remove. */
function passportSection(userId: string, firstName: string, docs: DocRow[], manage: boolean, own: boolean): Raw {
  const list = docs.filter((d) => d.kind === 'passport');
  const delUrl = (d: DocRow) => (own ? `/api/admin/portal/passports/${d.id}` : `/api/admin/employees/${userId}/documents/${d.id}`);
  return html`<section class="emp-sec emp-pass"><h3>Passport${list.length === 1 ? '' : 's'}${list.length ? html` <span class="pill">${list.length}</span>` : ''}</h3>
    ${list.length
      ? list.map(
          (d) => html`<div class="doc-row">${docLink(d)}${passportPill(d)}${fileMeta(d)}<small class="muted">Uploaded ${fmtDateTime(d.created_at)}</small>
            ${own || manage ? html`<button class="link danger" data-api="${delUrl(d)}" data-method="DELETE" data-confirm="Remove this passport copy?" data-done="reload" data-ok="Removed">Remove</button>` : ''}</div>`,
        )
      : html`<p class="muted">${own ? 'No passport copy uploaded yet.' : `${firstName} hasn't uploaded a passport copy yet (Employee portal > My documents).`}</p>`}
  </section>`;
}

/**
 * The documents block for one employee. `manage` adds the manager's upload, add and remove controls;
 * `own` is the employee looking at their own (they can remove their passport copies).
 */
export function docsBlock(userId: string, firstName: string, docs: DocRow[], manage: boolean, own = false): Raw {
  const cv = docs.find((d) => d.kind === 'cv');
  const contracts = docs.filter((d) => d.kind === 'contract');
  const warnings = docs.filter((d) => d.kind === 'warning');
  const del = (d: DocRow, what: string) =>
    manage ? html`<button class="link danger" data-api="/api/admin/employees/${userId}/documents/${d.id}" data-method="DELETE" data-confirm="Remove ${what}?" data-done="reload" data-ok="Removed">Remove</button>` : '';
  return html`<div class="docs">
    <section class="emp-sec"><h3>CV</h3>
      ${cv ? html`<div class="doc-row">${docLink(cv, 'CV')}${fileMeta(cv)}<small class="muted">Uploaded ${fmtDateTime(cv.created_at)}</small></div>` : html`<p class="muted">${manage ? `${firstName} hasn't uploaded a CV yet (Employee portal > My documents).` : 'No CV uploaded yet.'}</p>`}
    </section>
    ${passportSection(userId, firstName, docs, manage, own)}
    <section class="emp-sec"><h3>Employment contract</h3>
      ${contracts.length
        ? contracts.map((d) => html`<div class="doc-row">${docLink(d)}${fileMeta(d)}<small class="muted">Added by ${d.added_by}, ${fmtDateTime(d.created_at)}</small>${del(d, d.title || 'this contract')}</div>`)
        : html`<p class="muted">No contract uploaded yet.</p>`}
      ${manage
        ? html`<form class="doc-up" data-url="/api/admin/employees/${userId}/contract" data-max="${MAX_DOC_BYTES}">
            <label class="fld grow"><span>Title</span><input name="title" maxlength="150" value="Employment contract"></label>
            <label class="fld file"><span>PDF or Word file</span><input name="file" type="file" accept=".pdf,.doc,.docx,${DOC_MIMES.join(',')}" required></label>
            <button class="btn btn-dark" type="submit">${icon('plus')}Upload contract</button><p class="form-msg"></p></form>`
        : ''}
    </section>
    <section class="emp-sec emp-warn"><h3>Official warnings${warnings.length ? html` <span class="pill bad">${warnings.length}</span>` : ''}</h3>
      ${warnings.length
        ? html`<ol class="warn-list">${warnings.map(
            (d) => html`<li>${levelPill(d)} <b>${d.title}</b> <small class="muted">issued ${d.issued_on ? fmtDay(d.issued_on) : ''} by ${d.added_by}</small>
              ${d.details ? html`<p class="pre">${d.details}</p>` : ''}
              <div class="doc-row">${d.file_name ? docLink(d, 'Signed copy') : ''}${d.file_name ? fileMeta(d) : ''}${del(d, `this ${d.level ? WARNING_LEVELS[d.level].toLowerCase() : 'warning'}`)}</div></li>`,
          )}</ol>`
        : html`<p class="muted">No warnings.</p>`}
      ${manage
        ? html`<details class="warn-add-box"><summary class="btn btn-ghost">${icon('plus')}Add a warning</summary>
            <form class="warn-add" data-url="/api/admin/employees/${userId}/warnings" data-max="${MAX_DOC_BYTES}">
              <div class="row3">
                <label class="fld"><span>Kind</span><select name="level" required><option value="">Choose…</option>${Object.entries(WARNING_LEVELS).map(([k, v]) => html`<option value="${k}">${v}</option>`)}</select></label>
                <label class="fld"><span>Date issued</span><input type="date" name="issued_on" required max="${todaySA()}" value="${todaySA()}"></label>
                <label class="fld"><span>Signed copy <small class="muted">(optional PDF)</small></span><input name="file" type="file" accept=".pdf,application/pdf"></label>
              </div>
              <label class="fld"><span>What it is for</span><input name="title" maxlength="200" required placeholder="e.g. Late for site three times in November"></label>
              <label class="fld"><span>Details <small class="muted">(optional)</small></span><textarea name="details" rows="3" maxlength="5000"></textarea></label>
              <p class="form-msg"></p>
              <button class="btn btn-danger" type="submit">Add warning</button>
            </form></details>`
        : ''}
    </section>
  </div>`;
}

/** Read a raw uploaded document: PDF or Word (or PDF only). */
function readUpload(req: FastifyRequest<{ Querystring: { name?: string } }>, pdfOnly = false) {
  const bytes = req.body;
  if (!Buffer.isBuffer(bytes) || !bytes.length) throw new HttpError(400, 'Choose a file to upload');
  const kind = sniffDoc(bytes);
  if (!kind || (pdfOnly && kind.ext !== 'pdf')) throw new HttpError(400, pdfOnly ? 'That file is not a PDF.' : 'That file is not a PDF or Word document.');
  return { name: cleanFileName(req.query.name, kind.ext), mime: kind.mime, bytes };
}

export default async function employeeDocRoutes(app: FastifyInstance) {
  app.addContentTypeParser([...DOC_MIMES, 'image/jpeg', 'image/png'], { parseAs: 'buffer', bodyLimit: MAX_DOC_BYTES }, (_req, body, done) => done(null, body));

  /** The employee (a normal user, not a technician) the manager is working on. */
  async function employee(id: string): Promise<{ id: string; name: string }> {
    const u = /^[0-9a-f-]{36}$/i.test(id) ? await one<{ id: string; name: string }>(`SELECT id, name FROM users WHERE id = $1 AND role = 'user'`, [id]) : null;
    if (!u) throw new HttpError(404, 'Employee not found');
    return u;
  }

  // ------------------------------------------------------------------ the employee's own page
  app.get('/admin/portal/documents', async (req, reply) => {
    const user = req.user;
    if (!user) return reply.redirect(`/admin/login?next=${encodeURIComponent(req.url)}${req.sessionIdleExpired ? '&idle=1' : ''}`);
    if (user.isTechnician) return reply.redirect('/admin/subcontractor');
    const docs = (await listDocs([user.id])).get(user.id) ?? [];
    const shown = EMPLOYEE_SEES_OWN ? docs : docs.filter((d) => d.kind === 'cv');
    const cv = docs.find((d) => d.kind === 'cv');
    const passports = docs.filter((d) => d.kind === 'passport').length;
    const body = html`
      <div class="toolbar"><a class="btn btn-ghost" href="/admin/portal">← Employee portal</a></div>
      <p class="hint">Only you and the manager see these. You upload your CV and a copy of your passport; the manager adds your employment contract and any official warnings.</p>
      <section class="card">
        <h2>Upload your CV</h2>
        <form class="doc-up" data-url="/api/admin/portal/cv" data-max="${MAX_DOC_BYTES}">
          <label class="fld file grow"><span>PDF or Word file, up to ${MAX_DOC_BYTES / 1024 / 1024} MB</span><input name="file" type="file" accept=".pdf,.doc,.docx,${DOC_MIMES.join(',')}" required></label>
          <button class="btn btn-primary" type="submit">${icon('plus')}${cv ? 'Replace CV' : 'Upload CV'}</button>
          <p class="form-msg"></p>
        </form>
        ${cv ? html`<p class="muted">A new upload replaces the CV you have now.</p>` : ''}
      </section>
      <section class="card">
        <h2>Upload a passport copy</h2>
        <p class="hint">A clear scan (PDF) or photo (JPG or PNG) of the photo page, so management can book flights for you. Add each passport you travel on, up to ${MAX_PASSPORTS}.</p>
        <form class="doc-up passport-up" data-url="/api/admin/portal/passports" data-max="${MAX_DOC_BYTES}" data-kind="passport">
          <label class="fld"><span>Which passport</span><input name="title" maxlength="100" value="${passports ? '' : 'Passport'}" placeholder="e.g. South African passport"></label>
          <label class="fld"><span>Expiry date</span><input name="expires" type="date" required></label>
          <label class="fld file grow"><span>PDF, JPG or PNG, up to ${MAX_DOC_BYTES / 1024 / 1024} MB</span><input name="file" type="file" accept=".pdf,.jpg,.jpeg,.png,${PASSPORT_MIMES.join(',')}" required></label>
          <button class="btn btn-primary" type="submit">${icon('plus')}Upload passport</button>
          <p class="form-msg"></p>
        </form>
      </section>
      <section class="card">${docsBlock(user.id, user.name.split(' ')[0], shown, false, true)}</section>`;
    return send(reply, adminPage({ title: 'My documents', kicker: 'Employee portal', active: 'portal', user, body, scripts: ['/assets/employee-docs.js'] }));
  });

  app.post<{ Querystring: { name?: string } }>('/api/admin/portal/cv', async (req, reply) => {
    const user = requireStaff(req);
    const file = readUpload(req);
    const id = await addFileDoc(user.id, 'cv', 'CV', file, user.name);
    await audit(req, { action: 'document.cv', summary: `${user.name} uploaded their CV` });
    return reply.status(201).send({ ok: true, id });
  });

  // Passport copies: the employee's own (several allowed), with the expiry date.
  app.post<{ Querystring: { name?: string; title?: string; expires?: string } }>('/api/admin/portal/passports', async (req, reply) => {
    const user = requireStaff(req);
    if ((await countDocs(user.id, 'passport')) >= MAX_PASSPORTS) throw new HttpError(400, `You can keep up to ${MAX_PASSPORTS} passport copies. Remove an old one first.`);
    const expires = String(req.query.expires ?? '').trim();
    if (!validIsoDate(expires)) throw new HttpError(400, 'Give the passport’s expiry date');
    if (expires < '2000-01-01' || expires > '2100-01-01') throw new HttpError(400, 'The expiry date looks wrong');
    const bytes = req.body;
    if (!Buffer.isBuffer(bytes) || !bytes.length) throw new HttpError(400, 'Choose a file to upload');
    const kind = sniffPassport(bytes);
    if (!kind) throw new HttpError(400, 'That file is not a PDF, JPG or PNG.');
    const title = String(req.query.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 100) || 'Passport';
    const id = await addPassport(user.id, title, expires, { name: cleanFileName(req.query.name, kind.ext), mime: kind.mime, bytes }, user.name);
    await audit(req, { action: 'document.passport', summary: `${user.name} uploaded a passport copy` });
    return reply.status(201).send({ ok: true, id });
  });

  app.delete<{ Params: { id: string } }>('/api/admin/portal/passports/:id', async (req) => {
    const user = requireStaff(req);
    const d = await getDoc(req.params.id);
    if (!d || d.user_id !== user.id || d.kind !== 'passport') throw new HttpError(404, 'Passport copy not found');
    await deleteDoc(d.id);
    await audit(req, { action: 'document.delete', summary: `${user.name} removed a passport copy` });
    return { ok: true };
  });

  // ------------------------------------------------------------------ the manager
  app.post<{ Params: { uid: string }; Querystring: { name?: string; title?: string } }>('/api/admin/employees/:uid/contract', async (req, reply) => {
    const me = requireManager(req);
    const emp = await employee(req.params.uid);
    if ((await countDocs(emp.id, 'contract')) >= MAX_DOCS_PER_KIND) throw new HttpError(400, 'Too many contracts on file. Remove an old one first.');
    const file = readUpload(req);
    const title = String(req.query.title ?? '').replace(/\s+/g, ' ').trim().slice(0, 150) || 'Employment contract';
    const id = await addFileDoc(emp.id, 'contract', title, file, me.name);
    await audit(req, { action: 'document.contract', summary: `${me.name} uploaded "${title}" for ${emp.name}` });
    return reply.status(201).send({ ok: true, id });
  });

  app.post<{ Params: { uid: string } }>('/api/admin/employees/:uid/warnings', async (req, reply) => {
    const me = requireManager(req);
    const emp = await employee(req.params.uid);
    if ((await countDocs(emp.id, 'warning')) >= MAX_DOCS_PER_KIND) throw new HttpError(400, 'Too many warnings on file.');
    const w = cleanWarning(req.body, todaySA());
    if ('error' in w) throw new HttpError(400, w.error);
    const id = await addWarning(emp.id, w, me.name);
    await audit(req, { action: 'document.warning', summary: `${me.name} added a ${WARNING_LEVELS[w.level].toLowerCase()} for ${emp.name}` });
    return reply.status(201).send({ ok: true, id });
  });

  app.post<{ Params: { uid: string; id: string }; Querystring: { name?: string } }>('/api/admin/employees/:uid/warnings/:id/file', async (req) => {
    requireManager(req);
    const emp = await employee(req.params.uid);
    const d = await getDoc(req.params.id);
    if (!d || d.user_id !== emp.id || d.kind !== 'warning') throw new HttpError(404, 'Warning not found');
    await attachFile(d.id, readUpload(req, true));
    return { ok: true };
  });

  app.delete<{ Params: { uid: string; id: string } }>('/api/admin/employees/:uid/documents/:id', async (req) => {
    const me = requireManager(req);
    const emp = await employee(req.params.uid);
    const d = await getDoc(req.params.id);
    if (!d || d.user_id !== emp.id || d.kind === 'cv') throw new HttpError(404, 'Document not found');
    await deleteDoc(d.id);
    await audit(req, { action: 'document.delete', summary: `${me.name} removed ${d.kind === 'warning' ? 'a warning' : d.kind === 'passport' ? 'a passport copy' : `"${d.title}"`} for ${emp.name}` });
    return { ok: true };
  });

  // ------------------------------------------------------------------ open a file
  app.get<{ Params: { id: string } }>('/admin/documents/:id', async (req, reply) => {
    const user: SessionUser | null | undefined = req.user;
    if (!user) return reply.redirect(`/admin/login?next=${encodeURIComponent(req.url)}`);
    const d = await getDoc(req.params.id);
    const own = d && d.user_id === user.id && (d.kind === 'cv' || d.kind === 'passport' || EMPLOYEE_SEES_OWN);
    if (!d || !d.bytes || !(own || (user.isManager && !user.isTechnician))) return reply.status(404).type('text/html; charset=utf-8').send('<h1>Not found</h1>');
    const inline = d.mime === 'application/pdf' || d.mime === 'image/jpeg' || d.mime === 'image/png';
    return reply
      .type(d.mime ?? 'application/octet-stream')
      .header('content-disposition', `${inline ? 'inline' : 'attachment'}; filename="${(d.file_name ?? 'document').replace(/[^\w .()-]/g, '')}"`)
      .header('cache-control', 'private, no-store')
      .send(d.bytes);
  });
}
