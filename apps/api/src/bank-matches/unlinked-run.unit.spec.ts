import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { BankMatchesService, type MatchActor } from './bank-matches.service';
import { countOutcomes, decideExactMatches } from './exact-reference-match';
import { capabilityStore } from '../auth/capability-store.fixture';

/** FEAT-ADM-06: every capability on unless a test disables one. */
const capabilities = capabilityStore();

const ACC = '11111111-1111-4111-8111-111111111111';
const CSI = '33333333-3333-4333-8333-333333333333';
const BANK_IMPORT = '55555555-5555-4555-8555-555555555555';
const MERCHANT = '66666666-6666-4666-8666-666666666666';
const USER = '77777777-7777-4777-8777-777777777777';
const hit = { carrier_account_id: ACC, batch_ref: 'B-1', carrier_statement_import_id: CSI };
const line = (n: number) => ({
  line_id: `line-${n}`,
  row_number: n,
  transaction_id: `FT${n}`,
  transfer_reference: 'B-1',
});

test('AC-BNK-01-10 a transaction a person unlinked is UNLINKED on the next run and never relinked', async () => {
  // D15 precedence: ALREADY_MATCHED, then UNLINKED, then the exact-reference decision.
  const decisions = decideExactMatches(
    [line(1), line(2), line(3)],
    [hit],
    new Set([ACC]),
    new Set(['FT1']),
    new Set(['FT1', 'FT2'])
  );
  assert.deepEqual(
    decisions.map((d) => [d.outcome, d.batch]),
    [
      ['ALREADY_MATCHED', null],
      ['UNLINKED', null],
      ['MATCHED', hit],
    ]
  );
  assert.equal(countOutcomes(decisions).unlinked_count, 1);

  // The service reads the shop's unlink records for the import's transactions and links none.
  const unlinkLookups: any[] = [];
  const created: unknown[] = [];
  const tx = {
    productCapability: capabilities,
    $queryRaw: async (strings: TemplateStringsArray) =>
      strings.join('?').includes('carrier_statement_import_lines') ? [hit] : [],
    bankStatementImport: { findFirst: async () => ({ id: BANK_IMPORT, status: 'STAGED' }) },
    bankStatementImportLine: {
      findMany: async () => [
        { id: 'l2', row_number: 2, transaction_id: 'FT2', transfer_reference: 'B-1' },
      ],
    },
    user: {
      findFirst: async () => ({
        role: 'OWNER',
        custom_role_id: null,
        store_scopes: [],
        warehouse_scopes: [],
        carrier_account_scopes: [],
      }),
    },
    carrierAccount: { findMany: async () => [{ id: ACC }] },
    bankReferenceMatch: {
      findMany: async () => [],
      createMany: async (args: unknown) => void created.push(args),
    },
    bankReferenceUnlink: {
      findMany: async (args: any) => {
        unlinkLookups.push(args);
        return [{ transaction_id: 'FT2' }];
      },
    },
    auditLog: { create: async () => undefined },
  };
  const db = { $transaction: async (fn: (t: typeof tx) => unknown) => fn(tx) };
  const rbac = { lockAndAuthorizeActor: async () => undefined };
  const service = new BankMatchesService(db as never, rbac as never);
  const actor = { merchantId: MERCHANT, userId: USER } as MatchActor;
  const result = await service.runExactMatch(actor, BANK_IMPORT, 'c');
  assert.deepEqual(unlinkLookups, [
    {
      where: { merchant_id: MERCHANT, transaction_id: { in: ['FT2'] } },
      select: { transaction_id: true },
    },
  ]);
  assert.equal(result.unlinked_count, 1);
  assert.equal(result.matched_count, 0);
  assert.deepEqual(
    result.outcomes.map((o) => [o.outcome, o.batch]),
    [['UNLINKED', null]]
  );
  assert.deepEqual(created, [], 'no new link');
});
