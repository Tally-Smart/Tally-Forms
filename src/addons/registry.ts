import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { requireStaff, type SessionUser } from '../auth.js';
import { one, query, tx } from '../db.js';
import { audit } from '../lib/audit.js';
import { HttpError } from '../lib/errors.js';
import { html, type Raw } from '../lib/html.js';
import { isAddonEnabled, setAddonEnabled, setAddonTab } from './state.js';
import type { Addon } from './types.js';
import tasks from './tasks/index.js';

// The one place the core plugs add-ons in. To remove an add-on for good: delete its folder and its line in ALL.
// ADDON_<ID>=off in .env leaves it out without touching code (not loaded, no tables made, no tab).

const ALL: Addon[] = [tasks];

const OFF_WORDS = ['off', 'false', '0', 'no', 'removed', 'disabled'];

/** Installed unless .env says ADDON_<ID>=off. */
export function envInstalled(id: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const v = env[`ADDON_${id.toUpperCase()}`];
  return !(v && OFF_WORDS.includes(v.trim().toLowerCase()));
}

export const installedAddons = (): Addon[] => ALL.filter((a) => envInstalled(a.id));

const settingKey = (id: string) => `addon.${id}.enabled`;

/** Run each installed add-on's migrations, load its on/off switch and show its tab. Call after the core migrations. */
export async function startAddons(log: (m: string) => void): Promise<void> {
  for (const a of installedAddons()) {
    await tx(async (c) => {
      await c.query('SELECT pg_advisory_xact_lock(7230102)');
      const done = new Set((await c.query<{ name: string }>(`SELECT name FROM schema_migrations WHERE name LIKE $1`, [`addon:${a.id}/%`])).rows.map((r) => r.name));
      for (const m of a.migrations) {
        const name = `addon:${a.id}/${m.name}`;
        if (done.has(name)) continue;
        log(`Applying add-on migration ${name}`);
        await c.query(m.sql);
        await c.query('INSERT INTO schema_migrations(name) VALUES ($1)', [name]);
      }
    });
    const s = await one<{ value: unknown }>('SELECT value FROM settings WHERE key = $1', [settingKey(a.id)]);
    setAddonEnabled(a.id, s ? s.value === true : true); // on by default when first installed
    if (a.tab) setAddonTab({ id: a.id, href: a.tab.href, label: a.tab.label, icon: a.tab.icon, scripts: a.tab.scripts ?? [], forUser: a.tab.forUser ?? (() => true) });
    if (a.onStart) await a.onStart(log);
    log(`Add-on ${a.name}: ${isAddonEnabled(a.id) ? 'on' : 'switched off'}`);
  }
}

/** Only the developer switches add-ons on and off (Jandre's rule). */
function requireDeveloperOnly(req: FastifyRequest): SessionUser {
  const u = requireStaff(req);
  if (!u.isDeveloper) throw new HttpError(403, 'Only the developer can switch add-ons on or off');
  return u;
}

const toggleSchema = z.object({ enabled: z.union([z.boolean(), z.string()]).transform((v) => v === true || v === 'true' || v === 'on') });

export default async function addonRoutes(app: FastifyInstance) {
  for (const a of installedAddons()) {
    await app.register(async (sub) => {
      // Switched off: every page and API call of the add-on answers "not found". Its data stays.
      sub.addHook('onRequest', async (req, reply) => {
        if (isAddonEnabled(a.id)) return;
        if (req.method === 'GET' && !req.url.startsWith('/api/')) return reply.status(404).type('text/html; charset=utf-8').send(`<h1>Not found</h1><p>${a.name} is switched off. <a href="/admin">Back</a></p>`);
        return reply.status(404).send({ error: `${a.name} is switched off` });
      });
      await a.routes(sub);
    });
  }

  app.post<{ Params: { id: string } }>('/api/admin/addons/:id', async (req) => {
    requireDeveloperOnly(req);
    const a = installedAddons().find((x) => x.id === req.params.id);
    if (!a) throw new HttpError(404, 'No such add-on');
    const r = toggleSchema.safeParse(req.body ?? {});
    if (!r.success) throw new HttpError(400, 'Say whether to switch it on or off');
    const on = r.data.enabled;
    await query(
      `INSERT INTO settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
      [settingKey(a.id), JSON.stringify(on)],
    );
    setAddonEnabled(a.id, on);
    await audit(req, { action: `addon.${on ? 'on' : 'off'}`, summary: `Switched the ${a.name} add-on ${on ? 'on' : 'off'}` });
    return { ok: true, enabled: on };
  });
}

/** Settings > Add-ons card. Only the developer sees it. */
export function addonSettingsCard(user: SessionUser): Raw | '' {
  if (!user.isDeveloper || user.isTechnician) return '';
  const list = installedAddons();
  if (!list.length) return '';
  return html`<section class="card narrow">
    <h2>Add-ons</h2>
    <p class="hint">Extra parts of the program that can be switched off without affecting anything else. Switching one off hides it for everyone straight away; nothing is deleted and it all comes back when you switch it on again. Only you (the developer) see this card.</p>
    ${list.map((a) => {
      const on = isAddonEnabled(a.id);
      return html`<div class="addon-row">
        <div class="addon-text"><b>${a.name}</b> <span class="pill ${on ? 'ok' : ''}">${on ? 'On' : 'Off'}</span><small class="muted">${a.description}</small></div>
        <button type="button" class="btn ${on ? 'btn-ghost' : 'btn-primary'}" data-api="/api/admin/addons/${a.id}" data-body='${JSON.stringify({ enabled: !on })}'
          ${on ? html`data-confirm="Switch ${a.name} off for everyone? Nothing is deleted."` : ''} data-done="reload" data-ok="${a.name} switched ${on ? 'off' : 'on'}">Switch ${on ? 'off' : 'on'}</button>
      </div>`;
    })}
  </section>`;
}
