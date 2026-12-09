import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { pendingVerificationContact } from '@/components/auth/register-outcome';

// Leak-scrape P1-2: the API answers new and existing identifiers with the same body (no ids).
const genericReply = {
  status: 'PENDING_VERIFICATION',
  email: 'owner@example.test',
  message: 'Kiểm tra email hoặc tin nhắn để xem hướng dẫn tiếp theo.',
};

test('the generic reply leads to the check-your-inbox step for the submitted contact', () => {
  assert.deepEqual(
    pendingVerificationContact(genericReply, { email: 'owner@example.test', phone: '' }),
    { email: 'owner@example.test', phone: '' }
  );
});

test('falls back to what the user typed when the reply carries no contact', () => {
  assert.deepEqual(pendingVerificationContact({}, { email: '', phone: '0912345678' }), {
    email: '',
    phone: '0912345678',
  });
});

test('never needs account ids to continue', () => {
  const withoutIds = pendingVerificationContact(genericReply, { email: '', phone: '' });
  assert.equal(withoutIds.email, 'owner@example.test');
});

test('preserves both submitted contacts when both are provided', () => {
  const submitted = { email: 'owner@example.test', phone: '0912345678' };
  assert.deepEqual(pendingVerificationContact(genericReply, submitted), submitted);
});
