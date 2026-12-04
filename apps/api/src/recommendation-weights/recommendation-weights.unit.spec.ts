import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HttpException, type ArgumentsHost } from '@nestjs/common';
import { CanonicalApiException } from '../auth/auth.service';
import { RecommendationWeightsExceptionFilter } from './recommendation-weights.filter';
import { RecommendationWeightsService } from './recommendation-weights.service';
import { parseWeightsBody } from './weights-body-parser';
import { EDIT_PERMISSION, assertLiveActor, sessionLive, type WeightsActor } from './weights-access';
import { weightsInput } from './weights-input';

const valid = { expected_version: 0, cost_weight: 60, speed_weight: 25, reliability_weight: 15 };

function fieldOf(body: unknown): string | undefined {
  try {
    weightsInput(body);
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    assert.equal(err.getStatus(), 400);
    assert.equal(err.code, 'VALIDATION_ERROR');
    assert.doesNotMatch(JSON.stringify(err.getResponse()), /SECRET-MARKER/);
    return err.fields?.[0]?.field;
  }
  return undefined;
}

test('AC-SEL-02-02 rejects each invalid save body by field name without echoing values', () => {
  const cases: [unknown, string][] = [
    [{ ...valid, merchant_id: 'SECRET-MARKER' }, 'merchant_id'],
    [{ ...valid, '': 1 }, ''],
    [{ ...valid, cost_weight: 'SECRET-MARKER' }, 'cost_weight'],
    [{ ...valid, cost_weight: -1, speed_weight: 86 }, 'cost_weight'],
    [{ ...valid, speed_weight: 101 }, 'speed_weight'],
    [{ ...valid, reliability_weight: 14.5, speed_weight: 25.5 }, 'speed_weight'],
    [{ ...valid, reliability_weight: 14 }, 'weights'],
    [{ ...valid, expected_version: -1 }, 'expected_version'],
    [{ cost_weight: 60, speed_weight: 25, reliability_weight: 15 }, 'expected_version'],
    [[], 'body'],
    [null, 'body'],
  ];
  for (const [body, field] of cases) assert.equal(fieldOf(body), field, field);
  // A fractional literal that JSON.parse rounds to an integer is still rejected (no write).
  const raw = (text: string) => parseWeightsBody('application/json', Buffer.from(text));
  const rounded = '{"expected_version":0,"cost_weight":99.999999999999999,';
  assert.equal(fieldOf(raw(`${rounded}"speed_weight":0,"reliability_weight":0}`)), 'cost_weight');
  const escaped = '{"expected_version":0,"cost_weight":60,"speed\u005fweight" : 25.0e0,';
  assert.equal(fieldOf(raw(`${escaped}"reliability_weight":15}`)), 'speed_weight');
  assert.equal(fieldOf(raw(JSON.stringify({ ...valid, expected_version: 1 }))), undefined);
  assert.equal(
    fieldOf(
      raw('{"expected_version":1E0,"cost_weight":100,"speed_weight":0,"reliability_weight":0}')
    ),
    'expected_version'
  );
  assert.deepEqual(weightsInput({ ...valid, expected_version: 3 }), {
    ...valid,
    expected_version: 3,
  });
  assert.deepEqual(
    weightsInput({ ...valid, cost_weight: 100, speed_weight: 0, reliability_weight: 0 }),
    {
      expected_version: 0,
      cost_weight: 100,
      speed_weight: 0,
      reliability_weight: 0,
    }
  );
});

const DAY = 24 * 60 * 60 * 1000;
const now = new Date('2026-12-02T10:00:00Z');
const live = {
  status: 'ACTIVE',
  is_revoked: false,
  expires_at: new Date(now.getTime() + DAY),
  last_active_at: new Date(now.getTime() - DAY),
};

test('AC-SEL-02-04 a revoked, expired or 30-day idle session is no longer live', () => {
  assert.equal(sessionLive(live, now), true);
  assert.equal(sessionLive(null, now), false);
  assert.equal(sessionLive({ ...live, status: 'REVOKED' }, now), false);
  assert.equal(sessionLive({ ...live, is_revoked: true }, now), false);
  assert.equal(sessionLive({ ...live, expires_at: now }, now), false);
  const idle = new Date(now.getTime() - 30 * DAY);
  assert.equal(sessionLive({ ...live, last_active_at: idle }, now), false);
});

test('AC-SEL-02-04 the in-transaction recheck answers 401 LOGIN or 403 for a lapsed actor', async () => {
  const actor: WeightsActor = { userId: 'u1', merchantId: 'm1', sessionId: 's1' };
  const reader = (session: unknown, user: unknown) =>
    ({
      deviceSession: { findFirst: async () => session },
      user: { findFirst: async () => user },
    }) as unknown as Parameters<typeof assertLiveActor>[0];
  const idle = {
    ...live,
    last_active_at: new Date(Date.now() - 31 * DAY),
    expires_at: new Date(Date.now() + DAY),
  };
  await assert.rejects(assertLiveActor(reader(idle, { status: 'active' }), actor), (err) => {
    assert.ok(err instanceof CanonicalApiException);
    assert.equal(err.getStatus(), 401);
    assert.equal(err.code, 'SESSION_INVALID');
    assert.equal(err.next_action, 'LOGIN');
    return true;
  });
  const fresh = { ...live, last_active_at: new Date(), expires_at: new Date(Date.now() + DAY) };
  await assert.rejects(assertLiveActor(reader(fresh, { status: 'suspended' }), actor), (err) => {
    assert.ok(err instanceof CanonicalApiException);
    assert.equal(err.getStatus(), 403);
    return true;
  });
  await assertLiveActor(reader(fresh, { status: 'active' }), actor);
  await assert.rejects(
    assertLiveActor(reader(fresh, { status: 'active' }), { ...actor, sessionId: undefined })
  );
});

function run(exception: unknown) {
  const sent: { status?: number; body?: Record<string, unknown>; headers: Record<string, string> } =
    {
      headers: {},
    };
  const res = {
    setHeader(name: string, value: string) {
      sent.headers[name.toLowerCase()] = value;
      return res;
    },
    status(code: number) {
      sent.status = code;
      return res;
    },
    end(text: string) {
      sent.body = JSON.parse(text) as Record<string, unknown>;
      return res;
    },
  };
  const host = {
    switchToHttp: () => ({
      getRequest: () => ({ correlationId: 'corr-unit-1' }),
      getResponse: () => res,
    }),
  } as unknown as ArgumentsHost;
  const original = console.error;
  console.error = () => undefined;
  try {
    new RecommendationWeightsExceptionFilter().catch(exception, host);
  } finally {
    console.error = original;
  }
  return sent;
}

type Err = { code: string; next_action?: string; fields?: unknown[] };

test('AC-SEL-02-06 every error carries the canonical envelope and no internal detail', () => {
  const conflict = run(new CanonicalApiException(409, 'CONFLICT', 'x'));
  assert.equal(conflict.status, 409);
  assert.deepEqual(conflict.body?.meta, { correlation_id: 'corr-unit-1' });
  assert.equal(conflict.headers['cache-control'], 'private, no-store');

  const lapsed = run(new CanonicalApiException(401, 'SESSION_INVALID', 'x'));
  assert.equal((lapsed.body?.error as Err).next_action, 'LOGIN');

  const fields = [
    { field: 'cost_weight', code: 'INVALID_VALUE', message: 'm', value: 'SECRET-MARKER' },
  ];
  const invalid = run(
    new CanonicalApiException(400, 'VALIDATION_ERROR', 'x', false, undefined, fields as never)
  );
  assert.deepEqual((invalid.body?.error as Err).fields, [
    { field: 'cost_weight', code: 'INVALID_VALUE', message: 'm' },
  ]);

  const upstream = run(new HttpException({ error: 'Bad Gateway SECRET-MARKER' }, 502));
  assert.equal(upstream.status, 503);
  assert.equal((upstream.body?.error as Err).code, 'SERVICE_UNAVAILABLE');

  const crash = run(new Error('relation "recommendation_weight_versions" SECRET-MARKER'));
  assert.equal(crash.status, 500);
  assert.equal((crash.body?.error as Err).code, 'INTERNAL_ERROR');
  for (const sent of [invalid, upstream, crash])
    assert.doesNotMatch(
      JSON.stringify(sent.body),
      /SECRET-MARKER|recommendation_weight_versions|stack/
    );
});

test('AC-SEL-02-01 the audit row keeps a UUID correlation id and no client free text', async () => {
  const audits: { new_value: Record<string, unknown>; reason: string | null }[] = [];
  const tx = {
    $queryRaw: async () => [],
    deviceSession: {
      findFirst: async () => ({
        ...live,
        last_active_at: new Date(),
        expires_at: new Date(Date.now() + DAY),
      }),
    },
    user: { findFirst: async () => ({ status: 'active' }) },
    recommendationWeightVersion: {
      findFirst: async () => null,
      create: async ({ data }: { data: Record<string, unknown> }) => ({
        ...data,
        id: 'row-1',
        created_at: now,
      }),
    },
    auditLog: { create: async ({ data }: { data: (typeof audits)[number] }) => audits.push(data) },
  };
  const db = { $transaction: async (fn: (t: typeof tx) => unknown) => fn(tx) };
  const rbac = { lockAndAuthorizeActor: async () => ({ permSet: new Set([EDIT_PERMISSION]) }) };
  const service = new RecommendationWeightsService(db as never, rbac as never);
  const actor: WeightsActor = { userId: 'u1', merchantId: 'm1', sessionId: 's1' };
  const uuid = '3f2b8c1e-9a4d-4e6f-8b7a-1c2d3e4f5a6b';
  for (const correlation of ['0912345678', uuid]) {
    await service.save(actor, { ...valid }, correlation);
  }
  const [phone, server] = audits;
  assert.doesNotMatch(JSON.stringify(phone), /0912345678/);
  assert.equal(phone.new_value.correlation_id, null);
  assert.equal(server.new_value.correlation_id, uuid);
  assert.equal(server.reason, `correlation_id:${uuid}`);
});
