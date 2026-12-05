import assert from 'node:assert/strict';
import {
  decodeRetentionPolicy,
  parseRetentionDaysInput,
} from '../features/privacy-retention/retention-api';

const USER_ID = '11111111-1111-4111-8111-111111111111';

// Parse whole days 30..3650 or empty -> null
assert.deepEqual(parseRetentionDaysInput(''), { ok: true, value: null });
assert.deepEqual(parseRetentionDaysInput('   '), { ok: true, value: null });
assert.deepEqual(parseRetentionDaysInput('30'), { ok: true, value: 30 });
assert.deepEqual(parseRetentionDaysInput('3650'), { ok: true, value: 3650 });
assert.deepEqual(parseRetentionDaysInput('29'), { ok: false });
assert.deepEqual(parseRetentionDaysInput('3651'), { ok: false });
assert.deepEqual(parseRetentionDaysInput('90.5'), { ok: false });
assert.deepEqual(parseRetentionDaysInput('-30'), { ok: false });

// Valid unset and configured policies
assert.ok(
  decodeRetentionPolicy({
    data_class: 'SOURCE_ORDER_PII',
    retention_days: null,
    updated_by: null,
    updated_at: null,
  })
);
assert.ok(
  decodeRetentionPolicy({
    data_class: 'EXPORT_FILES',
    retention_days: 180,
    updated_by: USER_ID,
    updated_at: '2026-12-05T10:00:00.000Z',
  })
);

// Reject out-of-range days, mismatched updated_by/updated_at pair, unknown class, extra keys
assert.equal(
  decodeRetentionPolicy({
    data_class: 'EXPORT_FILES',
    retention_days: 10,
    updated_by: USER_ID,
    updated_at: '2026-12-05T10:00:00.000Z',
  }),
  null
);
assert.equal(
  decodeRetentionPolicy({
    data_class: 'EXPORT_FILES',
    retention_days: 90,
    updated_by: USER_ID,
    updated_at: null,
  }),
  null
);
assert.equal(
  decodeRetentionPolicy({
    data_class: 'AUDIT_LOGS',
    retention_days: 90,
    updated_by: null,
    updated_at: null,
  }),
  null
);
assert.equal(
  decodeRetentionPolicy({
    data_class: 'EXPORT_FILES',
    retention_days: 90,
    updated_by: null,
    updated_at: null,
    extra: true,
  }),
  null
);

console.log('retention-policies decode tests passed');
