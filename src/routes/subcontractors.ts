import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { TECH_HOME, can, requireUser, type SessionUser } from '../auth.js';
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
import { sendPage, toLogin } from '../lib/pages.js';

// Service Provider portal: technicians' own Personal information, Certification (PDF certificates), passport copies
// and medicals (stored with the employee documents, same upload API as employees).
// Service Providers page (in the Manager portal): the manager sees every technician's details and certificates.

/** The service provider portal is for technicians. Normal users have the Employee portal instead. */
function techUser(req: FastifyRequest, reply: FastifyReply): SessionUser | null {
  if (!req.user) {
    void toLogin(req, reply);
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
  if (!u.isTechnician) throw new HttpError(403, 'The Service Provider portal is for service providers');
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

  // Old addresses from before the rename to "Service Provider" (v0.1.116): bookmarks and installed apps keep working.
  app.get('/admin/subcontractor', async (_req, reply) => reply.redirect('/admin/service-provider', 301));
  app.get('/admin/subcontractor/profile', async (_req, reply) => reply.redirect('/admin/service-provider/profile', 301));
  app.get('/admin/subcontractors', async (_req, reply) => reply.redirect('/admin/service-providers', 301));

  // ------------------------------------------------------------------ the technician's portal
  app.get('/admin/service-provider', async (req, reply) => {
    const user = techUser(req, reply);
    if (!user) return;
    const [p, certs, docMap] = await Promise.all([getProfile(user.id), listCerts(user.id), listDocs([user.id])]);
    const docs = docMap.get(user.id) ?? [];
    const own = (k: OwnKind) => docs.filter((d) => d.kind === k);
    const first = user.name.split(' ')[0];
    const done = p?.info_updated_at ? completeness(p.info) : null;
    const expired = certs.filter((c) => expiryState(c.expires_on) === 'expired').length;
    const soon = certs.filter((c) => expiryState(c.expires_on) === 'soon').length;
    // Same layout as the Employee portal (v0.1.99–0.1.112): square tiles on top, then one Summary dropdown with a
    // summary card and the Certification / Passport / Medicals dropdowns inside it (no summary text on their bars).
    const uploaded = (n: number, max: number) => `${n} of ${max} uploaded`;
    const ownFacts = (k: OwnKind) => {
      const list = own(k);
      const exp = list.filter((d) => docExpiryState(d.expires_on, todaySA(), OWN_KINDS[k].warnDays) === 'expired').length;
      const soonN = list.filter((d) => docExpiryState(d.expires_on, todaySA(), OWN_KINDS[k].warnDays) === 'soon').length;
      return { facts: [uploaded(list.length, OWN_KINDS[k].max), exp ? html`<b class="hot">${exp} expired</b>` : '', soonN ? html`<b class="hot">${soonN} expiring soon</b>` : ''], wait: !list.length || exp + soonN > 0 };
    };
    const sumRow = (ico: string, name: string, facts: (string | Raw | false)[], wait = false) =>
      html`<li${wait ? html` class="wait"` : ''}>${icon(ico)}<b>${name}</b><span>${facts.filter(Boolean).map((f, i) => html`${i ? ' · ' : ''}${f}`)}</span></li>`;
    const pass = ownFacts('passport');
    const med = ownFacts('medical');
    const drop = (id: string, title: string, inner: Raw) => html`<details class="card pdrop" id="${id}">
        <summary class="card-h pdrop-h"><h2>${title}</h2><span class="pdrop-chev" aria-hidden="true"></span></summary>
        <div class="pdrop-b">${inner}</div>
      </details>`;
    const body = html`
      <nav class="ptiles" aria-label="Service Provider forms">
        <a class="ptile" href="/admin/service-provider/profile">${icon('profile')}<span>Personal Information</span></a>
        <a class="ptile" href="#certification">${icon('cert')}<span>Certification</span></a>
        <a class="ptile" href="#passport">${icon('passport')}<span>Passport</span></a>
        <a class="ptile" href="#medicals">${icon('medical')}<span>Medicals</span></a>
      </nav>

      <details class="card pdrop psum" id="summary">
        <summary class="card-h pdrop-h"><h2>Summary</h2><span class="pdrop-chev" aria-hidden="true"></span></summary>
        <div class="pdrop-b">
        <ul class="psum-list">
          ${sumRow('profile', 'Personal Information', [done ? (done.filled === done.total ? 'Complete' : html`<b class="hot">${done.filled} of ${done.total} filled in</b>`) : html`<b class="hot">Not filled in yet</b>`], !done || done.filled !== done.total)}
          ${sumRow('cert', 'Certification', [uploaded(certs.length, MAX_CERTS), expired ? html`<b class="hot">${expired} expired</b>` : '', soon ? html`<b class="hot">${soon} expiring soon</b>` : ''], !certs.length || expired + soon > 0)}
          ${sumRow('passport', 'Passport', pass.facts, pass.wait)}
          ${sumRow('medical', 'Medicals', med.facts, med.wait)}
        </ul>
      ${drop(
        'certification',
        'Certification',
        html`<form class="cert-up" data-max="${MAX_CERT_BYTES}">
          <label class="fld grow"><span>Certificate name</span><input name="title" maxlength="150" placeholder="e.g. Working at heights, Wireman's licence"></label>
          <label class="fld"><span>Expiry date <small class="muted">(optional)</small></span><input name="expires" type="date"></label>
          <label class="fld file"><span>PDF file</span><input name="file" type="file" accept="application/pdf,.pdf" required></label>
          <button class="btn btn-primary" type="submit">${icon('plus')}Upload</button>
          <p class="form-msg"></p>
        </form>
        <p class="hint">PDF only, up to ${MAX_CERT_BYTES / 1024 / 1024} MB each. Add the expiry date if the certificate has one: it is flagged ${EXPIRY_WARN_DAYS} days before it runs out.</p>
        ${certTable(certs, true, 'No certificates uploaded yet.')}`,
      )}
      ${drop('passport', 'Passport', html`${ownUploadForm('passport', own('passport').length)}
        ${ownSection('passport', user.id, first, docs, { manage: false, own: true, where: '' })}`)}
      ${drop('medicals', 'Medicals', html`${ownUploadForm('medical', own('medical').length)}
        ${ownSection('medical', user.id, first, docs, { manage: false, own: true, where: '' })}`)}
        </div>
      </details>`;
    return sendPage(reply, adminPage({ title: 'Service Provider portal', active: 'subcontractor', user, body, scripts: ['/assets/subcontractor.js', '/assets/employee-docs.js'] }));
  });

  app.get('/admin/service-provider/profile', async (req, reply) => {
    const user = techUser(req, reply);
    if (!user) return;
    return sendPage(reply, await profilePage(user, { portal: 'Service Provider portal', href: '/admin/service-provider', api: '/api/admin/subcontractor/profile', active: 'subcontractor' }));
  });

  app.post('/api/admin/subcontractor/profile', async (req) => {
    const user = requireTech(req);
    const r = cleanInfo(req.body);
    if ('error' in r) throw new HttpError(400, r.error);
    await saveInfo(user.id, r.info, user);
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
    if (!user) return toLogin(req, reply);
    const c = await getCert(req.params.id);
    if (!c || !(c.user_id === user.id || (can(user, 'subcontractors') && !user.isTechnician))) return reply.status(404).type('text/html; charset=utf-8').send('<h1>Not found</h1>');
    return reply
      .type('application/pdf')
      .header('content-disposition', `inline; filename="${c.file_name.replace(/[^\w .()-]/g, '')}"`)
      .header('cache-control', 'private, no-store')
      .send(c.bytes);
  });

  // ------------------------------------------------------------------ manager: every technician
  app.get('/admin/service-providers', async (req, reply) => {
    const user = req.user;
    if (!user) return toLogin(req, reply);
    if (user.isTechnician) return reply.redirect(TECH_HOME);
    if (!can(user, 'subcontractors')) return reply.redirect('/admin/portal');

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
          <span class="emp-who"><b>${t.name}</b> <span class="pill tech">Service Provider</span>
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
            ${ownSection('passport', t.id, first, docs, { manage: true, own: false, where: 'Service Provider portal' })}
            ${ownSection('medical', t.id, first, docs, { manage: true, own: false, where: 'Service Provider portal' })}
          </div>
          ${t.info_updated_at
            ? html`${infoSections(info)}<p class="muted emp-upd">Updated by ${first} on ${fmtDateTime(t.info_updated_at)}</p>`
            : html`<p class="muted">${first} hasn't filled in their personal information yet. They do this under Service Provider portal &gt; Personal information.</p>`}
        </div>
      </details>`;
    };

    const allCerts = [...certsBy.values()].flat();
    const expiredAll = allCerts.filter((x) => expiryState(x.expires_on) === 'expired').length;
    const soonAll = allCerts.filter((x) => expiryState(x.expires_on) === 'soon').length;
    const body = html`
      <div class="toolbar"><a class="btn btn-ghost" href="/admin/manager">← Manager portal</a></div>
      <p class="hint">Every service provider login. Each one fills in their personal information and uploads their certificates, passport and medicals in the Service Provider portal; only managers see them here.
        Certificates are flagged when they have expired or expire within ${EXPIRY_WARN_DAYS} days.</p>
      <div class="filters emp-tools">
        <label class="fld grow"><span>Find a service provider</span><input type="search" class="emp-find" placeholder="Name or email"></label>
        <span class="muted">${rows.length} service provider${rows.length === 1 ? '' : 's'} · ${allCerts.length} certificate${allCerts.length === 1 ? '' : 's'}${expiredAll ? ` · ${expiredAll} expired` : ''}${soonAll ? ` · ${soonAll} expiring soon` : ''}</span>
        <button type="button" class="btn btn-ghost emp-all" data-open="1">Open all</button>
      </div>
      <div class="emp-list">${rows.length ? rows.map(card) : html`<p class="muted">No service provider logins yet. Add one under Users.</p>`}</div>
      <script>${raw(`(function(){var i=document.querySelector('.emp-find'),b=document.querySelector('.emp-all');if(!i)return;
i.addEventListener('input',function(){var q=i.value.trim().toLowerCase();document.querySelectorAll('.emp').forEach(function(c){c.hidden=q&&c.dataset.name.indexOf(q)<0})});
b.addEventListener('click',function(){var o=b.dataset.open==='1';document.querySelectorAll('.emp').forEach(function(c){c.open=o});b.dataset.open=o?'0':'1';b.textContent=o?'Close all':'Open all'})})()`)}</script>`;
    return sendPage(reply, adminPage({ title: 'Service Providers', kicker: 'Manager portal', active: 'manager', user, body }));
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

