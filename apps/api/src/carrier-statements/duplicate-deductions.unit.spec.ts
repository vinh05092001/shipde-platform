import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { CanonicalApiException } from '../auth/auth.service';
import type { PrismaService } from '../prisma/prisma.service';
import {
  hasBody,
  registerDuplicateDeductionGuard,
  rewriteDeductionPath,
} from './duplicate-deduction-guard';
import {
  detectDuplicateDeductions,
  ENTRY_LIMIT,
  FINDING_LIMIT,
  vnd,
  type LedgerLine,
} from './duplicate-deductions';
import {
  DuplicateDeductionsService,
  REVIEW_AUDIT_PERMISSION,
} from './duplicate-deductions.service';
import { FEE_COLUMNS, validateStatement } from './statement-lines';

const HEADER =
  'waybill,source_order_id,batch_ref,reported_on,cod_vnd,fee_base_vnd,fee_surcharge_vnd,fee_cod_vnd,' +
  'fee_insurance_vnd,fee_return_vnd,fee_vat_vnd,charged_weight_g,batch_total_cod_vnd,batch_total_fee_vnd';

test('AC-AUD-05-03 review binds session, user and custom role to the merchant in one snapshot', async () => {
  const actor = { merchantId: 'shop-a', userId: 'reviewer', sessionId: 'session' };
  const user = {
    status: 'active',
    role: 'ACCOUNTANT',
    custom_role_id: 'audit-role',
    store_scopes: ['*'],
    warehouse_scopes: ['*'],
    carrier_account_scopes: ['*'],
  };
  type Query = { where: Record<string, unknown> };
  const tx = {
    deviceSession: {
      findFirst: ({ where }: Query) => {
        assert.equal(where.id, actor.sessionId);
        assert.equal(where.user_id, actor.userId);
        assert.ok(where.merchant_id, 'session lookup must include the merchant');
        return where.merchant_id === actor.merchantId
          ? {
              status: 'ACTIVE',
              expires_at: new Date(Date.now() + 60_000),
              last_active_at: new Date(),
            }
          : null;
      },
    },
    user: {
      findFirst: ({ where }: Query) => {
        assert.deepEqual(where, { id: actor.userId, merchant_id: actor.merchantId });
        return user;
      },
    },
    role: {
      findFirst: ({ where }: Query) => {
        assert.deepEqual(where, { id: user.custom_role_id, merchant_id: actor.merchantId });
        return { permissions: [{ permission: { code: REVIEW_AUDIT_PERMISSION } }] };
      },
    },
  };
  const db = {
    extended: {
      $transaction: (
        run: (client: typeof tx) => Promise<unknown>,
        options: { isolationLevel: string }
      ) => {
        assert.equal(options.isolationLevel, 'RepeatableRead');
        return run(tx);
      },
    },
  } as unknown as PrismaService;
  const service = new DuplicateDeductionsService(db);
  await assert.rejects(
    service.review(actor, 'invalid-id'),
    (err: unknown) =>
      err instanceof CanonicalApiException &&
      err.getStatus() === 404 &&
      err.code === 'RESOURCE_NOT_FOUND'
  );
  await assert.rejects(
    service.review({ ...actor, merchantId: 'shop-b' }, 'invalid-id'),
    (err: unknown) =>
      err instanceof CanonicalApiException &&
      err.getStatus() === 401 &&
      err.code === 'SESSION_INVALID' &&
      err.next_action === 'LOGIN'
  );
});

/** Staged lines as IMP-04 stores them (the same parser), read back as the ledger sees them. */
function ledger(...rows: string[]): LedgerLine[] {
  const { lines } = validateStatement([HEADER, ...rows].join('\r\n'));
  return lines
    .filter((l) => l.status !== 'ERROR')
    .map((l) => ({
      id: `00000000-0000-4000-8000-${String(l.row_number).padStart(12, '0')}`,
      row_number: l.row_number,
      waybill: l.waybill,
      batch_ref: l.batch_ref,
      reported_on: l.reported_on ? new Date(`${l.reported_on}T00:00:00.000Z`) : null,
      raw_sha256: l.raw_sha256,
      fees: Object.fromEntries(
        FEE_COLUMNS.map((c) => [c, l.fees[c] === null ? null : BigInt(l.fees[c]!)])
      ) as LedgerLine['fees'],
    }));
}

// Fees: base, surcharge, cod, insurance, return, vat. Batch totals are not checked by the ledger.
const line = (waybill: string, batch: string, base: number, surcharge = 0, vat = 0) =>
  `${waybill},,${batch},2026-11-30,0,${base},${surcharge},0,0,0,${vat},500,0,0`;

test('AC-AUD-05-01 a fee charged twice to one waybill is a suspected repeat with its line ledger', () => {
  const out = detectDuplicateDeductions(
    ledger(line('GH1', 'B1', 22000), line('GH2', 'B1', 18000), line('GH1', 'B1', 22000))
  );
  assert.equal(out.finding_count, 1);
  assert.equal(out.suspected_repeat_total_vnd, 22000);
  assert.equal(out.findings_truncated, false);
  const [f] = out.findings;
  assert.equal(f.waybill, 'GH1');
  assert.equal(f.fee_component, 'BASE');
  assert.equal(f.kind, 'IDENTICAL_LINE', 'the whole raw line is repeated');
  assert.equal(f.occurrence_count, 2);
  assert.equal(f.charged_total_vnd, 44000);
  assert.equal(f.suspected_repeat_vnd, 22000);
  assert.deepEqual(
    f.entries.map((e) => [e.row_number, e.occurrence, e.amount_vnd, e.batch_ref, e.reported_on]),
    [
      [1, 'FIRST', 22000, 'B1', '2026-11-30'],
      [3, 'REPEAT', 22000, 'B1', '2026-11-30'],
    ]
  );
  assert.match(f.entries[1].raw_sha256, /^[0-9a-f]{64}$/);
  assert.equal(f.entries[1].line_id, '00000000-0000-4000-8000-000000000003');
  assert.equal(f.entries_truncated, false);
});

test('AC-AUD-05-01 repetition is per fee component and across batches; zero amounts never count', () => {
  const out = detectDuplicateDeductions(
    ledger(
      line('GH1', 'B1', 22000, 0, 2200),
      line('GH1', 'B2', 22000, 1000, 2600),
      line('GH1', 'B3', 0, 1500, 0)
    )
  );
  assert.deepEqual(
    out.findings.map((f) => [f.fee_component, f.kind, f.occurrence_count, f.suspected_repeat_vnd]),
    [
      ['BASE', 'SAME_AMOUNT', 2, 22000],
      ['VAT', 'DIFFERENT_AMOUNT', 2, 2600],
      ['SURCHARGE', 'DIFFERENT_AMOUNT', 2, 1500],
    ],
    'the later charge is the suspected repeat; the zero base and VAT on row 3 are not charges'
  );
  assert.equal(out.suspected_repeat_total_vnd, 22000 + 1500 + 2600);
});

test('AC-AUD-05-01 a statement without repetition has no finding', () => {
  const out = detectDuplicateDeductions(ledger(line('GH1', 'B1', 22000), line('GH2', 'B1', 22000)));
  assert.deepEqual(out, {
    finding_count: 0,
    suspected_repeat_total_vnd: 0,
    findings: [],
    findings_truncated: false,
  });
});

test('AC-AUD-05-02 lists are bounded while counts and totals cover every repetition', () => {
  const rows = Array.from({ length: ENTRY_LIMIT + 5 }, () => line('GH0', 'B1', 1000));
  for (let i = 1; i <= FINDING_LIMIT + 2; i++)
    rows.push(line(`W${i}`, 'B1', 10), line(`W${i}`, 'B2', 10));
  const out = detectDuplicateDeductions(ledger(...rows));
  assert.equal(out.finding_count, FINDING_LIMIT + 3);
  assert.equal(out.findings.length, FINDING_LIMIT);
  assert.equal(out.findings_truncated, true);
  assert.equal(out.suspected_repeat_total_vnd, (ENTRY_LIMIT + 4) * 1000 + (FINDING_LIMIT + 2) * 10);
  const [first] = out.findings;
  assert.equal(first.waybill, 'GH0', 'findings come in order of their first row');
  assert.equal(first.occurrence_count, ENTRY_LIMIT + 5);
  assert.equal(first.entries.length, ENTRY_LIMIT);
  assert.equal(first.entries_truncated, true);
});

test('AC-AUD-05-03 an amount outside the safe integer range fails closed as a non-retryable 500', () => {
  assert.equal(vnd(9007199254740991n), Number.MAX_SAFE_INTEGER);
  for (const bad of [9007199254740992n, -1n]) {
    assert.throws(
      () => vnd(bad),
      (err: unknown) =>
        err instanceof CanonicalApiException &&
        err.getStatus() === 500 &&
        (err.getResponse() as { error: { retryable: boolean } }).error.retryable === false
    );
  }
});

test('AC-AUD-05-03 an undecodable import id reaches the canonical 404 and a GET body is a 400', () => {
  const base = '/api/v1/carrier-statements/imports';
  assert.equal(
    rewriteDeductionPath(`${base}/%FF/duplicate-deductions?x=1`),
    `${base}/invalid/duplicate-deductions?x=1`
  );
  assert.equal(
    rewriteDeductionPath(`${base}/abc/duplicate-deductions`),
    `${base}/abc/duplicate-deductions`
  );
  assert.equal(rewriteDeductionPath(`${base}/%FF`), `${base}/%FF`, 'other routes are untouched');
  assert.equal(hasBody({ 'content-length': '00' }), false);
  assert.equal(hasBody({ 'content-length': '2' }), true);
  assert.equal(hasBody({ 'transfer-encoding': 'chunked' }), true);

  let guard: (req: IncomingMessage, res: ServerResponse, next: () => void) => void = () => {};
  registerDuplicateDeductionGuard({ use: (fn: typeof guard) => (guard = fn) });
  const run = (method: string, url: string, headers: Record<string, string>) => {
    const sent: { status?: number; body?: string; next: boolean } = { next: false };
    const req = { method, url, headers, resume() {} } as unknown as IncomingMessage;
    const res = {
      writeHead: (s: number) => (sent.status = s),
      end: (b: string) => (sent.body = b),
    } as unknown as ServerResponse;
    guard(req, res, () => (sent.next = true));
    return sent;
  };
  const url = `${base}/00000000-0000-4000-8000-000000000001/duplicate-deductions`;
  const withBody = run('GET', url, { 'content-length': '2', 'x-correlation-id': 'phone 0901' });
  assert.equal(withBody.status, 400);
  const body = JSON.parse(withBody.body!);
  assert.equal(body.error.code, 'VALIDATION_ERROR');
  assert.deepEqual(body.error.fields, [
    { field: 'body', code: 'NOT_ALLOWED', message: 'Bỏ nội dung yêu cầu' },
  ]);
  assert.equal(typeof body.meta.correlation_id, 'string');
  assert.equal(run('GET', url, { 'content-length': '0' }).next, true);
  assert.equal(run('POST', `${base}`, { 'content-length': '20' }).next, true);
});
