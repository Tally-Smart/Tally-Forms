import assert from 'node:assert/strict';
import { test } from 'node:test';
import { MONTHLY_ACCRUAL, accrualDate, accruals } from '../src/employees/model.js';

test('monthly top-up is 1.75 days', () => {
  assert.equal(MONTHLY_ACCRUAL, 1.75);
});

test('top-up dates keep the day of the month, short months use their last day', () => {
  assert.equal(accrualDate('2027-01-01', 0), '2027-01-01');
  assert.equal(accrualDate('2027-01-01', 1), '2027-02-01');
  assert.equal(accrualDate('2026-12-25', 1), '2027-01-25'); // over the year end
  assert.equal(accrualDate('2027-01-31', 1), '2027-02-28');
  assert.equal(accrualDate('2027-01-31', 2), '2027-03-31'); // back to the 31st, not stuck on the 28th
  assert.equal(accrualDate('2028-01-31', 1), '2028-02-29'); // leap year
});

test('counts the top-ups that have happened, including today, and gives the next one', () => {
  assert.deepEqual(accruals(null, '2027-03-01'), { count: 0, next: null });
  assert.deepEqual(accruals('2027-01-01', '2026-12-31'), { count: 0, next: '2027-01-01' });
  assert.deepEqual(accruals('2027-01-01', '2027-01-01'), { count: 1, next: '2027-02-01' });
  assert.deepEqual(accruals('2027-01-01', '2027-06-15'), { count: 6, next: '2027-07-01' });
  assert.deepEqual(accruals('2027-01-01', '2027-12-31'), { count: 12, next: '2028-01-01' }); // 12 x 1.75 = 21 a year
});
