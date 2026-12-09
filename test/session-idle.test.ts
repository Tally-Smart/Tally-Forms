import assert from 'node:assert/strict';
import { test } from 'node:test';
import { IDLE_GRACE_SECONDS, idleLimitSeconds, idleMinutesText } from '../src/auth.js';
import { config } from '../src/config.js';

test('backend sign-ins end after 5 minutes idle by default, with a short server grace', () => {
  assert.equal(config.sessionIdleMinutes, 5);
  assert.equal(idleMinutesText(), '5 minutes');
  assert.equal(idleLimitSeconds(), 5 * 60 + IDLE_GRACE_SECONDS);
  assert.ok(IDLE_GRACE_SECONDS <= 60, 'grace must stay short');
});
