import assert from 'node:assert/strict';
import { test } from 'node:test';
import { technicianMay } from '../src/auth.js';
import { STATUSES, TYPES, addDays, decisionSchema, isShortNotice, leaveMail, newLeaveSchema, reference, todaySA, weekdaysBetween, type LeaveRow } from '../src/leave/model.js';

const SIG = { type: 'typed', text: 'Chris Scrooby' };

test('leave references are LV-001 style', () => {
  assert.equal(reference(1), 'LV-001');
  assert.equal(reference(1234), 'LV-1234');
});

test('the form has the five types from the paper form and the agreed statuses', () => {
  assert.deepEqual(Object.values(TYPES), ['Sick', 'Vacation', 'Family Responsibility', 'Unpaid', 'Other']);
  assert.deepEqual(Object.values(STATUSES), ['In review', 'Accepted', 'Denied', 'Cancelled']);
});

test('days count weekdays only, both ends included', () => {
  assert.equal(weekdaysBetween('2025-07-25', '2025-07-25'), 1); // Friday (the paper example)
  assert.equal(weekdaysBetween('2025-07-25', '2025-07-28'), 2); // Fri to Mon
  assert.equal(weekdaysBetween('2025-07-26', '2025-07-27'), 0); // weekend only
  assert.equal(weekdaysBetween('2026-12-14', '2026-12-25'), 10); // two full weeks
  assert.equal(weekdaysBetween('2026-12-25', '2026-12-14'), 0); // backwards
});

test('non-sick leave less than 2 days ahead is short notice; sick leave never is', () => {
  const today = '2026-12-10';
  assert.equal(isShortNotice('vacation', '2026-12-11', today), true);
  assert.equal(isShortNotice('vacation', '2026-12-12', today), false);
  assert.equal(isShortNotice('other', today, today), true);
  assert.equal(isShortNotice('sick', '2026-12-01', today), false);
  assert.equal(addDays('2026-12-31', 2), '2027-01-02');
  assert.match(todaySA(), /^\d{4}-\d{2}-\d{2}$/);
});

test('the form checks dates, the reason for Other and the signature', () => {
  const base = { leave_type: 'vacation', start_date: '2026-12-14', end_date: '2026-12-18', signature: SIG };
  assert.equal(newLeaveSchema.safeParse(base).success, true);
  assert.equal(newLeaveSchema.safeParse({ ...base, leave_type: 'other' }).success, false, 'Other needs a reason');
  assert.equal(newLeaveSchema.safeParse({ ...base, leave_type: 'other', reason: 'Moving house' }).success, true);
  assert.equal(newLeaveSchema.safeParse({ ...base, end_date: '2026-12-11' }).success, false, 'To before From');
  assert.equal(newLeaveSchema.safeParse({ ...base, start_date: '2026-12-19', end_date: '2026-12-20' }).success, false, 'weekend only');
  assert.equal(newLeaveSchema.safeParse({ ...base, start_date: '2026-02-30' }).success, false);
  assert.equal(newLeaveSchema.safeParse({ ...base, signature: null }).success, false);
  assert.equal(newLeaveSchema.safeParse({ ...base, signature: { type: 'drawn', image: 'data:image/svg+xml;base64,AAAA' } }).success, false);
  assert.equal(newLeaveSchema.safeParse({ ...base, leave_type: 'holiday' }).success, false);
});

test('the manager can only accept or deny', () => {
  assert.equal(decisionSchema.safeParse({ status: 'accepted' }).success, true);
  assert.equal(decisionSchema.safeParse({ status: 'denied', note: 'Busy week' }).success, true);
  assert.equal(decisionSchema.safeParse({ status: 'cancelled' }).success, false);
  assert.equal(decisionSchema.safeParse({ status: 'in_review' }).success, false);
});

test('technicians cannot reach leave', () => {
  assert.equal(technicianMay('GET', '/admin/leave'), false);
  assert.equal(technicianMay('GET', '/admin/leave/new'), false);
  assert.equal(technicianMay('POST', '/api/admin/leave'), false);
});

test('emails say what happened and escape what people typed', () => {
  const l = {
    id: '00000000-0000-0000-0000-000000000001', number: 7, user_id: null, employee_name: 'Chris <b>Scrooby</b>', employee_email: 'chris@example.com',
    leave_type: 'vacation', start_date: new Date(2026, 11, 14), end_date: new Date(2026, 11, 18), days: 5, reason: 'Family trip', signature: SIG,
    short_notice: true, status: 'accepted', manager_note: 'Enjoy', decided_by_name: 'Jandre Herbst', decided_at: new Date(), created_at: new Date(), updated_at: new Date(),
  } as unknown as LeaveRow;
  const n = leaveMail(l, 'new', 'https://forms.example/admin/leave/x');
  assert.match(n.subject, /LV-007/);
  assert.match(n.text, /Less than 2 days' notice/);
  assert.doesNotMatch(n.html, /<b>Scrooby/);
  const d = leaveMail(l, 'decided', 'https://forms.example/admin/leave/x');
  assert.match(d.subject, /accepted/);
  assert.match(d.text, /Manager note: Enjoy/);
  assert.match(d.text, /5 working days/);
});
