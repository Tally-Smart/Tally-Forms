import assert from 'node:assert/strict';
import { test } from 'node:test';
import { FORMS } from '../src/forms/registry.js';
import { changeTargets, decodeScreenshot, newSuggestionSchema, reference, statusSchema, STATUSES } from '../src/suggestions/model.js';

const PNG_1PX = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';

test('suggestion references are SG-001 style', () => {
  assert.equal(reference(1), 'SG-001');
  assert.equal(reference(42), 'SG-042');
  assert.equal(reference(1234), 'SG-1234');
});

test('a change can be about any form, the suggestions page or the backend', () => {
  for (const f of FORMS) assert.ok(changeTargets().includes(f.title));
  assert.ok(changeTargets().includes('Backend (general)'));
});

test('screenshots must really be pictures, never SVG or other files', () => {
  const ok = decodeScreenshot('shot.png', PNG_1PX);
  assert.ok(typeof ok !== 'string');
  assert.equal(ok.mime, 'image/png');
  // The declared type is ignored; the bytes decide.
  const svg = `data:image/png;base64,${Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>').toString('base64')}`;
  assert.equal(typeof decodeScreenshot('evil.png', svg), 'string');
  assert.equal(typeof decodeScreenshot('x', 'not a data url'), 'string');
  const big = `data:image/png;base64,${Buffer.alloc(3_100_000, 0x89).toString('base64')}`;
  assert.match(decodeScreenshot('big.png', big) as string, /too large/);
});

test('a change suggestion must say which form; a new form idea need not', () => {
  const base = { title: 'Photo section', description: 'Technicians want to attach site photos.', priority: 'High' };
  assert.equal(newSuggestionSchema.safeParse({ ...base, kind: 'new_form' }).success, true);
  assert.equal(newSuggestionSchema.safeParse({ ...base, kind: 'change' }).success, false);
  assert.equal(newSuggestionSchema.safeParse({ ...base, kind: 'change', form_name: FORMS[0].title }).success, true);
  assert.equal(newSuggestionSchema.safeParse({ ...base, kind: 'new_form', priority: 'Urgent' }).success, false);
  assert.equal(newSuggestionSchema.safeParse({ ...base, kind: 'new_form', screenshots: Array(7).fill({ name: 'a', data: PNG_1PX }) }).success, false);
});

test('the tracker has the agreed statuses', () => {
  assert.deepEqual(Object.values(STATUSES), ['New', 'Under review', 'Planned', 'In progress', 'Implemented', 'Declined']);
  assert.equal(statusSchema.safeParse({ status: 'implemented', released_in: 'v0.1.11' }).success, true);
  assert.equal(statusSchema.safeParse({ status: 'done' }).success, false);
});
