import assert from 'node:assert/strict';
import {
  decodeSupportAccessGrant,
  decodeSupportRequestPage,
  parseDurationHours,
} from '../features/support-access/support-access-api';

const ACTIVE_GRANT = {
  id: '11111111-1111-4111-8111-111111111111',
  purpose: 'SUPPORT_REQUEST',
  scope: 'READ_ONLY',
  status: 'ACTIVE',
  granted_by: '22222222-2222-4222-8222-222222222222',
  granted_at: '2026-12-05T10:00:00.000Z',
  expires_at: '2026-12-06T10:00:00.000Z',
  revoked_by: null,
  revoked_at: null,
};

const REVOKED_GRANT = {
  ...ACTIVE_GRANT,
  status: 'REVOKED',
  revoked_by: '22222222-2222-4222-8222-222222222222',
  revoked_at: '2026-12-05T11:00:00.000Z',
};

// Duration bounds 1..72 whole integers only
assert.equal(parseDurationHours('1'), 1);
assert.equal(parseDurationHours('24'), 24);
assert.equal(parseDurationHours('72'), 72);
assert.equal(parseDurationHours('0'), null);
assert.equal(parseDurationHours('73'), null);
assert.equal(parseDurationHours('24.5'), null);
assert.equal(parseDurationHours('-4'), null);
assert.equal(parseDurationHours('abc'), null);

// Valid ACTIVE and REVOKED grants
assert.ok(decodeSupportAccessGrant(ACTIVE_GRANT));
assert.ok(decodeSupportAccessGrant(REVOKED_GRANT));

// Reject REVOKED without revoked_by / revoked_at
assert.equal(decodeSupportAccessGrant({ ...ACTIVE_GRANT, status: 'REVOKED' }), null);

// Reject ACTIVE with revoked_at set
assert.equal(
  decodeSupportAccessGrant({
    ...ACTIVE_GRANT,
    revoked_by: '22222222-2222-4222-8222-222222222222',
    revoked_at: '2026-12-05T11:00:00.000Z',
  }),
  null
);

// Reject partial revocation pair (revoked_by set, revoked_at null)
assert.equal(
  decodeSupportAccessGrant({
    ...ACTIVE_GRANT,
    revoked_by: '22222222-2222-4222-8222-222222222222',
  }),
  null
);

// FEAT-SEC-02 D9: the scope is required and closed
assert.equal(
  decodeSupportAccessGrant({ ...ACTIVE_GRANT, scope: 'READ_WRITE' })?.scope,
  'READ_WRITE'
);
assert.equal(decodeSupportAccessGrant({ ...ACTIVE_GRANT, scope: 'ADMIN' }), null);
const { scope: _scope, ...withoutScope } = ACTIVE_GRANT;
assert.equal(decodeSupportAccessGrant(withoutScope), null);

// Reject unknown purpose or extra keys
assert.equal(decodeSupportAccessGrant({ ...ACTIVE_GRANT, purpose: 'UNKNOWN' }), null);
assert.equal(decodeSupportAccessGrant({ ...ACTIVE_GRANT, extra: 1 }), null);

// FEAT-SEC-02 D11: the request log is closed; nulls are allowed, unknown values are not
const EVENT = {
  id: '44444444-4444-4444-8444-000000000001',
  support_grant_id: ACTIVE_GRANT.id,
  method: 'POST',
  route_template: '/api/v1/admin/shops/:merchantId/audit-logs',
  scope: 'READ_ONLY',
  outcome: 'DENIED_READ_ONLY',
  actor_id: '33333333-3333-4333-8333-333333333333',
  occurred_at: '2026-12-09T10:00:00.000Z',
};
const PAGE = { items: [EVENT], page: 1, page_size: 20, has_more: false };
assert.equal(decodeSupportRequestPage(PAGE)?.items[0]?.outcome, 'DENIED_READ_ONLY');
assert.ok(
  decodeSupportRequestPage({ ...PAGE, items: [{ ...EVENT, method: null, actor_id: null }] })
);
assert.equal(decodeSupportRequestPage({ ...PAGE, items: [{ ...EVENT, method: 'TRACE' }] }), null);
assert.equal(
  decodeSupportRequestPage({
    ...PAGE,
    items: [{ ...EVENT, route_template: '/x?phone=0909123456' }],
  }),
  null
);
assert.equal(decodeSupportRequestPage({ ...PAGE, items: [{ ...EVENT, body: {} }] }), null);
assert.equal(decodeSupportRequestPage({ ...PAGE, page: 0 }), null);

console.log('support-access decode tests passed');
