import assert from 'node:assert/strict';
import { test } from 'node:test';
import { technicianMay } from '../src/auth.js';
import { easterSunday, publicHolidays } from '../src/leave/holidays.js';
import { BALANCE_TYPES, EDITABLE, STATUSES, TYPES, addDays, changesText, leaveDays, managerEditSchema, offRange, workingSpan, decisionSchema, isShortNotice, leaveMail, newLeaveSchema, reference, todaySA, workingDays, workingDaysBetween, type LeaveRow } from '../src/leave/model.js';

const SIG = { type: 'typed', text: 'Chris Scrooby' };

test('leave references are LV-001 style', () => {
  assert.equal(reference(1), 'LV-001');
  assert.equal(reference(1234), 'LV-1234');
});

test('the form has the five types from the paper form and the agreed statuses', () => {
  assert.deepEqual(Object.values(TYPES), ['Sick', 'Vacation', 'Family Responsibility', 'Unpaid', 'Other']);
  assert.deepEqual(Object.values(STATUSES), ['In review', 'Accepted', 'Denied', 'Cancelled']);
});

test('days count weekdays, both ends included', () => {
  assert.equal(workingDaysBetween('2025-07-25', '2025-07-25'), 1); // Friday (the paper example)
  assert.equal(workingDaysBetween('2025-07-25', '2025-07-28'), 2); // Fri to Mon
  assert.equal(workingDaysBetween('2025-07-26', '2025-07-27'), 0); // weekend only
  assert.equal(workingDaysBetween('2026-12-07', '2026-12-11'), 5); // a plain week
  assert.equal(workingDaysBetween('2026-12-25', '2026-12-14'), 0); // backwards
});

test('non-sick leave less than 2 days ahead is short notice; sick leave never is', () => {
  // The date given is the first day of leave.
  const today = '2026-12-10';
  assert.equal(isShortNotice('vacation', '2026-12-11', today), true); // off from tomorrow
  assert.equal(isShortNotice('vacation', '2026-12-12', today), false); // 2 days ahead
  assert.equal(isShortNotice('other', '2026-12-10', today), true);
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
    leave_type: 'vacation', start_date: new Date(2026, 11, 14), end_date: new Date(2026, 11, 18), date_rule: 'inclusive', balance_offset: '0', off_start: new Date(2026, 11, 12), off_end: new Date(2026, 11, 20), days: 5, reason: 'Family trip', signature: SIG,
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
  assert.match(d.text, /First day of leave: Mon, 14 Dec 2026/);
  assert.match(d.text, /Last day of leave: Fri, 18 Dec 2026/);
  assert.doesNotMatch(d.text, /Last day at work|Back at work/);
  const e = leaveMail(l, 'edited', 'https://forms.example/admin/leave/x');
  assert.match(e.subject, /LV-007 changed/);
  assert.match(e.text, /back in review/);
  const a = leaveMail({ ...l, added_by_name: 'Jandre Herbst' } as LeaveRow, 'new', 'https://forms.example/admin/leave/x');
  assert.match(a.text, /Jandre Herbst added this leave request for Chris/);
  assert.doesNotMatch(n.text, /added this leave request/);
});

test('the manager can add leave for an employee; technicians cannot', () => {
  assert.equal(technicianMay('GET', '/admin/leave/add'), false);
  assert.equal(technicianMay('POST', '/api/admin/leave/add'), false);
});

test("Jandre's new rule (v0.1.55): first day of leave to last day of leave, both counted", () => {
  // Same holiday as before: first day Mon 21 Dec 2026, last day Fri 8 Jan 2027 = 13 working days.
  const r = leaveDays('2026-12-21', '2027-01-08');
  assert.equal(r.days, 13);
  assert.deepEqual(r.holidays.map((h) => h.date), ['2026-12-25', '2027-01-01']);
  // One day: the same date twice.
  assert.equal(leaveDays('2026-12-08', '2026-12-08').days, 1);
  const base = { leave_type: 'vacation', reason: '', signature: SIG };
  assert.equal(newLeaveSchema.safeParse({ ...base, start_date: '2026-12-08', end_date: '2026-12-08' }).success, true, 'one day');
  assert.equal(newLeaveSchema.safeParse({ ...base, start_date: '2026-12-09', end_date: '2026-12-08' }).success, false, 'last before first');
  assert.equal(newLeaveSchema.safeParse({ ...base, start_date: '2026-12-12', end_date: '2026-12-13' }).success, false, 'weekend only');
  // A request made with the old form converts to the same leave: last day at work Fri 18 Dec, back Mon 11 Jan
  // becomes first day Mon 21 Dec, last day Fri 8 Jan, with the same count.
  const old = workingSpan('2026-12-18', '2027-01-11', 'between')!;
  assert.deepEqual(old, { from: '2026-12-21', to: '2027-01-08' });
  assert.equal(leaveDays(old.from, old.to).days, leaveDays('2026-12-18', '2027-01-11', 'between').days);
});

test('employees can edit any request that is not cancelled, and the history says what changed', () => {
  assert.deepEqual(EDITABLE, ['in_review', 'accepted', 'denied']);
  const l = { leave_type: 'vacation', start_date: new Date(2026, 11, 21), end_date: new Date(2027, 0, 8), days: 13, reason: '' } as unknown as LeaveRow;
  const t = changesText(l, { leave_type: 'vacation', start_date: '2026-12-21', end_date: '2027-01-15', reason: '', signature: SIG }, 18);
  assert.match(t, /Last day of leave Fri, 0?8 Jan 2027 → Fri, 15 Jan 2027/);
  assert.match(t, /13 → 18 working days/);
  assert.doesNotMatch(t, /First day/);
  assert.equal(changesText(l, { leave_type: 'vacation', start_date: '2026-12-21', end_date: '2027-01-08', reason: '', signature: SIG }, 13), 'Signed again, nothing else changed');
});

test("the old v0.1.30 rule (kept for reading old data): last day at work to the day back at work, neither counts", () => {
  // His example: last day at work Fri 18 Dec 2026, back on Mon 11 Jan 2027.
  // Days off Mon 21 Dec to Fri 8 Jan: 15 weekdays, less Christmas (Fri 25 Dec) and New Year (Fri 1 Jan) = 13.
  // (Day of Goodwill, Sat 26 Dec, is on a weekend and does not move.)
  assert.deepEqual(offRange('2026-12-18', '2027-01-11', 'between'), { from: '2026-12-19', to: '2027-01-10' });
  const r = leaveDays('2026-12-18', '2027-01-11', 'between');
  assert.equal(r.days, 13);
  assert.deepEqual(r.holidays.map((h) => h.date), ['2026-12-25', '2027-01-01']);
  assert.deepEqual(workingSpan('2026-12-18', '2027-01-11', 'between'), { from: '2026-12-21', to: '2027-01-08' });
  assert.deepEqual(workingSpan('2026-12-24', '2026-12-29', 'between'), { from: '2026-12-28', to: '2026-12-28' }); // Christmas Fri, weekend
  // One day off: at work Monday, off Tuesday, back Wednesday.
  assert.equal(leaveDays('2026-12-07', '2026-12-09', 'between').days, 1);
  // Back the next day: nothing in between.
  assert.equal(offRange('2026-12-07', '2026-12-08', 'between'), null);
  // Old requests (both dates off) still count both ends.
  assert.equal(leaveDays('2026-12-07', '2026-12-09', 'inclusive').days, 3);
});

test('South African public holidays, with the Monday off when one falls on a Sunday', () => {
  assert.equal(easterSunday(2026), '2026-04-05');
  assert.equal(easterSunday(2027), '2027-03-28');
  const y2026 = publicHolidays(2026).map((h) => h.date);
  assert.deepEqual(y2026, [
    '2026-01-01', '2026-03-21', '2026-04-03', '2026-04-06', '2026-04-27', '2026-05-01',
    '2026-06-16', '2026-08-09', '2026-08-10', '2026-09-24', '2026-12-16', '2026-12-25', '2026-12-26',
  ]); // Women's Day 9 Aug 2026 is a Sunday, so Monday 10 Aug is off
  // 2022: Christmas on Sunday, Day of Goodwill on Monday, so Tuesday 27 Dec was the holiday.
  assert.ok(publicHolidays(2022).some((h) => h.date === '2022-12-27'));
});

test('public holidays on weekdays are not counted as leave days', () => {
  // Thu 10 Dec to Tue 22 Dec 2026: 9 weekdays, less Wed 16 Dec (Day of Reconciliation) = 8.
  const r = workingDays('2026-12-10', '2026-12-22');
  assert.equal(r.days, 8);
  assert.deepEqual(r.holidays.map((h) => h.name), ['Day of Reconciliation']);
  // Christmas week 2026: Fri 25 and Sat 26 Dec. Mon 21 to Fri 25 = 4 days.
  assert.equal(workingDaysBetween('2026-12-21', '2026-12-25'), 4);
  // Only a public holiday: no working days, so the form refuses it.
  assert.equal(workingDaysBetween('2026-12-16', '2026-12-16'), 0);
  assert.equal(newLeaveSchema.safeParse({ leave_type: 'sick', start_date: '2026-12-16', end_date: '2026-12-16', signature: SIG }).success, false);
});

test('personal information is checked and trimmed; unknown fields are dropped', async () => {
  const { cleanInfo, completeness, age } = await import('../src/employees/model.js');
  const ok = cleanInfo({ full_names: '  Chris Scrooby ', cell: '082 123 4567', personal_email: 'Chris@Example.com', date_of_birth: '1990-05-01', is_manager: true, hack: 'x' });
  assert.ok('info' in ok);
  assert.deepEqual(ok.info, { full_names: 'Chris Scrooby', date_of_birth: '1990-05-01', cell: '082 123 4567', personal_email: 'chris@example.com' });
  assert.equal(completeness(ok.info).filled, 3);
  assert.ok('error' in cleanInfo({ cell: 'call me' }));
  assert.ok('error' in cleanInfo({ personal_email: 'nope' }));
  assert.ok('error' in cleanInfo({ date_of_birth: '2999-01-01' }));
  assert.ok('error' in cleanInfo({ date_of_birth: '1990-02-30' }));
  assert.equal(age('1990-05-01', new Date(2026, 11, 10)), 36);
});

test('technicians cannot reach the employee portal or the Employees tab', () => {
  assert.equal(technicianMay('GET', '/admin/portal'), false);
  assert.equal(technicianMay('GET', '/admin/portal/profile'), false);
  assert.equal(technicianMay('GET', '/admin/employees'), false);
  assert.equal(technicianMay('POST', '/api/admin/portal/profile'), false);
});

test('for now the developer has manager rights too', async () => {
  const { hasManagerRights } = await import('../src/auth.js');
  assert.equal(hasManagerRights({ is_manager: true, is_developer: false }), true);
  assert.equal(hasManagerRights({ is_manager: false, is_developer: true }), true);
  assert.equal(hasManagerRights({ is_manager: false, is_developer: false }), false);
});

test('Vacation and Other leave come off Leave days left (Jandre\'s choice); sick, family and unpaid do not', () => {
  assert.deepEqual([...BALANCE_TYPES].sort(), ['other', 'vacation']);
});

test('the manager can correct a request without a signature, and the employee is told what changed', () => {
  const base = { leave_type: 'vacation', start_date: '2026-12-21', end_date: '2027-01-08' };
  assert.equal(managerEditSchema.safeParse(base).success, true);
  assert.equal(managerEditSchema.safeParse({ ...base, note: 'Back on the 11th' }).success, true);
  assert.equal(managerEditSchema.safeParse({ ...base, end_date: '2026-12-20' }).success, false, 'last before first');
  assert.equal(managerEditSchema.safeParse({ ...base, leave_type: 'other' }).success, false, 'Other needs a reason');
  const l = {
    id: '00000000-0000-0000-0000-000000000002', number: 11, user_id: null, employee_name: 'Chris Scrooby', employee_email: 'chris@example.com',
    leave_type: 'vacation', start_date: new Date(2026, 11, 21), end_date: new Date(2027, 0, 8), date_rule: 'inclusive', balance_offset: '0', off_start: new Date(2026, 11, 21), off_end: new Date(2027, 0, 8), days: 13, reason: '', signature: SIG,
    short_notice: false, status: 'accepted', manager_note: '', decided_by_name: 'Jandre Herbst', decided_at: new Date(), created_at: new Date(), updated_at: new Date(),
  } as unknown as LeaveRow;
  const m = leaveMail(l, 'manager_edited', 'https://forms.example/admin/leave/x', 'Last day of leave Fri 8 Jan 2027 → Fri 15 Jan 2027');
  assert.match(m.subject, /LV-011 was corrected/);
  assert.match(m.text, /still accepted/);
  assert.match(m.text, /What changed: Last day of leave/);
  assert.equal(changesText(l, { ...base, reason: '' }, 13, 'nothing changed'), 'nothing changed');
});

test('up to 3 managers: names read naturally', async () => {
  const { joinNames, managersLabel, MAX_MANAGERS } = await import('../src/leave/model.js');
  assert.equal(MAX_MANAGERS, 3);
  assert.equal(joinNames([]), 'the manager');
  assert.equal(joinNames(['Cobus']), 'Cobus');
  assert.equal(joinNames(['Cobus', 'Jandre']), 'Cobus and Jandre');
  assert.equal(joinNames(['Anna', 'Cobus', 'Jandre']), 'Anna, Cobus and Jandre');
  assert.equal(managersLabel([]), 'the manager');
  assert.equal(managersLabel([{ name: 'Cobus Van Rooyen' }]), 'Cobus Van Rooyen (manager)');
  assert.equal(managersLabel([{ name: 'Cobus Van Rooyen' }, { name: 'Jandre Herbst' }]), 'Cobus Van Rooyen and Jandre Herbst (managers)');
});
