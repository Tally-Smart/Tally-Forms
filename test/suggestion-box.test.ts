import assert from 'node:assert/strict';
import { test } from 'node:test';
import { technicianMay } from '../src/auth.js';
import { nextBirthday, pickBirthdays } from '../src/employees/birthdays.js';
import { boxMail, commentSchema, newSuggestionSchema, reference, senderName, type BoxRow } from '../src/suggestion-box/model.js';

const row = (o: Partial<BoxRow> = {}): BoxRow => ({
  id: '00000000-0000-0000-0000-000000000001',
  number: 7,
  user_id: 'u1',
  employee_name: 'Cobus van Wyk',
  employee_email: 'cobus@example.com',
  anonymous: false,
  category: 'safety',
  title: 'Ladders in the store room',
  body: 'Two ladders have cracked feet.',
  status: 'new',
  seen_at: null,
  created_at: new Date('2026-12-10T10:00:00Z'),
  updated_at: new Date('2026-12-10T10:00:00Z'),
  ...o,
});

test('suggestion box references are SB-001 style', () => {
  assert.equal(reference(1), 'SB-001');
  assert.equal(reference(1234), 'SB-1234');
});

test('new suggestion: category, title and text are required; the anonymous tick box reads as true/false', () => {
  assert.equal(newSuggestionSchema.safeParse({ category: 'safety', title: 'x', body: '' }).success, false);
  assert.equal(newSuggestionSchema.safeParse({ category: 'nope', title: 'x', body: 'y' }).success, false);
  assert.equal(newSuggestionSchema.parse({ category: 'safety', title: ' x ', body: 'y' }).anonymous, false);
  assert.equal(newSuggestionSchema.parse({ category: 'safety', title: 'x', body: 'y', anonymous: 'on' }).anonymous, true);
  assert.equal(newSuggestionSchema.parse({ category: 'other', title: 'x', body: 'y', anonymous: true }).anonymous, true);
});

test('comment: status must be one of the list; the comment is optional', () => {
  assert.equal(commentSchema.safeParse({ status: 'maybe' }).success, false);
  assert.deepEqual(commentSchema.parse({ status: 'planned' }), { status: 'planned', body: '' });
});

test('an anonymous suggestion never names the sender to the manager', () => {
  const anon = row({ anonymous: true });
  assert.equal(senderName(anon), 'Anonymous');
  assert.equal(senderName(row()), 'Cobus van Wyk');
  const m = boxMail(anon, 'new', 'https://x/admin/suggestion-box/1');
  for (const part of [m.subject, m.text, m.html]) {
    assert.ok(!part.includes('Cobus'), 'name leaked');
    assert.ok(!part.includes('cobus@'), 'email leaked');
  }
  assert.match(m.text, /anonymous/i);
  assert.match(boxMail(row(), 'new', 'l').text, /Cobus van Wyk has posted a suggestion/);
});

test('reply email goes to the employee with the comment and new status', () => {
  const m = boxMail(row({ status: 'planned' }), 'comment', 'l', { author: 'Chris', body: 'Good catch, new ladders ordered.', status: 'planned' });
  assert.match(m.subject, /Reply to your suggestion SB-007/);
  assert.match(m.text, /Hi Cobus/);
  assert.match(m.text, /Status: Planned/);
  assert.match(m.text, /new ladders ordered/);
});

test('technicians cannot reach the suggestion box', () => {
  assert.equal(technicianMay('GET', '/admin/portal/suggestion-box'), false);
  assert.equal(technicianMay('GET', '/admin/suggestion-box'), false);
  assert.equal(technicianMay('POST', '/api/admin/suggestion-box'), false);
});

test('birthdays: next one on or after today, rolls over the year, 29 Feb on 28 Feb', () => {
  assert.deepEqual(nextBirthday('1990-12-10', '2026-12-10'), { date: '2026-12-10', inDays: 0 });
  assert.deepEqual(nextBirthday('1985-12-25', '2026-12-10'), { date: '2026-12-25', inDays: 15 });
  assert.deepEqual(nextBirthday('1985-01-05', '2026-12-10'), { date: '2027-01-05', inDays: 26 });
  assert.deepEqual(nextBirthday('1992-02-29', '2027-02-01'), { date: '2027-02-28', inDays: 27 });
  assert.deepEqual(nextBirthday('1992-02-29', '2028-02-01'), { date: '2028-02-29', inDays: 28 });
  assert.equal(nextBirthday('', '2026-12-10'), null);
  assert.equal(nextBirthday('not a date', '2026-12-10'), null);
});

test('birthdays: only the next 30 days, soonest first', () => {
  const people = [
    { userId: 'a', name: 'Anna', technician: false, dob: '1990-01-09' }, // 30 days
    { userId: 'b', name: 'Ben', technician: true, dob: '1988-12-11' }, // tomorrow
    { userId: 'c', name: 'Cara', technician: false, dob: '1995-01-10' }, // 31 days: out
    { userId: 'd', name: 'Dan', technician: false, dob: '1979-12-09' }, // yesterday: out
  ];
  assert.deepEqual(pickBirthdays(people, '2026-12-10').map((b) => [b.name, b.inDays]), [['Ben', 1], ['Anna', 30]]);
});
