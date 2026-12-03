import assert from 'node:assert/strict';
import { test } from 'node:test';
import { auditCorrelationId, auditCorrelationReason } from './audit-correlation';

const ID = '3f2b8c1e-9a4d-4e7f-8b6a-1c2d3e4f5a6b';

test('TASK-AI-268 AC1 a UUID correlation id is kept unchanged', () => {
  assert.equal(auditCorrelationId(ID), ID);
  assert.equal(auditCorrelationId(ID.toUpperCase()), ID.toUpperCase());
  assert.equal(auditCorrelationReason(ID), `correlation_id:${ID}`);
});

test('TASK-AI-268 AC1 a phone number or other free text never reaches an audit row', () => {
  for (const value of ['0912345678', '+84912345678', 'corr-upload-123', `${ID}x`, ` ${ID}`, '']) {
    assert.equal(auditCorrelationId(value), null, value);
    assert.equal(auditCorrelationReason(value), null, value);
  }
  for (const value of [undefined, null, 42, { id: ID }, [ID]]) {
    assert.equal(auditCorrelationId(value), null);
    assert.equal(auditCorrelationReason(value), null);
  }
});
