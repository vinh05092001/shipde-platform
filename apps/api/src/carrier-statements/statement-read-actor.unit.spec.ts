import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CanonicalApiException } from '../auth/auth.service';
import type { PrismaService } from '../prisma/prisma.service';
import { IMPORT_PERMISSION } from './carrier-statements.service';
import { StatementReadsService } from './statement-reads.service';

const SHOP = '1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f';
const OTHER = '3e4f5a6b-7c8d-4e9f-8a1b-2c3d4e5f6a7b';
const USER = '4f5a6b7c-8d9e-4f0a-9b2c-3d4e5f6a7b8c';
const SESSION = '5a6b7c8d-9e0f-4a1b-8c3d-4e5f6a7b8c9d';
const ROLE = '6b7c8d9e-0f1a-4b2c-9d4e-5f6a7b8c9d0e';
const ACCOUNT = '0b6d7c1e-8f4a-4c2b-9a1d-3e5f6a7b8c9d';

/**
 * A database in which the user, session and custom role belong to SHOP. Every actor read is
 * recorded; a row is returned only when the query's own predicate would select it.
 */
function harness() {
  const reads: Array<[string, Record<string, unknown>]> = [];
  const own = (where: any) => where.merchant_id === undefined || where.merchant_id === SHOP;
  const userRow = { status: 'active', role: 'ACCOUNTANT', custom_role_id: ROLE, merchant_id: SHOP };
  const grant = { permissions: [{ permission: { code: IMPORT_PERMISSION } }] };
  const userRead = async (q: any) => {
    reads.push(['user', q.where]);
    if (q.where.id !== USER || !own(q.where)) return null;
    return {
      ...userRow,
      store_scopes: ['*'],
      warehouse_scopes: ['*'],
      carrier_account_scopes: ['*'],
    };
  };
  const tx = {
    deviceSession: {
      findFirst: async (q: any) => {
        reads.push(['session', q.where]);
        if (q.where.id !== SESSION || !own(q.where)) return null;
        return {
          status: 'ACTIVE',
          expires_at: new Date(Date.now() + 3_600_000),
          last_active_at: new Date(),
        };
      },
    },
    user: { findUnique: userRead, findFirst: userRead },
    role: {
      findFirst: async (q: any) => {
        reads.push(['role', q.where]);
        return q.where.id === ROLE && own(q.where) ? grant : null;
      },
    },
    // Reached only once the actor is authorized: an unknown account ends the read with a 400.
    carrierAccount: { findFirst: async () => null },
  };
  const db = { $transaction: async (fn: any) => fn(tx) } as unknown as PrismaService;
  const list = (merchantId: string) =>
    new StatementReadsService(db).listImports(
      { userId: USER, merchantId, sessionId: SESSION, role: 'ACCOUNTANT' as any },
      `/api/v1/carrier-statements/imports?carrier_account_id=${ACCOUNT}`
    );
  return { reads, list };
}

const outcome = (p: Promise<unknown>) =>
  p.then(
    () => 'ok',
    (e: CanonicalApiException) => `${e.getStatus()} ${e.code}`
  );

test('AC-IMP-04-11 round 5: the actor session, user and custom role are read with the shop in the predicate', async () => {
  const { reads, list } = harness();
  // The owner passes the grant and reaches the account lookup (400 NOT_FOUND from the stub).
  assert.equal(await outcome(list(SHOP)), '400 VALIDATION_ERROR');
  const actorReads = reads.filter(
    ([, where]) => where.id === USER || where.id === SESSION || where.id === ROLE
  );
  assert.ok(actorReads.length >= 3, 'session, user and role were read');
  for (const [model, where] of actorReads) {
    assert.equal(
      where.merchant_id,
      SHOP,
      `${model} read binds merchant_id: ${JSON.stringify(where)}`
    );
  }
});

test('AC-IMP-04-11 round 5: an actor whose token names another shop is refused before any shop read', async () => {
  const { reads, list } = harness();
  const result = await outcome(list(OTHER));
  assert.ok(['401 SESSION_INVALID', '403 FORBIDDEN'].includes(result), result);
  for (const [model, where] of reads) {
    assert.equal(where.merchant_id, OTHER, `${model} read binds the token's shop`);
  }
});
