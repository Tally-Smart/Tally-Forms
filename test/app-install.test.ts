import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { MANIFEST } from '../src/routes/app-install.js';

test('the installed app opens on "Choose a form" and uses icons that exist', () => {
  assert.equal(MANIFEST.start_url, '/');
  assert.equal(MANIFEST.scope, '/', 'forms and the backend must open in the same app window');
  assert.equal(MANIFEST.display, 'standalone');
  assert.ok(MANIFEST.icons.some((i) => i.sizes === '192x192'), 'needs a 192px icon');
  assert.ok(MANIFEST.icons.some((i) => i.sizes === '512x512' && i.purpose === 'any'), 'needs a 512px icon');
  for (const icon of MANIFEST.icons) assert.ok(fs.existsSync(path.join('public', icon.src)), `missing ${icon.src}`);
  for (const s of MANIFEST.shortcuts) assert.ok(s.url.startsWith(MANIFEST.scope));
});
