import type { FastifyInstance, FastifyReply } from 'fastify';
import { can, requireCard, requireStaff, type SessionUser } from '../auth.js';
import type { CardId } from '../managers/rights.js';
import { query } from '../db.js';
import { audit } from '../lib/audit.js';
import { HttpError } from '../lib/errors.js';
import { html, jsonForScript, raw, type Raw } from '../lib/html.js';
import { sendPage, staffPageUser } from '../lib/pages.js';
import { addDays, fmtDay, todaySA } from '../leave/model.js';
import { adminPage, fmtDateTime, icon, statCard } from '../views/layout.js';
import {
  BACK_DAYS, CHECKED_FILTERS, CLAIM_STATUSES, CLAIM_TONE, KINDS, MAX_CARDS, MAX_FILES_EACH, SORTS, STATUS_FILTERS, cancelClaim, cardText, cardUsers, cardsFromForm, cardsOf, cleanSlip,
  createSlip, decideClaim, deleteSlip, editable, emailClaim, excelName, fmtRand, getFile, getSlip, listSlips, markPaid, projectChoices, randRing, talqFor, readFilter, refOf, setChecked, setHolder,
  slipFiles, slipsWorkbook, staffWithCards, updateSlip, type RecordType, type SlipFile, type SlipFilter, type SlipRow, type SortKey,
} from '../card-slips/model.js';

// Credit card slips (company card) and personal claims (own money, paid back) share one table, one form and
// one set of pages. Employees see only their own (Employee portal); the manager sees everyone's (Manager
// portal › Credit cards / Personal claims) with filter, sort and Excel. A slip can be edited by its owner
// until the manager checks it; a claim while it is in review (then approved / declined, then paid).

const PAGE_SIZE = 50;
const BOTH: RecordType[] = ['card', 'claim'];

interface TypeDef {
  one: string;
  many: string;
  own: string;
  ownTitle: string;
  newPath: string;
  manager: string;
  managerTitle: string;
  api: string;
  audit: string;
}
export const TYPES: Record<RecordType, TypeDef> = {
  card: {
    one: 'credit card slip', many: 'credit card slips', own: '/admin/portal/card-slips', ownTitle: 'My credit card slips', newPath: '/admin/portal/card-slips/new',
    manager: '/admin/credit-cards', managerTitle: 'Credit cards', api: '/api/admin/card-slips', audit: 'card_slips',
  },
  claim: {
    one: 'personal claim', many: 'personal claims', own: '/admin/portal/claims', ownTitle: 'My claims', newPath: '/admin/portal/claims/new',
    manager: '/admin/claims', managerTitle: 'Personal claims', api: '/api/admin/claims', audit: 'claims',
  },
};

/** Which Manager portal right covers a slip: Credit cards or Personal claims. */
const slipCard = (t: RecordType): CardId => (t === 'card' ? 'credit_cards' : 'claims');
const canSee = (user: SessionUser, s: SlipRow) => can(user, slipCard(s.record_type)) || s.user_id === user.id;
const pathOf = (s: SlipRow) => `${TYPES[s.record_type].manager}/${s.id}`;
const fileUrl = (f: SlipFile) => `/admin/credit-cards/files/${f.id}`;

const kindPill = (s: SlipRow) => html`<span class="pill ${s.kind === 'fuel' ? 'warn' : ''}">${s.kind === 'fuel' ? 'Fuel' : 'Normal'}</span>`;
export const statePill = (s: SlipRow) =>
  s.record_type === 'claim'
    ? html`<span class="pill ${CLAIM_TONE[s.status ?? 'in_review']}">${CLAIM_STATUSES[s.status ?? 'in_review']}</span>`
    : s.checked
      ? html`<span class="pill ok">Checked</span>`
      : html`<span class="pill wait">Not checked</span>`;
const whatText = (s: SlipRow) => (s.kind === 'fuel' ? `${s.vehicle}${s.odo !== null ? ` · ODO ${s.odo.toLocaleString('en-ZA')} km` : ''}` : s.items);
const monthNameOf = (ym: string) => new Date(`${ym}-01T00:00:00Z`).toLocaleDateString('en-ZA', { month: 'long', timeZone: 'UTC' });
const changedText = (s: SlipRow) => `Submitted ${fmtDateTime(s.created_at)}${s.updated_at.getTime() - s.created_at.getTime() > 5000 ? `, last changed ${fmtDateTime(s.updated_at)}` : ''}.`;

const notFound = (reply: FastifyReply) => reply.status(404).type('text/html; charset=utf-8').send('<h1>Not found</h1><p><a href="/admin/portal">Employee portal</a></p>');

/** Plain words for the filter in use (for the Excel "About" sheet and the audit log). */
function filterWords(f: SlipFilter, names: Map<string, string>): string {
  return [
    f.employee ? `employee ${names.get(f.employee) ?? f.employee}` : '',
    f.card ? `card …${f.card}` : '',
    f.kind ? KINDS[f.kind as keyof typeof KINDS].toLowerCase() : '',
    f.checked ? CHECKED_FILTERS[f.checked as keyof typeof CHECKED_FILTERS].toLowerCase() : '',
    f.status ? STATUS_FILTERS[f.status as keyof typeof STATUS_FILTERS].toLowerCase() : '',
    f.from ? `from ${f.from}` : '',
    f.to ? `to ${f.to}` : '',
    f.q ? `search "${f.q}"` : '',
  ]
    .filter(Boolean)
    .join(', ');
}

/** The entries table (own list, manager list and the Employee portal boxes). */
export function slipTable(type: RecordType, rows: SlipRow[], o: { showEmployee: boolean; me?: string; empty: Raw | string }) {
  const claim = type === 'claim';
  const cols = o.showEmployee ? 9 : 8;
  return html`<div class="table-wrap"><table class="grid leave slips">
    <thead><tr><th>Ref</th>${o.showEmployee ? html`<th>Employee</th>` : ''}<th>Date</th><th>${claim ? 'Type' : 'Card'}</th><th>TALQ / TS</th><th>Project</th><th>Supplier</th><th class="num">Amount</th><th>Status</th></tr></thead>
    <tbody>${
      rows.length
        ? rows.map(
            (s) => html`<tr data-href="${pathOf(s)}">
              <td><a class="ref" href="${pathOf(s)}">${refOf(s)}</a></td>
              ${o.showEmployee ? html`<td><b>${s.employee_name}</b>${s.user_id && s.user_id === o.me ? html` <span class="pill">You</span>` : ''}</td>` : ''}
              <td class="nowrap">${fmtDay(s.tx_date)}</td>
              <td class="nowrap">${claim ? kindPill(s) : `…${s.card_last4}`}</td>
              <td class="nowrap">${s.job_ref || '—'}</td>
              <td>${s.project}</td>
              <td>${s.supplier}${claim ? '' : html` ${kindPill(s)}`}<small class="clip muted">${whatText(s)}</small></td>
              <td class="num nowrap"><b>${fmtRand(s.amount_cents)}</b></td>
              <td class="nowrap">${statePill(s)}</td></tr>`,
          )
        : html`<tr><td colspan="${cols}" class="empty">${o.empty}</td></tr>`
    }</tbody></table></div>`;
}

// ------------------------------------------------------------------ Employee portal boxes (bottom of the portal)

/** "My credit card slips" (card holders, or anyone with slips) and "My claims" boxes with summary wheels. */
export async function portalBoxes(user: SessionUser, holder: boolean): Promise<Raw> {
  const month = todaySA().slice(0, 7);
  const year = month.slice(0, 4);
  const c = (
    await query<{ cards: number; card_month: number; card_month_sum: string; unchecked: number; claims: number; review: number; review_sum: string; to_pay: number; to_pay_sum: string; paid_year: string }>(
      `SELECT count(*) FILTER (WHERE record_type = 'card')::int AS cards,
              count(*) FILTER (WHERE record_type = 'card' AND to_char(tx_date, 'YYYY-MM') = $2)::int AS card_month,
              coalesce(sum(amount_cents) FILTER (WHERE record_type = 'card' AND to_char(tx_date, 'YYYY-MM') = $2), 0)::bigint AS card_month_sum,
              count(*) FILTER (WHERE record_type = 'card' AND NOT checked)::int AS unchecked,
              count(*) FILTER (WHERE record_type = 'claim')::int AS claims,
              count(*) FILTER (WHERE status = 'in_review')::int AS review,
              coalesce(sum(amount_cents) FILTER (WHERE status = 'in_review'), 0)::bigint AS review_sum,
              count(*) FILTER (WHERE status = 'approved')::int AS to_pay,
              coalesce(sum(amount_cents) FILTER (WHERE status = 'approved'), 0)::bigint AS to_pay_sum,
              coalesce(sum(amount_cents) FILTER (WHERE status = 'paid' AND extract(year FROM paid_at AT TIME ZONE 'Africa/Johannesburg') = $3), 0)::bigint AS paid_year
         FROM card_slips WHERE user_id = $1`,
      [user.id, month, Number(year)],
    )
  ).rows[0];
  const showCards = holder || c.cards > 0;
  const cards = showCards ? (await listSlips(readFilter({}), { userId: user.id, type: 'card', limit: 8 })).rows : [];
  const claims = (await listSlips(readFilter({}, 'action'), { userId: user.id, type: 'claim', limit: 8 })).rows;
  const more = (n: number, shown: number, href: string) => (n > shown ? html`<p class="muted"><a href="${href}">See all ${n}</a></p>` : '');
  return html`
    ${
      showCards
        ? html`<details class="card pdrop">
        <summary class="card-h pdrop-h"><h2>Credit Card</h2><span class="right">${holder ? html`<a class="btn btn-ghost btn-sm" href="${TYPES.card.newPath}">${icon('plus')}Add a slip</a>` : ''}</span><span class="pdrop-chev" aria-hidden="true"></span></summary>
        <div class="pdrop-b">
        <div class="stats">
          ${statCard({ value: c.card_month, label: 'Slips', sub: `transactions in ${monthNameOf(month)}`, part: c.card_month, whole: Math.max(c.card_month, 1), tone: c.card_month ? 'green' : 'grey' })}
          ${statCard({ value: randRing(Number(c.card_month_sum)), label: 'Spent', sub: `${fmtRand(Number(c.card_month_sum))} on the company card in ${monthNameOf(month)}`, part: 1, whole: 1, tone: 'grey' })}
          ${statCard({ value: c.unchecked, label: 'Not checked yet', sub: c.unchecked ? 'you can still edit these' : 'all checked by the manager', part: c.unchecked, whole: Math.max(c.cards, 1), tone: c.unchecked ? 'amber' : 'grey' })}
        </div>
        ${slipTable('card', cards, { showEmployee: false, empty: holder ? html`No slips yet. <a href="${TYPES.card.newPath}">Add a slip</a>` : 'No slips.' })}
        ${more(c.cards, cards.length, TYPES.card.own)}
        <p class="muted">Open a slip to see its photos, or to edit or delete it until the manager has checked it.</p>
      </div>
      </details>`
        : ''
    }
    <details class="card pdrop">
        <summary class="card-h pdrop-h"><h2>Claims</h2><span class="right"><a class="btn btn-ghost btn-sm" href="${TYPES.claim.newPath}">${icon('plus')}New claim</a></span><span class="pdrop-chev" aria-hidden="true"></span></summary>
        <div class="pdrop-b">
      <div class="stats">
        ${statCard({ value: c.review, label: 'In review', sub: c.review ? `${fmtRand(Number(c.review_sum))} waiting for the manager` : 'nothing waiting', part: c.review, whole: Math.max(c.review, 1), tone: c.review ? 'amber' : 'grey' })}
        ${statCard({ value: c.to_pay, label: 'To be paid', sub: c.to_pay ? `${fmtRand(Number(c.to_pay_sum))} approved, not paid yet` : 'nothing owed to you', part: c.to_pay, whole: Math.max(c.to_pay, 1), tone: c.to_pay ? 'green' : 'grey' })}
        ${statCard({ value: randRing(Number(c.paid_year)), label: 'Paid back', sub: `${fmtRand(Number(c.paid_year))} in ${year}`, part: 1, whole: 1, tone: Number(c.paid_year) ? 'green' : 'grey' })}
      </div>
      ${slipTable('claim', claims, { showEmployee: false, empty: html`No claims yet. <a href="${TYPES.claim.newPath}">Claim back money you spent</a>` })}
      ${more(c.claims, claims.length, TYPES.claim.own)}
      <p class="muted">Open a claim to see the decision, or to edit or cancel it while it is still in review.</p>
    </div>
      </details>`;
}

export default async function cardSlipRoutes(app: FastifyInstance) {
  const logError = (e: unknown, m: string) => app.log.error(e, m);
  const emailNote = (status: string, who: string) =>
    status === 'sent' ? `Emailed to ${who}.` : status === 'not_configured' ? 'Email is not set up, so nobody was emailed.' : status === 'no_address' ? `No email went out: there is no ${who}.` : `The email to ${who} could not be sent.`;

  // ------------------------------------------------------------------ employee: own list
  for (const type of BOTH) {
    const T = TYPES[type];
    app.get(T.own, async (req, reply) => {
      const user = staffPageUser(req, reply);
      if (!user) return;
      const cards = type === 'card' ? await cardsOf(user.id) : null;
      const { rows, total, sum } = await listSlips(readFilter({}, type === 'claim' ? 'action' : 'newest'), { userId: user.id, type, limit: 500 });
      const canAdd = type === 'claim' || !!cards;
      const addLabel = type === 'claim' ? 'New claim' : 'Add a slip';
      const body = html`
        <div class="toolbar"><a class="btn btn-ghost" href="/admin/portal">← Employee portal</a><span class="grow"></span>
          ${canAdd ? html`<a class="btn btn-primary" href="${T.newPath}">${icon('plus')}${addLabel}</a>` : ''}</div>
        ${
          type === 'claim'
            ? html`<p class="hint">Claim back money you spent from your own account for work, with a photo of the invoice. The manager approves or declines it, then marks it paid. Only you and the manager see your claims.</p>`
            : cards
              ? html`<p class="hint">Log every purchase on your company card${cards.length ? html` (${cards.map((c, i) => html`${i ? ', ' : ''}<b>${cardText(c)}</b>`)})` : ''} with a photo of the invoice (and the card machine slip if you have it). Only you and the manager see your slips.</p>`
              : html`<p class="hint slip-warn">You are not set up as a company card holder, so you can't add slips. Ask the manager if you have a company card.</p>`
        }
        <section class="card">
          <div class="card-h"><h2>${T.ownTitle}</h2><span class="right muted">${total} · ${fmtRand(sum)}</span></div>
          ${slipTable(type, rows, { showEmployee: false, empty: canAdd ? html`Nothing yet. <a href="${T.newPath}">${addLabel}</a>` : 'No slips.' })}
        </section>`;
      return sendPage(reply, adminPage({ title: type === 'claim' ? 'Personal claims' : 'Credit card slips', kicker: 'Employee portal', active: 'portal', user, body }));
    });
  }

  // ------------------------------------------------------------------ employee: the form (new or edit)
  async function formPage(type: RecordType, user: SessionUser, reply: FastifyReply, s: SlipRow | null) {
    const T = TYPES[type];
    const cards = type === 'card' ? await cardsOf(user.id) : null;
    if (type === 'card' && !cards && !s) return reply.redirect(T.own);
    const today = todaySA();
    const files: SlipFile[] = s ? await slipFiles(s.id) : [];
    const projects = await projectChoices();
    const fileBox = (kind: 'invoice' | 'slip', title: Raw | string) => html`
      <div class="slip-files" data-kind="${kind}" data-max="${MAX_FILES_EACH}" data-existing="${JSON.stringify(files.filter((f) => f.kind === kind).map((f) => ({ id: f.id, name: f.name, pdf: f.mime === 'application/pdf', url: fileUrl(f) })))}">
        <h3>${title}</h3>
        <div class="shots">
          <label class="shot-add" tabindex="0"><input type="file" accept="image/*,application/pdf" multiple hidden>${icon('plus')}<span>Add photo or PDF</span><small>or drop here</small></label>
        </div>
      </div>`;
    // A card the employee no longer holds stays choosable on an edit of an old slip.
    const cardChoices = [...new Set([...(cards ?? []), ...(s?.card_last4 ? [s.card_last4] : [])])];
    const v = (k: keyof SlipRow) => (s ? String(s[k] ?? '') : '');
    const kind = s?.kind ?? 'other';
    const back = s ? pathOf(s) : '/admin/portal';
    const body = html`
      <div class="toolbar"><a class="btn btn-ghost" href="${back}">← ${s ? refOf(s) : 'Employee portal'}</a></div>
      <form class="slip-form" data-api="${s ? `${T.api}/${s.id}` : T.api}" data-method="${s ? 'PUT' : 'POST'}" data-custom data-done="${T.manager}/{id}">
        <section class="card">
          <h2>Fuel or normal transaction?</h2>
          <div class="kind-pick" role="radiogroup" aria-label="Type of transaction">
            <label><input type="radio" name="kind" value="fuel" ${kind === 'fuel' ? raw('checked') : ''}><span>${icon('fuel')}<b>Fuel</b><small>Filling up a vehicle</small></span></label>
            <label><input type="radio" name="kind" value="other" ${kind === 'other' ? raw('checked') : ''}><span>${icon(type === 'claim' ? 'wallet' : 'card')}<b>Normal transaction</b><small>Products, tools, stock, tolls, accommodation, flights…</small></span></label>
          </div>
        </section>
        <section class="card">
          <h2>Details</h2>
          <div class="stack-form wide slip-grid">
            ${
              type === 'card'
                ? html`<label class="fld half"><span>Card used</span>${
                    cardChoices.length
                      ? html`<select name="card_last4" required>${cardChoices.length > 1 && !s ? html`<option value="">Choose the card</option>` : ''}${cardChoices.map((c) => html`<option value="${c}" ${s?.card_last4 === c ? raw('selected') : ''}>${cardText(c)}</option>`)}</select>`
                      : html`<input name="card_last4" required inputmode="numeric" pattern="[0-9]{4}" maxlength="4" placeholder="Last 4 digits, e.g. 5040" value="${v('card_last4')}">`
                  }</label>`
                : ''
            }
            <label class="fld${type === 'card' ? ' half' : ''}"><span>Date of transaction</span><input type="date" name="tx_date" value="${s ? s.tx_date : today}" max="${today}" min="${addDays(today, -BACK_DAYS)}" required></label>
            <label class="fld span" data-for="job"><span>Project name</span><span class="combo"><input name="project" required maxlength="200" autocomplete="off" role="combobox" aria-autocomplete="list" aria-expanded="false" aria-controls="project-menu" placeholder="Type part of the name, TALQ or PRJ number" value="${v('project')}"><div class="combo-menu" id="project-menu" role="listbox" hidden data-projects="${jsonForScript(projects)}"></div></span>
              <small class="muted proj-hint">Pick a project from the list. A project that isn't listed can be typed in.</small><input type="hidden" name="job_ref" value="${v('job_ref')}"></label>
            <p class="muted fuel-job span" data-for="fuel-job" hidden>Fuel is not booked to a project: it is saved as <b>Fuel</b>.</p>
            <label class="fld"><span>Rand value incl. VAT</span><span class="money"><b>R</b><input name="amount" required inputmode="decimal" maxlength="20" placeholder="176.10" autocomplete="off" value="${s ? (s.amount_cents / 100).toFixed(2) : ''}"></span></label>
            <label class="fld"><span>Supplier</span><input name="supplier" required maxlength="200" placeholder="e.g. Main Electric Wholesalers" value="${v('supplier')}"></label>
          </div>
          <div class="stack-form wide slip-grid fuel-fields" data-for="fuel" hidden>
            <label class="fld"><span>Make of vehicle (and registration)</span><input name="vehicle" maxlength="120" placeholder="e.g. Toyota Hilux, CA 123-456" value="${v('vehicle')}"></label>
            <label class="fld"><span>ODO reading (km)</span><input name="odo" inputmode="numeric" maxlength="9" placeholder="e.g. 154 320" value="${s?.odo ?? ''}"></label>
          </div>
          <label class="fld items-fld" data-for="other"><span>What did you buy or do?</span><textarea name="items" rows="3" maxlength="2000" placeholder="e.g. fish tape, booked accommodation, flight, stock, toll. Fill this in to the best of your ability.">${v('items')}</textarea></label>
        </section>
        <section class="card">
          <h2>Photos</h2>
          <p class="hint">Take a proper picture, flat and readable. The invoice is required; ${type === 'card' ? 'the card machine slip is optional' : 'a card slip or proof of payment is optional'}. Up to ${MAX_FILES_EACH} of each. Photos are made smaller on your phone before they are sent.</p>
          <div class="slip-uploads">
            ${fileBox('invoice', 'Invoice')}
            ${fileBox('slip', html`${type === 'card' ? 'Card machine slip' : 'Card slip or proof of payment'} <small class="muted">(optional)</small>`)}
          </div>
        </section>
        <p class="form-msg"></p>
        <div class="review-actions"><a class="btn btn-ghost" href="${back}">Cancel</a><button class="btn btn-primary" type="submit">${s ? 'Save changes' : type === 'claim' ? 'Submit claim' : 'Submit slip'}</button></div>
      </form>`;
    const title = s ? `Edit ${refOf(s)}` : type === 'claim' ? 'New personal claim' : 'Add a credit card slip';
    return sendPage(reply, adminPage({ title, kicker: 'Employee portal', active: 'portal', user, body, scripts: ['/assets/project-combo.js', '/assets/card-slips.js'] }));
  }

  for (const type of BOTH) {
    const T = TYPES[type];
    app.get(T.newPath, async (req, reply) => {
      const user = staffPageUser(req, reply);
      if (!user) return;
      return formPage(type, user, reply, null);
    });
    app.get<{ Params: { id: string } }>(`${T.manager}/:id/edit`, async (req, reply) => {
      const user = staffPageUser(req, reply);
      if (!user) return;
      const s = await getSlip(req.params.id);
      if (!s || s.record_type !== type || s.user_id !== user.id) return notFound(reply);
      if (!editable(s)) return reply.redirect(pathOf(s));
      return formPage(type, user, reply, s);
    });
  }

  // ------------------------------------------------------------------ manager: everyone's slips / claims
  for (const type of BOTH) {
    const T = TYPES[type];
    const defaultSort: SortKey = type === 'claim' ? 'action' : 'newest';
    app.get<{ Querystring: Record<string, string> }>(T.manager, async (req, reply) => {
      const user = staffPageUser(req, reply);
      if (!user) return;
      if (!can(user, slipCard(type))) return reply.redirect(T.own);
      const f = readFilter(req.query, defaultSort);
      const page = Math.max(1, Number.parseInt(req.query.page ?? '1', 10) || 1);
      const { rows, total, sum } = await listSlips(f, { type, limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE });
      const people = (
        await query<{ id: string; name: string }>(
          `SELECT DISTINCT u.id, u.name FROM users u WHERE u.id IN (SELECT user_id FROM card_slips WHERE record_type = $1)${type === 'card' ? ' OR u.id IN (SELECT user_id FROM card_holders)' : ''} ORDER BY u.name`,
          [type],
        )
      ).rows;
      const month = todaySA().slice(0, 7);
      const c = (
        await query<{ month_n: number; month_sum: string; unchecked: number; holders: number; review: number; review_sum: string; to_pay: number; to_pay_sum: string; paid_month: string }>(
          `SELECT count(*) FILTER (WHERE to_char(tx_date, 'YYYY-MM') = $1 AND coalesce(status, '') NOT IN ('declined', 'cancelled'))::int AS month_n,
                  coalesce(sum(amount_cents) FILTER (WHERE to_char(tx_date, 'YYYY-MM') = $1 AND coalesce(status, '') NOT IN ('declined', 'cancelled')), 0)::bigint AS month_sum,
                  count(*) FILTER (WHERE NOT checked)::int AS unchecked,
                  (SELECT count(*)::int FROM card_holders h JOIN users u ON u.id = h.user_id WHERE u.active) AS holders,
                  count(*) FILTER (WHERE status = 'in_review')::int AS review,
                  coalesce(sum(amount_cents) FILTER (WHERE status = 'in_review'), 0)::bigint AS review_sum,
                  count(*) FILTER (WHERE status = 'approved')::int AS to_pay,
                  coalesce(sum(amount_cents) FILTER (WHERE status = 'approved'), 0)::bigint AS to_pay_sum,
                  coalesce(sum(amount_cents) FILTER (WHERE status = 'paid' AND to_char(paid_at AT TIME ZONE 'Africa/Johannesburg', 'YYYY-MM') = $1), 0)::bigint AS paid_month
             FROM card_slips WHERE record_type = $2`,
          [month, type],
        )
      ).rows[0];
      const mn = monthNameOf(month);
      let cardLabel = (k: string) => cardText(k);
      let cardList: string[] = [];
      if (type === 'card') {
        cardList = (await query<{ c: string }>(`SELECT DISTINCT card_last4 AS c FROM card_slips WHERE record_type = 'card' UNION SELECT DISTINCT unnest(cards) FROM card_holders ORDER BY 1`)).rows.map((r) => r.c);
        const usersOf = cardUsers(await staffWithCards());
        cardLabel = (k: string) => `${cardText(k)}${usersOf.get(k)?.length ? ` (${usersOf.get(k)!.map((u) => u.name.split(' ')[0]).join(', ')})` : ''}`;
      }
      const filtered = !!(f.q || f.employee || f.card || f.kind || f.checked || f.status || f.from || f.to);
      const params = (o: Record<string, string> = {}) => {
        const p = new URLSearchParams();
        for (const [k, val] of Object.entries({ ...f, ...o })) if (val && !(k === 'sort' && val === defaultSort) && !(k === 'page' && val === '1')) p.set(k, String(val));
        const q = p.toString();
        return q ? `?${q}` : '';
      };
      const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
      const sel = (on: boolean) => (on ? raw('selected') : '');
      const stats =
        type === 'card'
          ? html`
            ${statCard({ value: c.month_n, label: 'Slips', sub: `everyone, transactions in ${mn}`, part: c.month_n, whole: Math.max(c.month_n, 1), tone: c.month_n ? 'green' : 'grey' })}
            ${statCard({ value: randRing(Number(c.month_sum)), label: 'Spent', sub: `${fmtRand(Number(c.month_sum))} in ${mn}, incl. VAT`, part: 1, whole: 1, tone: 'grey' })}
            ${statCard({ value: c.unchecked, label: 'Not checked', sub: 'tick them off against the statement', part: c.unchecked, whole: Math.max(c.unchecked, 1), tone: c.unchecked ? 'amber' : 'grey' })}
            ${statCard({ value: c.holders, label: 'Card holders', sub: 'employees with a company card', part: c.holders, whole: Math.max(c.holders, 1), tone: 'grey' })}`
          : html`
            ${statCard({ value: c.review, label: 'In review', sub: c.review ? `${fmtRand(Number(c.review_sum))} waiting for you` : 'nothing waiting', part: c.review, whole: Math.max(c.review, 1), tone: c.review ? 'amber' : 'grey' })}
            ${statCard({ value: c.to_pay, label: 'To pay', sub: c.to_pay ? `${fmtRand(Number(c.to_pay_sum))} approved, not paid yet` : 'nothing owed', part: c.to_pay, whole: Math.max(c.to_pay, 1), tone: c.to_pay ? 'green' : 'grey' })}
            ${statCard({ value: randRing(Number(c.paid_month)), label: 'Paid', sub: `${fmtRand(Number(c.paid_month))} paid back in ${mn}`, part: 1, whole: 1, tone: 'grey' })}
            ${statCard({ value: c.month_n, label: 'Claims', sub: `transactions in ${mn}`, part: c.month_n, whole: Math.max(c.month_n, 1), tone: 'grey' })}`;
      const noun = type === 'claim' ? (total === 1 ? 'claim' : 'claims') : total === 1 ? 'slip' : 'slips';
      const body = html`
        <div class="toolbar"><a class="btn btn-ghost" href="/admin/manager">← Manager portal</a><span class="grow"></span>
          ${type === 'card' ? html`<a class="btn btn-ghost" href="/admin/credit-cards/holders">${icon('users')}Card holders <span class="pill">${c.holders}</span></a>` : ''}</div>
        <div class="stats">${stats}</div>
        <p class="hint">${
          type === 'card'
            ? html`Everyone's credit card slips. Only managers see this page. Employees add slips in the <a href="/admin/portal">Employee portal</a> and see only their own; they can edit a slip until you mark it checked. Choose who holds a company card under <a href="/admin/credit-cards/holders">Card holders</a>.`
            : html`Everyone's personal claims: money employees spent from their own account. Only managers see this page. Open a claim to approve or decline it (the employee is emailed), then mark it paid once you have paid it back.`
        }</p>
        <form class="filters" method="get" action="${T.manager}">
          <label class="fld grow"><span>Search</span><input name="q" value="${f.q}" placeholder="Name, TALQ, project, supplier, ${type === 'claim' ? 'PC-001' : 'CS-001'}…"></label>
          <button class="btn btn-dark" type="submit">Search</button>
          ${filtered ? html`<a class="btn btn-ghost" href="${T.manager}${f.sort !== defaultSort ? `?sort=${f.sort}` : ''}">Clear</a>` : ''}
          <span class="right"></span>
          <a class="btn btn-ghost" href="${T.manager}/excel${params()}" title="Excel file of what is shown (with this filter and sort)">${icon('download')}Export to Excel</a>
          <div class="filters-row">
            <span class="filters-tag">${icon('filter')}Filter</span>
            <label class="fld"><span>Employee</span><select name="employee" data-autosubmit><option value="">Everyone</option>${people.map((p) => html`<option value="${p.id}" ${sel(p.id === f.employee)}>${p.name}</option>`)}</select></label>
            ${
              type === 'card'
                ? html`<label class="fld"><span>Card</span><select name="card" data-autosubmit><option value="">All cards</option>${cardList.map((k) => html`<option value="${k}" ${sel(k === f.card)}>${cardLabel(k)}</option>`)}</select></label>
                  <label class="fld"><span>Checked</span><select name="checked" data-autosubmit><option value="">All</option>${Object.entries(CHECKED_FILTERS).map(([k, l]) => html`<option value="${k}" ${sel(k === f.checked)}>${l}</option>`)}</select></label>`
                : html`<label class="fld"><span>Status</span><select name="status" data-autosubmit><option value="">All statuses</option>${Object.entries(STATUS_FILTERS).map(([k, l]) => html`<option value="${k}" ${sel(k === f.status)}>${l}</option>`)}</select></label>`
            }
            <label class="fld"><span>Type</span><select name="kind" data-autosubmit><option value="">Fuel and normal</option>${Object.entries(KINDS).map(([k, l]) => html`<option value="${k}" ${sel(k === f.kind)}>${l}</option>`)}</select></label>
            <label class="fld"><span>From</span><input type="date" name="from" value="${f.from}" data-autosubmit></label>
            <label class="fld"><span>To</span><input type="date" name="to" value="${f.to}" data-autosubmit></label>
            <span class="filters-tag sort">${icon('sort')}Sort</span>
            <label class="fld"><span>Sort by</span><select name="sort" data-autosubmit>${Object.entries(SORTS)
              .filter(([k]) => type === 'claim' || k !== 'action')
              .map(([k, so]) => html`<option value="${k}" ${sel(k === f.sort)}>${so.label}</option>`)}</select></label>
          </div>
        </form>
        <p class="muted">${total} ${noun}${filtered ? ' match' : ''} · <b>${fmtRand(sum)}</b> incl. VAT</p>
        ${slipTable(type, rows, { showEmployee: true, me: user.id, empty: html`Nothing${filtered ? ' matches this filter' : ' yet'}.` })}
        ${pages > 1 ? html`<div class="pager">${page > 1 ? html`<a class="btn btn-ghost" href="${T.manager}${params({ page: String(page - 1) })}">← Previous</a>` : ''}<span>Page ${page} of ${pages}</span>${page < pages ? html`<a class="btn btn-ghost" href="${T.manager}${params({ page: String(page + 1) })}">Next →</a>` : ''}</div>` : ''}`;
      return sendPage(reply, adminPage({ title: T.managerTitle, kicker: 'Manager portal', active: 'manager', user, body }));
    });

    app.get<{ Querystring: Record<string, string> }>(`${T.manager}/excel`, async (req, reply) => {
      const user = staffPageUser(req, reply);
      if (!user) return;
      if (!can(user, slipCard(type))) return reply.redirect(T.own);
      const f = readFilter(req.query, defaultSort);
      const { rows } = await listSlips(f, { type });
      const names = new Map((await query<{ id: string; name: string }>('SELECT id, name FROM users')).rows.map((u) => [u.id, u.name]));
      const words = filterWords(f, names);
      const buf = Buffer.from(await slipsWorkbook(rows, words, type).xlsx.writeBuffer());
      await audit(req, { action: `${T.audit}.excel`, summary: `${user.name} exported ${rows.length} ${T.many} to Excel${words ? ` (${words})` : ''}` });
      return reply
        .type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
        .header('content-disposition', `attachment; filename="${excelName(type)}"`)
        .header('cache-control', 'no-store')
        .send(buf);
    });
  }

  // ------------------------------------------------------------------ manager: card holders
  // Each employee can hold several cards (one box per card, "Add another card"), and one card can be
  // shared by several employees (the same last 4 digits under each of them).
  app.get('/admin/credit-cards/holders', async (req, reply) => {
    const user = staffPageUser(req, reply);
    if (!user) return;
    if (!can(user, 'credit_cards')) return reply.redirect('/admin/portal/card-slips');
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
    const user = requireCard(req, 'credit_cards');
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

  // ------------------------------------------------------------------ one slip / claim
  for (const type of BOTH) {
    const T = TYPES[type];
    const claim = type === 'claim';
    app.get<{ Params: { id: string } }>(`${T.manager}/:id`, async (req, reply) => {
      const user = staffPageUser(req, reply);
      if (!user) return;
      const s = await getSlip(req.params.id);
      if (!s || !canSee(user, s)) return notFound(reply);
      if (s.record_type !== type) return reply.redirect(pathOf(s));
      const files = await slipFiles(s.id);
      const ref = refOf(s);
      const mine = s.user_id === user.id;
      const open = editable(s);
      const firstName = s.employee_name.split(' ')[0];
      const fileList = (kind: 'invoice' | 'slip') => {
        const list = files.filter((f) => f.kind === kind);
        if (!list.length) return html`<p class="muted">None added.</p>`;
        return html`<div class="slip-thumbs">${list.map((f) =>
          f.mime === 'application/pdf'
            ? html`<a class="slip-pdf" href="${fileUrl(f)}" target="_blank" rel="noopener">${icon('docs')}<span>${f.name}</span><small>PDF · ${Math.max(1, Math.round(f.size / 1024))} KB</small></a>`
            : html`<a class="slip-img" href="${fileUrl(f)}" target="_blank" rel="noopener" title="Open full size"><img src="${fileUrl(f)}" alt="${f.name}" loading="lazy"><small>${f.name}</small></a>`,
        )}</div>`;
      };
      const actions = html`
        ${mine && open ? html`<a class="btn btn-ghost" href="${T.manager}/${s.id}/edit">${icon('edit')}Edit</a>` : ''}
        ${!claim && can(user, slipCard(s.record_type))
          ? s.checked
            ? html`<button class="btn btn-ghost" data-api="${T.api}/${s.id}/checked" data-body='{"checked":false}' data-done="reload" data-ok="Marked as not checked">Undo checked</button>`
            : html`<button class="btn btn-ok" data-api="${T.api}/${s.id}/checked" data-body='{"checked":true}' data-done="${T.manager}" data-ok="Marked as checked">${icon('check')}Mark as checked</button>`
          : ''}
        ${!claim && ((mine && open) || can(user, slipCard(s.record_type)))
          ? html`<button class="btn btn-danger" data-api="${T.api}/${s.id}" data-method="DELETE" data-confirm="Delete slip ${ref} (${fmtRand(s.amount_cents)} at ${s.supplier})? Its photos are deleted too." data-done="${can(user, slipCard(s.record_type)) ? T.manager : '/admin/portal'}" data-ok="Slip deleted">${icon('trash')}Delete</button>`
          : ''}
        ${claim && mine && open
          ? html`<button class="btn btn-danger" data-api="${T.api}/${s.id}/cancel" data-confirm="Cancel your claim ${ref} (${fmtRand(s.amount_cents)})? The manager is told by email." data-done="reload" data-ok="Claim cancelled">Cancel claim</button>`
          : ''}`;
      let side: Raw;
      if (!claim) {
        side = html`<section class="card tracker">
            <div class="card-h"><h2>Checked</h2><span class="right">${statePill(s)}</span></div>
            ${s.checked
              ? html`<p class="muted">Checked by <b>${s.checked_by_name}</b> on ${fmtDateTime(s.checked_at)}. It is now closed: ${mine ? 'you' : firstName} can no longer change it.</p>`
              : html`<p class="muted">${can(user, slipCard(s.record_type)) && !mine ? `Tick it off once it matches the card statement. Until then ${firstName} can edit or delete it.` : 'The manager ticks it off once it matches the card statement. You can edit or delete it until then.'}</p>`}
            <p class="muted">${changedText(s)}</p>
          </section>`;
      } else {
        const st = s.status ?? 'in_review';
        const canDecide = can(user, slipCard(s.record_type)) && st !== 'cancelled' && st !== 'paid';
        const decide = canDecide
          ? html`<form data-api="${T.api}/${s.id}/decision" data-done="${T.manager}" class="stack-form decision">
              ${st !== 'in_review' ? html`<p class="hint">Already ${CLAIM_STATUSES[st].toLowerCase()}. You can change the decision; ${firstName} is emailed again.</p>` : ''}
              <label class="fld"><span>Note to ${firstName} (optional)</span><textarea name="note" rows="3" maxlength="3000" placeholder="e.g. Paid with this month's salary, or why it can't be approved">${s.manager_note}</textarea></label>
              <p class="form-msg"></p>
              <div class="decide-btns">
                <button class="btn btn-ok" type="submit" data-api="${T.api}/${s.id}/decision?status=approved" data-confirm="Approve ${ref} (${fmtRand(s.amount_cents)}) for ${s.employee_name}? They will be emailed." data-done="${T.manager}" data-ok="Claim approved">Approve</button>
                <button class="btn btn-danger" type="submit" data-api="${T.api}/${s.id}/decision?status=declined" data-confirm="Decline ${ref} for ${s.employee_name}? They will be emailed." data-done="${T.manager}" data-ok="Claim declined">Decline</button>
              </div>
            </form>`
          : html`<div class="track-view">
              ${s.decided_by_name && st !== 'cancelled' ? html`<div><span>Decided by</span><b>${s.decided_by_name}</b><small class="muted">${fmtDateTime(s.decided_at)}</small></div>` : ''}
              ${s.manager_note ? html`<div><span>Manager note</span><p class="pre">${s.manager_note}</p></div>` : ''}
              <p class="hint">${st === 'in_review' ? 'Waiting for the manager to approve or decline it. You can edit or cancel it until then.' : st === 'cancelled' ? 'This claim was cancelled.' : st === 'approved' ? 'Approved: waiting to be paid back.' : st === 'paid' ? 'Paid back.' : 'Declined. Only the manager can change this.'}</p>
            </div>`;
        const pay =
          can(user, slipCard(s.record_type)) && (st === 'approved' || st === 'paid')
            ? st === 'paid'
              ? html`<p class="muted">Paid by <b>${s.paid_by_name}</b> on ${fmtDateTime(s.paid_at)}.</p><button class="btn btn-ghost" data-api="${T.api}/${s.id}/paid" data-body='{"paid":false}' data-done="reload" data-ok="Marked as not paid">Undo paid</button>`
              : html`<button class="btn btn-ok" data-api="${T.api}/${s.id}/paid" data-body='{"paid":true}' data-confirm="Mark ${ref} (${fmtRand(s.amount_cents)}) as paid back to ${s.employee_name}?" data-done="${T.manager}" data-ok="Marked as paid">${icon('check')}Mark as paid</button>`
            : st === 'paid'
              ? html`<p class="muted">Paid on ${fmtDateTime(s.paid_at)}.</p>`
              : '';
        side = html`<section class="card tracker">
            <div class="card-h"><h2>${canDecide ? 'Your decision' : 'Decision'}</h2><span class="right">${statePill(s)}</span></div>
            ${decide}
            ${pay ? html`<div class="pay-row">${pay}</div>` : ''}
            <p class="muted">${changedText(s)}</p>
          </section>`;
      }
      const body = html`
        <div class="toolbar">
          ${can(user, slipCard(s.record_type)) ? html`<a class="btn btn-ghost" href="${T.manager}">← ${T.managerTitle}</a>` : html`<a class="btn btn-ghost" href="/admin/portal">← Employee portal</a>`}
          <span class="grow"></span>${actions}
        </div>
        <div class="info">
          <div><span>Employee</span><b>${s.employee_name}</b><small>${s.employee_email}</small></div>
          ${claim ? html`<div><span>Type</span><b>${KINDS[s.kind]}</b><small>Personal claim (own money)</small></div>` : html`<div><span>Card used</span><b>${cardText(s.card_last4 ?? '')}</b></div>`}
          <div><span>Date of transaction</span><b>${fmtDay(s.tx_date)}</b></div>
          <div><span>Rand value incl. VAT</span><b class="amount">${fmtRand(s.amount_cents)}</b></div>
        </div>
        <div class="sugg-cols">
          <div>
            <section class="card">
              <h2>Details</h2>
              <div class="track-view slip-view">
                <div><span>Project name</span><b>${s.project}</b></div>
                <div><span>TALQ / TS number</span><b>${s.job_ref || '—'}</b></div>
                <div><span>Supplier</span><b>${s.supplier}</b></div>
                <div><span>Type</span>${kindPill(s)}</div>
                ${s.kind === 'fuel'
                  ? html`<div><span>Vehicle</span><b>${s.vehicle}</b></div><div><span>ODO reading</span><b>${s.odo !== null ? `${s.odo.toLocaleString('en-ZA')} km` : '—'}</b></div>${s.items ? html`<div><span>Notes</span><p class="pre">${s.items}</p></div>` : ''}`
                  : html`<div><span>Products / items</span><p class="pre">${s.items}</p></div>`}
              </div>
            </section>
            <section class="card"><h2>Invoice</h2>${fileList('invoice')}</section>
            <section class="card"><h2>${claim ? 'Card slip or proof of payment' : 'Card machine slip'}</h2>${fileList('slip')}</section>
          </div>
          <aside>${side}</aside>
        </div>`;
      return sendPage(reply, adminPage({ title: `${ref} · ${s.employee_name}`, kicker: can(user, slipCard(s.record_type)) ? T.managerTitle : 'Employee portal', active: can(user, slipCard(s.record_type)) ? 'manager' : 'portal', user, body }));
    });
  }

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

  // ------------------------------------------------------------------ API: create and edit (both types)
  async function check(type: RecordType, userId: string, body: unknown, s: SlipRow | null) {
    let cards: string[] | 'claim' = 'claim';
    if (type === 'card') {
      const mine = await cardsOf(userId);
      if (!mine && !s) throw new HttpError(403, 'Only company card holders can add credit card slips. Ask the manager.');
      // An edit of an old slip may keep the card it was made with, even if the employee no longer holds it.
      cards = [...new Set([...(mine ?? []), ...(s?.card_last4 ? [s.card_last4] : [])])];
    }
    const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
    let keepIds: string[] = [];
    const kept = { invoice: 0, slip: 0 };
    if (s) {
      const want = new Set(Array.isArray(b.keep_files) ? b.keep_files.map(String) : []);
      const keep = (await slipFiles(s.id)).filter((f) => want.has(f.id));
      keepIds = keep.map((f) => f.id);
      for (const f of keep) kept[f.kind]++;
    }
    // The TALQ / TS number is hidden on the form: take it from the project picked (server side, so
    // it can't be stale); a project typed in by hand keeps what the form had (empty for a new one).
    if (String(b.kind ?? '') !== 'fuel') {
      const talq = talqFor(await projectChoices(), b.project);
      if (talq !== null) b.job_ref = talq;
    }
    const r = cleanSlip(b, cards, todaySA(), kept);
    if ('errors' in r) throw new HttpError(400, r.errors[0], r.errors.length > 1 ? r.errors.slice(1) : undefined);
    return { input: r.slip, keepIds };
  }

  for (const type of BOTH) {
    const T = TYPES[type];
    app.post(T.api, async (req) => {
      const user = requireStaff(req);
      const { input } = await check(type, user.id, req.body, null);
      const s = await createSlip(input, user, type);
      const message = type === 'claim' ? emailNote(await emailClaim(s, 'new', logError), 'the manager') : '';
      await audit(req, { action: `${T.audit}.create`, summary: `${user.name} added ${T.one} ${refOf(s)}: ${fmtRand(s.amount_cents)} at ${s.supplier} on ${s.tx_date}${s.card_last4 ? ` (card …${s.card_last4})` : ''}, ${s.project}${s.job_ref ? ` · ${s.job_ref}` : ''}` });
      return { ok: true, id: s.id, reference: refOf(s), message };
    });

    app.put<{ Params: { id: string } }>(`${T.api}/:id`, async (req) => {
      const user = requireStaff(req);
      const s = await getSlip(req.params.id);
      if (!s || s.record_type !== type || s.user_id !== user.id) throw new HttpError(404, 'Not found');
      if (!editable(s)) throw new HttpError(400, type === 'claim' ? 'This claim was already decided, so it can’t be changed. Ask the manager.' : 'The manager already checked this slip, so it can’t be changed. Ask the manager.');
      const { input, keepIds } = await check(type, user.id, req.body, s);
      await updateSlip(s, input, keepIds);
      await audit(req, { action: `${T.audit}.edit`, summary: `${user.name} edited ${T.one} ${refOf(s)}: ${fmtRand(input.amount_cents)} at ${input.supplier} on ${input.tx_date}` });
      return { ok: true, id: s.id, reference: refOf(s), message: '' };
    });
  }

  // ------------------------------------------------------------------ API: credit card slips
  app.post<{ Params: { id: string } }>('/api/admin/card-slips/:id/checked', async (req) => {
    const user = requireCard(req, 'credit_cards');
    const s = await getSlip(req.params.id);
    if (!s || s.record_type !== 'card') throw new HttpError(404, 'Slip not found');
    const checked = (req.body as { checked?: unknown })?.checked === true;
    await setChecked(s.id, checked, user.name);
    await audit(req, { action: 'card_slips.checked', summary: `${user.name} marked credit card slip ${refOf(s)} (${s.employee_name}, ${fmtRand(s.amount_cents)}) as ${checked ? 'checked' : 'not checked'}` });
    return { ok: true };
  });

  app.delete<{ Params: { id: string } }>('/api/admin/card-slips/:id', async (req) => {
    const user = requireStaff(req);
    const s = await getSlip(req.params.id);
    if (!s || s.record_type !== 'card' || !canSee(user, s)) throw new HttpError(404, 'Slip not found');
    if (!can(user, 'credit_cards') && s.checked) throw new HttpError(400, 'The manager already checked this slip, so it can’t be deleted. Ask the manager.');
    await deleteSlip(s.id);
    await audit(req, { action: 'card_slips.delete', summary: `${user.name} deleted credit card slip ${refOf(s)} (${s.employee_name}, ${fmtRand(s.amount_cents)} at ${s.supplier} on ${s.tx_date})` });
    return { ok: true };
  });

  // ------------------------------------------------------------------ API: personal claims
  app.post<{ Params: { id: string }; Querystring: { status?: string } }>('/api/admin/claims/:id/decision', async (req) => {
    const user = requireCard(req, 'claims');
    const s = await getSlip(req.params.id);
    if (!s || s.record_type !== 'claim') throw new HttpError(404, 'Claim not found');
    if (s.status === 'cancelled') throw new HttpError(400, 'This claim was cancelled by the employee');
    if (s.status === 'paid') throw new HttpError(400, 'This claim is already paid. Undo paid first.');
    const status = req.query.status ?? (req.body as { status?: string })?.status;
    if (status !== 'approved' && status !== 'declined') throw new HttpError(400, 'Choose approve or decline');
    const note = String((req.body as { note?: unknown })?.note ?? '').trim().slice(0, 3000);
    if (status === s.status && note === (s.manager_note ?? '')) throw new HttpError(409, `This claim is already ${CLAIM_STATUSES[status].toLowerCase()}${note ? ' with that note' : ''}. Nothing was changed.`);
    await decideClaim(s.id, status, note, user.name);
    const done = (await getSlip(s.id))!;
    const mail = await emailClaim(done, 'decided', logError);
    await audit(req, { action: 'claims.decision', summary: `${CLAIM_STATUSES[status]} personal claim ${refOf(s)} for ${s.employee_name} (${fmtRand(s.amount_cents)}). Employee email: ${mail}` });
    return { ok: true, status, email: mail, message: emailNote(mail, s.employee_name) };
  });

  app.post<{ Params: { id: string } }>('/api/admin/claims/:id/paid', async (req) => {
    const user = requireCard(req, 'claims');
    const s = await getSlip(req.params.id);
    if (!s || s.record_type !== 'claim') throw new HttpError(404, 'Claim not found');
    const paid = (req.body as { paid?: unknown })?.paid === true;
    if (paid && s.status !== 'approved') throw new HttpError(400, 'Only an approved claim can be marked as paid');
    if (!paid && s.status !== 'paid') throw new HttpError(400, 'This claim is not marked as paid');
    await markPaid(s.id, paid, user.name);
    await audit(req, { action: 'claims.paid', summary: `${user.name} marked personal claim ${refOf(s)} (${s.employee_name}, ${fmtRand(s.amount_cents)}) as ${paid ? 'paid' : 'not paid'}` });
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/api/admin/claims/:id/cancel', async (req) => {
    const user = requireStaff(req);
    const s = await getSlip(req.params.id);
    if (!s || s.record_type !== 'claim' || s.user_id !== user.id) throw new HttpError(404, 'Claim not found');
    if (s.status !== 'in_review') throw new HttpError(400, 'This claim was already decided, so it can’t be cancelled. Ask the manager.');
    await cancelClaim(s.id);
    const mail = await emailClaim({ ...s, status: 'cancelled' }, 'cancelled', logError);
    await audit(req, { action: 'claims.cancel', summary: `${user.name} cancelled personal claim ${refOf(s)}. Manager email: ${mail}` });
    return { ok: true };
  });
}
