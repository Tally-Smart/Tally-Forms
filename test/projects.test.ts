import assert from 'node:assert/strict';
import { test } from 'node:test';
import { technicianMay } from '../src/auth.js';
import { canSee, projectSchema, reference, type ProjectRow } from '../src/projects/model.js';

const A = '11111111-1111-1111-1111-111111111111';
const B = '22222222-2222-2222-2222-222222222222';

test('references: PRJ-001 for projects, SJ-001 for small jobs', () => {
  assert.equal(reference({ kind: 'project', number: 7 }), 'PRJ-007');
  assert.equal(reference({ kind: 'small_job', number: 12 }), 'SJ-012');
});

test('form: name and type needed; tick boxes become contributors; the person in charge is not also a contributor', () => {
  assert.equal(projectSchema.safeParse({ kind: 'project', name: '' }).success, false);
  assert.equal(projectSchema.safeParse({ kind: 'other', name: 'x' }).success, false);
  const p = projectSchema.parse({ kind: 'small_job', name: ' Gate motor ', lead_id: A, [`member_${A}`]: 'on', [`member_${B}`]: 'on', member_bad: 'on', start_date: '', due_date: '2027-01-10' });
  assert.equal(p.name, 'Gate motor');
  assert.equal(p.status, 'active');
  assert.deepEqual(p.members, [B]);
  assert.equal(p.start_date, null);
  assert.equal(p.due_date, '2027-01-10');
});

test('form: due date may not be before the start date', () => {
  assert.equal(projectSchema.safeParse({ kind: 'project', name: 'x', start_date: '2027-02-01', due_date: '2027-01-01' }).success, false);
  assert.equal(projectSchema.safeParse({ kind: 'project', name: 'x', start_date: 'nope' }).success, false);
});

test('who can open a project: the manager, the person in charge and contributors', () => {
  const p = { lead_id: A, members: [{ id: B, name: 'Tim', technician: true }] } as unknown as ProjectRow;
  const u = (id: string, cards: string[] = []) => ({ id, cards, isTechnician: false });
  assert.equal(canSee(u(A), p), true);
  assert.equal(canSee(u(B), p), true);
  assert.equal(canSee(u('x'), p), false);
  assert.equal(canSee(u('x', ['projects']), p), true); // a manager with the Projects right
  assert.equal(canSee(u('x', ['leave']), p), false); // a manager without it
});

test('technicians can open a project page but not the list or the API', () => {
  assert.equal(technicianMay('GET', `/admin/projects/${A}`), true);
  assert.equal(technicianMay('GET', '/admin/projects'), false);
  assert.equal(technicianMay('GET', '/admin/my-projects'), true);
  assert.equal(technicianMay('POST', '/api/admin/projects'), false);
});
