import type { FastifyInstance } from 'fastify';
import { one, tx } from '../db.js';
import { isAddonEnabled, setAddonEnabled, setAddonTab } from './state.js';
import type { Addon } from './types.js';
import tasks from './tasks/index.js';

// The one place the core plugs add-ons in. To remove an add-on for good: delete its folder and its line in ALL.
// ADDON_<ID>=off in .env leaves it out without touching code (not loaded, no tables made, no tab).
// That is the on/off switch: add-ons are switched in development, not from the portal (Jandre, v0.1.119:
// the Settings > Add-ons card and its API were removed). An old addon.<id>.enabled setting is still read.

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
    if (a.tab) setAddonTab({ id: a.id, href: a.tab.href, label: a.tab.label, icon: a.tab.icon, scripts: a.tab.scripts ?? [], forUser: a.tab.forUser ?? (() => true), inPortal: a.tab.inPortal === true });
    if (a.onStart) await a.onStart(log);
    log(`Add-on ${a.name}: ${isAddonEnabled(a.id) ? 'on' : 'switched off'}`);
  }
}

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
}

