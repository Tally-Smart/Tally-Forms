import type { FastifyInstance } from 'fastify';
import { canSetRights } from '../auth.js';
import { query } from '../db.js';
import { html, raw } from '../lib/html.js';
import { sendPage, staffPageUser } from '../lib/pages.js';
import { MAX_MANAGERS } from '../leave/model.js';
import { MANAGER_CARDS, cardRecipients, cardsFrom, cardsOff, sendsEmail, superManager, type CardId, type Recipient } from '../managers/rights.js';
import { adminPage, icon } from '../views/layout.js';

// Manager Portal Rights (Jandre, 11 Dec 2026): only the Manager (and the developer) sees this. A table with the
// Manager portal cards down the left and the 3 Portal Admin slots across the top: tick which cards each Portal Admin
// may open. Beside it, who each card's emails go to: nobody by default (not even the Manager). "Add a user" picks
// people from a list; ticking a Portal Admin for a card adds them, and anyone can be taken off again (×).
// Everything is saved together with Save rights.

/** What a card that sends no manager emails says in the Emails column. */
const NO_EMAIL_NOTE: Partial<Record<CardId, string>> = {
  form_settings: 'Set per form inside Form settings',
  news: 'No emails (shown in the portal)',
};

const chip = (r: Recipient) =>
  html`<span class="mr-chip" data-user="${r.id}" title="${r.email}">${r.name}<button type="button" class="mr-x" data-remove aria-label="Stop emailing ${r.name}">×</button></span>`;

export default async function managerRightsRoutes(app: FastifyInstance) {
  app.get('/admin/manager-rights', async (req, reply) => {
    const user = staffPageUser(req, reply);
    if (!user) return;
    if (!canSetRights(user)) return reply.redirect('/admin/manager');

    const [mgrs, sup, off, recipients, staff] = await Promise.all([
      query<{ id: string; name: string; email: string }>(`SELECT id, name, email FROM users WHERE is_manager AND active ORDER BY name`).then((r) => r.rows),
      superManager(),
      cardsOff(),
      cardRecipients(),
      query<Recipient>(`SELECT id, name, email FROM users WHERE active AND role = 'user' ORDER BY name`).then((r) => r.rows),
    ]);
    const slots = Array.from({ length: MAX_MANAGERS }, (_, i) => mgrs[i] ?? null);
    const allowed = new Map(mgrs.map((m) => [m.id, new Set(cardsFrom([...(off.get(m.id) ?? [])]))]));

    const head = html`<tr>
        <th class="mr-card">Card</th>
        <th class="mr-col mr-super"><small>Manager</small><b>${sup ? sup.name : 'Nobody yet'}</b></th>
        ${slots.map((m, i) =>
          m
            ? html`<th class="mr-col" data-mgr="${m.id}" data-name="${m.name}" data-email="${m.email}"><small>Portal Admin ${i + 1}</small><b>${m.name}</b>${m.id === user.id ? html` <span class="pill">You</span>` : ''}</th>`
            : html`<th class="mr-col mr-empty"><small>Portal Admin ${i + 1}</small><b>Nobody yet</b></th>`,
        )}
        <th class="mr-mail">Emails go to</th>
      </tr>`;

    const rows = MANAGER_CARDS.map((c) => {
      const list = recipients.get(c.id) ?? [];
      const mailCell = sendsEmail(c.id)
        ? html`<td class="mr-mail" data-card="${c.id}">
            <div class="mr-chips">${list.map(chip)}<span class="mr-none muted"${list.length ? raw(' hidden') : ''}>Nobody is emailed</span></div>
            <div class="mr-add">
              <button type="button" class="btn btn-ghost btn-sm" data-add>${icon('plus')}Add a user</button>
              <select data-pick hidden aria-label="Add a user to the ${c.label} emails"><option value="">Pick a user…</option>${staff.map((s) => html`<option value="${s.id}" data-name="${s.name}" data-email="${s.email}">${s.name} (${s.email})</option>`)}</select>
            </div>
          </td>`
        : html`<td class="mr-mail muted">${NO_EMAIL_NOTE[c.id] ?? 'No emails'}</td>`;
      return html`<tr data-row="${c.id}">
        <th class="mr-card" scope="row">${c.label}</th>
        <td class="mr-col mr-super"><span class="mr-lock" title="The Manager always has every card">${icon('check')}</span></td>
        ${slots.map((m) =>
          m
            ? html`<td class="mr-col"><input type="checkbox" class="mr-tick" data-mgr="${m.id}" value="${c.id}" aria-label="${c.label} for ${m.name}"${allowed.get(m.id)!.has(c.id) ? raw(' checked') : ''}></td>`
            : html`<td class="mr-col mr-empty">–</td>`,
        )}
        ${mailCell}
      </tr>`;
    });

    const body = html`
      <div class="toolbar"><a class="btn btn-ghost" href="/admin/manager">← Manager portal</a></div>
      <section class="card">
        <div class="card-h"><h2>${icon('manager')} Manager Portal Rights</h2><span class="right pill mgr">Only the Manager and the developer see this</span></div>
        <p class="hint">Tick the cards each Portal Admin may open. A Portal Admin without a tick doesn't see that card, can't open its pages and can't accept or deny its requests.
          The Manager always has every card. A new Portal Admin starts with every card ticked.
          ${sup ? '' : html`<b>There is no Manager yet.</b> Make someone Manager under Users › Edit › Access.`}</p>
        <p class="hint"><b>Emails go to</b>: who is emailed about each card's requests (new, changed and cancelled). Nobody is emailed until you add someone, not even the Manager.
          Use <b>Add a user</b> to pick anyone. Ticking a Portal Admin for a card adds them here too; press <b>×</b> to take someone off (they keep the card, without the emails). Then press <b>Save rights</b>.</p>
        <form id="rights-form" data-custom>
          <div class="table-wrap"><table class="grid mr-table">
            <thead>${head}</thead>
            <tbody>${rows}</tbody>
          </table></div>
          <div class="btn-row mr-save"><button class="btn btn-primary" type="submit">Save rights</button><span class="muted mr-dirty" hidden>Unsaved changes</span></div>
          <p class="form-msg mr-save-msg"></p>
        </form>
      </section>`;
    return sendPage(reply, adminPage({ title: 'Manager Portal Rights', kicker: 'Manager portal', active: 'manager', user, body, scripts: ['/assets/manager-rights.js?v=2'] }));
  });
}
