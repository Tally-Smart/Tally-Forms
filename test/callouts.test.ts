import assert from 'node:assert/strict';
import { test } from 'node:test';
import { callout } from '../src/forms/callout.js';
import { getForm } from '../src/forms/registry.js';
import fs from 'node:fs';
import { technicianMay } from '../src/auth.js';
import { BUTTON_STATUSES, STATUSES, cleanCallout, decodePhoto, detailChanges, detailsSchema, entrySchema, MAX_PHOTOS, statusSchema } from '../src/callouts/model.js';
import * as model from '../src/callouts/model.js';

const PNG_1PX = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

const good = {
  company: 'Acme', contact_name: 'Thandi Mokoena', contact_phone: '082 555 1234', contact_email: 'Thandi@Acme.example',
  site_name: 'Warehouse', site_address: '12 Lever Road', system_type: 'CCTV', urgency: 'Urgent', fault_description: 'Camera 3 is down',
};

test('the callout form is registered with CO references and three urgency levels', () => {
  assert.equal(getForm('callout'), callout);
  assert.equal(callout.prefix, 'CO');
  assert.deepEqual(callout.fields.find((f) => f.name === 'urgency')?.options, ['Low', 'Normal', 'Urgent']);
});

test('a callout is checked like a form, with photos counted', () => {
  const ok = cleanCallout(good, [{ name: 'a.png', data: PNG_1PX }]);
  assert.deepEqual(ok.errors, []);
  assert.equal(ok.photos.length, 1);
  assert.equal(ok.data.photo_count, '1');
  assert.equal(ok.data.contact_email, 'thandi@acme.example');
  const bad = cleanCallout({ ...good, urgency: 'Critical', contact_email: 'nope' }, []);
  assert.equal(bad.errors.length, 2);
  const many = cleanCallout(good, Array.from({ length: MAX_PHOTOS + 1 }, () => ({ data: PNG_1PX })));
  assert.ok(many.errors.some((e) => /No more than/.test(e)));
});

test('photos must really be pictures', () => {
  const svg = `data:image/png;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"></svg>').toString('base64')}`;
  assert.equal(typeof decodePhoto('x.png', svg), 'string');
  assert.equal(typeof decodePhoto('x', 42), 'string');
  const p = decodePhoto('x.png', PNG_1PX);
  assert.ok(typeof p !== 'string' && p.width === 1 && p.mime === 'image/png');
});

test('callouts have the same statuses as Tasks (Jandre, 17 Dec 2026): no Scheduled; Reminder set comes from Remind me', () => {
  assert.deepEqual(Object.values(STATUSES), ['New', 'Acknowledged', 'In progress', 'Feedback required', 'Completed', 'Reminder set']);
  assert.deepEqual(BUTTON_STATUSES.map((s) => STATUSES[s]), ['Acknowledged', 'In progress', 'Feedback required', 'Completed']);
  assert.throws(() => statusSchema.parse({ status: 'scheduled' }));
  assert.throws(() => statusSchema.parse({ status: 'reminder' })); // set by Remind me, not picked
  const sql = fs.readFileSync('migrations/040_callout_task_statuses.sql', 'utf8');
  assert.match(sql, /UPDATE callouts SET status = 'acknowledged' WHERE status = 'scheduled'/);
  assert.ok(technicianMay('PUT', '/api/admin/callouts/11111111-1111-1111-1111-111111111111/reminder'));
  assert.equal(statusSchema.parse({ status: 'acknowledged' }).status, 'acknowledged');
  assert.throws(() => statusSchema.parse({ status: 'cancelled' }));
  assert.throws(() => statusSchema.parse({ status: 'new' })); // New is only the starting state
});

test('callouts never email the client (Jandre, 14 Dec 2026)', () => {
  assert.ok(!('clientMail' in model) && !('emailClient' in model));
  const page = fs.readFileSync('public/forms/callout.html', 'utf8');
  assert.ok(!/email (you|when)/i.test(page), 'the public form must not promise client emails');
  assert.ok(!fs.readFileSync('src/routes/callouts.ts', 'utf8').includes('notify_client'));
});

test('callouts send no team email either (Jandre, 14 Dec 2026: no email in the callout system for now)', () => {
  const src = fs.readFileSync('src/callouts/model.ts', 'utf8');
  const fn = src.slice(src.indexOf('export async function processCallout'), src.indexOf('export const statusSchema'));
  assert.ok(!/emailSubmission|processSubmission|sendMail/.test(fn));
  assert.ok(fn.includes(`email_status = 'off'`));
  assert.ok(fs.readFileSync('src/routes/admin-api.ts', 'utf8').includes(`'Callouts are not emailed.'`));
});

test('visit details are optional and their changes are written in words', () => {
  const none = { scheduled_date: null, scheduled_time: '', technician: '' };
  assert.deepEqual(detailChanges(none, detailsSchema.parse({})), []);
  const ch = detailChanges(none, detailsSchema.parse({ scheduled_date: '2026-12-15', scheduled_time: '09:00', technician: 'Pieter' }));
  assert.match(ch[0], /^Visit set for Tuesday,? 15 December 2026 at 09:00$/);
  assert.equal(ch[1], 'Technician: Pieter');
  assert.throws(() => detailsSchema.parse({ scheduled_time: '25:00' }));
  assert.throws(() => entrySchema.parse({ kind: 'update', body: '  ' }));
  assert.equal(entrySchema.parse({ kind: 'message', body: 'On my way' }).kind, 'message');
});

test('service providers may open callouts and post status/updates/messages, but not visit details or people', () => {
  const id = '0b7c1c2e-1111-4222-8333-444455556666';
  assert.ok(technicianMay('GET', '/admin/callouts'));
  assert.ok(technicianMay('GET', `/admin/callouts/${id}`));
  assert.ok(technicianMay('GET', `/admin/callouts/${id}/photos/${id}`));
  assert.ok(technicianMay('POST', `/api/admin/callouts/${id}/status`));
  assert.ok(technicianMay('POST', `/api/admin/callouts/${id}/entries`));
  assert.ok(!technicianMay('POST', `/api/admin/callouts/${id}/details`));
  assert.ok(!technicianMay('POST', `/api/admin/callouts/${id}/members`));
  // Submission PDFs pass the guard since v0.1.117 (their own Submissions); the route only serves their own.
});

test('job cards: search words are escaped, and service providers may open a linked PDF but not search or link (v0.1.78)', async () => {
  const { searchWords, JOBCARD_FORM } = await import('../src/callouts/jobcards.js');
  assert.equal(JOBCARD_FORM, 'signoff-handover');
  assert.deepEqual(searchWords('  SO-TALQ8250  100%_ '), ['%so-talq8250%', '%100\\%\\_%']);
  assert.deepEqual(searchWords(''), []);
  const id = '0b7c1c2e-1111-4222-8333-444455556666';
  assert.ok(technicianMay('GET', `/admin/callouts/${id}/jobcards/${id}/pdf`));
  assert.ok(!technicianMay('GET', `/api/admin/callouts/${id}/jobcards`));
  assert.ok(!technicianMay('POST', `/api/admin/callouts/${id}/jobcards`));
});
