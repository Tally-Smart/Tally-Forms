import { test } from 'node:test';
import assert from 'node:assert/strict';
import { technicianMay } from '../src/auth.js';

const id = '0b6f3c1e-9d2a-4c55-8f4e-1a2b3c4d5e6f';

test('technicians reach their site reports and their account', () => {
  for (const p of ['/admin/site-reports', '/admin/site-reports/new', `/admin/site-reports/${id}`, '/admin/account']) assert.ok(technicianMay('GET', p), p);
  assert.ok(technicianMay('POST', '/api/admin/site-reports'));
  for (const p of [`/api/admin/site-reports/${id}`, `/api/admin/site-reports/${id}/files`, `/api/admin/site-reports/${id}/files/${id}`, `/api/admin/site-reports/${id}/submit`, `/api/admin/site-reports/${id}/pdf`]) {
    assert.ok(technicianMay('POST', p), p);
  }
});

test('technicians cannot reach anything else in the backend (callouts they are added to: see callouts.test.ts)', () => {
  for (const p of ['/admin', '/admin/submissions', `/admin/submissions/${id}`, '/admin/users', '/admin/settings', '/admin/forms', '/admin/suggestions', '/admin/audit', '/admin/excel']) {
    assert.ok(!technicianMay('GET', p), p);
  }
  for (const p of [`/api/admin/site-reports/${id}/finalise`, `/api/admin/submissions/${id}/email`, '/api/admin/users', '/api/admin/settings/clear', `/api/admin/submissions/${id}`]) {
    assert.ok(!technicianMay('POST', p), p);
  }
  assert.ok(!technicianMay('POST', '/admin/site-reports/new'));
});
