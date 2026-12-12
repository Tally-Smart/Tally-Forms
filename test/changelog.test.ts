import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareVersions, parseVersion } from '../src/lib/app-version.js';
import { CHANGELOG, changeLine, changesBetween } from '../src/lib/changelog.js';

test('every release from v0.1.0 has a changelog line, none skipped', () => {
  const versions = Object.keys(CHANGELOG).sort(compareVersions);
  versions.forEach((v, i) => {
    assert.ok(parseVersion(v), `${v} is not vX.Y.Z`);
    assert.ok(CHANGELOG[v]!.trim().length > 3, `${v} has no line`);
    if (i) assert.equal(parseVersion(v)![2], parseVersion(versions[i - 1]!)![2]! + 1, `gap before ${v}`);
  });
  assert.equal(versions[0], 'v0.1.0');
});

test('an update lists each version in between, oldest first', () => {
  assert.deepEqual(changesBetween('v0.1.69', 'v0.1.72').map((c) => c.version), ['v0.1.70', 'v0.1.71', 'v0.1.72']);
  assert.equal(changesBetween('v0.1.71', 'v0.1.72')[0]!.line, 'Clear submissions removed');
  assert.equal(changeLine('0.1.10'), CHANGELOG['v0.1.10']);
});

test('a rollback lists the versions undone; first record and odd names', () => {
  assert.deepEqual(changesBetween('v0.1.72', 'v0.1.70').map((c) => c.version), ['v0.1.71', 'v0.1.72']);
  assert.deepEqual(changesBetween(null, 'v0.1.69').map((c) => c.version), ['v0.1.69']);
  assert.deepEqual(changesBetween('main', 'main'), []);
  assert.deepEqual(changesBetween('v0.1.72', 'v0.1.72'), []);
});
