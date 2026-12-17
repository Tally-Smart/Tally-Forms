import webpush from 'web-push';
import { z } from 'zod';
import type { FastifyRequest } from 'fastify';
import { config } from '../config.js';
import { one, query, tx } from '../db.js';
import { audit } from './audit.js';

// Push notifications on phones and computers, the free browser "Web Push" standard: no Firebase, no Apple
// account. The server signs each message with its own key pair (VAPID), made once at first start and kept in
// the settings table. Part of the core since v0.1.115 (Callouts use it, and service providers get them too);
// it started in the Tasks add-on, which now only keeps its own choices (which task events) and wording.
//
// One device list for everything: switching notifications on once covers tasks and callouts.
// Signing out keeps notifications on for that device (Jandre, v0.1.113). Only "Turn off on this device" or
// Remove in Your devices stops them.

export interface Payload {
  title: string;
  body: string;
  url: string;
  tag: string;
}

export const clip = (s: string, n: number) => {
  const t = s.replace(/\s+/g, ' ').trim();
  return t.length > n ? `${t.slice(0, n - 1).trimEnd()}…` : t;
};

// ------------------------------------------------------------------ keys

/** Copied from the old Tasks key (addon.tasks.vapid) by migration 039, so devices already switched on keep working. */
const KEY_SETTING = 'push.vapid';
let keys: { publicKey: string; privateKey: string } | null = null;

export async function initPush(log: (m: string) => void): Promise<void> {
  const row = await one<{ value: { publicKey: string; privateKey: string } }>('SELECT value FROM settings WHERE key = $1', [KEY_SETTING]);
  if (row?.value?.publicKey && row.value.privateKey) keys = row.value;
  else {
    const made = webpush.generateVAPIDKeys();
    // ON CONFLICT DO NOTHING + read back: if two starts race, both end up with the same keys.
    await query(`INSERT INTO settings (key, value) VALUES ($1, $2::jsonb) ON CONFLICT (key) DO NOTHING`, [KEY_SETTING, JSON.stringify(made)]);
    keys = (await one<{ value: typeof made }>('SELECT value FROM settings WHERE key = $1', [KEY_SETTING]))!.value;
    log('Made the push notification keys');
  }
  // Apple needs a mailto: or https: contact. PUBLIC_URL is https on the live site.
  const subject = /^https:\/\//.test(config.publicUrl) ? config.publicUrl : 'mailto:noreply@tallysmart.co.za';
  webpush.setVapidDetails(subject, keys.publicKey, keys.privateKey);
}

export const publicKey = (): string | null => keys?.publicKey ?? null;

// ------------------------------------------------------------------ devices

export const subscriptionSchema = z.object({
  endpoint: z.string().url().max(1000).refine((u) => u.startsWith('https://'), 'Not a push address'),
  keys: z.object({ p256dh: z.string().min(10).max(200), auth: z.string().min(4).max(100) }),
  device: z.string().max(120).optional().default(''),
});
export const endpointSchema = z.object({ endpoint: z.string().max(1000), reason: z.enum(['off', 'remove']).optional().default('off') });

export async function saveSubscription(userId: string, s: z.infer<typeof subscriptionSchema>): Promise<void> {
  await query(
    `INSERT INTO push_subscriptions (endpoint, user_id, p256dh, auth, device) VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (endpoint) DO UPDATE SET user_id = EXCLUDED.user_id, p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth, device = EXCLUDED.device,
       created_at = CASE WHEN push_subscriptions.user_id = EXCLUDED.user_id THEN push_subscriptions.created_at ELSE now() END, last_error = NULL`,
    [s.endpoint, userId, s.keys.p256dh, s.keys.auth, s.device],
  );
}

/** Why a device stopped getting notifications. Written to the audit log so we can tell next time. */
export const REMOVAL_REASONS = {
  off: 'turned notifications off on that device',
  remove: 'pressed Remove in Your devices',
  gone: 'the browser’s push service said the device is gone',
} as const;
export type RemovalReason = keyof typeof REMOVAL_REASONS;

export async function removeSubscription(endpoint: string, reason: RemovalReason, req: FastifyRequest | null = null, detail?: Record<string, unknown>): Promise<void> {
  const row = await one<{ device: string; name: string }>(
    `DELETE FROM push_subscriptions s USING users u WHERE s.endpoint = $1 AND u.id = s.user_id RETURNING s.device, u.name`,
    [endpoint],
  );
  if (!row) return;
  await audit(req, {
    action: 'push.removed',
    summary: `Notifications stopped for ${row.name} on ${row.device || 'a device'}: ${REMOVAL_REASONS[reason]}`,
    detail: { device: row.device, reason, ...detail },
  }).catch(() => {});
}

export const renewSchema = z.object({
  oldEndpoint: z.string().max(1000).nullable().optional(),
  subscription: subscriptionSchema.omit({ device: true }),
});

/**
 * The browser swapped this device's push address for a new one (it does this now and then by itself).
 * The service worker reports it here. Knowing the old address is proof it's the same device.
 * Moves the device row to the new address, keeping whose it is and its name. Returns false when the old
 * address is unknown (already removed); the page re-adds the device next time it's opened.
 */
export async function renewSubscription(oldEndpoint: string, s: z.infer<typeof renewSchema>['subscription']): Promise<boolean> {
  if (oldEndpoint === s.endpoint) {
    const r = await query('UPDATE push_subscriptions SET p256dh = $2, auth = $3, last_error = NULL WHERE endpoint = $1', [s.endpoint, s.keys.p256dh, s.keys.auth]);
    return (r.rowCount ?? 0) > 0;
  }
  return tx(async (db) => {
    const old = await one<{ user_id: string; device: string }>('DELETE FROM push_subscriptions WHERE endpoint = $1 RETURNING user_id, device', [oldEndpoint], db);
    if (!old) return false;
    await query(
      `INSERT INTO push_subscriptions (endpoint, user_id, p256dh, auth, device) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (endpoint) DO UPDATE SET user_id = EXCLUDED.user_id, p256dh = EXCLUDED.p256dh, auth = EXCLUDED.auth, device = EXCLUDED.device, last_error = NULL`,
      [s.endpoint, old.user_id, s.keys.p256dh, s.keys.auth, old.device],
      db,
    );
    return true;
  });
}

/** Does this push address belong to this person? Used by the page's quiet check-in. */
export async function ownsSubscription(userId: string, endpoint: string): Promise<boolean> {
  return !!(await one('SELECT 1 FROM push_subscriptions WHERE endpoint = $1 AND user_id = $2', [endpoint, userId]));
}

export async function devices(userId: string) {
  return (await query<{ endpoint: string; device: string; created_at: Date; last_ok_at: Date | null; last_error: string | null }>(
    'SELECT endpoint, device, created_at, last_ok_at, last_error FROM push_subscriptions WHERE user_id = $1 ORDER BY created_at',
    [userId],
  )).rows;
}

// ------------------------------------------------------------------ sending

export interface Device {
  endpoint: string;
  p256dh: string;
  auth: string;
  user_id: string;
}

type Sender = (sub: webpush.PushSubscription, body: string, opts: webpush.RequestOptions) => Promise<{ statusCode: number }>;
const sender: Sender = (sub, body, opts) => webpush.sendNotification(sub, body, opts);

export const ready = (): boolean => !!keys;

/**
 * Send one notification to these devices. Never throws: a notification failing must never break saving.
 * A device the push service says is gone (404/410) is forgotten.
 */
export async function deliver(rows: Device[], p: Payload): Promise<number> {
  if (!keys || !rows.length) return 0;
  let sent = 0;
  const body = JSON.stringify(p);
  await Promise.all(
    rows.map(async (r) => {
      try {
        await sender({ endpoint: r.endpoint, keys: { p256dh: r.p256dh, auth: r.auth } }, body, { TTL: 24 * 3600, urgency: 'high', topic: p.tag.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32), timeout: 10_000 });
        sent++;
        await query('UPDATE push_subscriptions SET last_ok_at = now(), last_error = NULL WHERE endpoint = $1', [r.endpoint]).catch(() => {});
      } catch (err) {
        const code = (err as { statusCode?: number }).statusCode;
        if (code === 404 || code === 410) await removeSubscription(r.endpoint, 'gone', null, { status: code, response: String((err as { body?: unknown }).body ?? '').slice(0, 200) }).catch(() => {});
        else await query('UPDATE push_subscriptions SET last_error = $2 WHERE endpoint = $1', [r.endpoint, String(code ?? (err as Error).message).slice(0, 200)]).catch(() => {});
      }
    }),
  );
  return sent;
}

/** A test notification to every device of one person. */
export async function sendTest(userId: string, firstName: string): Promise<number> {
  try {
    const rows = (await query<Device>('SELECT endpoint, p256dh, auth, user_id FROM push_subscriptions WHERE user_id = $1', [userId])).rows;
    return await deliver(rows, { title: firstName ? `Hi ${firstName}` : 'Tally Smart Portal', body: 'Notifications work on this device.', url: '/admin/notifications', tag: 'push-test' });
  } catch {
    return 0;
  }
}
