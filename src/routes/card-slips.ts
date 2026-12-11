import type { FastifyInstance } from 'fastify';
import { requireManager, requireStaff, type SessionUser } from '../auth.js';
import { query } from '../db.js';
import { audit } from '../lib/audit.js';
import { HttpError } from '../lib/errors.js';
import { html, raw } from '../lib/html.js';
import { sendPage, staffPageUser } from '../lib/pages.js';
import { addDays, fmtDay, todaySA } from '../leave/model.js';
import { adminPage, fmtDateTime, icon, statCard } from '../views/layout.js';
import {
  BACK_DAYS, CHECKED_FILTERS, KINDS, MAX_CARDS, MAX_FILES_EACH, cardUsers, cardsFromForm, SORTS, cardText, cardsOf, cleanSlip, createSlip, deleteSlip, excelName, fmtRand, getFile, getSlip, listSlips,
  readFilter, reference, setChecked, setHolder, slipFiles, slipsWorkbook, staffWithCards, type SlipFilter, type SlipRow,
} from '../card-slips/model.js';

// Credit card slips: the Employee portal form and "My credit card slips" (own slips only), and the
// manager's Credit cards page (everyone's slips, filter, sort, Excel) plus who holds a company card.

const PAGE_SIZE = 50;
const canSee = (user: SessionUser, s: SlipRow) => user.isManager || s.user_id === user.id;

const kindPill = (s: SlipRow) => html`<span class="pill ${s.kind === 'fuel' ? 'warn' : ''}">${s.kind === 'fuel' ? 'Fuel' : 'Other'}</span>`;
const checkedPill = (s: SlipRow) => (s.checked ? html`<span class="pill ok">Checked</span>` : html`<span class="pill wait">Not checked</span>`);
const whatText = (s: SlipRow) => (s.kind === 'fuel' ? `${s.vehicle}${s.odo !== null ? ` · ODO ${s.odo.toLocaleString('en-ZA')} km` : ''}` : s.items);

const notFound = (reply: import('fastify').FastifyReply) =>
  reply.status(404).type('text/html; charset=utf-8').send('<h1>Not found</h1><p><a href="/admin/portal">Employee portal</a></p>');

/** Plain words for the filter in use (for the Excel "About" sheet and the audit log). */
function filterWords(f: SlipFilter, names: Map<string, string>): string {
  return [
    f.employee ? `employee ${names.get(f.employee) ?? f.employee}` : '',
    f.card ? `card …${f.card}` : '',
    f.kind ? KINDS[f.kind as keyof typeof KINDS].toLowerCase() : '',
    f.checked ? CHECKED_FILTERS[f.checked as keyof typeof CHECKED_FILTERS].toLowerCase() : '',
    f.from ? `from ${f.from}` : '',
    f.to ? `to ${f.to}` : '',
    f.q ? `search "${f.q}"` : '',
  ]
    .filter(Boolean)
    .join(', ');
}

export default async function cardSlipRoutes(app: FastifyInstance) {
  // ------------------------------------------------------------------ employee: my slips
  app.get('/admin/portal/card-slips', async (req, reply) => {
    const user = staffPageUser(req, reply);
    if (!user) return;
    const cards = await cardsOf(user.id);
    const f = readFilter({ sort: 'newest' });
    const { rows, total, sum } = await listSlips(f, { userId: user.id, limit: 300 });
    const month = todaySA().slice(0, 7);
    const monthName = new Date(`${month}-01T00:00:00Z`).toLocaleDateString('en-ZA', { month: 'long', timeZone: 'UTC' });
    const monthRows = rows.filter((s) => s.tx_date.slice(0, 7) === month);
    const unchecked = rows.filter((s) => !s.checked).length;
    const body = html`
      <div class="toolbar"><a class="btn btn-ghost" href="/admin/portal">← Employee portal</a><span class="grow"></span>
        ${cards ? html`<a class="btn btn-primary" href="/admin/portal/card-slips/new">${icon('plus')}Add a slip</a>` : ''}</div>
      ${
        cards
          ? html`<p class="hint">Log every purchase on your company card${cards.length ? html` (${cards.map((c, i) => html`${i ? ', ' : ''}<b>${cardText(c)}</b>`)})` : ''} with a photo of the invoice and the card machine slip. Only you and the manager see your slips.</p>`
          : html`<p class="hint slip-warn">You are not set up as a company card holder, so you can't add slips. Ask the manager if you have a company card.</p>`
      }
      <div class="stats">
        ${statCard({ value: monthRows.length, label: 'Slips', sub: `transactions in ${monthName}`, part: monthRows.length, whole: Math.max(monthRows.length, 1), tone: monthRows.length ? 'green' : 'grey' })}
        ${statCard({ value: fmtRand(monthRows.reduce((t, s) => t + s.amount_cents, 0)).replace('R ', 'R'), label: 'Spent', sub: `in ${monthName}, incl. VAT`, part: 1, whole: 1, tone: 'grey' })}
        ${statCard({ value: unchecked, label: 'Not checked yet', sub: 'by the manager', part: unchecked, whole: Math.max(total, 1), tone: unchecked ? 'amber' : 'grey' })}
      </div>
      <section class="card">
        <div class="card-h"><h2>My credit card slips</h2><span class="right muted">${total} slip${total === 1 ? '' : 's'} · ${fmtRand(sum)}</span></div>
        ${slipTable(rows, { showEmployee: false, empty: cards ? html`No slips yet. <a href="/admin/portal/card-slips/new">Add a slip</a>` : html`No slips.` })}
      </section>`;
    return sendPage(reply, adminPage({ title: 'Credit card slips', kicker: 'Employee portal', active: 'portal', user, body }));
  });

  // ------------------------------------------------------------------ employee: the form
  app.get('/admin/portal/card-slips/new', async (req, reply) => {
    const user = staffPageUser(req, reply);
    if (!user) return;
    const cards = await cardsOf(user.id);
    if (!cards) return reply.redirect('/admin/portal/card-slips');
    const today = todaySA();
    const fileBox = (kind: 'invoice' | 'slip', title: string, hint: string) => html`
      <div class="slip-files" data-kind="${kind}" data-max="${MAX_FILES_EACH}">
        <h3>${title}</h3>
        <div class="shots">
          <label class="shot-add" tabindex="0"><input type="file" accept="image/*,application/pdf" multiple hidden>${icon('plus')}<span>Add photo or PDF</span><small>${hint}</small></label>
        </div>
      </div>`;
    const body = html`
      <div class="toolbar"><a class="btn btn-ghost" href="/admin/portal/card-slips">← My credit card slips</a></div>
      <form class="slip-form" data-api="/api/admin/card-slips" data-custom data-done="/admin/credit-cards/{id}">
        <section class="card">
          <h2>Details</h2>
          <div class="stack-form wide slip-grid">
            <label class="fld"><span>Employee name</span><input value="${user.name}" readonly tabindex="-1" class="ro"></label>
            <label class="fld"><span>Card used</span>${
              cards.length
                ? html`<select name="card_last4" required>${cards.length > 1 ? html`<option value="">Choose the card you used</option>` : ''}${cards.map((c) => html`<option value="${c}">${cardText(c)}</option>`)}</select>`
                : html`<input name="card_last4" required inputmode="numeric" pattern="[0-9]{4}" maxlength="4" placeholder="Last 4 digits, e.g. 5040">`
            }</label>
            <label class="fld"><span>Date of transaction</span><input type="date" name="tx_date" value="${today}" max="${today}" min="${addDays(today, -BACK_DAYS)}" required></label>
            <label class="fld"><span>TALQ / TS number</span><input name="job_ref" required maxlength="60" placeholder="e.g. TALQ 8518"></label>
            <label class="fld"><span>Project name</span><input name="project" required maxlength="200" placeholder="e.g. Keyes Retail"></label>
            <label class="fld"><span>Rand value incl. VAT</span><span class="money"><b>R</b><input name="amount" required inputmode="decimal" maxlength="20" placeholder="176.10" autocomplete="off"></span></label>
            <label class="fld span"><span>Supplier</span><input name="supplier" required maxlength="200" placeholder="e.g. Main Electric Wholesalers"></label>
          </div>
        </section>
        <section class="card">
          <h2>What was it for?</h2>
          <div class="seg slip-kind" role="radiogroup">
            <label><input type="radio" name="kind" value="fuel"><span>Fuel</span></label>
            <label><input type="radio" name="kind" value="other" checked><span>Other products / items</span></label>
          </div>
          <div class="stack-form wide slip-grid" data-for="fuel" hidden>
            <label class="fld"><span>Make of vehicle (and registration)</span><input name="vehicle" maxlength="120" placeholder="e.g. Toyota Hilux, CA 123-456"></label>
            <label class="fld"><span>ODO reading (km)</span><input name="odo" inputmode="numeric" maxlength="9" placeholder="e.g. 154 320"></label>
          </div>
          <label class="fld" data-for="other"><span>What did you buy or do?</span><textarea name="items" rows="3" maxlength="2000" placeholder="e.g. fish tape, booked accommodation, flight, stock, toll. Fill this in to the best of your ability."></textarea></label>
        </section>
        <section class="card">
          <h2>Photos</h2>
          <p class="hint">Take a proper picture, flat and readable. Add the invoice and the card machine slip (up to ${MAX_FILES_EACH} of each). Photos are made smaller on your phone before they are sent.</p>
          <div class="slip-uploads">
            ${fileBox('invoice', 'Invoice', 'or drop here')}
            ${fileBox('slip', 'Card machine slip', 'or drop here')}
          </div>
          <label class="check"><input type="checkbox" name="no_card_slip"> There is no card machine slip (paid online, e.g. a flight or booking)</label>
        </section>
        <p class="form-msg"></p>
        <div class="review-actions"><a class="btn btn-ghost" href="/admin/portal/card-slips">Cancel</a><button class="btn btn-primary" type="submit">Submit slip</button></div>
      </form>`;
    return sendPage(reply, adminPage({ title: 'Add a credit card slip', kicker: 'Employee portal', active: 'portal', user, body, scripts: ['/assets/card-slips.js'] }));
  });

  // ------------------------------------------------------------------ manager: everyone's slips
  app.get<{ Querystring: Record<string, string> }>('/admin/credit-cards', async (req, reply) => {
    const user = staffPageUser(req, reply);
    if (!user) return;
    if (!user.isManager) return reply.redirect('/admin/portal/card-slips');
    const f = readFilter(req.query);
    const page = Math.max(1, Number.parseInt(req.query.page ?? '1', 10) || 1);
    const { rows, total, sum } = await listSlips(f, { limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE });
    const people = (await query<{ id: string; name: string }>(`SELECT DISTINCT u.id, u.name FROM users u WHERE u.id IN (SELECT user_id FROM card_slips) OR u.id IN (SELECT user_id FROM card_holders) ORDER BY u.name`)).rows;
    const cardList = (await query<{ c: string }>(`SELECT DISTINCT card_last4 AS c FROM card_slips UNION SELECT DISTINCT unnest(cards) FROM card_holders ORDER BY 1`)).rows.map((r) => r.c);
    const usersOf = cardUsers(await staffWithCards());
    const cardLabel = (k: string) => `${cardText(k)}${usersOf.get(k)?.length ? ` (${usersOf.get(k)!.map((u) => u.name.split(' ')[0]).join(', ')})` : ''}`;
    const month = todaySA().slice(0, 7);
    const monthName = new Date(`${month}-01T00:00:00Z`).toLocaleDateString('en-ZA', { month: 'long', timeZone: 'UTC' });
    const c = (
      await query<{ month_n: number; month_sum: string; unchecked: number; holders: number }>(
        `SELECT count(*) FILTER (WHERE to_char(tx_date, 'YYYY-MM') = $1)::int AS month_n,
                coalesce(sum(amount_cents) FILTER (WHERE to_char(tx_date, 'YYYY-MM') = $1), 0)::bigint AS month_sum,
                count(*) FILTER (WHERE NOT checked)::int AS unchecked,
                (SELECT count(*)::int FROM card_holders h JOIN users u ON u.id = h.user_id WHERE u.active) AS holders
           FROM card_slips`,
        [month],
      )
    ).rows[0];
    const filtered = !!(f.q || f.employee || f.card || f.kind || f.checked || f.from || f.to);
    const params = (o: Record<string, string> = {}) => {
      const p = new URLSearchParams();
      for (const [k, v] of Object.entries({ ...f, ...o })) if (v && !(k === 'sort' && v === 'newest') && !(k === 'page' && v === '1')) p.set(k, String(v));
      const s = p.toString();
      return s ? `?${s}` : '';
    };
    const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
    const sel = (on: boolean) => (on ? raw('selected') : '');
    const body = html`
      <div class="toolbar"><a class="btn btn-ghost" href="/admin/manager">← Manager portal</a><span class="grow"></span>
        <a class="btn btn-ghost" href="/admin/credit-cards/holders">${icon('users')}Card holders <span class="pill">${c.holders}</span></a></div>
      <div class="stats">
        ${statCard({ value: c.month_n, label: 'Slips', sub: `everyone, transactions in ${monthName}`, part: c.month_n, whole: Math.max(c.month_n, 1), tone: c.month_n ? 'green' : 'grey' })}
        ${statCard({ value: fmtRand(Number(c.month_sum)).replace('R ', 'R').replace(/\.\d\d$/, ''), label: 'Spent', sub: `in ${monthName}, incl. VAT`, part: 1, whole: 1, tone: 'grey' })}
        ${statCard({ value: c.unchecked, label: 'Not checked', sub: 'tick them off against the statement', part: c.unchecked, whole: Math.max(c.unchecked, 1), tone: c.unchecked ? 'amber' : 'grey' })}
        ${statCard({ value: c.holders, label: 'Card holders', sub: 'employees with a company card', part: c.holders, whole: Math.max(c.holders, 1), tone: 'grey' })}
      </div>
      <p class="hint">Everyone's credit card slips. Only you (the manager) see this page. Employees add slips in the <a href="/admin/portal">Employee portal</a> and see only their own.
        Choose who holds a company card under <a href="/admin/credit-cards/holders">Card holders</a>.</p>
      <form class="filters" method="get" action="/admin/credit-cards">
        <label class="fld grow"><span>Search</span><input name="q" value="${f.q}" placeholder="Name, TALQ, project, supplier, CS-001…"></label>
        <button class="btn btn-dark" type="submit">Search</button>
        ${filtered ? html`<a class="btn btn-ghost" href="/admin/credit-cards${f.sort !== 'newest' ? `?sort=${f.sort}` : ''}">Clear</a>` : ''}
        <span class="right"></span>
        <a class="btn btn-ghost" href="/admin/credit-cards/excel${params()}" title="Excel file of the slips shown (with this filter and sort)">${icon('download')}Export to Excel</a>
        <div class="filters-row">
          <span class="filters-tag">${icon('filter')}Filter</span>
          <label class="fld"><span>Employee</span><select name="employee" data-autosubmit><option value="">Everyone</option>${people.map((p) => html`<option value="${p.id}" ${sel(p.id === f.employee)}>${p.name}</option>`)}</select></label>
          <label class="fld"><span>Card</span><select name="card" data-autosubmit><option value="">All cards</option>${cardList.map((k) => html`<option value="${k}" ${sel(k === f.card)}>${cardLabel(k)}</option>`)}</select></label>
          <label class="fld"><span>Type</span><select name="kind" data-autosubmit><option value="">Fuel and other</option>${Object.entries(KINDS).map(([k, l]) => html`<option value="${k}" ${sel(k === f.kind)}>${l}</option>`)}</select></label>
          <label class="fld"><span>Checked</span><select name="checked" data-autosubmit><option value="">All</option>${Object.entries(CHECKED_FILTERS).map(([k, l]) => html`<option value="${k}" ${sel(k === f.checked)}>${l}</option>`)}</select></label>
          <label class="fld"><span>From</span><input type="date" name="from" value="${f.from}" data-autosubmit></label>
          <label class="fld"><span>To</span><input type="date" name="to" value="${f.to}" data-autosubmit></label>
          <span class="filters-tag sort">${icon('sort')}Sort</span>
          <label class="fld"><span>Sort by</span><select name="sort" data-autosubmit>${Object.entries(SORTS).map(([k, s]) => html`<option value="${k}" ${sel(k === f.sort)}>${s.label}</option>`)}</select></label>
        </div>
      </form>
      <p class="muted">${total} ${total === 1 ? 'slip' : 'slips'}${filtered ? ' match' : ''} · <b>${fmtRand(sum)}</b> incl. VAT</p>
      ${slipTable(rows, { showEmployee: true, me: user.id, empty: html`No slips${filtered ? ' match this filter' : ' yet'}.` })}
      ${pages > 1 ? html`<div class="pager">${page > 1 ? html`<a class="btn btn-ghost" href="/admin/credit-cards${params({ page: String(page - 1) })}">← Previous</a>` : ''}<span>Page ${page} of ${pages}</span>${page < pages ? html`<a class="btn btn-ghost" href="/admin/credit-cards${params({ page: String(page + 1) })}">Next →</a>` : ''}</div>` : ''}`;
    return sendPage(reply, adminPage({ title: 'Credit cards', kicker: 'Manager portal', active: 'manager', user, body }));
  });

  app.get<{ Querystring: Record<string, string> }>('/admin/credit-cards/excel', async (req, reply) => {
    const user = staffPageUser(req, reply);
    if (!user) return;
    if (!user.isManager) return reply.redirect('/admin/portal/card-slips');
    const f = readFilter(req.query);
    const { rows } = await listSlips(f);
    const names = new Map((await query<{ id: string; name: string }>('SELECT id, name FROM users')).rows.map((u) => [u.id, u.name]));
    const words = filterWords(f, names);
    const buf = Buffer.from(await slipsWorkbook(rows, words).xlsx.writeBuffer());
    await audit(req, { action: 'card_slips.excel', summary: `${user.name} exported ${rows.length} credit card slip${rows.length === 1 ? '' : 's'} to Excel${words ? ` (${words})` : ''}` });
    return reply
      .type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .header('content-disposition', `attachment; filename="${excelName()}"`)
      .header('cache-control', 'no-store')
      .send(buf);
  });

  // ------------------------------------------------------------------ manager: card holders
  // Each employee can hold several cards (one box per card, "Add another card"), and one card can be
  // shared by several employees (the same last 4 digits under each of them).
  app.get('/admin/credit-cards/holders', async (req, reply) => {
    const user = staffPageUser(req, reply);
    if (!user) return;
    if (!user.isManager) return reply.redirect('/admin/portal/card-slips');
    const staff = await staffWithCards();
    const shared = cardUsers(staff);
    const others = (card: string, me: string) => (shared.get(card) ?? []).filter((n) => n.id !== me).map((n) => n.name);
    const cardBox = (s: (typeof staff)[number], i: number, value: string) => html`<span class="card-box" ${!value && i > 0 ? raw('hidden') : ''}>
        <span class="card-in"><b>••••</b><input name="cards_${s.id}_${i}" value="${value}" inputmode="numeric" pattern="[0-9]{4}" maxlength="4" placeholder="Card ${i + 1}" aria-label="${s.name}: card ${i + 1}, last 4 digits"></span>
        ${value && others(value, s.id).length ? html`<small class="shared">Shared with ${others(value, s.id).join(', ')}</small>` : ''}
      </span>`;
    const body = html`
      <div class="toolbar"><a class="btn btn-ghost" href="/admin/credit-cards">← Credit cards</a></div>
      <p class="hint">Tick each employee who holds a company credit card and give the last 4 digits of each card they use. Someone with more than one card: press <b>Add another card</b> (up to ${MAX_CARDS}).
        A card that several employees use: give the same 4 digits under each of them. Only ticked employees see "Credit card slips" in their Employee portal, and pick which of their cards they used. Untick someone to stop new slips; their old slips are kept.</p>
      <form class="card holders-form" data-api="/api/admin/card-holders" data-done="reload" data-ok="Card holders saved">
        <div class="table-wrap"><table class="grid holders">
          <thead><tr><th>Holds a card</th><th>Employee</th><th>Cards (last 4 digits)</th></tr></thead>
          <tbody>${staff.map((s) => {
            const cards = s.cards ?? [];
            return html`<tr>
              <td><label class="check"><input type="checkbox" name="holder_${s.id}" ${s.cards ? raw('checked') : ''} aria-label="${s.name} holds a company card"></label></td>
              <td><b>${s.name}</b>${s.id === user.id ? html` <span class="pill">You</span>` : ''}${s.job_title ? html`<small class="job">${s.job_title}</small>` : ''}</td>
              <td><div class="card-boxes">${Array.from({ length: MAX_CARDS }, (_, i) => cardBox(s, i, cards[i] ?? ''))}
                <button type="button" class="btn btn-ghost btn-sm card-more">${icon('plus')}Add another card</button></div></td></tr>`;
          })}</tbody></table></div>
        <p class="form-msg"></p>
        <div class="review-actions"><button class="btn btn-primary" type="submit">Save card holders</button></div>
      </form>`;
    return sendPage(reply, adminPage({ title: 'Card holders', kicker: 'Credit cards', active: 'manager', user, body, scripts: ['/assets/card-slips.js'] }));
  });

  app.post('/api/admin/card-holders', async (req) => {
    const user = requireManager(req);
    const b = (req.body && typeof req.body === 'object' ? req.body : {}) as Record<string, unknown>;
    const staff = await staffWithCards();
    const changes: string[] = [];
    const plan: { id: string; name: string; next: string[] | null; before: string[] | null }[] = [];
    for (const s of staff) {
      const on = b[`holder_${s.id}`] === 'on' || b[`holder_${s.id}`] === true;
      const cards = cardsFromForm(b, s.id);
      if (on && cards === null) throw new HttpError(400, `${s.name}: each card needs exactly its last 4 digits, e.g. 5040`);
      if (on && !cards!.length) throw new HttpError(400, `${s.name}: give the last 4 digits of at least one card, or untick them`);
      plan.push({ id: s.id, name: s.name, next: on ? cards! : null, before: s.cards });
    }
    for (const p of plan) {
      const same = (p.before === null && p.next === null) || (p.before !== null && p.next !== null && p.before.join(',') === p.next.join(','));
      if (same) continue;
      await setHolder(p.id, p.next, user.name);
      changes.push(p.next === null ? `${p.name}: no card` : `${p.name}: ${p.next.map((c) => `…${c}`).join(', ')}`);
    }
    if (changes.length) await audit(req, { action: 'card_slips.holders', summary: `${user.name} changed company card holders: ${changes.join('; ')}` });
    return { ok: true, changed: changes.length };
  });

  // ------------------------------------------------------------------ one slip
  app.get<{ Params: { id: string } }>('/admin/credit-cards/:id', async (req, reply) => {
    const user = staffPageUser(req, reply);
    if (!user) return;
    const s = await getSlip(req.params.id);
    if (!s || !canSee(user, s)) return notFound(reply);
    const files = await slipFiles(s.id);
    const ref = reference(s.number);
    const mine = s.user_id === user.id;
    const fileList = (kind: 'invoice' | 'slip') => {
      const list = files.filter((f) => f.kind === kind);
      if (!list.length) return html`<p class="muted">${kind === 'slip' && s.no_card_slip ? 'No card machine slip (paid online).' : 'None.'}</p>`;
      return html`<div class="slip-thumbs">${list.map((f) =>
        f.mime === 'application/pdf'
          ? html`<a class="slip-pdf" href="/admin/credit-cards/files/${f.id}" target="_blank" rel="noopener">${icon('docs')}<span>${f.name}</span><small>PDF · ${Math.max(1, Math.round(f.size / 1024))} KB</small></a>`
          : html`<a class="slip-img" href="/admin/credit-cards/files/${f.id}" target="_blank" rel="noopener" title="Open full size"><img src="/admin/credit-cards/files/${f.id}" alt="${f.name}" loading="lazy"><small>${f.name}</small></a>`,
      )}</div>`;
    };
    const body = html`
      <div class="toolbar">
        ${user.isManager ? html`<a class="btn btn-ghost" href="/admin/credit-cards">← Credit cards</a>` : html`<a class="btn btn-ghost" href="/admin/portal/card-slips">← My credit card slips</a>`}
        <span class="grow"></span>
        ${user.isManager
          ? s.checked
            ? html`<button class="btn btn-ghost" data-api="/api/admin/card-slips/${s.id}/checked" data-body='{"checked":false}' data-done="reload" data-ok="Marked as not checked">Undo checked</button>`
            : html`<button class="btn btn-ok" data-api="/api/admin/card-slips/${s.id}/checked" data-body='{"checked":true}' data-done="reload" data-ok="Marked as checked">${icon('check')}Mark as checked</button>`
          : ''}
        ${(mine && !s.checked) || user.isManager
          ? html`<button class="btn btn-danger" data-api="/api/admin/card-slips/${s.id}" data-method="DELETE" data-confirm="Delete slip ${ref} (${fmtRand(s.amount_cents)} at ${s.supplier})? Its photos are deleted too." data-done="${user.isManager ? '/admin/credit-cards' : '/admin/portal/card-slips'}" data-ok="Slip deleted">${icon('trash')}Delete</button>`
          : ''}
      </div>
      <div class="info">
        <div><span>Employee</span><b>${s.employee_name}</b><small>${s.employee_email}</small></div>
        <div><span>Card used</span><b>${cardText(s.card_last4)}</b></div>
        <div><span>Date of transaction</span><b>${fmtDay(s.tx_date)}</b></div>
        <div><span>Rand value incl. VAT</span><b class="amount">${fmtRand(s.amount_cents)}</b></div>
      </div>
      <div class="sugg-cols">
        <div>
          <section class="card">
            <h2>Details</h2>
            <div class="track-view slip-view">
              <div><span>TALQ / TS number</span><b>${s.job_ref}</b></div>
              <div><span>Project name</span><b>${s.project}</b></div>
              <div><span>Supplier</span><b>${s.supplier}</b></div>
              <div><span>Type</span>${kindPill(s)}</div>
              ${s.kind === 'fuel'
                ? html`<div><span>Vehicle</span><b>${s.vehicle}</b></div><div><span>ODO reading</span><b>${s.odo !== null ? `${s.odo.toLocaleString('en-ZA')} km` : '—'}</b></div>${s.items ? html`<div><span>Notes</span><p class="pre">${s.items}</p></div>` : ''}`
                : html`<div><span>Products / items</span><p class="pre">${s.items}</p></div>`}
            </div>
          </section>
          <section class="card"><h2>Invoice</h2>${fileList('invoice')}</section>
          <section class="card"><h2>Card machine slip</h2>${fileList('slip')}</section>
        </div>
        <aside>
          <section class="card tracker">
            <div class="card-h"><h2>Checked</h2><span class="right">${checkedPill(s)}</span></div>
            ${s.checked
              ? html`<p class="muted">Checked by <b>${s.checked_by_name}</b> on ${fmtDateTime(s.checked_at)}.</p>`
              : html`<p class="muted">${user.isManager ? 'Tick it off once it matches the card statement.' : 'The manager ticks it off once it matches the card statement. You can delete it until then.'}</p>`}
            <p class="muted">Submitted ${fmtDateTime(s.created_at)}.</p>
          </section>
        </aside>
      </div>`;
    return sendPage(reply, adminPage({ title: `${ref} · ${s.employee_name}`, kicker: user.isManager ? 'Credit cards' : 'Credit card slips', active: user.isManager ? 'manager' : 'portal', user, body }));
  });

  app.get<{ Params: { fid: string } }>('/admin/credit-cards/files/:fid', async (req, reply) => {
    const user = staffPageUser(req, reply);
    if (!user) return;
    const f = await getFile(req.params.fid);
    const s = f ? await getSlip(f.slip_id) : null;
    if (!f || !s || !canSee(user, s)) return reply.status(404).send('Not found');
    return reply
      .type(f.mime)
      .header('content-disposition', `inline; filename="${f.name.replace(/[^\w .()-]/g, '_')}"`)
      .header('cache-control', 'private, max-age=3600')
      .header('content-security-policy', "default-src 'none'; img-src 'self'; style-src 'unsafe-inline'; sandbox")
      .send(f.bytes);
  });

  // ------------------------------------------------------------------ API
  app.post('/api/admin/card-slips', async (req) => {
    const user = requireStaff(req);
    const cards = await cardsOf(user.id);
    if (!cards) throw new HttpError(403, 'Only company card holders can add credit card slips. Ask the manager.');
    const r = cleanSlip(req.body, cards);
    if ('errors' in r) throw new HttpError(400, r.errors[0], r.errors.length > 1 ? r.errors.slice(1) : undefined);
    const s = await createSlip(r.slip, user);
    await audit(req, { action: 'card_slips.create', summary: `${user.name} added credit card slip ${reference(s.number)}: ${fmtRand(s.amount_cents)} at ${s.supplier} on ${s.tx_date} (card …${s.card_last4}, ${s.job_ref})` });
    return { ok: true, id: s.id, reference: reference(s.number) };
  });

  app.post<{ Params: { id: string } }>('/api/admin/card-slips/:id/checked', async (req) => {
    const user = requireManager(req);
    const s = await getSlip(req.params.id);
    if (!s) throw new HttpError(404, 'Slip not found');
    const checked = (req.body as { checked?: unknown })?.checked === true;
    await setChecked(s.id, checked, user.name);
    await audit(req, { action: 'card_slips.checked', summary: `${user.name} marked credit card slip ${reference(s.number)} (${s.employee_name}, ${fmtRand(s.amount_cents)}) as ${checked ? 'checked' : 'not checked'}` });
    return { ok: true };
  });

  app.delete<{ Params: { id: string } }>('/api/admin/card-slips/:id', async (req) => {
    const user = requireStaff(req);
    const s = await getSlip(req.params.id);
    if (!s || !canSee(user, s)) throw new HttpError(404, 'Slip not found');
    if (!user.isManager && s.checked) throw new HttpError(400, 'The manager already checked this slip, so it can’t be deleted. Ask the manager.');
    await deleteSlip(s.id);
    await audit(req, { action: 'card_slips.delete', summary: `${user.name} deleted credit card slip ${reference(s.number)} (${s.employee_name}, ${fmtRand(s.amount_cents)} at ${s.supplier} on ${s.tx_date})` });
    return { ok: true };
  });
}

function slipTable(rows: SlipRow[], o: { showEmployee: boolean; me?: string; empty: ReturnType<typeof html> }) {
  const cols = o.showEmployee ? 9 : 8;
  return html`<div class="table-wrap"><table class="grid leave slips">
    <thead><tr><th>Ref</th>${o.showEmployee ? html`<th>Employee</th>` : ''}<th>Date</th><th>Card</th><th>TALQ / TS</th><th>Project</th><th>Supplier</th><th class="num">Amount</th><th>Status</th></tr></thead>
    <tbody>${
      rows.length
        ? rows.map(
            (s) => html`<tr data-href="/admin/credit-cards/${s.id}">
              <td><a class="ref" href="/admin/credit-cards/${s.id}">${reference(s.number)}</a></td>
              ${o.showEmployee ? html`<td><b>${s.employee_name}</b>${s.user_id && s.user_id === o.me ? html` <span class="pill">You</span>` : ''}</td>` : ''}
              <td class="nowrap">${fmtDay(s.tx_date)}</td>
              <td class="nowrap">…${s.card_last4}</td>
              <td class="nowrap">${s.job_ref}</td>
              <td>${s.project}</td>
              <td>${s.supplier} ${kindPill(s)}<small class="clip muted">${whatText(s)}</small></td>
              <td class="num nowrap"><b>${fmtRand(s.amount_cents)}</b></td>
              <td class="nowrap">${checkedPill(s)}</td></tr>`,
          )
        : html`<tr><td colspan="${cols}" class="empty">${o.empty}</td></tr>`
    }</tbody></table></div>`;
}
