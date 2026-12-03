import assert from 'node:assert/strict';
import { test } from 'node:test';
import { RoleEnum } from '@prisma/client';
import { UserStatus } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { projectChanges } from './audit-log-changes';
import { decodeCursor, encodeCursor, instantMicros, parseAuditLogQuery } from './audit-log-query';

const shop = '7f0c1d2e-3b4a-4c5d-8e6f-708192a3b4c5';
const branch = 'A438E524-06CF-41F5-9564-9C04FFBF4CC2';
const marker = '0909123456 Nguyễn PRIVATE';

function failure(fn: () => unknown) {
  try {
    fn();
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    const field = err.fields?.[0];
    return [err.getStatus(), err.code, field?.field, field?.code].join(' ');
  }
  assert.fail('expected a validation error');
}

test('AC-ADM-03-10 discloses only allowlisted state fields of a recorded change', () => {
  assert.deepEqual(
    projectChanges(
      'branch',
      { status: 'ACTIVE', is_default: true, name: marker, phone: marker },
      { status: 'INACTIVE', is_default: false, address: marker, correlation_id: shop }
    ),
    {
      before: { status: 'ACTIVE', is_default: true },
      after: { status: 'INACTIVE', is_default: false },
      protected_changes: true,
    }
  );
  assert.deepEqual(
    projectChanges(
      'User',
      { role: 'OPS_CSKH', store_scopes: [branch], custom_role_id: shop },
      { role: 'ACCOUNTANT', store_scopes: ['*'], custom_role_id: null, correlation_id: shop }
    ),
    {
      before: { role: 'OPS_CSKH', store_scopes: [branch.toLowerCase()], custom_role_id: shop },
      after: { role: 'ACCOUNTANT', store_scopes: ['*'], custom_role_id: null },
      protected_changes: false,
    }
  );
  assert.deepEqual(projectChanges('Role', null, { permissions: ['audit:view', 'order:view'] }), {
    before: null,
    after: { permissions: ['audit:view', 'order:view'] },
    protected_changes: false,
  });
});

test('AC-ADM-03-11 withholds free text, off-shape values and unlisted types', () => {
  const cases: [string, unknown, unknown][] = [
    // Off-shape values of allowlisted fields: a phone in a status, a name in a scope list.
    ['branch', { status: marker }, { is_default: 'yes' }],
    ['User', { store_scopes: ['*', marker] }, { role: 'SUPERUSER' }],
    ['Role', { permissions: ['audit:view', marker] }, { name: marker, description: marker }],
    ['carrier_account', { permission_profile: { nested: marker } }, 'raw string'],
    // Types are exact (no case folding) and unlisted types disclose nothing.
    ['Branch', { status: 'ACTIVE' }, { status: 'INACTIVE' }],
    ['support_request', { status: 'OPEN', subject: marker }, [marker]],
    ['User', JSON.parse(`{"__proto__":"${marker}","constructor":"x"}`), { toString: marker }],
  ];
  for (const [type, before, after] of cases) {
    const result = projectChanges(type, before, after);
    assert.deepEqual(result, { before: null, after: null, protected_changes: true }, type);
    assert.doesNotMatch(JSON.stringify(result), /0909|PRIVATE|Nguy/);
  }
  assert.deepEqual(projectChanges('branch', null, undefined), {
    before: null,
    after: null,
    protected_changes: false,
  });
});

test('AC-ADM-03-12 accepts RFC 3339 bounds and rejects impossible or reversed ranges', () => {
  const ok = parseAuditLogQuery({
    from: '2026-12-01T00:00:00+07:00',
    to: '2026-12-01T00:00:00.000001Z',
  });
  assert.deepEqual(
    [ok.from?.text, ok.to?.text],
    ['2026-12-01T00:00:00+07:00', '2026-12-01T00:00:00.000001Z']
  );
  assert.equal(instantMicros('2026-12-01T07:00:00+07:00'), instantMicros('2026-12-01T00:00:00Z'));
  assert.equal(instantMicros('2026-11-30T19:30:00-04:30'), instantMicros('2026-12-01T00:00:00Z'));
  for (const [raw, expected] of [
    [{ from: '2026-02-30T00:00:00Z' }, 'from INVALID_DATE_TIME'],
    [{ from: '2026-02-29T00:00:00Z' }, 'from INVALID_DATE_TIME'],
    [{ to: '2026-12-01T24:00:00Z' }, 'to INVALID_DATE_TIME'],
    [{ to: '2026-12-01T00:00:60Z' }, 'to INVALID_DATE_TIME'],
    [{ to: '2026-12-01T00:00:00.1234567Z' }, 'to INVALID_DATE_TIME'],
    [{ from: '2026-12-01' }, 'from INVALID_DATE_TIME'],
    [{ from: '2026-12-01T00:00:00z' }, 'from INVALID_DATE_TIME'],
    [{ from: '2026-12-01T00:00:00+24:00' }, 'from INVALID_DATE_TIME'],
    [{ from: ['2026-12-01T00:00:00Z'] }, 'from INVALID_DATE_TIME'],
    [{ from: '2026-12-01T07:00:00+07:00', to: '2026-12-01T00:00:00Z' }, 'to INVALID_RANGE'],
    [{ from: '2026-12-02T00:00:00Z', to: '2026-12-01T00:00:00Z' }, 'to INVALID_RANGE'],
  ] as const) {
    assert.equal(
      failure(() => parseAuditLogQuery(raw)),
      `400 VALIDATION_ERROR ${expected}`
    );
  }
  assert.equal(parseAuditLogQuery({ from: '2028-02-29T23:59:59.999999Z' }).from?.text.length, 27);
});

test('AC-ADM-03-13 binds a continuation to the date range it was issued for', () => {
  const query = parseAuditLogQuery({ from: '2026-12-01T00:00:00Z', to: '2026-12-02T00:00:00Z' });
  const last = { time: '2026-12-01T10:15:00.000001Z', id: shop };
  const cursor = encodeCursor(shop, query, last);
  assert.deepEqual(decodeCursor(shop, { ...query, cursor }), last);
  for (const moved of [
    { ...query, from: null },
    { ...query, to: parseAuditLogQuery({ to: '2026-12-03T00:00:00Z' }).to },
    { ...query, from: parseAuditLogQuery({ from: '2026-12-01T07:00:00+07:00' }).from },
  ]) {
    assert.equal(
      failure(() => decodeCursor(shop, { ...moved, cursor })),
      '400 VALIDATION_ERROR cursor INVALID_CURSOR'
    );
  }
  // A1 continuations (no range in the binding) restart at the first page.
  const legacy = Buffer.from(JSON.stringify([shop, null, null, last.time, last.id])).toString(
    'base64url'
  );
  const plain = parseAuditLogQuery({});
  assert.equal(
    failure(() => decodeCursor(shop, { ...plain, cursor: legacy })),
    '400 VALIDATION_ERROR cursor INVALID_CURSOR'
  );
});

test('AC-ADM-03-10 shows every User status the audit writers record, in both casings', () => {
  // users.service writes `status.toUpperCase()` and DISABLED; bulk-audit writes the stored lower case.
  for (const status of ['DISABLED', 'disabled', 'INVITED', 'invited', 'ACTIVE', 'suspended']) {
    assert.deepEqual(
      projectChanges('User', { status: 'ACTIVE' }, { status }),
      { before: { status: 'ACTIVE' }, after: { status }, protected_changes: false },
      status
    );
  }
  // Every other enumerated value a writer records: User role (RoleEnum), branch status, profile.
  const recorded: [string, string, string[]][] = [
    ['User', 'role', Object.values(RoleEnum)],
    ['User', 'status', Object.values(UserStatus).flatMap((v) => [v, v.toUpperCase()])],
    ['branch', 'status', ['ACTIVE', 'INACTIVE']],
    ['carrier_account', 'permission_profile', ['OBSERVE', 'ACTION']],
  ];
  for (const [type, field, values] of recorded) {
    for (const value of values) {
      assert.deepEqual(
        projectChanges(type, null, { [field]: value }),
        { before: null, after: { [field]: value }, protected_changes: false },
        `${type}.${field}=${value}`
      );
    }
  }
});

test('AC-ADM-03-12 accepts any offset and four-digit year the parser allows', () => {
  for (const value of [
    '2026-12-01T00:00:00+16:00',
    '2026-12-01T00:00:00-23:59',
    '0999-01-01T00:00:00Z',
    '0000-01-01T00:00:00+01:00',
    '0048-02-29T00:00:00Z',
  ]) {
    assert.ok(parseAuditLogQuery({ from: value }).from, value);
  }
  assert.equal(instantMicros('2026-12-01T00:00:00+16:00'), instantMicros('2026-11-30T08:00:00Z'));
  assert.equal(instantMicros('1969-12-31T23:59:59.999999Z'), -1n);
  // Years below 100 are not shifted into the 1900s (Date.UTC would map 0050 to 1950).
  assert.equal(instantMicros('0050-01-01T00:00:00Z'), -60589296000000000n);
  assert.equal(instantMicros('0000-01-01T00:00:00Z'), -62167219200000000n);
  assert.equal(instantMicros('0051-02-29T00:00:00Z'), undefined);
});
