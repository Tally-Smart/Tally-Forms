import assert from 'node:assert/strict';
import { test } from 'node:test';
import { canManageUsers, technicianMay, type SessionUser } from '../src/auth.js';
import { cleanFileName, cleanWarning, sniffDoc } from '../src/employees/documents.js';
import { FIELDS, cleanInfo, since } from '../src/employees/model.js';

const user = (o: Partial<SessionUser>): SessionUser => ({ id: 'x', email: 'a@b.co', name: 'A', isDeveloper: false, isManager: false, isSuperManager: false, cards: [], isTechnician: false, viewAs: null, realDeveloper: false, ...o });

test('ID number and passport number are separate fields, plus the employment start date', () => {
  const names = FIELDS.map((f) => f.name);
  assert.ok(names.includes('id_number') && names.includes('passport_number') && names.includes('employment_start'));
  const r = cleanInfo({ id_number: '9001015009087', passport_number: 'A12345678', employment_start: '2021-03-01' });
  assert.ok('info' in r && r.info.passport_number === 'A12345678' && r.info.employment_start === '2021-03-01');
  assert.ok('error' in cleanInfo({ employment_start: '2021-02-30' }));
});

test('length of employment', () => {
  const today = new Date(2026, 11, 10);
  assert.equal(since('2021-03-01', today), '5 years 9 months');
  assert.equal(since('2025-12-10', today), '1 year');
  assert.equal(since('2026-07-11', today), '4 months');
  assert.equal(since('2026-12-01', today), 'less than a month');
  assert.equal(since('nope', today), null);
});

test('only PDF and Word files are taken as documents', () => {
  assert.equal(sniffDoc(Buffer.from('%PDF-1.7 ...'))?.ext, 'pdf');
  assert.equal(sniffDoc(Buffer.concat([Buffer.from('PK\x03\x04'), Buffer.from('....[Content_Types].xml word/document.xml')]))?.ext, 'docx');
  assert.equal(sniffDoc(Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0, 0]))?.ext, 'doc');
  assert.equal(sniffDoc(Buffer.from('PK\x03\x04 a zip without word')), null);
  assert.equal(sniffDoc(Buffer.from('<html>hello</html>')), null);
  assert.equal(cleanFileName('My CV.pdf', 'pdf'), 'My CV.pdf');
  assert.equal(cleanFileName('cv.exe', 'docx'), 'cv.docx');
  assert.equal(cleanFileName('', 'pdf'), 'document.pdf');
});

test('a warning needs a kind, a date (not in the future) and what it is for', () => {
  const today = '2026-12-10';
  assert.deepEqual(cleanWarning({ level: 'written', issued_on: '2026-12-09', title: ' Late  for site ', details: 'Three times' }, today), { level: 'written', issued_on: '2026-12-09', title: 'Late for site', details: 'Three times' });
  assert.ok('error' in cleanWarning({ level: 'oops', issued_on: today, title: 'Late' }, today));
  assert.ok('error' in cleanWarning({ level: 'final', issued_on: '2026-12-11', title: 'Late' }, today));
  assert.ok('error' in cleanWarning({ level: 'final', issued_on: today, title: '' }, today));
});

test('only the developer and managers with the Users right manage users', () => {
  assert.equal(canManageUsers(user({ isManager: true, cards: ['users'] })), true);
  assert.equal(canManageUsers(user({ isManager: true, cards: ['leave'] })), false); // Users unticked
  assert.equal(canManageUsers(user({ isDeveloper: true, cards: [] })), true);
  assert.equal(canManageUsers(user({ cards: [] })), false);
  assert.equal(canManageUsers(user({ isTechnician: true, isManager: true, cards: ['users'] })), false);
});

test('technicians cannot reach employee documents, only their own passport copies and medicals', () => {
  assert.equal(technicianMay('GET', '/admin/portal/documents'), false);
  assert.equal(technicianMay('POST', '/api/admin/portal/cv'), false);
  assert.equal(technicianMay('POST', '/api/admin/employees/0f8fad5b-d9cb-469f-a165-70867728950e/contract'), false);
  // The file route itself only serves a service provider their own passport copies and medicals.
  assert.equal(technicianMay('GET', '/admin/documents/0f8fad5b-d9cb-469f-a165-70867728950e'), true);
  assert.equal(technicianMay('POST', '/api/admin/portal/passports'), true);
  assert.equal(technicianMay('DELETE', '/api/admin/portal/medicals/0f8fad5b-d9cb-469f-a165-70867728950e'), true);
});

import { passportState, sniffPassport } from '../src/employees/documents.js';

test('passport copies: PDF, JPG or PNG only, judged by the bytes', () => {
  assert.equal(sniffPassport(Buffer.from('%PDF-1.7 xxxxxx'))?.ext, 'pdf');
  assert.equal(sniffPassport(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0]))?.mime, 'image/jpeg');
  assert.equal(sniffPassport(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0]))?.mime, 'image/png');
  assert.equal(sniffPassport(Buffer.from('<svg onload=x>  ')), null);
  assert.equal(sniffPassport(Buffer.from('PK\x03\x04word/....')), null);
});

test('passport expiry: expired, under 6 months, fine, or none', () => {
  assert.equal(passportState('2026-12-01', '2026-12-10'), 'expired');
  assert.equal(passportState('2027-03-01', '2026-12-10'), 'soon');
  assert.equal(passportState('2030-01-01', '2026-12-10'), 'ok');
  assert.equal(passportState(null, '2026-12-10'), 'none');
});

import { docExpiryState } from '../src/employees/documents.js';

test('medicals are flagged 30 days ahead; no date means no expiry', () => {
  assert.equal(docExpiryState('2027-01-05', '2026-12-10', 30), 'soon');
  assert.equal(docExpiryState('2027-02-01', '2026-12-10', 30), 'ok');
  assert.equal(docExpiryState('2026-12-09', '2026-12-10', 30), 'expired');
  assert.equal(docExpiryState(null, '2026-12-10', 30), 'none');
});
