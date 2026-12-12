import * as assert from 'node:assert';
import { GET as settingsShortcut } from '@/app/settings/route';
import { connectAccount, listAccounts, newIdempotencyKey } from '@/features/carriers/accounts/api';
import {
  EMPTY_DRAFT,
  type ListState,
  connectBody,
  serverFieldErrors,
  settleList,
  validateDraft,
} from '@/features/carriers/accounts/form';

/** FEAT-CAR-02 Slice B (AC-CAR-02-13/14): form rules and failure classification. */

const valid = {
  carrier_code: 'GHN' as const,
  alias: ' Kho chính ',
  environment: 'sandbox' as const,
  permission_profile: 'OBSERVE' as const,
  external_account_ref: '12345',
  token: 'tok',
};

// Client rules mirror the A1 server rules.
assert.deepStrictEqual(Object.keys(validateDraft(EMPTY_DRAFT)).sort(), [
  'alias',
  'external_account_ref',
  'token',
]);
assert.deepStrictEqual(validateDraft(valid), {});
const ghtk = { ...valid, carrier_code: 'GHTK' as const, external_account_ref: '' };
assert.deepStrictEqual(validateDraft(ghtk), {});
assert.strictEqual(connectBody(ghtk, 'shop-1').external_account_ref, null);
assert.strictEqual(EMPTY_DRAFT.environment, 'production');
assert.ok(validateDraft({ ...valid, alias: 'a'.repeat(129) }).alias);
assert.ok(validateDraft({ ...valid, alias: 'a\u0007b' }).alias);
assert.ok(validateDraft({ ...valid, external_account_ref: '0123' }).external_account_ref);
assert.ok(validateDraft({ ...valid, external_account_ref: '12a' }).external_account_ref);

// D4: whole-shop scope from the session; D3: GHN shop ID; the credential goes only in the body.
assert.deepStrictEqual(connectBody(valid, 'shop-1'), {
  carrier_code: 'GHN',
  permission_profile: 'OBSERVE',
  alias: 'Kho chính',
  environment: 'sandbox',
  external_account_ref: '12345',
  scope: { shop_id: 'shop-1', warehouse_id: null },
  credential: { token: 'tok' },
});
assert.strictEqual(
  connectBody({ ...valid, permission_profile: 'ACTION' }, 'shop-1').permission_profile,
  'ACTION'
);

// Server fields map to controls by name only; unknown names become a form-level error.
assert.deepStrictEqual(
  serverFieldErrors([
    { field: 'credential.token' },
    { field: 'scope.shop_id' },
    { field: 'toString' },
  ]),
  { fields: { token: 'Nhập API token của hãng.' }, other: true }
);

assert.match(newIdempotencyKey(), /^car02-[0-9a-f]{32}$/);

async function main() {
  const calls: RequestInit[] = [];
  const reply = (status: number, body: unknown) => {
    globalThis.fetch = (async (_url: string, init: RequestInit) => {
      calls.push(init);
      return new Response(JSON.stringify(body), { status });
    }) as typeof fetch;
  };
  const meta = { correlation_id: 'corr-1' };
  const cases: [number, unknown, string][] = [
    [401, { error: { code: 'UNAUTHORIZED' }, meta }, 'expired'],
    [403, { error: { code: 'FORBIDDEN' }, meta }, 'forbidden'],
    [409, { error: { code: 'CARRIER_ACCOUNT_ALIAS_CONFLICT' }, meta }, 'alias_conflict'],
    [409, { error: { code: 'IDEMPOTENCY_CONFLICT' }, meta }, 'key_conflict'],
    [503, { error: { code: 'CARRIER_VERIFICATION_UNAVAILABLE' }, meta }, 'unavailable'],
    [503, { error: { code: 'SERVICE_UNAVAILABLE' }, meta }, 'unknown'],
    [500, null, 'unknown'],
    // B4: only transport loss and 5xx keep the command for replay; other 4xx are definite.
    [404, null, 'rejected'],
    // An unexpected success body is not an A1 acknowledgement.
    [200, '<html>', 'unknown'],
    [202, { data: { command_id: 'c' }, meta }, 'unknown'],
    // B4: only A1's exact acknowledgement (202, PENDING, UUIDs, correlation ID) counts as queued.
    [
      200,
      {
        data: {
          command_id: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
          resource_id: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
          status: 'PENDING',
        },
        meta,
      },
      'unknown',
    ],
    [
      202,
      {
        data: {
          command_id: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
          resource_id: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
          status: 'PENDING',
        },
        meta: {},
      },
      'unknown',
    ],
    [
      202,
      {
        data: {
          command_id: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
          resource_id: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
          status: 'FAILED',
        },
        meta,
      },
      'unknown',
    ],
    [202, { data: { command_id: 'c', resource_id: 'r', status: 'PENDING' }, meta }, 'unknown'],
  ];
  for (const [status, body, kind] of cases) {
    reply(status, body);
    const result = await connectAccount('t', 'car02-key-0000000001', {});
    assert.strictEqual(result.ok, false);
    assert.strictEqual(!result.ok && result.kind, kind, `${status} ${kind}`);
  }
  // Correlation IDs are shown only when they look like IDs, never arbitrary server text.
  reply(500, { meta: { correlation_id: '<script>' } });
  const unsafe = await connectAccount('t', 'k', {});
  assert.strictEqual(!unsafe.ok && unsafe.correlationId, null);

  const ack = {
    command_id: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
    resource_id: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
    status: 'PENDING',
  };
  reply(202, { data: ack, meta });
  calls.length = 0;
  assert.deepStrictEqual(await connectAccount('t', 'car02-key-0000000001', { a: 1 }), {
    ok: true,
    data: ack,
  });
  assert.strictEqual(
    (calls[0].headers as Record<string, string>)['Idempotency-Key'],
    'car02-key-0000000001'
  );

  globalThis.fetch = (async () => {
    throw new TypeError('network');
  }) as typeof fetch;
  const lost = await connectAccount('t', 'k', {});
  assert.strictEqual(!lost.ok && lost.kind, 'unknown');

  const account = {
    ...{
      id: '7c9e6679-7425-40de-944b-e07fc1f90ae7',
      carrier_code: 'GHN',
      alias: 'x',
      environment: 'sandbox',
    },
    ...{ permission_profile: 'OBSERVE', status: 'TESTING', health: 'UNKNOWN' },
    ...{
      scope: { shop_id: '7c9e6679-7425-40de-944b-e07fc1f90ae7', warehouse_id: null },
      created_at: '2026-12-02T00:00:00Z',
    },
  };
  reply(200, { data: [account], meta });
  const list = await listAccounts('t');
  assert.ok(list.ok && list.data.length === 1);
  for (const credential_expires_at of ['2027-01-02T21:30:00.000Z', null]) {
    reply(200, { data: [{ ...account, credential_expires_at }], meta });
    const dated = await listAccounts('t');
    assert.ok(dated.ok);
    assert.strictEqual(dated.data[0].credential_expires_at, credential_expires_at);
  }
  // CarrierAccountSummary is closed: a row with unexplained scope or permission is malformed.
  const malformed = [
    { ...account, scope: {} },
    { ...account, scope: { shop_id: '7c9e6679-7425-40de-944b-e07fc1f90ae7' } },
    { ...account, permission_profile: 'UNKNOWN' },
    { ...account, environment: 'staging' },
    { ...account, id: 'a' },
    { ...account, credential_expires_at: 123 },
    { ...account, credential_expires_at: '2027-02-30T00:00:00Z' },
    { ...account, credential_expires_at: '2027-01-01T00:00:00+99:99' },
  ];
  const bodies = ['<html>', { data: [account] }, ...malformed.map((r) => ({ data: [r], meta }))];
  for (const body of bodies) {
    reply(200, body);
    const bad = await listAccounts('t');
    assert.strictEqual(!bad.ok && bad.kind, 'unknown', JSON.stringify(body));
  }

  // FEAT-CAR-04 B decision 8: the refresh after a connection test keeps the rows (and each
  // row's test result and cooldown) on transient failures, but clears them on access denial.
  assert.ok(list.ok);
  const shown: ListState = { phase: 'ready', accounts: list.data };
  for (const status of [503, 500, 401, 403]) {
    reply(status, { meta });
    const failed = await listAccounts('t');
    assert.ok(!failed.ok);
    const refreshed = settleList(shown, failed, { silent: true });
    if (status >= 500) assert.strictEqual(refreshed, shown);
    else assert.strictEqual(refreshed.phase, 'failed');
    assert.strictEqual(settleList(shown, failed, { silent: false }).phase, 'failed');
    assert.strictEqual(settleList({ phase: 'loading' }, failed, { silent: true }).phase, 'failed');
  }
  reply(200, { data: [], meta });
  const fresh = await listAccounts('t');
  assert.deepStrictEqual(settleList(shown, fresh, { silent: true }), {
    phase: 'ready',
    accounts: [],
  });
  for (const [search, target] of [
    [{ section: 'integrations' }, '/settings/carriers'],
    [
      { section: 'integrations', tab: 'catalog', carrier: 'GHN' },
      '/settings/carriers?tab=catalog&carrier=GHN',
    ],
  ] as const) {
    const response = settingsShortcut(
      new Request(`https://shop.test/settings?${new URLSearchParams(search)}`)
    );
    assert.equal(response.status, 307);
    assert.equal(response.headers.get('Location'), target);
  }
  assert.equal(settingsShortcut(new Request('https://shop.test/settings')).status, 404);
  console.log('carrier-accounts.test: all assertions passed');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
