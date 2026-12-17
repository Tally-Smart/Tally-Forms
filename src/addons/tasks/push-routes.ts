import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { requireStaff, type SessionUser } from '../../auth.js';
import { HttpError } from '../../lib/errors.js';
import { html } from '../../lib/html.js';
import { adminPage, fmtDateTime } from '../../views/layout.js';
import { parse } from './model.js';
import {
  DEADLINE_HOUR, EVENTS, devices, endpointSchema, getPrefs, ownsSubscription, payloadFor, prefsSchema, publicKey, removeSubscription, renewSchema,
  renewSubscription, saveSubscription, savePrefs, sendTo, subscriptionSchema, type PushEvent,
} from './push.js';

// Tasks > Notifications: switch push notifications on for this phone/computer, choose which events, see devices.

const CSS = html`<link rel="stylesheet" href="/addons/tasks/tasks.css?v=3">`;

export default async function pushRoutes(
  app: FastifyInstance,
  pageUser: (req: FastifyRequest, reply: FastifyReply) => SessionUser | null,
  send: (reply: FastifyReply, page: string) => unknown,
) {
  app.get('/admin/tasks/notifications', async (req, reply) => {
    const user = pageUser(req, reply);
    if (!user) return;
    const [prefs, mine] = await Promise.all([getPrefs(user.id), devices(user.id)]);
    const body = html`${CSS}
      <div class="toolbar"><a class="btn btn-ghost" href="/admin/tasks">← Tasks</a></div>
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
          <p class="hint tk-np-note">Notifications show who it’s from and the task, for example “New task from Chris · TK-0012 · Replace NVR at Site X”.
            Tap a notification to open the task. Notifications stay on when you sign out; use <b>Turn off on this device</b> to stop them.</p>
        </section>

        <form class="card tk-np-prefs" data-api="/api/admin/tasks/push/prefs" data-method="PUT" data-ok="Saved" data-done="reload">
          <h2>Notify me when</h2>
          ${(Object.keys(EVENTS) as PushEvent[]).map(
            (k) => html`<label class="tk-np-check"><input type="checkbox" name="${k}" ${prefs[k] ? 'checked' : ''}><span>${EVENTS[k].label}${EVENTS[k].hint ? html`<small class="muted">${EVENTS[k].hint.replace('06:00', `${String(DEADLINE_HOUR).padStart(2, '0')}:00`)}</small>` : ''}</span></label>`,
          )}
          <hr>
          <label class="tk-np-check"><input type="checkbox" name="muted" ${prefs.muted ? 'checked' : ''}><span><b>Mute all task notifications</b><small class="muted">On every device, until you untick it.</small></span></label>
          <p class="hint">Private to-dos never send notifications, and you’re never notified about something you did yourself. These choices apply to all your devices.</p>
          <p class="form-msg"></p>
          <div><button class="btn btn-ghost" type="submit">Save</button></div>
        </form>

        <section class="card tk-np-list">
          <h2>Your devices</h2>
          ${mine.length
            ? html`<ul class="tk-np-devs">${mine.map(
                (d) => html`<li data-endpoint="${d.endpoint}"><span class="grow"><b>${d.device || 'Device'}</b> <small class="muted" data-this-device hidden>(this one)</small>
                    <small class="muted">On since ${fmtDateTime(d.created_at)}${d.last_ok_at ? ` · last sent ${fmtDateTime(d.last_ok_at)}` : ''}</small>
                    ${d.last_error ? html`<small class="warn-text">Last send failed (${d.last_error}). Turn it off and on again on that device.</small>` : ''}</span>
                  <button class="link danger" data-api="/api/admin/tasks/push/unsubscribe" data-body='${JSON.stringify({ endpoint: d.endpoint, reason: 'remove' })}' data-done="reload" data-ok="Removed">Remove</button></li>`,
              )}</ul>`
            : html`<p class="muted">No devices yet. Turn notifications on above, on each phone or computer you use.</p>`}
        </section>
      </div>`;
    return send(reply, adminPage({ title: 'Notifications', kicker: 'Tasks', active: 'tasks', user, body }));
  });

  app.post('/api/admin/tasks/push/subscribe', async (req) => {
    const user = requireStaff(req);
    if (user.isTechnician) throw new HttpError(403, 'Tasks are for office users');
    if (!publicKey()) throw new HttpError(503, 'Notifications are not ready yet. Try again in a minute.');
    await saveSubscription(user.id, parse(subscriptionSchema, req.body));
    return { ok: true };
  });

  // No sign-in needed: the session may have run out on that device. Knowing a device's push address is
  // proof enough that it's that device.
  app.post('/api/admin/tasks/push/unsubscribe', async (req) => {
    const { endpoint, reason } = parse(endpointSchema, req.body);
    await removeSubscription(endpoint, reason, req);
    return { ok: true };
  });

  // The service worker calls this when the browser swaps the device's push address (pushsubscriptionchange).
  // No sign-in needed, same as unsubscribe: it can happen while nobody is signed in, and only that device
  // knows its old address. Without an old address it falls back to whoever is signed in.
  app.post('/api/admin/tasks/push/renew', async (req) => {
    const { oldEndpoint, subscription } = parse(renewSchema, req.body);
    if (oldEndpoint && (await renewSubscription(oldEndpoint, subscription))) return { ok: true, renewed: true };
    const user = req.user;
    if (user && !user.isTechnician && !user.viewAs) {
      await saveSubscription(user.id, { ...subscription, device: '' });
      return { ok: true, renewed: false };
    }
    return { ok: false };
  });

  // Quiet check-in from every backend page on a device where notifications were switched on: tells the page
  // whether the server still has this device for this person, so it can add it back if it was dropped.
  app.post('/api/admin/tasks/push/check', async (req) => {
    const user = requireStaff(req);
    const { endpoint } = parse(endpointSchema.pick({ endpoint: true }).partial(), req.body ?? {});
    return { ok: true, key: publicKey(), user: user.id, known: endpoint ? await ownsSubscription(user.id, endpoint) : false };
  });

  app.put('/api/admin/tasks/push/prefs', async (req) => {
    const user = requireStaff(req);
    await savePrefs(user.id, parse(prefsSchema, req.body ?? {}));
    return { ok: true };
  });

  app.post('/api/admin/tasks/push/test', async (req) => {
    const user = requireStaff(req);
    const n = await sendTo([user.id], 'test', payloadFor('test', undefined, { firstName: user.name.trim().split(/\s+/)[0] }));
    if (!n) throw new HttpError(400, 'No device got it. Turn notifications on for this device first, or check that notifications are allowed for this site.');
    return { ok: true, sent: n };
  });
}
