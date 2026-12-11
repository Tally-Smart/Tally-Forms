import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareVersions, parseVersion, versionChangeSummary } from '../src/lib/app-version.js';

test('release names are compared as numbers, not text', () => {
  assert.deepEqual(parseVersion('v0.1.68'), [0, 1, 68]);
  assert.equal(parseVersion('main'), null);
  assert.ok(compareVersions('v0.1.10', 'v0.1.9') > 0);
  assert.ok(compareVersions('v0.1.67', 'v0.1.68') < 0);
  assert.equal(compareVersions('main', 'v0.1.68'), 0);
});

test('the audit log says update, rollback, redeploy or first version', () => {
  const v = (version: string, commit = 'abc1234') => ({ version, commit });
  assert.equal(versionChangeSummary(v('v0.1.68'), v('v0.1.69')), 'Portal updated from v0.1.68 to v0.1.69');
  assert.equal(versionChangeSummary(v('v0.1.69'), v('v0.1.68')), 'Portal rolled back from v0.1.69 to v0.1.68');
  assert.equal(versionChangeSummary(null, v('v0.1.69')), 'Portal is running v0.1.69 (abc1234) (first version recorded)');
  assert.equal(versionChangeSummary(v('main', 'aaa1111'), v('main', 'bbb2222')), 'Portal main redeployed (aaa1111 -> bbb2222)');
});
