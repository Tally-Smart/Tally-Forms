import assert from 'node:assert/strict';
import { test } from 'node:test';
import { REMOVE_SQL, migrations } from '../src/addons/tasks/migrations.js';
import { DEFAULT_PREFS, DEADLINE_HOUR, EVENTS, WORDING, payloadFor, prefsSchema, subscriptionSchema, wanted } from '../src/addons/tasks/push.js';

const A = '11111111-1111-1111-1111-111111111111';
const B = '22222222-2222-2222-2222-222222222222';
const C = '33333333-3333-3333-3333-333333333333';

test('lock-screen wording is generic: no task title or names, and it links to the task', () => {
  const p = payloadFor('assigned', 'abc-123');
  assert.equal(p.title, 'Tally Forms');
  assert.equal(p.body, 'You have a new task');
  assert.equal(p.url, '/admin/tasks/abc-123');
  assert.equal(p.tag, 'task-abc-123');
  for (const w of Object.values(WORDING)) assert.ok(w.length < 70, w);
});

test('all five events exist and are on by default; deadline check is at 06:00', () => {
  assert.deepEqual(Object.keys(EVENTS), ['assigned', 'invited', 'comment', 'status', 'deadline']);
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
  assert.deepEqual(p, { muted: false, assigned: true, invited: false, comment: false, status: false, deadline: true });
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
  await run('push', { data: { json: () => payloadFor('assigned', 't1') } });
  assert.equal(shown[0].title, 'Tally Forms');
  assert.equal(shown[0].opts.body, 'You have a new task');
  assert.equal(shown[0].opts.tag, 'task-t1');
  await run('push', { data: { json: () => ({ url: 'https://evil.example/x' }) } });
  assert.equal(shown[1].opts.data.url, '/admin', 'links to other sites are dropped');
  await run('notificationclick', { notification: { close() {}, data: shown[0].opts.data } });
  assert.deepEqual(opened, ['https://forms.example/admin/tasks/t1']);
});
