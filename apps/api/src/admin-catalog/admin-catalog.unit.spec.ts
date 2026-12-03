import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { test } from 'node:test';
import { registerAdminCatalogBodySkip } from './admin-catalog-body';
import { canonicalError, logCorrelation } from './admin-catalog.filter';
import { REVISION_LIMIT, revisionPage, summarizeRevisions } from './catalog-revisions';

const none = {
  carriers: [],
  services: [],
  statuses: [],
  fee_components: [],
  mappings: [],
  unmapped_mappings: [],
};

test('AC-ADM-01-04 revision page keeps database order, bounds the list and drops odd rows', () => {
  const rows = [
    { catalog_revision: 'CATALOG-2027-01-15' },
    { catalog_revision: null },
    { catalog_revision: '' },
    { catalog_revision: 'CATALOG-2026-10-31' },
  ];
  assert.deepEqual(revisionPage(rows), {
    revisions: ['CATALOG-2027-01-15', 'CATALOG-2026-10-31'],
    truncated: false,
  });
  const many = Array.from({ length: REVISION_LIMIT + 1 }, (_, i) => ({
    catalog_revision: `R-${String(1000 - i)}`,
  }));
  const page = revisionPage(many);
  assert.equal(page.revisions.length, REVISION_LIMIT);
  assert.equal(page.revisions[0], 'R-1000');
  assert.equal(page.truncated, true);
  assert.equal(revisionPage(many.slice(0, REVISION_LIMIT)).truncated, false);
});

test('AC-ADM-01-04 summaries count each table, default to zero and flag only the live revision', () => {
  const g = (catalogRevision: string, n: number) => ({ catalogRevision, _count: { _all: n } });
  const data = summarizeRevisions(
    ['DRAFT-2027', 'CATALOG-2026-10-31'],
    {
      ...none,
      carriers: [g('CATALOG-2026-10-31', 4), g('DRAFT-2027', 1), g('OTHER', 9)],
      services: [g('CATALOG-2026-10-31', 8)],
      statuses: [g('CATALOG-2026-10-31', 14)],
      fee_components: [g('CATALOG-2026-10-31', 8)],
      mappings: [g('CATALOG-2026-10-31', 40), g('DRAFT-2027', 2)],
      unmapped_mappings: [g('DRAFT-2027', 2)],
    },
    'CATALOG-2026-10-31'
  );
  assert.deepEqual(data, [
    {
      catalog_revision: 'DRAFT-2027',
      live: false,
      counts: {
        carriers: 1,
        services: 0,
        statuses: 0,
        fee_components: 0,
        mappings: 2,
        unmapped_mappings: 2,
      },
    },
    {
      catalog_revision: 'CATALOG-2026-10-31',
      live: true,
      counts: {
        carriers: 4,
        services: 8,
        statuses: 14,
        fee_components: 8,
        mappings: 40,
        unmapped_mappings: 0,
      },
    },
  ]);
  assert.deepEqual(summarizeRevisions([], none, 'CATALOG-2026-10-31'), []);
});

test('AC-ADM-01-05 error pass-through keeps typed fields only and logs only UUID correlation', () => {
  const session = canonicalError(
    { error: { code: 'SESSION_INVALID', message: 'm', retryable: false, fields: ['x'] } },
    401
  );
  assert.deepEqual(session, {
    code: 'SESSION_INVALID',
    message: 'm',
    retryable: false,
    next_action: 'LOGIN',
  });
  const plain = canonicalError(
    { error: { code: 'UNAUTHENTICATED', message: 'm', retryable: false, next_action: 7 } },
    401
  );
  assert.deepEqual(plain, { code: 'UNAUTHENTICATED', message: 'm', retryable: false });
  assert.equal(canonicalError({ error: { code: 'X', message: 'm' } }, 403), null);
  assert.equal(canonicalError({ message: 'Forbidden resource', statusCode: 403 }, 403), null);
  const uuid = '123e4567-e89b-42d3-a456-426614174000';
  assert.equal(logCorrelation(uuid), uuid);
  assert.match(logCorrelation('0912345678'), /^withheld:[0-9a-f-]{36}$/);
});

test('AC-ADM-01-06 a body sent to the revision list is drained unread; other routes are untouched', async () => {
  let middleware: (req: any, res: unknown, next: () => void) => void = () => undefined;
  registerAdminCatalogBodySkip({ use: (fn: typeof middleware) => (middleware = fn) });

  const req = Object.assign(new PassThrough(), { path: '/api/v1/admin/carrier-catalog/revisions' });
  const done = new Promise<void>((resolve) => middleware(req, {}, resolve));
  req.end('{"not json');
  await done;
  assert.deepEqual((req as { body?: unknown }).body, {});
  assert.equal(req.readableEnded, true);

  const other = Object.assign(new PassThrough(), { path: '/api/v1/carrier-catalog/carriers' });
  let passed = false;
  middleware(other, {}, () => (passed = true));
  assert.equal(passed, true);
  assert.equal((other as { body?: unknown }).body, undefined);
});
