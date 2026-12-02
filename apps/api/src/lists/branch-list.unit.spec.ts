import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import type { ActorContext } from '../rbac/rbac.dto';
import { BranchesController } from '../branches/branches.controller';
import { BRANCH_LIST_POLICY } from '../branches/branch-list.policy';
import { BranchesService } from '../branches/branches.service';
import { parseListQuery } from './list-query';

// FEAT-COM-02 A3a: the branch list adopts the shared parser and keeps its response shape.
const actor: ActorContext = { userId: 'u-1', merchantId: 'm-1', role: 'OPS_CSKH' };
const row = {
  id: '0f9c1d2e-3a4b-4c5d-8e6f-7a8b9c0d1e2f',
  merchant_id: 'm-1',
  name: 'Chi nhánh 1',
  code: 'HCM-Q1',
  is_default: true,
  status: 'ACTIVE',
  created_at: new Date('2026-01-01T00:00:00Z'),
  updated_at: new Date('2026-01-01T00:00:00Z'),
};

function fakePrisma(store_scopes: string[]) {
  const calls: { op: string; args: any }[] = [];
  const record = (op: string, result: unknown) => async (args: any) => {
    calls.push({ op, args });
    return result;
  };
  const prisma = {
    user: { findUnique: record('user.findUnique', { role: 'OPS_CSKH', store_scopes }) },
    branch: { count: record('branch.count', 7), findMany: record('branch.findMany', [row]) },
    $transaction: async (ops: Promise<unknown>[], options: unknown) => {
      calls.push({ op: '$transaction', args: options });
      return Promise.all(ops);
    },
  };
  const rbac = { actorHasPermissions: async () => false };
  return { service: new BranchesService(prisma as any, rbac as any), calls };
}

test('AC-COM-02-10 a branch page shares its predicate with the total and keeps the response shape', async () => {
  const { service, calls } = fakePrisma([
    '0f9c1d2e-3a4b-4c5d-8e6f-7a8b9c0d1e2f',
    'HCM-Q1',
    '5A6B7C8D-9E0F-4A1B-8C2D-3E4F5A6B7C8D',
  ]);
  const query = parseListQuery(
    { page: '3', limit: '2', sort: '-name', status: 'ACTIVE' },
    BRANCH_LIST_POLICY
  );
  const res = await service.listBranches('m-1', actor, query, 'corr-1');
  assert.deepEqual(res.meta, { correlation_id: 'corr-1', total: 7, page: 3, limit: 2 });
  assert.equal(res.data.can_edit, false);
  assert.deepEqual(
    res.data.branches.map((b) => b.id),
    [row.id]
  );
  const count = calls.find((c) => c.op === 'branch.count')!.args;
  const rows = calls.find((c) => c.op === 'branch.findMany')!.args;
  assert.deepEqual(count.where, rows.where);
  assert.deepEqual(rows.where, {
    merchant_id: 'm-1',
    OR: [
      { id: { in: ['0f9c1d2e-3a4b-4c5d-8e6f-7a8b9c0d1e2f'] } },
      // Every entry also matches by code, as the branch detail does; an upper-case UUID never
      // matches another branch's id.
      {
        code: {
          in: [
            '0f9c1d2e-3a4b-4c5d-8e6f-7a8b9c0d1e2f',
            'HCM-Q1',
            '5A6B7C8D-9E0F-4A1B-8C2D-3E4F5A6B7C8D',
          ],
        },
      },
    ],
    status: 'ACTIVE',
  });
  assert.deepEqual(rows.orderBy, [{ name: 'desc' }, { id: 'asc' }]);
  assert.deepEqual([rows.skip, rows.take], [4, 2]);
  const tx = calls.find((c) => c.op === '$transaction')!.args;
  assert.deepEqual(tx, { isolationLevel: 'RepeatableRead' });
});

test('AC-COM-02-10 omitted parameters return every branch in the previous order', async () => {
  const { service, calls } = fakePrisma(['*']);
  const res = await service.listBranches('m-1', actor, parseListQuery({}, BRANCH_LIST_POLICY), 'c');
  assert.deepEqual(res.meta, { correlation_id: 'c', total: 7, page: 1, limit: null });
  const rows = calls.find((c) => c.op === 'branch.findMany')!.args;
  assert.deepEqual(rows.where, { merchant_id: 'm-1' });
  assert.equal('skip' in rows || 'take' in rows, false);
  assert.deepEqual(rows.orderBy, [{ is_default: 'desc' }, { created_at: 'asc' }, { id: 'asc' }]);
});

test('AC-COM-02-10 an actor without store scopes gets an empty page without a branch read', async () => {
  const { service, calls } = fakePrisma([]);
  const res = await service.listBranches('m-1', actor, parseListQuery({}, BRANCH_LIST_POLICY), 'c');
  assert.deepEqual(res, {
    success: true,
    data: { branches: [], can_edit: false },
    meta: { correlation_id: 'c', total: 0, page: 1, limit: null },
  });
  assert.deepEqual(
    calls.map((c) => c.op),
    ['user.findUnique']
  );
});

test('AC-COM-02-10 malformed, repeated or unsupported input fails closed before any actor or branch read', async () => {
  const invalid: Record<string, unknown>[] = [
    { page: '0' },
    { page: '10001' },
    { limit: '101' },
    { limit: ['10', '20'] },
    { sort: 'phone' },
    { sort: 'is_default' },
    { status: 'active' },
    { status: ['ACTIVE'] },
    { merchant_id: 'm-2' },
  ];
  for (const raw of invalid) {
    const reads: string[] = [];
    const controller = new BranchesController(
      { listBranches: async () => reads.push('service') } as any,
      { resolveActorFromSession: async () => reads.push('actor') } as any
    );
    const res = { status: () => res, json: () => res } as any;
    await assert.rejects(controller.listBranches({ query: raw } as any, res), (err: unknown) => {
      assert.ok(err instanceof CanonicalApiException, JSON.stringify(raw));
      assert.equal(err.getStatus(), 400);
      assert.equal(err.code, 'VALIDATION_ERROR');
      assert.equal(err.fields?.length, 1);
      return true;
    });
    assert.deepEqual(reads, [], JSON.stringify(raw));
  }
});
