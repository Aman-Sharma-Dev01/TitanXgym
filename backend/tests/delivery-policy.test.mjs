import test from 'node:test';
import assert from 'node:assert/strict';
import { deliveryPriority, messagingLimits, retryDelay } from '../server/services/deliveryPolicy.ts';

test('rate-limit headers accept seconds and HTTP dates with a bounded fallback for invalid input', () => {
  const now = Date.parse('2026-12-01T12:00:00Z');
  assert.equal(retryDelay('120', now), 120);
  assert.equal(retryDelay('Tue, 01 Dec 2026 12:02:30 GMT', now), 150);
  assert.equal(retryDelay('invalid', now), 60);
  assert.equal(retryDelay(null, now), 60);
  assert.ok(deliveryPriority('payment_receipt') > deliveryPriority('expiry_0d'));
  assert.ok(deliveryPriority('expiry_0d') > deliveryPriority('expiry_7d'));
});

test('the messaging budget accepts zero and rejects malformed limits', () => {
  const previous = process.env.RESEND_DAILY_LIMIT;
  try {
    process.env.RESEND_DAILY_LIMIT = '0';
    assert.equal(messagingLimits().resendDaily, 0);
    process.env.RESEND_DAILY_LIMIT = '-10';
    assert.throws(messagingLimits, /RESEND_DAILY_LIMIT/);
  } finally {
    if (previous === undefined) delete process.env.RESEND_DAILY_LIMIT;
    else process.env.RESEND_DAILY_LIMIT = previous;
  }
});
