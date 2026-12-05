import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ArgumentsHost } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import type { AppConfig } from '@shipde/config';
import { CanonicalPermissionCode as Permission } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import type { PrismaService } from '../prisma/prisma.service';
import type { RbacService } from '../rbac/rbac.service';
import type { StorageService } from '../storage/storage.service';
import { ownsObject } from './rate-contract-file';
import { registerInput } from './rate-contract-input';
import { RateContractsExceptionFilter } from './rate-contracts-exception.filter';
import { RateContractsService } from './rate-contracts.service';

function host(correlationId?: string) {
  const sent: { status?: number; body?: Record<string, unknown>; headers: Record<string, string> } =
    {
      headers: {},
    };
  const res = {
    setHeader: (k: string, v: string) => (sent.headers[k] = v),
    set statusCode(code: number) {
      sent.status = code;
    },
    end: (body: string) => (sent.body = JSON.parse(body)),
  };
  const h = {
    switchToHttp: () => ({
      getRequest: () => ({ correlationId, headers: {} }),
      getResponse: () => res,
    }),
  } as unknown as ArgumentsHost;
  return { h, sent };
}

test('AC-RATE-01-07 a non-HTTP error becomes a canonical 500 with correlation and no detail', () => {
  const { h, sent } = host('corr-rate-7');
  const secret = 'merchants/abc/rate-contracts/key.pdf password=hunter2';
  new RateContractsExceptionFilter().catch(new Error(secret), h);
  assert.equal(sent.status, 500);
  assert.deepEqual(sent.body?.meta, { correlation_id: 'corr-rate-7' });
  assert.equal((sent.body?.error as { code: string }).code, 'INTERNAL_ERROR');
  assert.equal(JSON.stringify(sent.body).includes('hunter2'), false);

  const fresh = host();
  new RateContractsExceptionFilter().catch('thrown string', fresh.h);
  const id = (fresh.sent.body?.meta as { correlation_id: string }).correlation_id;
  assert.ok(id && fresh.sent.headers['x-correlation-id'] === id);
});

test('AC-RATE-01-08 stored objects are trusted only inside the tenant prefix and current bucket', () => {
  const m = '11111111-1111-4111-8111-111111111111';
  const ok = `merchants/${m}/rate-contracts/d/abc.pdf`;
  assert.equal(ownsObject(m, 'b', ok, 'b'), true);
  assert.equal(ownsObject(m, 'other', ok, 'b'), false);
  assert.equal(ownsObject(m, 'b', 'merchants/2222/rate-contracts/d/abc.pdf', 'b'), false);
  assert.equal(ownsObject(m, 'b', `merchants/${m}/rate-contracts/../../x.pdf`, 'b'), false);
  assert.equal(ownsObject(m, 'b', `merchants/${m}/attachments/x.png`, 'b'), false);
});

const actor = { merchantId: randomUUID(), userId: randomUUID(), sessionId: randomUUID() };
const account = randomUUID();
const user = {
  merchant_id: actor.merchantId,
  role: 'ACCOUNTANT',
  custom_role_id: null,
  status: 'active',
  carrier_account_scopes: [account],
};
const config = { S3_BUCKET: 'fixture' } as AppConfig;
const viewPermission = Permission.RECONCILIATION_VIEW_CONTRACT_RATES;
const authorPermission = Permission.RECONCILIATION_AUTHOR_RATE_POLICY;
type Tx = Prisma.TransactionClient;
const input = registerInput(
  {
    carrier_account_id: account,
    title: 'Fixture',
    version: 'v1',
    effective_from: '2027-01-01',
    file_name: 'fixture.pdf',
    content_base64: Buffer.from('%PDF-1.7\n%%EOF').toString('base64'),
  },
  1000
);
const reader = {
  deviceSession: { findFirst: () => ({ id: actor.sessionId }) },
  user: { findFirst: () => user },
  carrierAccount: { findFirst: () => ({ id: account }) },
  rateContractDocument: { findUnique: () => null, count: () => 0 },
};

test('list and detail apply the live view grant and account scope in the document snapshot', async () => {
  const seen: unknown[] = [];
  let snapshots = 0;
  const tx = {
    ...reader,
    rateContractDocument: {
      findMany: ({ where }: { where: unknown }) => {
        seen.push(where);
        return [];
      },
      findFirst: ({ where }: { where: unknown }) => {
        seen.push(where);
        return null;
      },
    },
  };
  const db = {
    $transaction: (run: (tx: unknown) => unknown, options: unknown) => {
      snapshots++;
      assert.deepEqual(options, { isolationLevel: 'RepeatableRead' });
      return run(tx);
    },
  };
  let grants = [viewPermission];
  const rbac = {
    getActorPermissions: (_actor: unknown, client: unknown) => {
      assert.equal(client, tx);
      return grants;
    },
  };
  const service = new RateContractsService(
    { ...db, extended: db } as unknown as PrismaService,
    {} as StorageService,
    config,
    rbac as unknown as RbacService
  );
  const q = { page: 1, page_size: 10, carrier_account_id: account };
  const id = randomUUID();
  await service.list(actor, q);
  assert.equal(snapshots, 1);
  await assert.rejects(service.get(actor, id), { code: 'RATE_CONTRACT_DOCUMENT_NOT_FOUND' });
  assert.equal(snapshots, 2);
  const scope = { in: [account] };
  assert.deepEqual(seen, [
    {
      merchant_id: actor.merchantId,
      AND: [{ carrier_account_id: scope }, { carrier_account_id: account }],
    },
    { id, merchant_id: actor.merchantId, carrier_account_id: scope },
  ]);
  grants = [];
  await assert.rejects(service.list(actor, q), { code: 'FORBIDDEN' });
  await assert.rejects(service.get(actor, id), { code: 'FORBIDDEN' });
  assert.equal(seen.length, 2);
});

for (const denial of ['permission', 'session', 'account'] as const) {
  test(`register honors the writer transaction's ${denial} denial and cleans up its reservation`, async () => {
    const events: string[] = [];
    const writer = {
      ...reader,
      deviceSession: denial === 'session' ? { findFirst: () => null } : reader.deviceSession,
      user: { findFirst: () => ({ ...user, carrier_account_scopes: [] }) },
      carrierAccount: {
        findFirst: ({ where }: Prisma.CarrierAccountFindFirstArgs) => {
          assert.deepEqual(where, {
            merchant_id: actor.merchantId,
            id: account,
            AND: [{ id: { in: [] } }],
          });
          return null;
        },
      },
    };
    const db = {
      ...reader,
      $transaction: (run: (tx: unknown) => unknown) =>
        run(events.includes('put') ? writer : reader),
      attachmentOrphanCleanup: {
        create: () => {
          events.push('reserve');
          return { id: randomUUID() };
        },
        updateMany: async ({ where, data }: Prisma.AttachmentOrphanCleanupUpdateManyArgs) => {
          events.push(`${where?.status}->${data.status}`);
          return { count: 1 };
        },
      },
    };
    const rbac = {
      getActorPermissions: () => [authorPermission],
      lockAndAuthorizeActor: (client: Tx, _actor: unknown, required: string[]) => {
        assert.equal(client, writer);
        assert.deepEqual(required, [authorPermission]);
        events.push('authorize');
        if (denial === 'permission') throw new CanonicalApiException(403, 'FORBIDDEN', 'Fixture');
        return { actorSnapshot: actor };
      },
    };
    const storage = {
      putObject: async () => {
        events.push('put');
      },
      deleteObject: async () => {
        events.push('delete');
      },
    };
    const service = new RateContractsService(
      { ...db, extended: db } as unknown as PrismaService,
      storage as unknown as StorageService,
      config,
      rbac as unknown as RbacService
    );
    await assert.rejects(service.register(actor, input, randomUUID(), randomUUID()), {
      code: {
        permission: 'FORBIDDEN',
        session: 'SESSION_INVALID',
        account: 'CARRIER_ACCOUNT_NOT_FOUND',
      }[denial],
    });
    assert.deepEqual(events, [
      'reserve',
      'put',
      'authorize',
      'PENDING->ORPHANED',
      'delete',
      'ORPHANED->DONE',
    ]);
  });
}

for (const outcome of ['duplicate key', 'unacknowledged commit'] as const) {
  test(`registration recovery requires a current author grant after a write error (${outcome})`, async () => {
    const duplicate = outcome === 'duplicate key';
    const failure = duplicate
      ? new Prisma.PrismaClientKnownRequestError('Fixture', {
          code: 'P2002',
          clientVersion: 'fixture',
        })
      : new Error('Fixture');
    let transactions = 0;
    let deletions = 0;
    let stored = false;
    let recovering = false;
    const recovery = { ...reader };
    const transact = async (run: (tx: unknown) => unknown) => {
      transactions++;
      if (!stored) return run(reader);
      if (recovering) return run(recovery);
      recovering = true;
      throw failure;
    };
    const db = {
      ...reader,
      rateContractDocument: { ...reader.rateContractDocument, findFirst: () => null },
      $transaction: transact,
      extended: { $transaction: transact },
      attachmentOrphanCleanup: {
        create: async () => ({ id: randomUUID() }),
        updateMany: async () => ({ count: duplicate ? 1 : 0 }),
      },
    };
    const rbac = {
      getActorPermissions: (_actor: unknown, client: unknown) =>
        client === reader ? [authorPermission] : [],
    };
    const storage = {
      putObject: async () => {
        stored = true;
      },
      deleteObject: async () => {
        deletions++;
      },
    };
    const service = new RateContractsService(
      db as unknown as PrismaService,
      storage as unknown as StorageService,
      config,
      rbac as unknown as RbacService
    );
    await assert.rejects(service.register(actor, input, randomUUID(), randomUUID()), {
      code: 'FORBIDDEN',
    });
    assert.equal(transactions, 3);
    assert.equal(deletions, duplicate ? 1 : 0);
  });
}
