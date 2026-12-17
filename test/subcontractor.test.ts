import assert from 'node:assert/strict';
import { test } from 'node:test';
import { technicianMay } from '../src/auth.js';
import { cleanCertMeta, expiryState, fmtSize, isPdf } from '../src/subcontractors/model.js';

const ID = '0f8fad5b-d9cb-469f-a165-70867728950e';

test('technicians reach their Service Provider portal, and still nothing else', () => {
  assert.equal(technicianMay('GET', '/admin/subcontractor'), true);
  assert.equal(technicianMay('GET', '/admin/subcontractor/profile'), true);
  // Renamed to Service Provider in v0.1.116; the old addresses above only redirect.
  assert.equal(technicianMay('GET', '/admin/service-provider'), true);
  assert.equal(technicianMay('GET', '/admin/service-provider/profile'), true);
  assert.equal(technicianMay('POST', '/api/admin/subcontractor/profile'), true);
  assert.equal(technicianMay('POST', '/api/admin/subcontractor/certificates'), true);
  assert.equal(technicianMay('DELETE', `/api/admin/subcontractor/certificates/${ID}`), true);
  assert.equal(technicianMay('GET', `/admin/certificates/${ID}`), true);
  // Not leave, overtime, the Employee portal or the manager's pages.
  for (const p of ['/admin/portal', '/admin/portal/profile', '/admin/portal/leave/new', '/admin/portal/overtime/new', '/admin/subcontractors', '/admin/service-providers', '/admin/manager', '/admin/employees']) {
    assert.equal(technicianMay('GET', p), false, p);
  }
  assert.equal(technicianMay('POST', '/api/admin/portal/profile'), false);
  assert.equal(technicianMay('POST', '/api/admin/leave'), false);
  assert.equal(technicianMay('POST', '/api/admin/overtime'), false);
  assert.equal(technicianMay('GET', '/admin/certificates/../users'), false);
});

test('certificate name, expiry and file name are cleaned', () => {
  assert.deepEqual(cleanCertMeta({ title: '  Working at   heights ', expires: '2027-03-31', name: 'wah.pdf' }), { title: 'Working at heights', expires: '2027-03-31', fileName: 'wah.pdf' });
  assert.deepEqual(cleanCertMeta({ name: 'First_Aid.pdf' }), { title: 'First_Aid', expires: null, fileName: 'First_Aid.pdf' });
  assert.deepEqual(cleanCertMeta({ title: 'Licence', name: 'scan' }), { title: 'Licence', expires: null, fileName: 'scan.pdf' });
  assert.ok('error' in cleanCertMeta({ title: 'Licence', expires: '2027-02-30' }));
  assert.ok('error' in cleanCertMeta({ title: 'Licence', expires: '1900-01-01' }));
  assert.equal((cleanCertMeta({ title: 'Cert', name: 'a"b\r\n.pdf' }) as { fileName: string }).fileName, 'ab.pdf');
});

test('expiry is flagged 30 days ahead', () => {
  const today = '2026-12-10';
  assert.equal(expiryState(null, today), 'none');
  assert.equal(expiryState('2026-12-09', today), 'expired');
  assert.equal(expiryState('2026-12-10', today), 'soon');
  assert.equal(expiryState('2027-01-09', today), 'soon');
  assert.equal(expiryState('2027-01-10', today), 'ok');
});

test('only real PDFs are accepted', () => {
  assert.equal(isPdf(Buffer.from('%PDF-1.7\n...')), true);
  assert.equal(isPdf(Buffer.from('<html>%PDF-')), false);
  assert.equal(isPdf(Buffer.from('%PDF')), false);
  assert.equal(fmtSize(2048), '2 KB');
  assert.equal(fmtSize(3 * 1024 * 1024), '3.0 MB');
});
