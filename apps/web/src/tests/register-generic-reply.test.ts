import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  identifierChoiceError,
  pendingVerificationContact,
} from '@/components/auth/register-outcome';

// Leak-scrape P1-2: the API answers new and existing identifiers with the same body (no ids).
const genericReply = {
  status: 'PENDING_VERIFICATION',
  email: 'owner@example.test',
  message: 'Đã gửi hướng dẫn xác thực. Vui lòng kiểm tra email hoặc tin nhắn để tiếp tục.',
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

test('asks for one identifier when both email and phone are filled', () => {
  assert.equal(
    identifierChoiceError('owner@example.test', '0912345678'),
    'Chỉ nhập email hoặc số điện thoại, không nhập cả hai'
  );
  assert.equal(identifierChoiceError('owner@example.test', ''), null);
  assert.equal(identifierChoiceError('', '0912345678'), null);
});
