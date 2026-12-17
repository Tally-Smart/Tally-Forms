import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isMine, mineSql } from '../src/service-providers/mine.js';

const me = { id: '0b6f3c1e-9d2a-4c55-8f4e-1a2b3c4d5e6f', name: 'Sam  Sipho ' };

test('a submission is a service provider\'s own when they sent it or are named as technician/trainer (v0.1.117)', () => {
  assert.ok(isMine(me, { owner_id: me.id, data: {} }));
  assert.ok(isMine(me, { owner_id: null, data: { technician_name: ' sam sipho' } }));
  assert.ok(isMine(me, { owner_id: null, data: { trainer_name: 'SAM SIPHO' } }));
  assert.ok(!isMine(me, { owner_id: null, data: { technician_name: 'Sam Sipho Jr' } }));
  assert.ok(!isMine(me, { owner_id: 'someone-else', data: { client_name: 'Sam Sipho' } }));
  assert.ok(!isMine({ id: me.id, name: '  ' }, { owner_id: null, data: { technician_name: '' } }));
});

test('the SQL takes the user id and name as parameters, after the ones already there', () => {
  const params: unknown[] = ['signoff-handover'];
  const sql = mineSql(me, params);
  assert.deepEqual(params, ['signoff-handover', me.id, 'sam sipho']);
  assert.match(sql, /owner_id = \$2/);
  assert.match(sql, /data->>'technician_name'/);
  assert.match(sql, /data->>'trainer_name'/);
  assert.ok(!sql.includes('Sam'));
});
