import assert from 'node:assert/strict';
import { test } from 'node:test';
import { technicianMay } from '../src/auth.js';
import { addDays, todaySA } from '../src/leave/model.js';
import { byRate, dayKind, decisionSchema, fmtHours, newOvertimeSchema, overtimeMail, pastIssue, planDays, reference, shiftMinutes, type OvertimeDay, type OvertimeRow } from '../src/overtime/model.js';

const SIG = { type: 'typed', text: 'Chris Scrooby' };
const today = todaySA();

test('overtime references are OT-001 style', () => {
  assert.equal(reference(1), 'OT-001');
  assert.equal(reference(1234), 'OT-1234');
});

test('hours: end minus start, less the break; past midnight works', () => {
  assert.equal(shiftMinutes('17:00', '20:30'), 210);
  assert.equal(shiftMinutes('17:00', '20:30', 30), 180);
  assert.equal(shiftMinutes('22:00', '02:00'), 240, 'overnight');
  assert.equal(shiftMinutes('08:00', '08:00'), 0);
  assert.equal(shiftMinutes('17:00', '18:00', 60), 0);
  assert.equal(shiftMinutes('25:00', '26:00'), 0);
  assert.equal(fmtHours(210), '3.5 h');
  assert.equal(fmtHours(480), '8 h');
  assert.equal(fmtHours(45), '0.75 h');
});

test('rate: 2x on Sundays and public holidays, 1.5x otherwise', () => {
  assert.deepEqual(dayKind('2026-12-09'), { rate: '1.5', label: 'Weekday' }); // Wednesday
  assert.deepEqual(dayKind('2026-12-12'), { rate: '1.5', label: 'Saturday' });
  assert.deepEqual(dayKind('2026-12-13'), { rate: '2', label: 'Sunday' });
  assert.equal(dayKind('2026-12-16').rate, '2'); // Day of Reconciliation (a Wednesday)
  assert.match(dayKind('2026-12-16').label, /Reconciliation/);
  assert.equal(dayKind('2026-12-25').rate, '2');
});

test('the form checks project, work done, days and signature', () => {
  const day = { date: addDays(today, 1), start: '17:00', end: '20:00', break_minutes: 0 };
  const base = { project: 'Sandton CCTV', work_done: 'Camera commissioning after hours', days: [day], signature: SIG };
  assert.equal(newOvertimeSchema.safeParse(base).success, true);
  assert.equal(newOvertimeSchema.safeParse({ ...base, project: '' }).success, false);
  assert.equal(newOvertimeSchema.safeParse({ ...base, work_done: '' }).success, false);
  assert.equal(newOvertimeSchema.safeParse({ ...base, days: [] }).success, false);
  assert.equal(newOvertimeSchema.safeParse({ ...base, days: [{ ...day, end: '17:00' }] }).success, false, 'same start and end');
  assert.equal(newOvertimeSchema.safeParse({ ...base, days: [{ ...day, break_minutes: 180 }] }).success, false, 'break as long as the shift');
  assert.equal(newOvertimeSchema.safeParse({ ...base, days: [{ ...day, start: '7pm' }] }).success, false);
  assert.equal(newOvertimeSchema.safeParse({ ...base, days: [day, day] }).success, false, 'same day twice');
  assert.equal(newOvertimeSchema.safeParse({ ...base, days: [{ ...day, date: addDays(today, -1) }] }).success, false, 'yesterday can no longer be claimed');
  assert.equal(newOvertimeSchema.safeParse({ ...base, days: [{ ...day, date: today, start: '00:00', end: '02:00' }] }).success, false, 'today, already started');
  assert.equal(newOvertimeSchema.safeParse({ ...base, days: [{ ...day, date: addDays(today, 400) }] }).success, false, 'over a year ahead');
  assert.equal(newOvertimeSchema.safeParse({ ...base, days: [{ ...day, date: addDays(today, 7) }] }).success, true, 'planned overtime ahead');
  assert.equal(newOvertimeSchema.safeParse({ ...base, days: Array.from({ length: 32 }, (_, i) => ({ ...day, date: addDays(today, i + 1) })) }).success, false, 'too many days');
  assert.equal(newOvertimeSchema.safeParse({ ...base, signature: null }).success, false);
  const msg = newOvertimeSchema.safeParse({ ...base, days: [day, { ...day, date: addDays(today, 2), end: '17:00' }] });
  assert.equal(msg.success, false);
  if (!msg.success) assert.match(msg.error.issues[0].message, /^Day 2:/);
});

test('overtime is asked for ahead of time only', () => {
  // 12 Dec 2026, 17:30 in South Africa (15:30 UTC).
  const now = new Date('2026-12-12T15:30:00Z');
  assert.match(pastIssue('2026-12-11', '18:00', now), /ahead of time/, 'yesterday');
  assert.match(pastIssue('2026-12-12', '17:00', now), /already passed/, 'today, started earlier');
  assert.match(pastIssue('2026-12-12', '17:30', now), /already passed/, 'today, starting this minute');
  assert.equal(pastIssue('2026-12-12', '18:00', now), '', 'today, later this evening');
  assert.equal(pastIssue('2026-12-13', '06:00', now), '', 'tomorrow');
  // Just after midnight in South Africa is still the previous day in UTC.
  assert.equal(pastIssue('2026-12-13', '08:00', new Date('2026-12-12T22:30:00Z')), '');
  assert.match(pastIssue('2026-12-12', '23:00', new Date('2026-12-12T22:30:00Z')), /ahead of time/);
});

test('days are stored sorted with hours and rate worked out', () => {
  const d = planDays([
    { date: '2026-12-13', start: '08:00', end: '12:00', break_minutes: 0 },
    { date: '2026-12-11', start: '18:00', end: '21:00', break_minutes: 30 },
  ]);
  assert.deepEqual(d.map((x) => [x.pos, x.date, x.minutes, x.rate]), [[1, '2026-12-11', 150, '1.5'], [2, '2026-12-13', 240, '2']]);
  assert.deepEqual(byRate(d), { '1.5': 150, '2': 240 });
});

test('the manager can only accept or deny', () => {
  assert.equal(decisionSchema.safeParse({ status: 'accepted' }).success, true);
  assert.equal(decisionSchema.safeParse({ status: 'cancelled' }).success, false);
});

test('technicians cannot reach overtime or the manager portal', () => {
  assert.equal(technicianMay('GET', '/admin/overtime'), false);
  assert.equal(technicianMay('GET', '/admin/portal/overtime/new'), false);
  assert.equal(technicianMay('POST', '/api/admin/overtime'), false);
  assert.equal(technicianMay('GET', '/admin/manager'), false);
});

test('emails name the project, hours and each day', () => {
  const o = {
    id: 'x', number: 7, user_id: 'u', employee_name: 'Chris Scrooby', employee_email: 'c@example.com', project: 'Sandton CCTV', job_ref: 'TALQ8250',
    work_done: 'Commissioning', minutes: 390, signature: SIG, status: 'accepted', manager_note: 'Thanks', decided_by_name: 'Jandre Herbst', decided_at: new Date(),
    created_at: new Date(), updated_at: new Date(), first_date: new Date(2026, 11, 11), last_date: new Date(2026, 11, 13), day_count: 2,
  } as unknown as OvertimeRow;
  const days = [
    { pos: 1, work_date: new Date(2026, 11, 11), start_time: '18:00', end_time: '21:00', break_minutes: 30, minutes: 150, rate: '1.5', day_note: 'Weekday' },
    { pos: 2, work_date: new Date(2026, 11, 13), start_time: '08:00', end_time: '12:00', break_minutes: 0, minutes: 240, rate: '2', day_note: 'Sunday' },
  ] as OvertimeDay[];
  const n = overtimeMail({ ...o, status: 'in_review' } as OvertimeRow, days, 'new', 'https://x/admin/overtime/x');
  assert.match(n.subject, /OT-007 – Chris Scrooby, 6\.5 h/);
  assert.match(n.text, /Sandton CCTV \(TALQ8250\)/);
  assert.match(n.text, /2x \(Sunday\)/);
  const d = overtimeMail(o, days, 'decided', 'https://x');
  assert.match(d.subject, /was accepted/);
  assert.match(d.text, /Manager note: Thanks/);
  assert.doesNotMatch(d.html, /<script/);
});
