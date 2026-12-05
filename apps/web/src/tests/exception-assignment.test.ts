import assert from 'node:assert/strict';
import {
  decodeExceptionAssignment,
  MAX_CASE_VERSION,
  parseCaseVersion,
} from '../features/exception-assignment/exception-assignment-api';

const CASE_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '22222222-2222-4222-8222-222222222222';

// Version bounds 1..2147483647 whole integers only
assert.equal(parseCaseVersion('1'), 1);
assert.equal(parseCaseVersion(String(MAX_CASE_VERSION)), MAX_CASE_VERSION);
assert.equal(parseCaseVersion('0'), null);
assert.equal(parseCaseVersion(String(MAX_CASE_VERSION + 1)), null);
assert.equal(parseCaseVersion('1.0'), null);
assert.equal(parseCaseVersion('-1'), null);

const VALID = {
  id: CASE_ID,
  status: 'ASSIGNED',
  assigned_to: USER_ID,
  version: 2,
  updated_at: '2026-12-06T01:00:00.000Z',
};

const decoded = decodeExceptionAssignment(VALID);
assert.ok(decoded);
assert.equal(decoded.version, 2);

// Reject unknown status, version 0, non-UUID assigned_to, extra keys
assert.equal(decodeExceptionAssignment({ ...VALID, status: 'UNKNOWN' }), null);
assert.equal(decodeExceptionAssignment({ ...VALID, version: 0 }), null);
assert.equal(decodeExceptionAssignment({ ...VALID, assigned_to: 'not-a-uuid' }), null);
assert.equal(decodeExceptionAssignment({ ...VALID, extra: true }), null);

console.log('exception-assignment decode tests passed');
