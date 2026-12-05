import 'reflect-metadata';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { test } from 'node:test';
import type { ShipmentStatusEnum } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import type { CapabilityDecision } from '../carrier-capabilities/capability-check';
import {
  assertDeliveryWindow,
  idempotencyKeyHash,
  isCalendarDate,
  parseCommand,
  sha256,
} from './recipient-action-input';
import { RecipientActionService } from './recipient-action.service';
import { newToken, tokenHash } from './recipient-view';

const SHOP = '2a2a2a2a-2a2a-4a2a-8a2a-2a2a2a2a2a2a';
const SHIPMENT = '2c2c2c2c-2c2c-4c2c-8c2c-2c2c2c2c2c2c';
const ACCOUNT = '2d2d2d2d-2d2d-4d2d-8d2d-2d2d2d2d2d2d';
const LINK = '2f2f2f2f-2f2f-4f2f-8f2f-2f2f2f2f2f2f';
const ACTION = '2e2e2e2e-2e2e-4e2e-8e2e-2e2e2e2e2e2e';
const CID = '3a3a3a3a-3a3a-4a3a-8a3a-3a3a3a3a3a3a';
// 2026-12-03 17:30 UTC is already 2026-12-04 in Vietnam.
const NOW = new Date('2026-12-03T17:30:00Z');
const TOKEN = newToken();
const RESCHEDULE = { type: 'RESCHEDULE', delivery_date: '2026-12-06' };
const NOTE = { type: 'DELIVERY_INSTRUCTIONS', instructions: 'Gọi 0901234567 trước khi giao' };

type Options = {
  live?: boolean;
  status?: ShipmentStatusEnum;
  environment?: boolean;
  decision?: CapabilityDecision;
  used?: number;
  existing?: { fingerprint: string };
  /** clock_timestamp() after the lock; the link expires one second after NOW. */
  clock?: Date;
};

function fixture(o: Options = {}) {
  const created: Array<Record<string, unknown>> = [];
  const audits: Array<Record<string, unknown>> = [];
  const checks: Array<Record<string, unknown>> = [];
  const calls: string[] = [];
  const isolation: unknown[] = [];
  const row = (data: Record<string, unknown>) => ({
    id: ACTION,
    type: data.type,
    status: 'RECORDED',
    delivery_date: data.delivery_date ?? null,
    created_at: NOW,
  });
  const tx = {
    $queryRaw: async (s: TemplateStringsArray, hash: string) => {
      if (s.join('?').includes('clock_timestamp()')) {
        calls.push('clock');
        return [{ now: o.clock ?? NOW }];
      }
      calls.push('link');
      assert.doesNotMatch(s.join('?'), /now\(\)/);
      const expires_at = new Date(NOW.getTime() + 1000);
      // `live` and `now` are what a transaction-start now() would have said: still live.
      const timing = { live: o.live ?? true, now: NOW, expires_at };
      return hash === tokenHash(TOKEN)
        ? [
            {
              id: LINK,
              merchant_id: SHOP,
              shipment_id: SHIPMENT,
              revoked_at: o.live === false ? NOW : null,
              ...timing,
            },
          ]
        : [];
    },
    recipientAction: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        assert.equal(where.merchant_id, SHOP);
        return o.existing
          ? { ...row({ type: 'RESCHEDULE', delivery_date: new Date('2026-12-06') }), ...o.existing }
          : null;
      },
      count: async () => o.used ?? 0,
      create: async ({ data }: { data: Record<string, unknown> }) => {
        created.push(data);
        return row(data);
      },
    },
    shipment: {
      findFirst: async ({ where }: { where: Record<string, unknown> }) => {
        assert.deepEqual(where, { id: SHIPMENT, merchant_id: SHOP });
        return { current_status: o.status ?? 'OUT_FOR_DELIVERY', carrier_account_id: ACCOUNT };
      },
    },
    carrierAccount: {
      findFirst: async () => (o.environment === false ? null : { id: ACCOUNT }),
    },
    auditLog: {
      create: async ({ data }: { data: Record<string, unknown> }) => void audits.push(data),
    },
  };
  const db = {
    $transaction: async (run: (t: unknown) => unknown, opts: unknown) => {
      isolation.push(opts);
      return run(tx);
    },
  };
  const registry = {
    check: async (_tx: unknown, input: Record<string, unknown>) => {
      checks.push(input);
      return o.decision ?? { allowed: true };
    },
  };
  const service = new RecipientActionService(db as never, registry as never);
  return { service, created, audits, checks, calls, isolation };
}

async function failure(run: Promise<unknown>) {
  try {
    await run;
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    const body = err.getResponse() as { error: { code: string } };
    return `${err.getStatus()} ${body.error.code}`;
  }
  return 'ok';
}

test('AC-RECIP-02-01 a live link records a reschedule once the carrier capability allows it', async () => {
  const f = fixture();
  const out = await f.service.submit(TOKEN, 'key-1', RESCHEDULE, CID);
  assert.deepEqual(out, {
    replayed: false,
    data: {
      action_id: ACTION,
      type: 'RESCHEDULE',
      status: 'RECORDED',
      delivery_date: '2026-12-06',
      created_at: NOW.toISOString(),
    },
  });
  assert.deepEqual(f.isolation, [{ isolationLevel: 'ReadCommitted' }]);
  assert.deepEqual(f.checks, [
    { merchant_id: SHOP, account_id: ACCOUNT, capability: 'REDELIVERY' },
  ]);
  assert.equal(f.created[0].merchant_id, SHOP);
  assert.equal(f.created[0].link_id, LINK);
  assert.equal(f.created[0].key_hash, sha256('key-1'));
  assert.equal(f.audits.length, 1);
  assert.equal(f.audits[0].action, 'RECIPIENT_ACTION_RECORDED');
  assert.equal((f.audits[0].new_value as Record<string, unknown>).correlation_id, CID);
});

test('AC-RECIP-02-01 instructions need UPDATE; the text and the token stay out of audit and response', async () => {
  const f = fixture();
  const out = await f.service.submit(TOKEN, 'key-2', NOTE, '+84901234567');
  assert.equal(f.checks[0].capability, 'UPDATE');
  assert.equal(f.created[0].instructions, NOTE.instructions);
  assert.equal(out.data.delivery_date, null);
  const leaked = JSON.stringify([f.audits, out]);
  assert.doesNotMatch(leaked, /0901234567|Gọi/);
  assert.equal(leaked.includes(TOKEN) || leaked.includes(tokenHash(TOKEN)), false);
});

test('AC-RECIP-02-02 a capability refusal records nothing and returns the normalized outcome', async () => {
  for (const [decision, expected] of [
    [{ allowed: false, outcome: 'UNSUPPORTED' }, '422 UNSUPPORTED'],
    [
      { allowed: false, outcome: 'PARTNER_CONFIRMATION_REQUIRED' },
      '422 PARTNER_CONFIRMATION_REQUIRED',
    ],
    [{ allowed: false, outcome: 'TEMPORARILY_UNAVAILABLE' }, '503 TEMPORARILY_UNAVAILABLE'],
  ] as const) {
    const f = fixture({ decision });
    assert.equal(await failure(f.service.submit(TOKEN, 'k', NOTE, CID)), expected);
    assert.equal(f.created.length + f.audits.length, 0);
  }
  const noEnv = fixture({ environment: false });
  assert.equal(await failure(noEnv.service.submit(TOKEN, 'k', NOTE, CID)), '422 UNSUPPORTED');
  assert.equal(noEnv.checks.length + noEnv.created.length, 0);
});

test('AC-RECIP-02-03 the same key replays the recorded action; another body is a 409', async () => {
  const fingerprint = sha256(JSON.stringify(['RESCHEDULE', '2026-12-06']));
  const same = fixture({ existing: { fingerprint }, status: 'DELIVERED' });
  const out = await same.service.submit(TOKEN, 'key-1', RESCHEDULE, CID);
  assert.equal(out.replayed, true);
  assert.equal(out.data.delivery_date, '2026-12-06');
  assert.equal(same.created.length + same.checks.length + same.audits.length, 0);
  const other = fixture({ existing: { fingerprint } });
  assert.equal(
    await failure(other.service.submit(TOKEN, 'key-1', NOTE, CID)),
    '409 IDEMPOTENCY_CONFLICT'
  );
});

test('AC-RECIP-02-04 bad links are one 404; a finished shipment or a full link is a 409', async () => {
  const bad = fixture();
  assert.equal(
    await failure(bad.service.submit('invalid', 'k', NOTE, CID)),
    '404 RESOURCE_NOT_FOUND'
  );
  assert.deepEqual(bad.calls, []);
  assert.equal(
    await failure(bad.service.submit(newToken(), 'k', NOTE, CID)),
    '404 RESOURCE_NOT_FOUND'
  );
  const dead = fixture({ live: false });
  assert.equal(await failure(dead.service.submit(TOKEN, 'k', NOTE, CID)), '404 RESOURCE_NOT_FOUND');
  for (const status of ['DELIVERED', 'RETURNED', 'CANCELLED', 'DRAFT'] as const) {
    const f = fixture({ status });
    assert.equal(
      await failure(f.service.submit(TOKEN, 'k', NOTE, CID)),
      '409 SHIPMENT_NOT_ACTIONABLE'
    );
  }
  const full = fixture({ used: 10 });
  assert.equal(
    await failure(full.service.submit(TOKEN, 'k', NOTE, CID)),
    '409 ACTION_LIMIT_REACHED'
  );
  for (const f of [dead, full]) assert.equal(f.created.length + f.checks.length, 0);
});

test('AC-RECIP-02-04 the closed body, key and date window are checked before any lookup', async () => {
  const f = fixture();
  for (const body of [
    null,
    [],
    { type: 'CANCEL' },
    { ...RESCHEDULE, instructions: 'x' },
    { type: 'RESCHEDULE', delivery_date: '2026-02-30' },
    { type: 'DELIVERY_INSTRUCTIONS', instructions: '   ' },
    { type: 'DELIVERY_INSTRUCTIONS', instructions: 'a\u0000b' },
    { type: 'DELIVERY_INSTRUCTIONS', instructions: 'x'.repeat(201) },
  ])
    assert.equal(await failure(f.service.submit(TOKEN, 'k', body, CID)), '400 VALIDATION_ERROR');
  for (const key of [undefined, '', 'has space', 'x'.repeat(129), ['a']])
    assert.equal(await failure(f.service.submit(TOKEN, key, NOTE, CID)), '400 VALIDATION_ERROR');
  assert.deepEqual(f.calls, []);
  assert.equal(
    parseCommand({ ...NOTE, instructions: '😀'.repeat(200) }).type,
    'DELIVERY_INSTRUCTIONS'
  );
  assert.equal(idempotencyKeyHash('a'), sha256('a'));
  assert.equal(isCalendarDate('2028-02-29'), true);
  // Vietnam day of NOW is 2026-12-04: tomorrow is the 5th, the last allowed day the 11th.
  assert.doesNotThrow(() => assertDeliveryWindow('2026-12-05', NOW));
  assert.doesNotThrow(() => assertDeliveryWindow('2026-12-11', NOW));
  for (const date of ['2026-12-04', '2026-12-12'])
    assert.throws(() => assertDeliveryWindow(date, NOW), CanonicalApiException);
  assert.equal(
    await failure(
      f.service.submit(TOKEN, 'k', { type: 'RESCHEDULE', delivery_date: '2026-12-04' }, CID)
    ),
    '400 VALIDATION_ERROR'
  );
  assert.equal(f.created.length, 0);
});

test('AC-RECIP-02-04 a link that expired while the request waited for its lock is the same 404', async () => {
  const waited = fixture({ clock: new Date(NOW.getTime() + 2000) });
  assert.equal(
    await failure(waited.service.submit(TOKEN, 'k', NOTE, CID)),
    '404 RESOURCE_NOT_FOUND'
  );
  assert.deepEqual(waited.calls, ['link', 'clock'], 'the clock is read after the row lock');
  assert.equal(waited.created.length + waited.audits.length, 0);
});

test('AC-RECIP-02 OpenAPI discriminator resolves every request variant by a named schema and mapping', () => {
  const yaml = readFileSync(
    resolve(__dirname, '../../../../docs/product-spec/contracts/openapi.yaml'),
    'utf8'
  );
  const schema = (name: string): string => {
    const start = yaml.indexOf(`\n    ${name}:\n`);
    assert.ok(start >= 0, `components.schemas.${name} exists`);
    const rest = yaml.slice(start + 1);
    const end = rest.slice(1).search(/\n {4}[A-Za-z]/);
    return end < 0 ? rest : rest.slice(0, end + 1);
  };
  const request = schema('RecipientActionRequest');
  const alternatives = request.slice(request.indexOf('oneOf:'), request.indexOf('discriminator:'));
  assert.doesNotMatch(alternatives, /- type: object/, 'no inline oneOf alternative');
  const refs = [...alternatives.matchAll(/- \$ref: '#\/components\/schemas\/(\w+)'/g)].map(
    (m) => m[1]
  );
  assert.equal(refs.length, 2);
  const mapping = request.slice(request.indexOf('mapping:'));
  for (const [value, body] of [
    ['RESCHEDULE', RESCHEDULE],
    ['DELIVERY_INSTRUCTIONS', NOTE],
  ] as const) {
    const target = mapping.match(new RegExp(`${value}: '#/components/schemas/(\\w+)'`))?.[1];
    assert.ok(target, `mapping for ${value}`);
    assert.ok(refs.includes(target), `${value} maps to a oneOf alternative`);
    assert.match(schema(target), new RegExp(`type: \\{ type: string, enum: \\[${value}\\] \\}`));
    assert.equal(parseCommand(body).type, value);
  }
});
