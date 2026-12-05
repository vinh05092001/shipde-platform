import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { BankStatementImport as ImportRow } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import type { PrismaService } from '../prisma/prisma.service';
import { readBankStatement, settleBankStatement } from './bank-statement-lines';
import { BankStatementReadsService } from './bank-statement-reads.service';
import { IMPORT_PERMISSION, type BankActor } from './bank-statements.service';

const SHOP = '1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f';
const OTHER = '9f8e7d6c-5b4a-4392-8170-6f5e4d3c2b1a';
const USER = '3e4f5a6b-7c8d-4e9f-8a0b-1c2d3e4f5a6b';
const actor: BankActor = { merchantId: SHOP, userId: USER, sessionId: 'sess-1' };
const BASE = '/api/v1/bank-statements/imports';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

const HEADER =
  'transaction_id,posted_at,amount_vnd,direction,transfer_reference,counterparty_name,description';
const CSV = [
  HEADER,
  'FT001,2026-11-30T09:15:00+07:00,1500000,CREDIT,GHN-BATCH-7,NGUYEN VAN AN,COD GHN 0901234567',
  'FT002,2026-11-30T10:00:00Z,250000,debit,,TRAN THI BINH,Tien hang 0912345678',
  'FT003,2026-11-30T11:00:00Z,1.5,CREDIT,,LE VAN C,',
  'FT001,2026-11-30T02:15:00Z,1500000,CREDIT,GHN-BATCH-7,NGUYEN VAN AN,again',
].join('\r\n');

function importRow(n: number, merchant = SHOP, over: Partial<ImportRow> = {}): ImportRow {
  return {
    id: id(n),
    merchant_id: merchant,
    revision: n,
    status: 'STAGED',
    file_name: `statement-${n}.csv`,
    file_size_bytes: 120,
    file_sha256: 'a'.repeat(64),
    storage_path: `/private/bank-statements/${n}.csv`,
    mapping_version: 1,
    normalization_version: 1,
    line_count: 2,
    error_line_count: 0,
    warning_line_count: 0,
    duplicate_line_count: 0,
    candidate_line_count: 1,
    created_by: USER,
    created_at: new Date('2026-12-01T00:00:00.000Z'),
    ...over,
  };
}

/** The A1 pipeline's lines as stored (lineRow in bank-statements.service.ts). */
function storedLines(importId: string, merchant = SHOP) {
  const lines = readBankStatement(CSV);
  settleBankStatement(lines, new Map());
  return lines.map((l) => ({
    import_id: importId,
    merchant_id: merchant,
    row_number: l.row_number,
    status: l.status,
    transaction_id: l.transaction_id,
    posted_at: l.posted_at ? new Date(`${l.posted_at.slice(0, 23)}Z`) : null,
    amount_vnd: l.amount_vnd === null ? null : BigInt(l.amount_vnd),
    direction: l.direction,
    transfer_reference: l.transfer_reference,
    counterparty_name_masked: l.counterparty_name_masked,
    is_duplicate: l.duplicate,
    raw_sha256: l.raw_sha256,
    canonical_sha256: l.canonical_sha256,
    raw_payload: l.raw_payload,
    issues: l.issues.length ? l.issues : null,
  }));
}

type Where = Record<string, any>;
type Row = Record<string, any>;
function matches(row: Row, where: Where): boolean {
  return Object.entries(where).every(([k, v]) => {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      if ('lt' in v) return row[k] < v.lt;
      if ('gt' in v) return row[k] > v.gt;
      if ('not' in v) return row[k] !== v.not;
      if ('array_contains' in v) {
        return (row[k] ?? []).some((i: Row) => i.code === v.array_contains[0].code);
      }
    }
    return row[k] === v;
  });
}
function query(rows: Row[], args: { where: Where; orderBy?: Row; take?: number; select?: Row }) {
  const [[key, dir]] = Object.entries(args.orderBy ?? { row_number: 'asc' });
  const out = rows
    .filter((r) => matches(r, args.where))
    .sort((a, b) => (dir === 'asc' ? a[key] - b[key] : b[key] - a[key]))
    .slice(0, args.take);
  if (!args.select) return out.map((r) => ({ ...r }));
  return out.map((r) => Object.fromEntries(Object.keys(args.select!).map((k) => [k, r[k]])));
}

function service(imports: ImportRow[], lines: Row[], permissions = [IMPORT_PERMISSION]) {
  const wheres: Where[] = [];
  const now = new Date();
  const tx = {
    deviceSession: {
      findFirst: async () => ({
        status: 'ACTIVE',
        expires_at: new Date(now.getTime() + 3_600_000),
        last_active_at: now,
      }),
    },
    user: {
      findFirst: async () => ({ status: 'active', role: 'ACCOUNTANT', custom_role_id: null }),
    },
    role: {
      findFirst: async () => ({
        permissions: permissions.map((code) => ({ permission: { code } })),
      }),
    },
    bankStatementImport: {
      findMany: async (args: any) => (wheres.push(args.where), query(imports, args)),
      findFirst: async (args: any) => (wheres.push(args.where), query(imports, args)[0] ?? null),
    },
    bankStatementImportLine: {
      findMany: async (args: any) => (wheres.push(args.where), query(lines, args)),
    },
  };
  const db = { $transaction: async (fn: (t: unknown) => unknown) => fn(tx) };
  return { reads: new BankStatementReadsService(db as unknown as PrismaService), wheres };
}

async function rejected(p: Promise<unknown>) {
  try {
    await p;
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException, String(err));
    return { status: err.getStatus(), code: err.code, fields: err.fields ?? [] };
  }
  assert.fail('expected a canonical error');
}

test('AC-IMP-05-07 imports newest revision first, paged by a bound cursor, stored facts only', async () => {
  const imports = [1, 2, 3].map((n) => importRow(n)).concat(importRow(9, OTHER));
  const { reads, wheres } = service(imports, []);
  const first = await reads.listImports(actor, `${BASE}?limit=2`);
  assert.deepEqual(
    first.items.map((i) => i.revision),
    [3, 2]
  );
  assert.ok(first.next_cursor);
  // No issues, no storage path, no tenant on a summary.
  for (const key of ['issues', 'issues_truncated', 'storage_path', 'merchant_id']) {
    assert.equal(key in first.items[0], false, key);
  }
  const second = await reads.listImports(actor, `${BASE}?limit=2&cursor=${first.next_cursor}`);
  assert.deepEqual(
    second.items.map((i) => i.revision),
    [1]
  );
  assert.equal(second.next_cursor, null);
  assert.ok(wheres.every((w) => w.merchant_id === SHOP));
});

test('AC-IMP-05-08 one import as the upload answered it; unknown, malformed and other-shop ids are the same 404', async () => {
  const blocked = importRow(1, SHOP, {
    status: 'BLOCKED',
    line_count: 4,
    error_line_count: 1,
    warning_line_count: 1,
    duplicate_line_count: 1,
    candidate_line_count: 1,
  });
  const { reads } = service(
    [blocked, importRow(2, OTHER)],
    [...storedLines(id(1)), ...storedLines(id(2), OTHER)]
  );
  const data = await reads.getImport(actor, id(1).toUpperCase(), `${BASE}/${id(1)}`);
  assert.equal(data.id, id(1));
  assert.equal(data.status, 'BLOCKED');
  assert.deepEqual(
    data.issues.map((i) => `${i.row_number}:${i.field}:${i.code}:${i.severity}`),
    ['3:amount_vnd:INVALID_AMOUNT:BLOCKING', '4:transaction_id:DUPLICATE_TRANSACTION:WARNING']
  );
  assert.equal(data.issues_truncated, false);
  assert.equal('storage_path' in data, false);
  assert.equal('merchant_id' in data, false);
  for (const bad of [id(2), id(7), 'not-a-uuid', 'invalid']) {
    const e = await rejected(reads.getImport(actor, bad, `${BASE}/${bad}`));
    assert.equal(`${e.status}:${e.code}`, '404:RESOURCE_NOT_FOUND', bad);
  }
});

test('AC-IMP-05-09 lines filtered by status, direction and issue code, paged, masked fields only', async () => {
  const { reads, wheres } = service([importRow(1)], storedLines(id(1)));
  const url = `${BASE}/${id(1)}/lines`;
  const all = await reads.listLines(actor, id(1), url);
  assert.equal(all.import_id, id(1));
  assert.deepEqual(
    all.items.map((l) => `${l.row_number}:${l.status}`),
    ['1:VALID', '2:VALID', '3:ERROR', '4:WARNING']
  );
  const [credit, debit, error] = all.items;
  assert.equal(credit.amount_vnd, 1500000);
  assert.equal(credit.posted_at, '2026-11-30T02:15:00.000Z');
  assert.equal(credit.counterparty_name_masked, 'N*** V*** A***');
  assert.equal(credit.raw_payload.counterparty_name, 'N*** V*** A***');
  // The outbound name and every description never leave the private raw file.
  assert.equal(debit.counterparty_name_masked, null);
  assert.equal(debit.raw_payload.counterparty_name, '');
  assert.ok(all.items.every((l) => !('description' in l.raw_payload)));
  assert.ok(!JSON.stringify(all).includes('TRAN THI BINH'));
  assert.ok(!JSON.stringify(all).includes('0901234567'));
  assert.equal(error.amount_vnd, null);
  assert.equal(error.raw_payload.amount_vnd, '1.5');
  for (const key of ['merchant_id', 'id', 'import_id']) assert.equal(key in credit, false, key);

  const pick = async (q: string) =>
    (await reads.listLines(actor, id(1), `${url}?${q}`)).items.map((l) => l.row_number);
  assert.deepEqual(await pick('status=ERROR'), [3]);
  assert.deepEqual(await pick('direction=DEBIT'), [2]);
  assert.deepEqual(await pick('issue_code=DUPLICATE_TRANSACTION'), [4]);
  assert.deepEqual(await pick('direction=CREDIT&status=VALID'), [1]);

  const page = await reads.listLines(actor, id(1), `${url}?direction=CREDIT&limit=2`);
  assert.deepEqual(
    page.items.map((l) => l.row_number),
    [1, 3]
  );
  const next = await reads.listLines(
    actor,
    id(1),
    `${url}?direction=CREDIT&limit=2&cursor=${page.next_cursor}`
  );
  assert.deepEqual(
    next.items.map((l) => l.row_number),
    [4]
  );
  assert.equal(next.next_cursor, null);
  // The cursor is bound to its filters: reused without them it is refused.
  const e = await rejected(reads.listLines(actor, id(1), `${url}?cursor=${page.next_cursor}`));
  assert.equal(`${e.status}:${e.fields[0].field}:${e.fields[0].code}`, '400:cursor:INVALID_CURSOR');
  assert.ok(wheres.every((w) => w.merchant_id === SHOP));
});

test('AC-IMP-05-11 the grant is re-read in the read snapshot: without it 403, nothing read', async () => {
  const { reads, wheres } = service([importRow(1)], storedLines(id(1)), ['shipment:read']);
  for (const run of [
    () => reads.listImports(actor, BASE),
    () => reads.getImport(actor, id(1), `${BASE}/${id(1)}`),
    () => reads.listLines(actor, id(1), `${BASE}/${id(1)}/lines`),
  ]) {
    const e = await rejected(run());
    assert.equal(`${e.status}:${e.code}`, '403:FORBIDDEN');
  }
  assert.equal(wheres.length, 0);
  // A session the actor reader cannot find is 401 before any shop data.
  const noSession = await rejected(reads.listImports({ ...actor, sessionId: undefined }, BASE));
  assert.equal(`${noSession.status}:${noSession.code}`, '401:SESSION_INVALID');
});

test('AC-IMP-05-12 a stored import or line outside the A1 invariants is a non-retryable 500', async () => {
  const lines = storedLines(id(1));
  const cases: Array<[ImportRow[], Row[], (r: BankStatementReadsService) => Promise<unknown>]> = [
    [[importRow(1, SHOP, { status: 'PROMOTED' })], [], (r) => r.listImports(actor, BASE)],
    [[importRow(1, SHOP, { error_line_count: 1 })], [], (r) => r.listImports(actor, BASE)],
    [
      [importRow(1)],
      [{ ...lines[0], counterparty_name_masked: 'NGUYEN VAN AN', direction: 'DEBIT' }],
      (r) => r.listLines(actor, id(1), `${BASE}/${id(1)}/lines`),
    ],
    [
      [importRow(1)],
      [{ ...lines[0], amount_vnd: 10n ** 12n }],
      (r) => r.listLines(actor, id(1), `${BASE}/${id(1)}/lines`),
    ],
    [
      [importRow(1)],
      [{ ...lines[0], raw_payload: { amount_vnd: 1500000 } }],
      (r) => r.listLines(actor, id(1), `${BASE}/${id(1)}/lines`),
    ],
    [
      [importRow(1)],
      [{ ...lines[2], issues: [] }],
      (r) => r.listLines(actor, id(1), `${BASE}/${id(1)}/lines`),
    ],
    [
      [importRow(1, SHOP, { status: 'BLOCKED', error_line_count: 1 })],
      [
        {
          ...lines[2],
          issues: [{ field: 'amount_vnd', code: 'INVALID_AMOUNT', severity: 'FATAL' }],
        },
      ],
      (r) => r.getImport(actor, id(1), `${BASE}/${id(1)}`),
    ],
  ];
  for (const [imports, rows, run] of cases) {
    const e = await rejected(run(service(imports, rows).reads));
    assert.equal(`${e.status}:${e.code}`, '500:INTERNAL_ERROR');
  }
});
