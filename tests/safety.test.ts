import test from 'node:test';
import assert from 'node:assert/strict';
import { checkOutboundSafety, isOptOutMessage, maskPii, sanitizeOutboundReply } from '../server/safety.js';

test('maskPii redacts phone numbers, addresses, emails, pincodes, and names', () => {
  const input = 'Call Rohan Mehta on +91 9876543210 or email rohan@example.com at Flat 302, Shanti Apartments, 560038';
  const masked = maskPii(input, { customerName: 'Rohan Mehta', customerPhone: '9876543210', pincode: '560038' });
  assert.ok(!masked.includes('9876543210'));
  assert.ok(!masked.includes('rohan@example.com'));
  assert.ok(!masked.includes('560038'));
  assert.ok(!masked.includes('Rohan Mehta'));
  assert.ok(masked.includes('[PHONE_REDACTED]'));
  assert.ok(masked.includes('[EMAIL_REDACTED]'));
  assert.ok(masked.includes('[PINCODE_REDACTED]'));
});

test('checkOutboundSafety blocks forbidden discount/refund promises but allows clear refusals', () => {
  assert.equal(checkOutboundSafety('We will give you 20% discount to accept this order').safe, false);
  assert.equal(checkOutboundSafety('Guaranteed refund if you take it today').safe, false);
  assert.equal(checkOutboundSafety("I'm sorry, I cannot offer discounts, refunds, or free delivery.").safe, true);
  assert.equal(checkOutboundSafety('Maaf kijiye, main discount offer nahi kar sakta.').safe, true);

  const sanitized = sanitizeOutboundReply('Here is 15% off for you!', 'en');
  assert.equal(sanitized.blocked, true);
  assert.ok(sanitized.text.toLowerCase().includes('cannot offer discounts'));
});

test('isOptOutMessage catches STOP across English, Hinglish, Hindi, Tamil', () => {
  assert.equal(isOptOutMessage('STOP'), true);
  assert.equal(isOptOutMessage('stop bhejna band karo'), true);
  assert.equal(isOptOutMessage('मैसेज बंद करो'), true);
  assert.equal(isOptOutMessage('செய்தி அனுப்ப வேண்டாம்'), true);
  assert.equal(isOptOutMessage('Can you deliver tomorrow morning?'), false);
});
