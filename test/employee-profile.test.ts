import assert from 'node:assert/strict';
import { test } from 'node:test';
import { savedBy } from '../src/employees/model.js';

test('personal information: who saved it last (employee themself or the manager)', () => {
  // Saved before v0.1.56: nobody recorded, so it was the employee.
  assert.deepEqual(savedBy({ user_id: 'e1', info_updated_by: null, info_updated_by_name: '' }, 'Chris'), { name: 'Chris', self: true });
  assert.deepEqual(savedBy({ user_id: 'e1', info_updated_by: 'e1', info_updated_by_name: 'Chris Botha' }, 'Chris'), { name: 'Chris', self: true });
  assert.deepEqual(savedBy({ user_id: 'e1', info_updated_by: 'm1', info_updated_by_name: 'Cobus' }, 'Chris'), { name: 'Cobus', self: false });
  // The manager's login was deleted later (id set to NULL): the name is kept.
  assert.deepEqual(savedBy({ user_id: 'e1', info_updated_by: null, info_updated_by_name: 'Cobus' }, 'Chris'), { name: 'Cobus', self: false });
});
