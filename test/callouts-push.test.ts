import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { technicianMay } from '../src/auth.js';
import { CALLOUT_EVENTS, DEFAULT_PREFS, calloutPayload, prefsSchema } from '../src/callouts/notify.js';
import { unreadSql } from '../src/callouts/model.js';

const ID = '11111111-1111-1111-1111-111111111111';
const ctx = { reference: 'CO-261217-AB12', company: 'Acme Mall', site: 'North entrance', urgency: 'Urgent', system: 'CCTV', problem: 'Camera 4 offline since this morning', actor: 'Henk Wesseloo' };

test('v0.1.115 callout notifications: who did what, on which callout, and tapping opens it', () => {
  const n = calloutPayload('new', ID, { ...ctx, actor: undefined });
  assert.equal(n.title, 'New callout (Urgent) · CO-261217-AB12');
  assert.equal(n.body, 'Acme Mall · North entrance\nCCTV: Camera 4 offline since this morning');
  assert.equal(n.url, `/admin/callouts/${ID}`);
  assert.equal(n.tag, `callout-${ID}`);
  assert.equal(calloutPayload('new', ID, { ...ctx, urgency: 'Normal' }).title, 'New callout · CO-261217-AB12');
  assert.equal(calloutPayload('status', ID, { ...ctx, status: 'in_progress' }).title, 'Henk Wesseloo set CO-261217-AB12 to In progress');
  assert.equal(calloutPayload('message', ID, { ...ctx, text: 'On my way,\n  there at 10' }).body, 'On my way, there at 10');
  assert.equal(calloutPayload('update', ID, { ...ctx, text: 'x' }).title, 'Henk Wesseloo · update on CO-261217-AB12');
  assert.ok(calloutPayload('message', ID, { ...ctx, text: 'x'.repeat(500) }).body.length <= 160);
  assert.equal(calloutPayload('details', ID, { ...ctx, text: 'Visit set for Friday' }).title, 'Henk Wesseloo changed the visit on CO-261217-AB12');
  assert.equal(calloutPayload('people', ID, { ...ctx, text: 'Cobus' }).title, 'Henk Wesseloo added Cobus to CO-261217-AB12');
  assert.equal(calloutPayload('people', ID, { ...ctx, text: 'Cobus', you: true }).title, 'Henk Wesseloo added you to CO-261217-AB12');
  assert.equal(calloutPayload('people', ID, { ...ctx, text: 'Cobus', removed: true }).title, 'Henk Wesseloo removed Cobus from CO-261217-AB12');
  assert.equal(calloutPayload('jobcard', ID, { ...ctx, text: 'SO-TALQ8250-01' }).title, 'Henk Wesseloo linked job card SO-TALQ8250-01 to CO-261217-AB12');
});

test('callout notification choices: all on by default; unticked boxes mean off', () => {
  assert.deepEqual(Object.keys(CALLOUT_EVENTS), ['new_callout', 'changes']);
  assert.deepEqual(DEFAULT_PREFS, { muted: false, new_callout: true, changes: true, only_mine: false });
  assert.deepEqual(prefsSchema.parse({ changes: 'on' }), { muted: false, new_callout: false, changes: true, only_mine: false });
});

test('service providers can use notifications and see the count, but not Tasks choices', () => {
  assert.equal(technicianMay('GET', '/admin/notifications'), true);
  assert.equal(technicianMay('GET', '/admin/settings'), true); // the Settings tab, same as office users (v0.1.119)
  assert.equal(technicianMay('GET', '/api/admin/callouts/badge'), true);
  for (const p of ['subscribe', 'unsubscribe', 'renew', 'check', 'test']) assert.equal(technicianMay('POST', `/api/admin/push/${p}`), true, p);
  assert.equal(technicianMay('PUT', '/api/admin/notifications/callouts'), true);
  assert.equal(technicianMay('PUT', '/api/admin/tasks/push/prefs'), false);
  assert.equal(technicianMay('GET', '/admin/tasks'), false);
});

test('the count only looks at what other people did, after I last opened it, from v0.1.115 on', () => {
  const sql = unreadSql('$1');
  assert.match(sql, /author_id IS DISTINCT FROM \$1/);
  assert.match(sql, /callout_reads/);
  assert.match(sql, /callouts\.reads_since/);
});

test('migration 039: devices and keys carry over from Tasks; the old table is kept for a rollback', async () => {
  const sql = await readFile(new URL('../migrations/039_push_and_callout_reads.sql', import.meta.url), 'utf8');
  assert.match(sql, /INSERT INTO push_subscriptions[\s\S]*FROM tasks_push_subscriptions/);
  assert.match(sql, /'push\.vapid', value FROM settings WHERE key = 'addon\.tasks\.vapid'/);
  assert.doesNotMatch(sql, /DROP TABLE/i);
  const { REMOVE_SQL } = await import('../src/addons/tasks/migrations.js');
  assert.doesNotMatch(REMOVE_SQL, /\bpush_subscriptions|push\.vapid/, 'removing Tasks must not remove the core devices or keys');
});
