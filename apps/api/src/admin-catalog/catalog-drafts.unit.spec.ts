import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CATALOG_REVISION } from '@shipde/contracts';
import { canonicalError } from './admin-catalog.filter';
import { newRevision, rowChanges, rowTarget } from './catalog-drafts';

function failure(fn: () => unknown): { status: number; code: string; fields?: unknown } {
  try {
    fn();
  } catch (error) {
    const e = error as { getStatus(): number; getResponse(): { error: Record<string, unknown> } };
    const { code, fields } = e.getResponse().error;
    return { status: e.getStatus(), code: code as string, fields };
  }
  assert.fail('expected a canonical error');
}

const field = (name: string, code = 'INVALID_VALUE') => [
  { field: name, code, message: 'Kiểm tra trường này' },
];
const ID = '123E4567-E89B-42D3-A456-426614174000';

test('AC-ADM-01-07 a draft identifier is exactly one real CATALOG date after the live revision', () => {
  assert.equal(
    newRevision(' {"catalog_revision" : "CATALOG-2027-02-28"} ', CATALOG_REVISION),
    'CATALOG-2027-02-28'
  );
  for (const body of [
    null,
    '',
    '{"catalog_revision":"CATALOG-2027-02-30"}',
    '{"catalog_revision":"CATALOG-2026-10-31"}',
    '{"catalog_revision":"CATALOG-2020-01-01"}',
    '{"catalog_revision":"catalog-2027-01-01"}',
    '{"catalog_revision":"CATALOG-2027-01-01","x":1}',
    '{"catalog_revision":"CATALOG-2027-01-01","catalog_revision":"CATALOG-2027-01-02"}',
    '{"catalog_revision":20270101}',
  ]) {
    const f = failure(() => newRevision(body, CATALOG_REVISION));
    assert.deepEqual(f, {
      status: 400,
      code: 'VALIDATION_ERROR',
      fields: field('catalog_revision'),
    });
  }
});

test('AC-ADM-01-07 an unknown kind, malformed revision or non-UUID id is the canonical 404', () => {
  assert.deepEqual(rowTarget('CATALOG-2027-01-01', 'fee-components', ID), {
    revision: 'CATALOG-2027-01-01',
    kind: 'fee-components',
    id: ID.toLowerCase(),
  });
  for (const args of [
    ['CATALOG-2027-01-01', 'toString', ID],
    ['CATALOG-2027-01-01', 'users', ID],
    ['invalid', 'carriers', ID],
    ['CATALOG-2027-01-01', 'carriers', 'invalid'],
  ] as const) {
    assert.equal(failure(() => rowTarget(args[0], args[1], args[2])).status, 404);
  }
});

test('AC-ADM-01-07 row edits take only editable, well-typed, trimmed fields of the kind', () => {
  assert.deepEqual(rowChanges('carriers', '{"name":"  GHN Express ","description":null}'), {
    name: 'GHN Express',
    description: null,
  });
  assert.deepEqual(rowChanges('fee-components', '{"vat_applicable":false}'), {
    vat_applicable: false,
  });
  // An unknown, non-editable or empty body is reported as `body`, never echoing the key.
  for (const body of ['{}', '[]', '{"code":"X"}', '{"name":"a","rogue":1}', 'nope', null]) {
    assert.deepEqual(failure(() => rowChanges('carriers', body)).fields, field('body'));
  }
  assert.deepEqual(
    failure(() => rowChanges('services', '{"description":null,"is_active":"yes"}')).fields,
    [...field('description', 'REQUIRED'), ...field('is_active')]
  );
  assert.deepEqual(
    failure(() => rowChanges('statuses', JSON.stringify({ label: 'x'.repeat(101) }))).fields,
    field('label', 'TOO_LONG')
  );
});

test('AC-ADM-01-07 a mapping is UNMAPPED with a null code or MAPPED with a code, both together', () => {
  assert.deepEqual(rowChanges('mappings', '{"disposition":"UNMAPPED","canonical_code":null}'), {
    disposition: 'UNMAPPED',
    canonical_code: null,
  });
  assert.deepEqual(rowChanges('mappings', '{"disposition":"MAPPED","canonical_code":" LOST "}'), {
    disposition: 'MAPPED',
    canonical_code: 'LOST',
  });
  const cases: Array<[string, unknown]> = [
    ['{"disposition":"MAPPED"}', field('canonical_code', 'REQUIRED')],
    ['{"canonical_code":null}', field('disposition', 'REQUIRED')],
    ['{"disposition":"MAPPED","canonical_code":null}', field('canonical_code', 'REQUIRED')],
    ['{"disposition":"UNMAPPED","canonical_code":"LOST"}', field('canonical_code')],
    ['{"disposition":"MAYBE","canonical_code":null}', field('disposition')],
  ];
  for (const [body, fields] of cases) {
    assert.deepEqual(failure(() => rowChanges('mappings', body)).fields, fields);
  }
});

test('AC-ADM-01-07 the filter passes a typed field list through only on a 400', () => {
  const list = [{ field: 'name', code: 'REQUIRED', message: 'm', extra: 'x' }];
  const error = { code: 'VALIDATION_ERROR', message: 'm', retryable: false, fields: list };
  assert.deepEqual(canonicalError({ error }, 400)?.fields, [
    { field: 'name', code: 'REQUIRED', message: 'm' },
  ]);
  assert.equal(
    canonicalError({ error: { ...error, fields: [{ field: 1 }] } }, 400)?.fields,
    undefined
  );
  assert.equal(canonicalError({ error }, 409)?.fields, undefined);
});
