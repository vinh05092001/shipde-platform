import assert from 'node:assert/strict';
import { test } from 'node:test';
import { projectActivity } from './projection';

const event = {
  id: '004bb98f-f07d-4868-9693-2e214f47d620',
  action: 'BRANCH_UPDATED' as const,
  occurred_at: '2026-12-02T10:15:00.000001Z',
  user_id: 'a438e524-06cf-41f5-9564-9c04ffbf4cc2',
  reason: 'correlation_id:recorded-123',
  old_value: { status: 'ACTIVE', is_default: true },
  new_value: { status: 'INACTIVE', is_default: false },
};

test('AC-COM-07-05 discloses only typed branch evidence and labels protected changes', (t) => {
  const marker = 'PRIVATE_FIXTURE';
  const messages: unknown[][] = [];
  for (const level of ['log', 'info', 'warn', 'error', 'debug'] as const) {
    t.mock.method(console, level, (...args: unknown[]) => messages.push(args));
  }
  const row = {
    ...event,
    actor: marker,
    user_id: marker,
    ip_address: marker,
    old_value: { ...event.old_value, address: marker, phone: marker },
    new_value: { ...event.new_value, note: marker, extra: { nested: marker } },
  };
  const item = projectActivity(row);
  assert.deepEqual(item, {
    id: event.id,
    action: event.action,
    occurred_at: event.occurred_at,
    actor_id: null,
    correlation_id: 'recorded-123',
    before: event.old_value,
    after: event.new_value,
    change: 'recorded',
    protected_changes: true,
  });
  const protectedOnly = projectActivity({
    ...row,
    old_value: { phone: marker },
    new_value: { phone: 'MASKED_FIXTURE' },
  });
  assert.equal(protectedOnly.change, 'protected');
  assert.equal(protectedOnly.before, null);
  assert.equal(protectedOnly.after, null);
  assert.ok(!JSON.stringify([item, protectedOnly]).includes(marker));
  assert.ok(!JSON.stringify(messages).includes(marker));
});

test('AC-COM-07-06 distinguishes create from unavailable or malformed historical evidence', () => {
  const created = projectActivity({
    ...event,
    action: 'BRANCH_CREATED',
    old_value: null,
    new_value: event.old_value,
  });
  assert.equal(created.change, 'created');
  assert.equal(created.before, null);
  assert.deepEqual(created.after, event.old_value);
  assert.equal(created.actor_id, event.user_id);
  for (const reason of [
    null,
    'free text',
    'correlation_id:bad id',
    'correlation_id:recorded-123\n',
  ]) {
    const legacy = projectActivity({
      ...event,
      user_id: null,
      reason,
      old_value: { status: ['ACTIVE'], is_default: true },
      new_value: { status: 'ACTIVE', is_default: 'false' },
    });
    assert.equal(legacy.change, 'unavailable');
    assert.equal(legacy.before, null);
    assert.equal(legacy.after, null);
    assert.equal(legacy.actor_id, null);
    assert.equal(legacy.correlation_id, null);
  }
  const absent = projectActivity({ ...event, old_value: null, new_value: null });
  assert.equal(absent.change, 'unavailable');
  const partial = projectActivity({
    ...event,
    old_value: { ...event.old_value, status: {} },
  });
  assert.equal(partial.change, 'partial');
  assert.deepEqual(partial.before, { is_default: true });
  assert.deepEqual(partial.after, { is_default: false });
});
