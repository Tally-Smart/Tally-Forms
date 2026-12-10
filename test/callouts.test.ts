import assert from 'node:assert/strict';
import { test } from 'node:test';
import { callout } from '../src/forms/callout.js';
import { getForm } from '../src/forms/registry.js';
import { clientEmailFor, clientMail, cleanCallout, decodePhoto, MAX_PHOTOS, trackerSchema, type CalloutRow } from '../src/callouts/model.js';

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

const row = (o: Partial<CalloutRow>): CalloutRow => ({
  submission_id: 'x', status: 'new', scheduled_date: null, scheduled_time: '', technician: '', updated_at: new Date(), status_changed_at: new Date(), ...o,
});
const next = (o: Record<string, unknown>) => trackerSchema.parse({ notify_client: 'on', ...o });

test('the client is emailed when scheduled, rescheduled and completed only', () => {
  assert.equal(clientEmailFor(row({}), next({ status: 'scheduled', scheduled_date: '2026-12-11' })), 'scheduled');
  const sched = row({ status: 'scheduled', scheduled_date: '2026-12-11', technician: 'Pieter' });
  assert.equal(clientEmailFor(sched, next({ status: 'scheduled', scheduled_date: '2026-12-11', technician: 'Pieter' })), null);
  assert.equal(clientEmailFor(sched, next({ status: 'scheduled', scheduled_date: '2026-12-12', technician: 'Pieter' })), 'rescheduled');
  assert.equal(clientEmailFor(sched, next({ status: 'in_progress', scheduled_date: '2026-12-11' })), null);
  assert.equal(clientEmailFor(sched, next({ status: 'completed' })), 'completed');
  assert.equal(clientEmailFor(row({ status: 'completed' }), next({ status: 'completed' })), null);
  assert.equal(clientEmailFor(row({}), trackerSchema.parse({ status: 'completed' })), null); // box not ticked
  assert.throws(() => trackerSchema.parse({ status: 'scheduled' })); // needs a date
});

test('client emails name the reference, schedule and technician, and escape what the client typed', () => {
  const sub = { reference: 'CO-261210-AB12', data: { ...good, company: '<b>Acme</b>' } };
  const m = clientMail(sub, 'scheduled', row({ scheduled_date: '2026-12-11', scheduled_time: '09:00', technician: 'Pieter' }), 'Open the gate');
  assert.match(m.subject, /scheduled – CO-261210-AB12/);
  assert.match(m.text, /Friday,? 11 December 2026 at 09:00/);
  assert.match(m.text, /Technician: Pieter/);
  assert.match(m.text, /Open the gate/);
  assert.ok(!m.html.includes('<b>Acme</b>'));
  assert.match(clientMail(sub, 'received', null, '').text, /Camera 3 is down/);
});
