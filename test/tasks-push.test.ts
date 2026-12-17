import assert from 'node:assert/strict';
import { test } from 'node:test';
import { REMOVE_SQL, migrations } from '../src/addons/tasks/migrations.js';
import { DEFAULT_PREFS, DEADLINE_HOUR, EVENTS, detailed, payloadFor, prefsSchema, wanted } from '../src/addons/tasks/push.js';
import { subscriptionSchema } from '../src/lib/push.js';

const A = '11111111-1111-1111-1111-111111111111';
const B = '22222222-2222-2222-2222-222222222222';
const C = '33333333-3333-3333-3333-333333333333';

test('fallback wording without task details: no title or names, and it links to the task', () => {
  const p = payloadFor('assigned', 'abc-123', { number: 12, title: 'Replace NVR', actor: 'Chris' }).generic;
  assert.equal(p.title, 'Tally Smart Portal');
  assert.equal(p.body, 'You have a new task');
  assert.equal(p.url, '/admin/tasks/abc-123');
  assert.equal(p.tag, 'task-abc-123');
  assert.doesNotMatch(JSON.stringify(p), /Chris|NVR|TK-0012/);
});

test('detailed wording says who, which task, and what they wrote', () => {
  const c = { number: 12, title: 'Replace NVR at Site X', actor: 'Chris', deadline: '2026-12-12', priority: 'high' };
  const a = payloadFor('assigned', 't', c).detailed;
  assert.equal(a.title, 'New task from Chris');
  assert.equal(a.body, 'TK-0012 · Replace NVR at Site X\nHigh priority · Due Sat 12 Dec');
  assert.equal(detailed('assigned', { ...c, reassigned: true }).title, 'Chris reassigned a task to you');
  assert.equal(detailed('invited', c).title, 'Chris invited you to a task');
  const m = detailed('comment', { ...c, preview: 'On my way,\n  be there at 10' });
  assert.equal(m.title, 'Chris · TK-0012 Replace NVR at Site X');
  assert.equal(m.body, 'On my way, be there at 10');
  assert.ok(detailed('comment', { ...c, preview: 'x'.repeat(500) }).body.length <= 160);
  assert.equal(detailed('status', { ...c, status: 'completed' }).title, 'Chris set TK-0012 to Completed');
  assert.equal(detailed('deadline', c).title, 'Due tomorrow: TK-0012');
  assert.match(detailed('overdue', c).body, /Was due Sat 12 Dec/);
  assert.equal(detailed('test', { firstName: 'Jandre' }).title, 'Hi Jandre');
});

test('all five events exist and are on by default; deadline check is at 06:00', () => {
  assert.deepEqual(Object.keys(EVENTS), ['assigned', 'invited', 'comment', 'status', 'deadline', 'reminder']);
  for (const k of Object.keys(EVENTS)) assert.equal(DEFAULT_PREFS[k as keyof typeof EVENTS], true);
  assert.equal(DEFAULT_PREFS.muted, false);
  assert.equal(DEADLINE_HOUR, 6);
});

test('never notify the person who did it, muted people, or people who switched that event off', () => {
  const people = [
    { id: A, prefs: { ...DEFAULT_PREFS } },
    { id: B, prefs: { ...DEFAULT_PREFS, comment: false } },
    { id: C, prefs: { ...DEFAULT_PREFS, muted: true } },
  ];
  assert.deepEqual(wanted(people, 'comment', A), []);
  assert.deepEqual(wanted(people, 'assigned', A), [B]);
  assert.deepEqual(wanted(people, 'assigned', null), [A, B]);
});

test('the settings form: unticked boxes arrive missing and mean off', () => {
  const p = prefsSchema.parse({ assigned: 'on', deadline: 'on' });
  assert.deepEqual(p, { muted: false, assigned: true, invited: false, comment: false, status: false, deadline: true, reminder: false });
});

test('only real https push addresses are accepted', () => {
  const keys = { p256dh: 'B'.repeat(80), auth: 'x'.repeat(16) };
  assert.equal(subscriptionSchema.safeParse({ endpoint: 'https://fcm.googleapis.com/fcm/send/abc', keys }).success, true);
  assert.equal(subscriptionSchema.safeParse({ endpoint: 'http://evil.example/abc', keys }).success, false);
  assert.equal(subscriptionSchema.safeParse({ endpoint: 'https://web.push.apple.com/abc', keys: { p256dh: '', auth: '' } }).success, false);
});

test('push tables belong to the add-on and the remove script drops them and the keys', () => {
  const m = migrations.find((x) => x.name === '002_push');
  assert.ok(m);
  assert.match(REMOVE_SQL, /tasks_push_subscriptions/);
  assert.match(REMOVE_SQL, /tasks_push_prefs/);
  assert.match(REMOVE_SQL, /addon\.tasks\.%/);
});

test('service worker: a push always shows a notification, and tapping it opens only a page on this site', async () => {
  const { SERVICE_WORKER } = await import('../src/routes/app-install.js');
  const vm = await import('node:vm');
  const handlers: Record<string, (e: unknown) => void> = {};
  const shown: { title: string; opts: { body: string; tag?: string; data: { url: string } } }[] = [];
  const opened: string[] = [];
  const self = {
    location: { origin: 'https://forms.example' },
    addEventListener: (n: string, f: (e: unknown) => void) => { handlers[n] = f; },
    registration: { showNotification: async (title: string, opts: never) => { shown.push({ title, opts }); } },
    clients: { matchAll: async () => [], openWindow: async (u: string) => { opened.push(u); } },
  };
  vm.runInNewContext(SERVICE_WORKER, { self, caches: {}, fetch, URL, Response });
  const run = async (name: string, ev: Record<string, unknown>) => {
    let p: Promise<unknown> = Promise.resolve();
    handlers[name]!({ ...ev, waitUntil: (x: Promise<unknown>) => { p = x; } });
    await p;
  };
  await run('push', { data: { json: () => payloadFor('assigned', 't1').generic } });
  assert.equal(shown[0].title, 'Tally Smart Portal');
  assert.equal(shown[0].opts.body, 'You have a new task');
  assert.equal(shown[0].opts.tag, 'task-t1');
  await run('push', { data: { json: () => ({ url: 'https://evil.example/x' }) } });
  assert.equal(shown[1].opts.data.url, '/admin', 'links to other sites are dropped');
  await run('notificationclick', { notification: { close() {}, data: shown[0].opts.data } });
  assert.deepEqual(opened, ['https://forms.example/admin/tasks/t1']);
});

test('reminder notification names the task and who set it', () => {
  const p = payloadFor('reminder', 'abc', { number: 26, title: 'Hello Eugene', actor: 'SuperMan' });
  assert.equal(p.detailed.title, 'Reminder: TK-0026');
  assert.equal(p.detailed.body, 'Hello Eugene\nSet by SuperMan');
  assert.equal(p.detailed.url, '/admin/tasks/abc');
});

test('v0.1.113: the service worker reports a renewed push address, and signing out no longer switches notifications off', async () => {
  const { SERVICE_WORKER } = await import('../src/routes/app-install.js');
  assert.match(SERVICE_WORKER, /addEventListener\('pushsubscriptionchange'/);
  assert.match(SERVICE_WORKER, /\/api\/admin\/push\/renew/);
  const { TASKS_JS } = await import('../src/addons/tasks/assets.js');
  // The client script lives in a template string: make sure it still parses.
  assert.doesNotThrow(() => new Function(TASKS_JS));
  // v0.1.115: the device switch moved to the core script, loaded on every backend page.
  const { readFile } = await import('node:fs/promises');
  const PUSH_JS = await readFile(new URL('../public/assets/push.js', import.meta.url), 'utf8');
  assert.doesNotMatch(PUSH_JS, /api\/auth\/logout/);
  assert.match(PUSH_JS, /\/api\/admin\/push\/check/);
  assert.doesNotThrow(() => new Function(PUSH_JS));
});

test('removal reasons: Sign out is not one of them any more', async () => {
  const { REMOVAL_REASONS, endpointSchema, renewSchema } = await import('../src/lib/push.js');
  assert.deepEqual(Object.keys(REMOVAL_REASONS), ['off', 'remove', 'gone']);
  assert.equal(endpointSchema.parse({ endpoint: 'https://x' }).reason, 'off');
  assert.throws(() => endpointSchema.parse({ endpoint: 'https://x', reason: 'signout' }));
  const keys = { p256dh: 'B'.repeat(80), auth: 'x'.repeat(16) };
  assert.equal(renewSchema.parse({ oldEndpoint: null, subscription: { endpoint: 'https://push.example/new', keys } }).subscription.endpoint, 'https://push.example/new');
  assert.throws(() => renewSchema.parse({ oldEndpoint: 'https://a', subscription: { endpoint: 'http://insecure', keys } }));
});
