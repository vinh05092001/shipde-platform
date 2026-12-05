import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ImportDetailView, ImportRevisionView } from '@/features/imports/detail-api';
import {
  asPromoteRequestError,
  canPromoteBranchImport,
  decodePromoteResult,
  isLatestBranchRevision,
  promoteBranchImport,
  promoteErrorCopy,
  shouldRefreshAfterPromoteError,
  toPromoteRequestError,
} from '@/features/imports/promote-api';

// FEAT-COM-04 Slice B1d (AC-COM-04-10f): branch CSV promotion client, eligibility and safe errors.
const ID = '11111111-1111-4111-8111-111111111111';
const REV1_ID = '11111111-1111-4111-8111-111111111110';
const REV3_ID = '11111111-1111-4111-8111-111111111113';

function makeRev(overrides: Partial<ImportRevisionView> = {}): ImportRevisionView {
  return {
    id: ID,
    file_name: 'chi-nhanh.csv',
    status: 'STAGED',
    revision: 2,
    total_rows: 10,
    valid_rows: 9,
    error_rows: 0,
    warning_rows: 1,
    created_at: '2026-12-02T09:30:00.000Z',
    promoted_at: null,
    ...overrides,
  };
}

function makeDetail(overrides: Partial<ImportDetailView> = {}): ImportDetailView {
  const base = makeRev(overrides);
  return {
    ...base,
    file_hash: 'a1b2c3d4e5f60718293a4b5c6d7e8f90123456789abcdef0123456789abcdef0',
    updated_at: '2026-12-02T09:31:00.000Z',
    revisions: [base, makeRev({ id: REV1_ID, revision: 1, status: 'PROMOTED' })],
    ...overrides,
  };
}

const okBody = (
  dataOverrides: Record<string, unknown> = {},
  meta: Record<string, unknown> = {}
) => ({
  success: true,
  data: {
    id: ID,
    status: 'PROMOTED',
    promoted_rows_count: 10,
    promoted_at: '2026-12-05T08:30:00.000Z',
    superseded_revisions_count: 1,
    ...dataOverrides,
  },
  meta: { correlation_id: 'corr-promote-ok', ...meta },
});

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function stubFetch(handler: (url: string, init: RequestInit) => Response | Promise<Response>) {
  const seen: Array<{ url: string; method: string; auth: string; body: unknown }> = [];
  globalThis.fetch = (async (url: unknown, init: RequestInit) => {
    seen.push({
      url: String(url),
      method: init.method ?? 'GET',
      auth: new Headers(init.headers).get('Authorization') ?? '',
      body: init.body,
    });
    return handler(String(url), init);
  }) as typeof fetch;
  return seen;
}

test('AC-COM-04-10f: only a latest STAGED import with valid rows is eligible for promotion', () => {
  const eligible = makeDetail();
  assert.equal(isLatestBranchRevision(eligible), true);
  assert.equal(canPromoteBranchImport(eligible), true);

  const olderStaged = makeDetail({
    revision: 2,
    revisions: [
      makeRev({ id: REV3_ID, revision: 3, status: 'UPLOADED' }),
      makeRev({ id: ID, revision: 2, status: 'STAGED' }),
    ],
  });
  assert.equal(isLatestBranchRevision(olderStaged), false);
  assert.equal(canPromoteBranchImport(olderStaged), false);

  for (const status of [
    'UPLOADED',
    'VALIDATING',
    'BLOCKED',
    'PROMOTED',
    'SUPERSEDED',
    'FAILED',
  ] as const) {
    assert.equal(canPromoteBranchImport(makeDetail({ status })), false, status);
  }
  assert.equal(canPromoteBranchImport(makeDetail({ error_rows: 1 })), false);
  assert.equal(canPromoteBranchImport(makeDetail({ total_rows: 0, valid_rows: 0 })), false);
});

test('AC-COM-04-10f: strict PromoteImportResponse decoding rejects any off-contract payload', () => {
  const valid = decodePromoteResult(ID, okBody({ id: ID.toUpperCase() }));
  assert.ok(valid);
  assert.equal(valid.status, 'PROMOTED');
  assert.equal(valid.promoted_rows_count, 10);
  assert.equal(valid.superseded_revisions_count, 1);
  assert.equal(valid.correlationId, 'corr-promote-ok');

  const hostileCorr = decodePromoteResult(
    ID,
    okBody({}, { correlation_id: '<script>bad</script>' })
  );
  assert.ok(hostileCorr);
  assert.equal(hostileCorr.correlationId, undefined);

  const broken: unknown[] = [
    { ...okBody(), success: false },
    { ...okBody(), meta: {} },
    okBody({ id: REV1_ID }),
    okBody({ id: 'not-a-uuid' }),
    okBody({ status: 'STAGED' }),
    okBody({ promoted_rows_count: -1 }),
    okBody({ promoted_rows_count: 1.5 }),
    okBody({ superseded_revisions_count: '1' }),
    okBody({ promoted_at: 'yesterday' }),
    okBody({ promoted_at: '2026-02-30T10:00:00Z' }),
    okBody({ promoted_at: '2026-12-05T10:00:60Z' }),
  ];
  for (const payload of broken) {
    assert.equal(decodePromoteResult(ID, payload), null, JSON.stringify(payload));
  }
});

test('AC-COM-04-10f: error classification separates 401, 403 FORBIDDEN, 403 SCOPE_UNAUTHORIZED, 400s, 409 and uncertain', () => {
  const err = (status: number | undefined, code?: string, fields?: unknown[]) =>
    toPromoteRequestError(status, {
      error: { code, message: 'BACKEND_SECRET_TEXT', fields },
      meta: { correlation_id: 'corr-err' },
    });

  assert.equal(err(401, 'SESSION_INVALID').kind, 'session');
  assert.equal(err(403, 'FORBIDDEN').kind, 'forbidden');
  assert.equal(toPromoteRequestError(403, null).kind, 'forbidden');

  const scope = err(403, 'SCOPE_UNAUTHORIZED', [
    { field: 'rows[5].scope_identifier', code: 'SCOPE_UNAUTHORIZED', message: 'SECRET' },
    { field: 'rows[2].scope_identifier', code: 'SCOPE_UNAUTHORIZED', message: 'SECRET' },
    { field: 'rows[5].scope_identifier', code: 'SCOPE_UNAUTHORIZED', message: 'DUP' },
    { field: 'rows[0].scope_identifier', code: 'SCOPE_UNAUTHORIZED', message: 'BAD' },
    { field: 'rows[<script>].scope_identifier', code: 'SCOPE_UNAUTHORIZED', message: 'BAD' },
  ]);
  assert.equal(scope.kind, 'scope_unauthorized');
  assert.deepEqual(scope.scopeDeniedRows, [2, 5]);
  const scopeCopy = promoteErrorCopy(scope);
  assert.match(scopeCopy.detail, /dòng 2, 5/);
  assert.ok(!JSON.stringify(scopeCopy).includes('BACKEND_SECRET_TEXT'));
  assert.ok(!JSON.stringify(scopeCopy).includes('SECRET'));

  const already = err(400, 'IMPORT_ALREADY_PROMOTED');
  assert.equal(already.kind, 'already_promoted');
  assert.equal(shouldRefreshAfterPromoteError(already), true);

  assert.equal(err(400, 'REVISION_NOT_LATEST').kind, 'revision_not_latest');
  assert.equal(shouldRefreshAfterPromoteError(err(400, 'REVISION_NOT_LATEST')), true);

  assert.equal(err(400, 'IMPORT_NOT_ELIGIBLE').kind, 'not_eligible');
  assert.equal(err(400, 'IMPORT_BLOCKED').kind, 'blocked');
  assert.equal(err(404, 'IMPORT_NOT_FOUND').kind, 'not_found');
  assert.equal(shouldRefreshAfterPromoteError(err(404, 'IMPORT_NOT_FOUND')), false);

  const conflict = err(409, 'CONFLICT');
  assert.equal(conflict.kind, 'conflict');
  assert.match(promoteErrorCopy(conflict).title, /409/);

  for (const uncertain of [
    err(500, 'INTERNAL_ERROR'),
    err(503, 'UNAVAILABLE'),
    err(undefined),
    toPromoteRequestError(200, { success: true, data: {} }, true),
  ]) {
    assert.equal(uncertain.kind, 'uncertain');
    assert.match(promoteErrorCopy(uncertain).title, /Chưa xác định/);
    assert.ok(!JSON.stringify(promoteErrorCopy(uncertain)).includes('BACKEND_SECRET_TEXT'));
  }

  assert.equal(asPromoteRequestError(new Error('network')).kind, 'uncertain');
});

test('AC-COM-04-10f: promoteBranchImport sends POST with bearer token and fails closed on off-contract 2xx', async () => {
  const seen = stubFetch(() => json(200, okBody()));
  const promoted = await promoteBranchImport('tok-p', ID);
  assert.equal(promoted.promoted_rows_count, 10);
  assert.equal(seen[0].method, 'POST');
  assert.equal(seen[0].url, `http://localhost:3001/api/v1/imports/${ID}/promote`);
  assert.equal(seen[0].auth, 'Bearer tok-p');
  assert.equal(seen[0].body, undefined);

  stubFetch(() => json(200, okBody({ status: 'STAGED' })));
  const off200 = await promoteBranchImport('tok-p', ID).then(
    () => assert.fail('off-contract 200 must throw'),
    asPromoteRequestError
  );
  assert.equal(off200.kind, 'uncertain');
  assert.equal(off200.malformed, true);

  stubFetch(() => json(202, okBody()));
  const off202 = await promoteBranchImport('tok-p', ID).then(
    () => assert.fail('202 must throw'),
    asPromoteRequestError
  );
  assert.equal(off202.kind, 'uncertain');
  assert.equal(off202.malformed, true);

  stubFetch(() => {
    throw new TypeError('offline');
  });
  const offline = await promoteBranchImport('tok-p', ID).then(
    () => assert.fail('network failure must throw'),
    asPromoteRequestError
  );
  assert.equal(offline.kind, 'uncertain');
  assert.equal(offline.status, undefined);
});
