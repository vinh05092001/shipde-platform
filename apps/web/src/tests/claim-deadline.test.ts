import assert from 'node:assert/strict';
import {
  decodeClaimDeadline,
  decodeClaimDeadlineRecord,
  localDateTimeToVietnamRfc3339,
} from '../features/claim-deadlines/claim-deadline-api';

const VALID_DEADLINE = {
  carrier_code: 'GHN',
  claim_category: 'LOST',
  trigger_event: 'DELIVERED',
  trigger_occurred_at: '2026-12-01T03:00:00.000Z',
  time_zone: 'Asia/Ho_Chi_Minh',
  trigger_local_date: '2026-12-01',
  deadline_days: 30,
  deadline_local_date: '2026-12-31',
  deadline_at: '2026-12-31T16:59:59.999Z',
  evidence_requirements: ['PACKING_PHOTO', 'INVOICE'],
  policy: {
    id: '11111111-1111-4111-8111-111111111111',
    version: 2,
    effective_from: '2026-01-01',
    effective_to: null,
  },
};

// Local datetime to RFC 3339 (+07:00)
assert.equal(localDateTimeToVietnamRfc3339('2026-12-01T10:00'), '2026-12-01T10:00:00+07:00');
assert.equal(localDateTimeToVietnamRfc3339('2026-12-01T10:00:45'), '2026-12-01T10:00:45+07:00');
assert.equal(localDateTimeToVietnamRfc3339('1999-12-31T23:59'), null);
assert.equal(localDateTimeToVietnamRfc3339('2026-02-30T10:00'), null);
assert.equal(localDateTimeToVietnamRfc3339('invalid'), null);

// Valid ClaimDeadline
const decoded = decodeClaimDeadline(VALID_DEADLINE);
assert.ok(decoded);
assert.equal(decoded.deadline_local_date, '2026-12-31');
assert.equal(decoded.policy.version, 2);

// Reject invalid deadline_days, unknown evidence, extra keys
assert.equal(decodeClaimDeadline({ ...VALID_DEADLINE, deadline_days: 0 }), null);
assert.equal(decodeClaimDeadline({ ...VALID_DEADLINE, deadline_days: 366 }), null);
assert.equal(decodeClaimDeadline({ ...VALID_DEADLINE, evidence_requirements: ['UNKNOWN'] }), null);
assert.equal(decodeClaimDeadline({ ...VALID_DEADLINE, extra: true }), null);

// Valid ClaimDeadlineRecord
const record = decodeClaimDeadlineRecord({
  claim_id: '22222222-2222-4222-8222-222222222222',
  deadline: VALID_DEADLINE,
  trigger_source: 'SHIPMENT_EVENT',
  expired: false,
  evaluated_at: '2026-12-05T10:00:00.000Z',
});
assert.ok(record);
assert.equal(record.expired, false);
assert.equal(record.trigger_source, 'SHIPMENT_EVENT');

// Reject unknown trigger_source or non-boolean expired
assert.equal(
  decodeClaimDeadlineRecord({
    claim_id: '22222222-2222-4222-8222-222222222222',
    deadline: VALID_DEADLINE,
    trigger_source: 'OTHER',
    expired: false,
    evaluated_at: '2026-12-05T10:00:00.000Z',
  }),
  null
);
assert.equal(
  decodeClaimDeadlineRecord({
    claim_id: '22222222-2222-4222-8222-222222222222',
    deadline: VALID_DEADLINE,
    trigger_source: 'SHIPMENT_EVENT',
    expired: 'false',
    evaluated_at: '2026-12-05T10:00:00.000Z',
  }),
  null
);

console.log('claim-deadline decode tests passed');
