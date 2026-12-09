import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { ArgumentsHost } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import { limitReached } from '../auth/shop-limits';
import { createAccount } from './carrier-account-store';
import type { SealIntent } from './carrier-account-input';
import { CarrierAccountsExceptionFilter } from './carrier-accounts-exception.filter';

/** FEAT-ADM-06 D5: max_carrier_accounts is checked before any account, credential or job row. */
const SHOP = '0a0a0a0a-0a0a-4a0a-8a0a-0a0a0a0a0a0a';
const caller = {
  merchantId: SHOP,
  userId: '0b0b0b0b-0b0b-4b0b-8b0b-0b0b0b0b0b0b',
  correlationId: '0c0c0c0c-0c0c-4c0c-8c0c-0c0c0c0c0c0c',
};
const intent = {
  carrier_code: 'GHN',
  alias: 'Main',
  environment: 'SANDBOX',
  external_account_ref: null,
  permission_profile: 'OBSERVE',
  warehouse_id: null,
  token: 'secret',
} as unknown as SealIntent;

function fixture(max_carrier_accounts: number | null, used: number) {
  const writes: string[] = [];
  let counted: unknown;
  const tx = {
    shopLimit: {
      findUnique: async () => ({
        max_active_users: null,
        max_warehouses: null,
        max_branches: null,
        max_carrier_accounts,
      }),
    },
    $executeRaw: async () => 1,
    carrierAccount: {
      findFirst: async () => null,
      count: async (args: unknown) => ((counted = args), used),
      create: async () => writes.push('account'),
    },
    carrierCredentialVersion: { create: async () => writes.push('credential') },
    auditLog: { create: async () => writes.push('audit') },
  } as unknown as Prisma.TransactionClient;
  const deps = {
    vault: { seal: () => 'sealed' },
    queue: { enqueue: async () => (writes.push('job'), { id: 'job-1' }) },
  } as never;
  const run = () => createAccount(tx, deps, caller, intent, { key_hash: 'k', fingerprint: 'f' });
  return { run, writes, counted: () => counted };
}

test('a connect at the limit is 409 SHOP_LIMIT_REACHED and writes nothing', async () => {
  const f = fixture(2, 2);
  await assert.rejects(f.run(), (err: any) => {
    assert.equal(err.getStatus(), 409);
    const body = err.getResponse().error;
    assert.deepEqual(
      [body.code, body.limit_key, body.current, body.limit],
      ['SHOP_LIMIT_REACHED', 'max_carrier_accounts', 2, 2]
    );
    return true;
  });
  assert.deepEqual(f.writes, []);
  // Revoked accounts never come back, so they do not hold a slot.
  assert.match(JSON.stringify(f.counted()), /REVOKED/);
});

test('below the limit or without one the account is created', async () => {
  for (const max of [3, null]) {
    const f = fixture(max, 2);
    const res = await f.run();
    assert.equal(res.status, 'PENDING');
    assert.deepEqual(f.writes, ['account', 'credential', 'job', 'audit']);
  }
});

test('the carrier accounts filter keeps the limit, usage and code in the body', () => {
  let sent = '';
  let status = 0;
  const res = {
    status: (s: number) => ((status = s), res),
    setHeader: () => res,
    end: (body: string) => (sent = body),
  };
  const host = {
    switchToHttp: () => ({
      getRequest: () => ({ correlationId: caller.correlationId }),
      getResponse: () => res,
    }),
  } as unknown as ArgumentsHost;
  new CarrierAccountsExceptionFilter().catch(limitReached('max_carrier_accounts', 2, 2), host);
  assert.equal(status, 409);
  const { error } = JSON.parse(sent);
  assert.equal(error.code, 'SHOP_LIMIT_REACHED');
  assert.deepEqual([error.limit_key, error.current, error.limit], ['max_carrier_accounts', 2, 2]);
});
