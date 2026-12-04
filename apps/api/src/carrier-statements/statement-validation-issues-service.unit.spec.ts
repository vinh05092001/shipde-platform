import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { CanonicalApiException } from '../auth/auth.service';
import type { PrismaService } from '../prisma/prisma.service';
import { IMPORT_PERMISSION } from './carrier-statements.service';
import { registerStatementReadGuard, rewriteValidationPath } from './statement-read-guard';
import { StatementValidationIssuesService } from './statement-validation-issues.service';

const SHOP = '1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f';
const USER = '4f5a6b7c-8d9e-4f0a-9b2c-3d4e5f6a7b8c';
const SESSION = '5a6b7c8d-9e0f-4a1b-8c3d-4e5f6a7b8c9d';
const IMPORT = '2d3e4f5a-6b7c-4d8e-9f0a-1b2c3d4e5f6a';
const OTHER_IMPORT = '3e4f5a6b-7c8d-4e9f-8a1b-2c3d4e5f6a7b';
const BASE = '/api/v1/carrier-statements/imports';

const line = (n: number) => ({
  row_number: n,
  status: 'ERROR',
  issues: JSON.stringify([{ field: 'waybill', code: 'REQUIRED', severity: 'BLOCKING' }]),
});

/**
 * A database holding IMPORT (and OTHER_IMPORT) of SHOP with error lines 2, 3 and 4. Every read is
 * recorded; the page query is answered from the bound row number and limit it was given.
 */
function harness(opts: { grant?: boolean; role?: string } = {}) {
  const reads: string[] = [];
  const pages: unknown[][] = [];
  const tx = {
    deviceSession: {
      findFirst: async () => {
        reads.push('session');
        return {
          status: 'ACTIVE',
          expires_at: new Date(Date.now() + 3_600_000),
          last_active_at: new Date(),
        };
      },
    },
    user: {
      findFirst: async () => {
        reads.push('user');
        return {
          status: 'active',
          role: opts.role ?? 'OWNER',
          custom_role_id: null,
          store_scopes: ['*'],
          warehouse_scopes: ['*'],
          carrier_account_scopes: ['*'],
        };
      },
    },
    role: {
      findFirst: async () => ({
        permissions: opts.grant === false ? [] : [{ permission: { code: IMPORT_PERMISSION } }],
      }),
    },
    carrierStatementImport: {
      findFirst: async (q: any) => {
        reads.push('import');
        assert.equal(q.where.merchant_id, SHOP, 'the import is read in the session shop');
        assert.ok(q.where.carrier_account, 'the import is read within the account scope');
        return [IMPORT, OTHER_IMPORT].includes(q.where.id) ? { id: q.where.id } : null;
      },
    },
    $queryRaw: async (_strings: TemplateStringsArray, ...values: unknown[]) => {
      reads.push('lines');
      pages.push(values);
      const [, merchant, after, , limit] = values as [string, string, number, string, number];
      assert.equal(merchant, SHOP);
      return [2, 3, 4]
        .filter((n) => n > after)
        .slice(0, limit)
        .map(line);
    },
  };
  const db = { $transaction: async (fn: any) => fn(tx) } as unknown as PrismaService;
  const list = (id: string, query = '') =>
    new StatementValidationIssuesService(db).list(
      { userId: USER, merchantId: SHOP, sessionId: SESSION, role: 'OWNER' as any },
      id,
      `${BASE}/${id}/validation/issues${query}`
    );
  return { reads, pages, list };
}

const outcome = (p: Promise<unknown>) =>
  p.then(
    () => 'ok',
    (e: CanonicalApiException) => `${e.getStatus()} ${e.code}`
  );

test('AC-IMP-02-06 two pages cover every issue line once; the last page has no cursor', async () => {
  const { list, pages } = harness();
  const first = (await list(IMPORT, '?limit=2')) as any;
  assert.equal(first.import_id, IMPORT);
  assert.deepEqual(
    first.items.map((i: any) => i.row_number),
    [2, 3]
  );
  assert.equal(pages[0][2], 0, 'the first page reads from the start');
  assert.equal(pages[0][3], '[]', 'no filter: every issue line');
  assert.equal(pages[0][4], 3, 'limit + 1 lines are read');
  const second = (await list(IMPORT, `?limit=2&cursor=${first.next_cursor}`)) as any;
  assert.deepEqual(
    second.items.map((i: any) => i.row_number),
    [4]
  );
  assert.equal(pages[1][2], 3, 'the second page starts after the last row shown');
  assert.equal(second.next_cursor, null);
  const coded = harness();
  await coded.list(IMPORT, '?code=REQUIRED&severity=BLOCKING');
  assert.deepEqual(JSON.parse(coded.pages[0][3] as string), [
    { severity: 'BLOCKING', code: 'REQUIRED' },
  ]);
});

test('AC-IMP-02-07 a cursor of another import or filter set is 400 before any line is read', async () => {
  const { list } = harness();
  const first = (await list(IMPORT, '?limit=1')) as any;
  const other = harness();
  assert.equal(
    await outcome(other.list(OTHER_IMPORT, `?limit=1&cursor=${first.next_cursor}`)),
    '400 VALIDATION_ERROR'
  );
  assert.equal(
    await outcome(other.list(IMPORT, `?limit=1&code=REQUIRED&cursor=${first.next_cursor}`)),
    '400 VALIDATION_ERROR'
  );
  assert.ok(!other.reads.includes('lines'));
});

test('AC-IMP-02-07 no grant is 403; malformed, unknown and platform-admin reads are the same 404', async () => {
  const denied = harness({ grant: false });
  assert.equal(await outcome(denied.list(IMPORT)), '403 FORBIDDEN');
  assert.ok(!denied.reads.includes('import'), 'nothing of the shop is read without the grant');
  for (const id of ['invalid', OTHER_IMPORT.replace('3e', '9e')]) {
    const h = harness();
    assert.equal(await outcome(h.list(id)), '404 RESOURCE_NOT_FOUND', id);
    assert.ok(!h.reads.includes('lines'));
  }
  const admin = harness({ role: 'PLATFORM_ADMIN' });
  assert.equal(await outcome(admin.list(IMPORT)), '404 RESOURCE_NOT_FOUND');
  const query = harness();
  assert.equal(await outcome(query.list(IMPORT, '?status=ERROR')), '400 VALIDATION_ERROR');
  assert.ok(!query.reads.includes('import'), 'the query is checked before the import is read');
});

test('AC-IMP-02-07 the A1 guard covers the issue lines: undecodable id rewritten, a body refused', () => {
  assert.equal(
    rewriteValidationPath(`${BASE}/%FF/validation/issues?limit=1`),
    `${BASE}/invalid/validation/issues?limit=1`
  );
  assert.equal(
    rewriteValidationPath(`${BASE}/%FF/validation/other`),
    `${BASE}/%FF/validation/other`
  );
  assert.equal(
    rewriteValidationPath(`https://h.example${BASE}/%FF/validation/issues/`),
    `https://h.example${BASE}/invalid/validation/issues/`
  );
  let guard: any;
  registerStatementReadGuard({ use: (fn: unknown) => (guard = fn) });
  const sent: unknown[] = [];
  const res = {
    writeHead: (status: number) => sent.push(status),
    end: (b: string) => sent.push(JSON.parse(b)),
  };
  let passed = 0;
  const call = (url: string, headers: Record<string, string>) =>
    guard({ method: 'GET', url, headers, resume: () => undefined }, res, () => passed++);
  call(`${BASE}/${IMPORT}/validation/issues?limit=1`, { 'content-length': '3' });
  assert.equal(sent[0], 400);
  assert.equal((sent[1] as any).error.code, 'VALIDATION_ERROR');
  call(`${BASE}/${IMPORT}/validation/issues?limit=1`, { 'content-length': '0' });
  assert.equal(passed, 1, 'a decimal-zero length is no body');
});
