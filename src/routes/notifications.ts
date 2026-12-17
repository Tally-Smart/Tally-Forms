import type { FastifyInstance } from 'fastify';
import { requireUser, type SessionUser } from '../auth.js';
import { notificationSectionsFor } from '../addons/state.js';
import { CALLOUT_EVENTS, getPrefs, prefsSchema, savePrefs } from '../callouts/notify.js';
import { HttpError, parse } from '../lib/errors.js';
import { html, raw, type Raw } from '../lib/html.js';
import { pageUser, sendPage } from '../lib/pages.js';
import {
  devices, endpointSchema, ownsSubscription, publicKey, removeSubscription, renewSchema, renewSubscription, saveSubscription, sendTest, subscriptionSchema,
} from '../lib/push.js';
import { adminPage, fmtDateTime } from '../views/layout.js';

/** Where office users find notification settings: the Settings tab. */
export const NOTIFICATIONS_URL = '/admin/settings#notifications';

// Notifications on this phone or computer (v0.1.115): one on/off switch per device for everything, then what
// to be told about: Callouts (everyone, service providers for the callouts they're on) and Tasks (office users,
// while the Tasks add-on is on). The device code is in src/lib/push.ts, the page script in public/assets/admin.js.

/** The notification settings: this device's switch, Callouts and Tasks choices, and your devices. On the Settings tab for office users (Jandre, 2026-12-17); service providers (no Settings tab) get it on its own page. */
export async function notificationsBlock(user: SessionUser): Promise<Raw> {
    const office = !user.isTechnician;
    const [prefs, mine, extra] = await Promise.all([getPrefs(user.id), devices(user.id), notificationSectionsFor(user)]);
    const events = office ? (['new_callout', 'changes'] as const) : (['changes'] as const);
    const body = html`
      <div class="tk-np">
        <section class="card tk-np-device" id="tk-push" data-key="${publicKey() ?? ''}" data-user="${user.id}">
          <h2>This device</h2>
          <p class="tk-np-state" data-state="loading"><span class="tk-np-dot"></span><b data-push-text>Checking…</b></p>
          <p class="hint" data-push-hint></p>
          <div class="tk-np-ios" data-push-ios hidden>
            <p><b>On an iPhone or iPad, notifications only work from the Home Screen icon.</b></p>
            <ol>
              <li>Open this site in <b>Safari</b>.</li>
              <li>Tap the <b>Share</b> button, then <b>Add to Home Screen</b>.</li>
              <li>Open Tally Smart Portal from the new icon, sign in, and come back to this page.</li>
            </ol>
            <p class="hint">Needs iOS 16.4 or later.</p>
          </div>
          <div class="tk-np-actions">
            <button type="button" class="btn btn-primary" data-push-on hidden>Turn on notifications</button>
            <button type="button" class="btn btn-ghost" data-push-test hidden>Send a test</button>
            <button type="button" class="btn btn-ghost" data-push-off hidden>Turn off on this device</button>
          </div>
          <p class="hint tk-np-note">One switch per device for ${office ? 'callouts and tasks' : 'callouts'}. Notifications show who did it and which callout${office ? ' or task' : ''},
            for example “Henk set CO-261217-AB12 to In progress”. Tap one to open it. Notifications stay on when you sign out; use <b>Turn off on this device</b> to stop them.</p>
        </section>

        <form class="card tk-np-prefs" id="callouts" data-api="/api/admin/notifications/callouts" data-method="PUT" data-ok="Saved" data-done="reload">
          <h2>Callouts: notify me when</h2>
          ${events.map(
            (k) => html`<label class="tk-np-check"><input type="checkbox" name="${k}" ${prefs[k] ? 'checked' : ''}><span>${CALLOUT_EVENTS[k].label}<small class="muted">${CALLOUT_EVENTS[k].hint}</small></span></label>`,
          )}
          ${office
            ? html`<label class="tk-np-check"><input type="checkbox" name="only_mine" ${prefs.only_mine ? 'checked' : ''}><span>Only changes on callouts I’m on<small class="muted">Leave it unticked to hear about changes on every callout.</small></span></label>`
            : html`<p class="hint">You hear about the callouts you’re added to.</p>`}
          <hr>
          <label class="tk-np-check"><input type="checkbox" name="muted" ${prefs.muted ? 'checked' : ''}><span><b>Mute all callout notifications</b><small class="muted">On every device, until you untick it.</small></span></label>
          <p class="hint">You’re never notified about something you did yourself. These choices apply to all your devices.</p>
          <p class="form-msg"></p>
          <div><button class="btn btn-ghost" type="submit">Save</button></div>
        </form>

        ${extra.map((s) => raw(s))}

        <section class="card tk-np-list">
          <h2>Your devices</h2>
          ${mine.length
            ? html`<ul class="tk-np-devs">${mine.map(
                (d) => html`<li data-endpoint="${d.endpoint}"><span class="grow"><b>${d.device || 'Device'}</b> <small class="muted" data-this-device hidden>(this one)</small>
                    <small class="muted">On since ${fmtDateTime(d.created_at)}${d.last_ok_at ? ` · last sent ${fmtDateTime(d.last_ok_at)}` : ''}</small>
                    ${d.last_error ? html`<small class="warn-text">Last send failed (${d.last_error}). Turn it off and on again on that device.</small>` : ''}</span>
                  <button class="link danger" data-api="/api/admin/push/unsubscribe" data-body='${JSON.stringify({ endpoint: d.endpoint, reason: 'remove' })}' data-done="reload" data-ok="Removed">Remove</button></li>`,
              )}</ul>`
            : html`<p class="muted">No devices yet. Turn notifications on above, on each phone or computer you use.</p>`}
        </section>
      </div>`;
    return body;
}

export default async function notificationRoutes(app: FastifyInstance) {
  app.get('/admin/notifications', async (req, reply) => {
    const user = pageUser(req, reply);
    if (!user) return;
    if (!user.isTechnician) return reply.redirect(NOTIFICATIONS_URL);
    const body = html`<div class="toolbar"><a class="btn btn-ghost" href="/admin/callouts">← Callouts</a></div>${await notificationsBlock(user)}`;
    return sendPage(reply, adminPage({ title: 'Notifications', active: 'callouts', user, body }));
  });

  app.put('/api/admin/notifications/callouts', async (req) => {
    const user = requireUser(req);
    const p = parse(prefsSchema, req.body ?? {});
    // Service Providers never get new-callout notifications; keep whatever was stored.
    if (user.isTechnician) p.new_callout = (await getPrefs(user.id)).new_callout;
    await savePrefs(user.id, p);
    return { ok: true };
  });

  // Devices. The old /api/admin/tasks/push/* addresses still answer, for pages and service workers loaded
  // before v0.1.115.
  for (const base of ['/api/admin/push', '/api/admin/tasks/push']) {
    app.post(`${base}/subscribe`, async (req) => {
      const user = requireUser(req);
      if (user.viewAs) throw new HttpError(403, 'Not while viewing as another role');
      if (!publicKey()) throw new HttpError(503, 'Notifications are not ready yet. Try again in a minute.');
      await saveSubscription(user.id, parse(subscriptionSchema, req.body));
      return { ok: true };
    });

    // No sign-in needed: the session may have run out on that device. Knowing a device's push address is
    // proof enough that it's that device.
    app.post(`${base}/unsubscribe`, async (req) => {
      const { endpoint, reason } = parse(endpointSchema, req.body);
      await removeSubscription(endpoint, reason, req);
      return { ok: true };
    });

    // The service worker calls this when the browser swaps the device's push address (pushsubscriptionchange).
    // No sign-in needed, same as unsubscribe: it can happen while nobody is signed in, and only that device
    // knows its old address. Without an old address it falls back to whoever is signed in.
    app.post(`${base}/renew`, async (req) => {
      const { oldEndpoint, subscription } = parse(renewSchema, req.body);
      if (oldEndpoint && (await renewSubscription(oldEndpoint, subscription))) return { ok: true, renewed: true };
      const user = req.user;
      if (user && !user.viewAs) {
        await saveSubscription(user.id, { ...subscription, device: '' });
        return { ok: true, renewed: false };
      }
      return { ok: false };
    });

    // Quiet check-in from every backend page on a device where notifications were switched on: tells the page
    // whether the server still has this device for this person, so it can add it back if it was dropped.
    app.post(`${base}/check`, async (req) => {
      const user = requireUser(req);
      const { endpoint } = parse(endpointSchema.pick({ endpoint: true }).partial(), req.body ?? {});
      return { ok: true, key: publicKey(), user: user.id, known: endpoint ? await ownsSubscription(user.id, endpoint) : false };
    });

    app.post(`${base}/test`, async (req) => {
      const user = requireUser(req);
      const n = await sendTest(user.id, user.name.trim().split(/\s+/)[0] ?? '');
      if (!n) throw new HttpError(400, 'No device got it. Turn notifications on for this device first, or check that notifications are allowed for this site.');
      return { ok: true, sent: n };
    });
  }
}
