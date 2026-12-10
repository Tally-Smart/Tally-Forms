import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { requireUser, type SessionUser } from '../auth.js';
import { query } from '../db.js';
import { audit } from '../lib/audit.js';
import { HttpError } from '../lib/errors.js';
import { html, raw, type Raw } from '../lib/html.js';
import { cleanInfo, completeness, getProfile, saveInfo, type Info } from '../employees/model.js';
import { fmtDay } from '../leave/model.js';
import {
  EXPIRY_WARN_DAYS, MAX_CERTS, MAX_CERT_BYTES, addCert, cleanCertMeta, countCerts, deleteCert, expiryState, fmtSize, getCert, isPdf, listCerts, type CertRow,
} from '../subcontractors/model.js';
import { adminPage, fmtDateTime, icon } from '../views/layout.js';
import { OWN_KINDS, docExpiryState, listDocs, type DocRow, type OwnKind } from '../employees/documents.js';
import { todaySA } from '../leave/model.js';
import { ownSection, ownUploadForm } from './employee-docs.js';
import { infoSections, profilePage } from './employees.js';

// Subcontractor portal: technicians' own Personal information, Certification (PDF certificates), passport copies
// and medicals (stored with the employee documents, same upload API as employees).
// Subcontractors page (in the Manager portal): the manager sees every technician's details and certificates.

const send = (reply: FastifyReply, page: string) => reply.type('text/html; charset=utf-8').header('cache-control', 'no-store').send(page);

/** The subcontractor portal is for technicians. Normal users have the Employee portal instead. */
function techUser(req: FastifyRequest, reply: FastifyReply): SessionUser | null {
  if (!req.user) {
    void reply.redirect(`/admin/login?next=${encodeURIComponent(req.url)}${req.sessionIdleExpired ? '&idle=1' : ''}`);
    return null;
  }
  if (!req.user.isTechnician) {
    void reply.redirect('/admin/portal');
    return null;
  }
  return req.user;
}

function requireTech(req: FastifyRequest): SessionUser {
  const u = requireUser(req);
  if (!u.isTechnician) throw new HttpError(403, 'The Subcontractor portal is for subcontractors');
  return u;
}

export function expiryPill(c: Pick<CertRow, 'expires_on'>): Raw {
  const s = expiryState(c.expires_on);
  if (s === 'none') return html`<span class="pill">No expiry</span>`;
  if (s === 'expired') return html`<span class="pill bad">Expired ${fmtDay(c.expires_on!)}</span>`;
  if (s === 'soon') return html`<span class="pill warn">Expires ${fmtDay(c.expires_on!)}</span>`;
  return html`<span class="pill ok">Valid to ${fmtDay(c.expires_on!)}</span>`;
}

/** The certificates table. The technician can remove theirs; the manager only opens them. */
function certTable(certs: CertRow[], canDelete: boolean, empty: Raw | string): Raw {
  if (!certs.length) return html`<p class="muted cert-empty">${empty}</p>`;
  return html`<div class="table-wrap"><table class="grid certs">
    <thead><tr><th>Certificate</th><th>Expiry</th><th>File</th><th>Uploaded</th>${canDelete ? html`<th></th>` : ''}</tr></thead>
    <tbody>${certs.map(
      (c) => html`<tr>
        <td><a class="ref" href="/admin/certificates/${c.id}" target="_blank" rel="noopener">${icon('download')} ${c.title}</a></td>
        <td class="nowrap">${expiryPill(c)}</td>
        <td><small class="muted">${c.file_name} · ${fmtSize(c.size)}</small></td>
        <td class="nowrap"><small>${fmtDateTime(c.created_at)}</small></td>
        ${canDelete ? html`<td class="nowrap"><button class="link danger" data-api="/api/admin/subcontractor/certificates/${c.id}" data-method="DELETE" data-confirm="Remove ${c.title}?" data-done="reload" data-ok="Certificate removed">Remove</button></td>` : ''}
      </tr>`,
    )}</tbody></table></div>`;
}

export default async function subcontractorRoutes(app: FastifyInstance) {
  // Certificates arrive as the raw PDF body.
  app.addContentTypeParser('application/pdf', { parseAs: 'buffer', bodyLimit: MAX_CERT_BYTES }, (_req, body, done) => done(null, body));

  // ------------------------------------------------------------------ the technician's portal
  app.get('/admin/subcontractor', async (req, reply) => {
    const user = techUser(req, reply);
    if (!user) return;
    const [p, certs, mgr, docMap] = await Promise.all([getProfile(user.id), listCerts(user.id), query<{ name: string }>('SELECT name FROM users WHERE is_manager AND active'), listDocs([user.id])]);
    const docs = docMap.get(user.id) ?? [];
    const own = (k: OwnKind) => docs.filter((d) => d.kind === k);
    const ownPills = (k: OwnKind) => {
      const list = own(k);
      const exp = list.filter((d) => docExpiryState(d.expires_on, todaySA(), OWN_KINDS[k].warnDays) === 'expired').length;
      const soon = list.filter((d) => docExpiryState(d.expires_on, todaySA(), OWN_KINDS[k].warnDays) === 'soon').length;
      return html`<span class="pill ${list.length ? 'ok' : 'bad'}">${list.length} uploaded</span>${exp ? html` <span class="pill bad">${exp} expired</span>` : ''}${soon ? html` <span class="pill warn">${soon} expiring soon</span>` : ''}`;
    };
    const first = user.name.split(' ')[0];
    const manager = mgr.rows[0]?.name;
    const done = p?.info_updated_at ? completeness(p.info) : null;
    const expired = certs.filter((c) => expiryState(c.expires_on) === 'expired').length;
    const soon = certs.filter((c) => expiryState(c.expires_on) === 'soon').length;
    const body = html`
      <p class="hint">Your own details, certificates, passport and medicals. They are only seen by you${manager ? html` and <b>${manager}</b> (manager)` : ' and the manager'}.</p>
      <div class="portal-forms">
        <a class="pcard" href="/admin/subcontractor/profile">
          <span class="pcard-ico">${icon('profile')}</span>
          <span><b>Personal information</b><small>Contact details, date of birth, medical aid and next of kin.
            ${done ? html`<span class="pill ${done.filled === done.total ? 'ok' : 'warn'}">${done.filled === done.total ? 'Complete' : `${done.filled} of ${done.total} filled in`}</span>` : html`<span class="pill bad">Not filled in yet</span>`}</small></span>
          <span class="btn btn-ghost">${done ? 'Update' : 'Fill in'}</span>
        </a>
        <a class="pcard" href="#certification">
          <span class="pcard-ico">${icon('cert')}</span>
          <span><b>Certification</b><small>Upload your certificates as PDF files.
            <span class="pill ${certs.length ? 'ok' : 'bad'}">${certs.length} uploaded</span>${expired ? html` <span class="pill bad">${expired} expired</span>` : ''}${soon ? html` <span class="pill warn">${soon} expiring soon</span>` : ''}</small></span>
          <span class="btn btn-primary">${icon('plus')}Upload</span>
        </a>
        <a class="pcard" href="#passport">
          <span class="pcard-ico">${icon('profile')}</span>
          <span><b>Passport</b><small>A copy of your passport, so management can book flights. ${ownPills('passport')}</small></span>
          <span class="btn btn-primary">${icon('plus')}Upload</span>
        </a>
        <a class="pcard" href="#medicals">
          <span class="pcard-ico">${icon('cert')}</span>
          <span><b>Medicals</b><small>Your medical certificate or fitness report. ${ownPills('medical')}</small></span>
          <span class="btn btn-primary">${icon('plus')}Upload</span>
        </a>
      </div>

      <section class="card" id="certification">
        <div class="card-h"><h2>Certification</h2><span class="right muted">${certs.length} of ${MAX_CERTS}</span></div>
        <form class="cert-up" data-max="${MAX_CERT_BYTES}">
          <label class="fld grow"><span>Certificate name</span><input name="title" maxlength="150" placeholder="e.g. Working at heights, Wireman's licence"></label>
          <label class="fld"><span>Expiry date <small class="muted">(optional)</small></span><input name="expires" type="date"></label>
          <label class="fld file"><span>PDF file</span><input name="file" type="file" accept="application/pdf,.pdf" required></label>
          <button class="btn btn-primary" type="submit">${icon('plus')}Upload</button>
          <p class="form-msg"></p>
        </form>
        <p class="hint">PDF only, up to ${MAX_CERT_BYTES / 1024 / 1024} MB each. Add the expiry date if the certificate has one: it is flagged ${EXPIRY_WARN_DAYS} days before it runs out.</p>
        ${certTable(certs, true, 'No certificates uploaded yet.')}
      </section>

      <section class="card" id="passport">
        <div class="card-h"><h2>Passport</h2><span class="right muted">${own('passport').length} of ${OWN_KINDS.passport.max}</span></div>
        ${ownUploadForm('passport', own('passport').length)}
        ${ownSection('passport', user.id, first, docs, { manage: false, own: true, where: '' })}
      </section>

      <section class="card" id="medicals">
        <div class="card-h"><h2>Medicals</h2><span class="right muted">${own('medical').length} of ${OWN_KINDS.medical.max}</span></div>
        ${ownUploadForm('medical', own('medical').length)}
        ${ownSection('medical', user.id, first, docs, { manage: false, own: true, where: '' })}
      </section>`;
    return send(reply, adminPage({ title: 'Subcontractor portal', active: 'subcontractor', user, body, scripts: ['/assets/subcontractor.js', '/assets/employee-docs.js'] }));
  });

  app.get('/admin/subcontractor/profile', async (req, reply) => {
    const user = techUser(req, reply);
    if (!user) return;
    return send(reply, await profilePage(user, { portal: 'Subcontractor portal', href: '/admin/subcontractor', api: '/api/admin/subcontractor/profile', active: 'subcontractor' }));
  });

  app.post('/api/admin/subcontractor/profile', async (req) => {
    const user = requireTech(req);
    const r = cleanInfo(req.body);
    if ('error' in r) throw new HttpError(400, r.error);
    await saveInfo(user.id, r.info);
    // The values themselves are personal: the audit log only records that they changed.
    await audit(req, { action: 'profile.update', summary: `${user.name} updated their personal information` });
    return { ok: true };
  });

  // ------------------------------------------------------------------ certificates
  app.post<{ Querystring: { title?: string; expires?: string; name?: string } }>('/api/admin/subcontractor/certificates', async (req, reply) => {
    const user = requireTech(req);
    const bytes = req.body;
    if (!Buffer.isBuffer(bytes) || !bytes.length) throw new HttpError(400, 'Choose a PDF file to upload');
    if (!isPdf(bytes)) throw new HttpError(400, 'That file is not a PDF. Save or scan the certificate as a PDF and try again.');
    const meta = cleanCertMeta(req.query);
    if ('error' in meta) throw new HttpError(400, meta.error);
    if ((await countCerts(user.id)) >= MAX_CERTS) throw new HttpError(400, `You can keep up to ${MAX_CERTS} certificates. Remove an old one first.`);
    const c = await addCert(user.id, meta, bytes);
    await audit(req, { action: 'certificate.upload', summary: `${user.name} uploaded certificate "${c.title}"` });
    return reply.status(201).send({ ok: true, id: c.id });
  });

  app.delete<{ Params: { id: string } }>('/api/admin/subcontractor/certificates/:id', async (req) => {
    const user = requireTech(req);
    const c = await getCert(req.params.id);
    if (!c || c.user_id !== user.id) throw new HttpError(404, 'Certificate not found');
    await deleteCert(c.id);
    await audit(req, { action: 'certificate.delete', summary: `${user.name} removed certificate "${c.title}"` });
    return { ok: true };
  });

  /** Open a certificate: the technician who uploaded it, or the manager. */
  app.get<{ Params: { id: string } }>('/admin/certificates/:id', async (req, reply) => {
    const user = req.user;
    if (!user) return reply.redirect(`/admin/login?next=${encodeURIComponent(req.url)}`);
    const c = await getCert(req.params.id);
    if (!c || !(c.user_id === user.id || (user.isManager && !user.isTechnician))) return reply.status(404).type('text/html; charset=utf-8').send('<h1>Not found</h1>');
    return reply
      .type('application/pdf')
      .header('content-disposition', `inline; filename="${c.file_name.replace(/[^\w .()-]/g, '')}"`)
      .header('cache-control', 'private, no-store')
      .send(c.bytes);
  });

  // ------------------------------------------------------------------ manager: every technician
  app.get('/admin/subcontractors', async (req, reply) => {
    const user = req.user;
    if (!user) return reply.redirect(`/admin/login?next=${encodeURIComponent(req.url)}${req.sessionIdleExpired ? '&idle=1' : ''}`);
    if (user.isTechnician) return reply.redirect('/admin/site-reports');
    if (!user.isManager) return reply.redirect('/admin/portal');

    const rows = (
      await query<{ id: string; name: string; email: string; active: boolean; info: Info | null; info_updated_at: Date | null }>(
        `SELECT u.id, u.name, u.email, u.active, p.info, p.info_updated_at
           FROM users u LEFT JOIN employee_profiles p ON p.user_id = u.id
          WHERE u.role = 'technician' AND u.active ORDER BY u.name`,
      )
    ).rows;
    const docsBy = await listDocs(rows.map((r) => r.id));
    const certsBy = new Map<string, CertRow[]>();
    for (const c of (await query<CertRow>(`SELECT id, user_id, title, expires_on, file_name, size, created_at FROM certificates WHERE user_id = ANY($1::uuid[]) ORDER BY expires_on NULLS LAST, title`, [rows.map((r) => r.id)])).rows) {
      certsBy.set(c.user_id, [...(certsBy.get(c.user_id) ?? []), c]);
    }

    const card = (t: (typeof rows)[number]) => {
      const info = t.info ?? {};
      const c = completeness(info);
      const certs = certsBy.get(t.id) ?? [];
      const expired = certs.filter((x) => expiryState(x.expires_on) === 'expired').length;
      const soon = certs.filter((x) => expiryState(x.expires_on) === 'soon').length;
      const first = t.name.split(' ')[0];
      const docs: DocRow[] = docsBy.get(t.id) ?? [];
      const passports = docs.filter((d) => d.kind === 'passport');
      const passOk = passports.some((d) => docExpiryState(d.expires_on, todaySA(), OWN_KINDS.passport.warnDays) !== 'expired');
      const meds = docs.filter((d) => d.kind === 'medical');
      const medExpired = meds.length > 0 && meds.every((d) => docExpiryState(d.expires_on, todaySA(), OWN_KINDS.medical.warnDays) === 'expired');
      const status = t.info_updated_at
        ? html`<span class="pill ${c.filled === c.total ? 'ok' : 'warn'}" title="Updated ${fmtDateTime(t.info_updated_at)}">${c.filled === c.total ? 'Complete' : `${c.filled} of ${c.total} filled in`}</span>`
        : html`<span class="pill bad">Not filled in yet</span>`;
      return html`<details class="card emp" data-name="${t.name.toLowerCase()} ${t.email}">
        <summary class="emp-h">
          <span class="av big">${t.name.trim().charAt(0).toUpperCase()}</span>
          <span class="emp-who"><b>${t.name}</b> <span class="pill tech">Subcontractor</span>
            <small class="muted">${t.email}${info.cell ? html` · ${info.cell}` : ''}</small></span>
          <span class="emp-days" title="Certificates"><b>${certs.length}</b><small>certificate${certs.length === 1 ? '' : 's'}</small></span>
          ${passports.length ? (passOk ? '' : html`<span class="pill bad" title="Passport copy">Passport expired</span>`) : html`<span class="pill" title="Passport copy">No passport</span>`}
          ${medExpired ? html`<span class="pill bad" title="Medicals">Medical expired</span>` : meds.length ? '' : html`<span class="pill" title="Medicals">No medicals</span>`}
          ${expired ? html`<span class="pill bad">${expired} expired</span>` : soon ? html`<span class="pill warn">${soon} expiring</span>` : status}
          <span class="emp-chev" aria-hidden="true"></span>
        </summary>
        <div class="emp-body">
          <section class="emp-sec emp-certs"><h3>Certification</h3>${certTable(certs, false, `${first} hasn't uploaded any certificates yet.`)}</section>
          <div class="docs">
            ${ownSection('passport', t.id, first, docs, { manage: true, own: false, where: 'Subcontractor portal' })}
            ${ownSection('medical', t.id, first, docs, { manage: true, own: false, where: 'Subcontractor portal' })}
          </div>
          ${t.info_updated_at
            ? html`${infoSections(info)}<p class="muted emp-upd">Updated by ${first} on ${fmtDateTime(t.info_updated_at)}</p>`
            : html`<p class="muted">${first} hasn't filled in their personal information yet. They do this under Subcontractor portal &gt; Personal information.</p>`}
        </div>
      </details>`;
    };

    const allCerts = [...certsBy.values()].flat();
    const expiredAll = allCerts.filter((x) => expiryState(x.expires_on) === 'expired').length;
    const soonAll = allCerts.filter((x) => expiryState(x.expires_on) === 'soon').length;
    const body = html`
      <div class="toolbar"><a class="btn btn-ghost" href="/admin/manager">← Manager portal</a></div>
      <p class="hint">Every subcontractor login. Each one fills in their personal information and uploads their certificates, passport and medicals in the Subcontractor portal; only you (the manager) see them here.
        Certificates are flagged when they have expired or expire within ${EXPIRY_WARN_DAYS} days.</p>
      <div class="filters emp-tools">
        <label class="fld grow"><span>Find a subcontractor</span><input type="search" class="emp-find" placeholder="Name or email"></label>
        <span class="muted">${rows.length} subcontractor${rows.length === 1 ? '' : 's'} · ${allCerts.length} certificate${allCerts.length === 1 ? '' : 's'}${expiredAll ? ` · ${expiredAll} expired` : ''}${soonAll ? ` · ${soonAll} expiring soon` : ''}</span>
        <button type="button" class="btn btn-ghost emp-all" data-open="1">Open all</button>
      </div>
      <div class="emp-list">${rows.length ? rows.map(card) : html`<p class="muted">No subcontractor logins yet. Add one under Users.</p>`}</div>
      <script>${raw(`(function(){var i=document.querySelector('.emp-find'),b=document.querySelector('.emp-all');if(!i)return;
i.addEventListener('input',function(){var q=i.value.trim().toLowerCase();document.querySelectorAll('.emp').forEach(function(c){c.hidden=q&&c.dataset.name.indexOf(q)<0})});
b.addEventListener('click',function(){var o=b.dataset.open==='1';document.querySelectorAll('.emp').forEach(function(c){c.open=o});b.dataset.open=o?'0':'1';b.textContent=o?'Close all':'Open all'})})()`)}</script>`;
    return send(reply, adminPage({ title: 'Subcontractors', kicker: 'Manager portal', active: 'manager', user, body }));
  });
}

/** Counts for the Manager portal card. */
export async function subcontractorCounts(): Promise<{ techs: number; certs: number; expired: number; soon: number }> {
  const rows = (await query<{ expires_on: Date | null }>(`SELECT c.expires_on FROM certificates c JOIN users u ON u.id = c.user_id WHERE u.role = 'technician' AND u.active`)).rows;
  const techs = (await query<{ n: number }>(`SELECT count(*)::int AS n FROM users WHERE role = 'technician' AND active`)).rows[0].n;
  return {
    techs,
    certs: rows.length,
    expired: rows.filter((r) => expiryState(r.expires_on) === 'expired').length,
    soon: rows.filter((r) => expiryState(r.expires_on) === 'soon').length,
  };
}

