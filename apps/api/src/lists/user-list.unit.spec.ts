import 'reflect-metadata';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import { UsersController } from '../users/users.controller';
import { UsersService } from '../users/users.service';
import { parseUserListQuery } from '../users/user-list.policy';

// FEAT-COM-02 A3b: the users list adopts the shared parser and keeps its response shape.
const row = {
  id: '0f9c1d2e-3a4b-4c5d-8e6f-7a8b9c0d1e2f',
  full_name: 'Nguyễn Văn A',
  email: 'a@example.test',
  phone: '0900000001',
  role: 'OPS_CSKH',
  custom_role_id: null,
  status: 'active',
  store_scopes: [],
  warehouse_scopes: [],
  carrier_account_scopes: [],
  created_at: new Date('2026-01-01T00:00:00Z'),
  device_sessions: [],
};

function fakePrisma() {
  const calls: { op: string; args: any }[] = [];
  const record = (op: string, result: unknown) => async (args: any) => {
    calls.push({ op, args });
    return result;
  };
  const prisma = {
    user: { count: record('user.count', 7), findMany: record('user.findMany', [row]) },
    role: { findMany: record('role.findMany', []) },
    $transaction: async (ops: Promise<unknown>[], options: unknown) => {
      calls.push({ op: '$transaction', args: options });
      return Promise.all(ops);
    },
  };
  return { service: new UsersService(prisma as any, {} as any, {} as any), calls };
}

function validationFields(run: () => unknown): string[] {
  try {
    run();
  } catch (error) {
    assert.ok(error instanceof CanonicalApiException);
    assert.equal(error.getStatus(), 400);
    assert.equal(error.code, 'VALIDATION_ERROR');
    return (error.fields ?? []).map((f) => f.field).sort();
  }
  assert.fail('expected a validation error');
}

test('AC-COM-02-10 a users page shares its predicate with the total and keeps the response shape', async () => {
  const { service, calls } = fakePrisma();
  const query = parseUserListQuery({
    page: '3',
    limit: '2',
    sort: '-full_name',
    role: 'OPS_CSKH',
    status: 'ACTIVE',
    search: '  Văn  ',
  });
  const res = await service.listUsers('m-1', query, 'corr-1');
  assert.deepEqual(res.meta, {
    page: 3,
    limit: 2,
    total: 7,
    total_pages: 4,
    correlation_id: 'corr-1',
  });
  assert.equal(res.data[0].id, row.id);
  assert.equal(res.data[0].status, 'ACTIVE');
  const count = calls.find((c) => c.op === 'user.count')!.args;
  const rows = calls.find((c) => c.op === 'user.findMany')!.args;
  assert.deepEqual(count.where, rows.where);
  assert.deepEqual(rows.where, {
    merchant_id: 'm-1',
    role: 'OPS_CSKH',
    status: { equals: 'ACTIVE', mode: 'insensitive' },
    OR: [
      { full_name: { contains: 'Văn', mode: 'insensitive' } },
      { email: { contains: 'Văn', mode: 'insensitive' } },
      { phone: { contains: 'Văn', mode: 'insensitive' } },
    ],
  });
  assert.deepEqual(rows.orderBy, [{ full_name: 'desc' }, { id: 'asc' }]);
  assert.equal(rows.skip, 4);
  assert.equal(rows.take, 2);
  const tx = calls.find((c) => c.op === '$transaction')!.args;
  assert.deepEqual(tx, { isolationLevel: 'RepeatableRead' });
});

test('AC-COM-02-10 without parameters the users list keeps its first page of 20, newest first', async () => {
  const { service, calls } = fakePrisma();
  const res = await service.listUsers('m-1', parseUserListQuery({}), 'corr-2');
  assert.deepEqual(res.meta, {
    page: 1,
    limit: 20,
    total: 7,
    total_pages: 1,
    correlation_id: 'corr-2',
  });
  const rows = calls.find((c) => c.op === 'user.findMany')!.args;
  assert.deepEqual(rows.where, { merchant_id: 'm-1' });
  assert.deepEqual(rows.orderBy, [{ created_at: 'desc' }, { id: 'asc' }]);
  assert.equal(rows.skip, 0);
  assert.equal(rows.take, 20);
});

test('AC-COM-02-10 malformed, repeated or unknown users-list parameters fail closed together', () => {
  assert.deepEqual(
    validationFields(() =>
      parseUserListQuery({
        page: '0',
        limit: '101',
        sort: 'phone',
        role: 'FINANCE',
        status: 'active',
        merchant_id: 'm-2',
        search: ['a', 'b'],
      })
    ),
    ['limit', 'merchant_id', 'page', 'role', 'search', 'sort', 'status']
  );
  assert.deepEqual(
    validationFields(() => parseUserListQuery({ search: 'x'.repeat(101) })),
    ['search']
  );
  assert.equal(parseUserListQuery({ search: '   ' }).search, null);
  assert.equal(parseUserListQuery({ search: '😀'.repeat(100) }).search, '😀'.repeat(100));
});

test('AC-COM-02-10 the controller refuses a shopless session, then validates before any user read', async () => {
  let reads = 0;
  const service = {
    listUsers: async () => {
      reads += 1;
      return {};
    },
  };
  const controller = new UsersController(service as any);
  await assert.rejects(
    controller.listUsers({ merchantId: null, query: { page: 'x' } }),
    (error: unknown) => error instanceof CanonicalApiException && error.getStatus() === 403
  );
  await assert.rejects(
    controller.listUsers({ merchantId: 'm-1', query: { merchant_id: 'm-2' } }),
    (error: unknown) => error instanceof CanonicalApiException && error.getStatus() === 400
  );
  assert.equal(reads, 0);
  await controller.listUsers({ merchantId: 'm-1', query: { page: '2' }, correlationId: 'c' });
  assert.equal(reads, 1);
});

test('AC-COM-02-10 the published search schema admits every value the parser accepts (D15)', () => {
  const yaml = readFileSync(
    resolve(__dirname, '../../../../docs/product-spec/contracts/openapi.yaml'),
    'utf8'
  );
  const operation = yaml.slice(yaml.indexOf('      operationId: listUsers'));
  const params = operation.slice(0, operation.indexOf('      responses:'));
  const search = params.slice(params.indexOf('        - name: search'));
  // The limit applies after trimming, so the raw parameter carries no maxLength of its own.
  assert.doesNotMatch(search, /maxLength/);
  assert.match(search, /at most 100 Unicode code points after trimming/);
  const padded = ` ${'a'.repeat(100)} `;
  assert.equal(parseUserListQuery({ search: padded }).search, 'a'.repeat(100));
});
