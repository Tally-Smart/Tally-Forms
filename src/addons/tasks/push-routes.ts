import type { FastifyInstance } from 'fastify';
import { requireStaff } from '../../auth.js';
import { html } from '../../lib/html.js';
import { setNotificationSection } from '../state.js';
import { parse } from './model.js';
import { DEADLINE_HOUR, EVENTS, getPrefs, prefsSchema, savePrefs, type PushEvent } from './push.js';

// Which task events to be told about. Shown as the Tasks part of the notification settings (Settings tab, /admin/settings),
// which since v0.1.115 is in the core with the device on/off switch (shared with Callouts).

export default async function pushRoutes(app: FastifyInstance) {
  setNotificationSection('tasks', async (user) => {
    const prefs = await getPrefs(user.id);
    return String(html`<form class="card tk-np-prefs" id="tasks" data-api="/api/admin/tasks/push/prefs" data-method="PUT" data-ok="Saved" data-done="reload">
      <h2>Tasks: notify me when</h2>
      ${(Object.keys(EVENTS) as PushEvent[]).map(
        (k) => html`<label class="tk-np-check"><input type="checkbox" name="${k}" ${prefs[k] ? 'checked' : ''}><span>${EVENTS[k].label}${EVENTS[k].hint ? html`<small class="muted">${EVENTS[k].hint.replace('06:00', `${String(DEADLINE_HOUR).padStart(2, '0')}:00`)}</small>` : ''}</span></label>`,
      )}
      <hr>
      <label class="tk-np-check"><input type="checkbox" name="muted" ${prefs.muted ? 'checked' : ''}><span><b>Mute all task notifications</b><small class="muted">On every device, until you untick it.</small></span></label>
      <p class="hint">Private to-dos never send notifications, and you’re never notified about something you did yourself. These choices apply to all your devices.</p>
      <p class="form-msg"></p>
      <div><button class="btn btn-ghost" type="submit">Save</button></div>
    </form>`);
  });

  // The old address of the page: it now lives in the core, with Callouts.
  app.get('/admin/tasks/notifications', async (_req, reply) => reply.redirect('/admin/settings#notifications'));

  app.put('/api/admin/tasks/push/prefs', async (req) => {
    const user = requireStaff(req);
    await savePrefs(user.id, parse(prefsSchema, req.body ?? {}));
    return { ok: true };
  });
}
