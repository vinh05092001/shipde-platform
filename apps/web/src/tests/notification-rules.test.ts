import * as assert from 'node:assert';
import type { NotificationDeliveryRecoveryItemDto } from '@shipde/contracts';
import { internalPath } from '@/components/notifications/internal-link';
import {
  createRedeliverCommand,
  isUncertainAfter,
} from '@/components/notifications/redeliver-command';
import { getNavigation, personalTargets } from '@/components/shell/navigation';

// AC-COM-09-07: only internal paths become links, checked the way a browser reads them.
for (const path of ['/settings/carriers', '/orders/0e7c9f3a', '/claims/a%20b']) {
  assert.equal(internalPath(path), path);
}
const unsafe = [
  'https://evil.example/x',
  'javascript:alert(1)',
  '//evil.example',
  '/\\evil.example',
  '/\t/evil.example',
  '/\n\\evil.example',
  '/.//evil.example',
  '/..//evil.example',
  'orders/1',
  '',
  ' /orders/1',
  '/orders/1?token=abc',
  '/orders/1#token=abc',
  null,
  undefined,
  42,
];
for (const link of unsafe) {
  assert.equal(internalPath(link), null, `must refuse ${JSON.stringify(link)}`);
}

// AC-COM-09-10 / D5: the body is fixed, and each new decision gets a new key.
const row: NotificationDeliveryRecoveryItemDto = {
  id: '00000000-0000-4000-8000-000000000001',
  notification_id: '00000000-0000-4000-8000-000000000002',
  event_type: 'EVT-COM-09-01',
  severity: 'high',
  title: 'Fixture',
  recipient_email_masked: 'f***@example.test',
  channel: 'email',
  state: 'UNKNOWN',
  attempts: 2,
  provider_submission_id: 'fixture-submission-2',
  provider_message_id: null,
  last_error_code: null,
  created_at: '2026-12-01T00:00:00.000Z',
  updated_at: '2026-12-01T00:00:00.000Z',
};
const sent = createRedeliverCommand(row, 'MARK_SENT', ' fixture-message ');
const release = createRedeliverCommand(row, 'RELEASE_FOR_RETRY', 'ignored');
assert.ok(sent && release);
assert.ok(Object.isFrozen(sent.body));
assert.equal(sent.body.expected_attempt, 2);
assert.equal(sent.body.expected_provider_submission_id, 'fixture-submission-2');
assert.equal(sent.body.provider_message_id, 'fixture-message');
assert.equal(release.body.provider_message_id, null);
assert.match(sent.body.idempotency_key, /^[0-9a-f]{32}$/);
assert.notEqual(sent.body.idempotency_key, release.body.idempotency_key);
assert.equal(
  createRedeliverCommand({ ...row, provider_submission_id: null }, 'MARK_SENT', ''),
  null
);

assert.equal(isUncertainAfter({ kind: 'unavailable' }, false), true);
for (const kind of ['unauthenticated', 'forbidden'] as const) {
  assert.equal(isUncertainAfter({ kind }, false), false);
  assert.equal(isUncertainAfter({ kind }, true), true);
}
for (const kind of ['conflict', 'validation', 'not_found'] as const) {
  assert.equal(isUncertainAfter({ kind }, true), false);
}

// D2/D5: every member can open the center; only OWNER gets Job/queue.
const ids = (role?: string) =>
  getNavigation(['claim:verify_submit'], role).map((target) => target.id);
assert.deepEqual(ids(), ['claims']);
assert.deepEqual(ids('WAREHOUSE'), ['claims', 'notifications']);
assert.deepEqual(ids('OWNER'), ['claims', 'notifications', 'notification-deliveries']);
assert.deepEqual(getNavigation([], 'OWNER'), []);
assert.ok(personalTargets.some((target) => target.href === '/settings/notifications'));

console.log('PASS: notification link, command and menu rules');
