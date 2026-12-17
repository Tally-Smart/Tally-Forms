import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { technicianMay } from '../src/auth.js';
import { config } from '../src/config.js';
import { allowedWhileDue, longDate, maxAgeText, nextChangeDue, passwordDue } from '../src/lib/password-age.js';

const DAY = 86_400_000;

test('passwords expire every 30 days by default, and a password never changed by the user is due', () => {
  assert.equal(config.passwordMaxAgeDays, 30);
  assert.equal(maxAgeText(), '30 days');
  const now = new Date('2026-12-12T10:00:00Z');
  assert.equal(passwordDue(null, now), true, 'existing accounts are asked at their next sign-in');
  assert.equal(passwordDue(new Date(now.getTime() - 29 * DAY), now), false);
  assert.equal(passwordDue(new Date(now.getTime() - 30 * DAY), now), true);
  assert.equal(passwordDue(new Date(now.getTime() - 90 * DAY), now), true);
});

test('PASSWORD_MAX_AGE_DAYS=0 turns the expiry off', () => {
  assert.equal(passwordDue(null, new Date(), 0), false);
  assert.equal(nextChangeDue(new Date(), 0), null);
});

test('the next change is 30 days after the last one, shown as a South African date', () => {
  const due = nextChangeDue(new Date('2026-12-12T16:00:00Z'))!;
  assert.equal(due.toISOString(), '2027-01-11T16:00:00.000Z');
  assert.equal(longDate(due), '11 January 2027');
  // 23:30 UTC is already the next day in South Africa.
  assert.equal(longDate(new Date('2027-01-10T23:30:00Z')), '11 January 2027');
});

test('while the password is due, only the change page, the change itself, staying signed in and signing out work', () => {
  assert.ok(allowedWhileDue('GET', '/admin/change-password'));
  assert.ok(allowedWhileDue('GET', '/admin/change-password/'));
  assert.ok(allowedWhileDue('GET', '/admin/login'));
  assert.ok(allowedWhileDue('POST', '/api/auth/password'));
  assert.ok(allowedWhileDue('POST', '/api/auth/logout'));
  assert.ok(allowedWhileDue('POST', '/api/auth/ping'));
  assert.ok(!allowedWhileDue('GET', '/admin/portal'));
  assert.ok(!allowedWhileDue('GET', '/admin/account'));
  assert.ok(!allowedWhileDue('POST', '/admin/change-password'));
  assert.ok(!allowedWhileDue('GET', '/api/admin/site-reports'));
  assert.ok(!allowedWhileDue('POST', '/api/auth/view-as'));
});

test('service providers can open the change-password page', () => {
  assert.ok(technicianMay('GET', '/admin/change-password'));
});

test('migration adds the password age to users and the due flag to sign-ins', () => {
  const sql = readFileSync(new URL('../migrations/035_password_expiry.sql', import.meta.url), 'utf8');
  assert.match(sql, /users ADD COLUMN IF NOT EXISTS password_changed_at timestamptz;/);
  assert.match(sql, /sessions ADD COLUMN IF NOT EXISTS must_change_password boolean NOT NULL DEFAULT false/);
});
