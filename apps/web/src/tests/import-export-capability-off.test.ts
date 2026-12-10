import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import { requestProblem } from '@/features/exports/export-state';
import { toImportRequestError } from '@/features/imports/api';
import { toPromoteRequestError } from '@/features/imports/promote-api';
import {
  capabilityOffMessage,
  capabilityOffOf,
  UNKNOWN_CAPABILITY,
} from '@/features/shop-entitlements/capability-off';

// FEAT-ADM-06 (UI QA 10/12 N1): a capability Ship Dễ switched off is not a role-permission 403.
const off = (capability?: unknown) => ({
  error: { code: 'CAPABILITY_DISABLED', message: 'server text', capability },
  meta: { correlation_id: 'corr-cap' },
});
const forbidden = { error: { code: 'FORBIDDEN', message: 'server text' } };

test('capabilityOffOf reads only CAPABILITY_DISABLED bodies', () => {
  assert.equal(capabilityOffOf(off('DATA_EXPORT')), 'DATA_EXPORT');
  assert.equal(capabilityOffOf(off('NOT_A_CAPABILITY')), UNKNOWN_CAPABILITY);
  assert.equal(capabilityOffOf(off()), UNKNOWN_CAPABILITY);
  assert.equal(capabilityOffOf(forbidden), null);
  assert.equal(capabilityOffOf(null), null);
  assert.match(
    capabilityOffMessage('BULK_IMPORT'),
    /Ship Dễ đã tắt tính năng “Nhập và tạo đơn hàng loạt”/
  );
  assert.match(capabilityOffMessage(UNKNOWN_CAPABILITY), /Ship Dễ đã tắt tính năng này/);
});

test('exports: a DATA_EXPORT refusal is capability_off; a role 403 stays forbidden', () => {
  // The api's error projection is internal; requestProblem takes the projected shape.
  const cap = requestProblem(
    { status: 403, code: 'CAPABILITY_DISABLED', fields: [], capability: 'DATA_EXPORT' },
    'warehouses'
  );
  assert.equal(cap.kind, 'capability_off');
  assert.equal(cap.capability, 'DATA_EXPORT');
  assert.equal(cap.retry, false);
  assert.match(cap.message, /Ship Dễ đã tắt tính năng/);
  assert.doesNotMatch(cap.message, /iam:shop_config/);

  const role = requestProblem({ status: 403, code: 'FORBIDDEN', fields: [] }, 'users');
  assert.equal(role.kind, 'forbidden');
  assert.match(role.message, /iam:manage_users/);
});

test('imports: the request error carries the capability only for CAPABILITY_DISABLED 403s', () => {
  const cap = toImportRequestError(403, off('BULK_IMPORT'));
  assert.equal(cap.capability, 'BULK_IMPORT');
  assert.equal(cap.code, 'CAPABILITY_DISABLED');
  assert.equal(toImportRequestError(403, forbidden).capability, undefined);
  // Not a 403: never read as a switched-off capability.
  assert.equal(toImportRequestError(400, off('BULK_IMPORT')).capability, undefined);
});

test('import promotion: CAPABILITY_DISABLED is capability_off, FORBIDDEN stays forbidden', () => {
  const cap = toPromoteRequestError(403, off('BULK_IMPORT'));
  assert.equal(cap.kind, 'capability_off');
  assert.equal(cap.capability, 'BULK_IMPORT');
  assert.equal(toPromoteRequestError(403, forbidden).kind, 'forbidden');
  assert.equal(
    toPromoteRequestError(403, { error: { code: 'SCOPE_UNAUTHORIZED' } }).kind,
    'scope_unauthorized'
  );
});

test('source-order imports: CAPABILITY_DISABLED is capability_off, FORBIDDEN stays forbidden', async () => {
  const { profileSourceOrderImport } = await import(
    '@/features/source-order-imports/source-order-imports-api'
  );
  const realFetch = globalThis.fetch;
  try {
    for (const [body, kind] of [
      [off('BULK_IMPORT'), 'capability_off'],
      [forbidden, 'forbidden'],
    ] as const) {
      globalThis.fetch = (async () =>
        new Response(JSON.stringify(body), { status: 403 })) as unknown as typeof fetch;
      const res = await profileSourceOrderImport('token', 'source_order_id\nDH-1');
      assert.equal(res.ok, false);
      if (res.ok) continue;
      assert.equal(res.kind, kind);
      if (res.kind === 'capability_off') assert.equal(res.capability, 'BULK_IMPORT');
    }
  } finally {
    globalThis.fetch = realFetch;
  }
});
