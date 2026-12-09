import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { MANIFESTS } from '../src/routes/app-install.js';

test('install manifests open inside their own scope and use icons that exist', () => {
  for (const [name, m] of Object.entries(MANIFESTS)) {
    assert.ok(m.start_url.startsWith(m.scope), `${name}: start_url must be inside scope`);
    assert.equal(m.display, 'standalone');
    assert.ok(m.icons.some((i) => i.sizes === '192x192'), `${name}: needs a 192px icon`);
    assert.ok(m.icons.some((i) => i.sizes === '512x512' && i.purpose === 'any'), `${name}: needs a 512px icon`);
    for (const icon of m.icons) {
      const file = path.join('public', icon.src);
      assert.ok(fs.existsSync(file), `${name}: missing ${file}`);
    }
  }
  assert.notEqual(MANIFESTS.admin.id, MANIFESTS.forms.id, 'the two apps need different ids');
});
