import assert from 'node:assert/strict';
import { test } from 'node:test';
import { HttpException, NotFoundException, type ArgumentsHost } from '@nestjs/common';
import { CanonicalApiException } from '../auth/auth.service';
import { CarrierFallbackExceptionFilter } from './carrier-fallback.filter';
import { fallbackPlan, type FallbackAccount } from './fallback-plan';

const active: FallbackAccount = {
  carrier_code: 'GHN',
  status: 'ACTIVE',
  environment: 'sandbox',
  permission_profile: 'ACTION',
};

function pick(account: FallbackAccount, capability: string) {
  const item = fallbackPlan(account).find((i) => i.capability === capability);
  assert.ok(item, capability);
  const { state, channel, reason } = item;
  return { state, channel, reason };
}

test('AC-CAR-09-01 partner-confirmation and unverified capabilities are unsupported with an explicit manual or file fallback', () => {
  for (const carrier_code of ['VIETTEL_POST', 'JT']) {
    const plan = fallbackPlan({ ...active, carrier_code });
    assert.equal(plan.length, 17);
    assert.ok(plan.every((i) => i.channel !== 'API' && i.state === 'UNSUPPORTED'));
    assert.deepEqual(pick({ ...active, carrier_code }, 'CREATE_SHIPMENT'), {
      state: 'UNSUPPORTED',
      channel: 'MANUAL',
      reason: 'PARTNER_CONFIRMATION_REQUIRED',
    });
  }
  for (const carrier_code of ['GHN', 'GHTK', 'VIETTEL_POST', 'JT', 'UNKNOWN']) {
    assert.deepEqual(pick({ ...active, carrier_code }, 'SETTLEMENT'), {
      state: 'UNSUPPORTED',
      channel: 'FILE',
      reason: 'UNVERIFIED',
    });
  }
  // Qualified matrix cells take their weakest part.
  assert.equal(pick(active, 'CLAIM_TICKET').reason, 'PARTNER_CONFIRMATION_REQUIRED');
  assert.equal(pick({ ...active, carrier_code: 'GHTK' }, 'PICKUP').state, 'UNSUPPORTED');
  assert.equal(pick({ ...active, carrier_code: 'GHTK' }, 'CREATE_SHIPMENT').state, 'API_READY');
  // An outage never turns an unsupported capability into "unavailable" (BR-AVL-02).
  assert.equal(pick({ ...active, status: 'DEGRADED' }, 'CLAIM_TICKET').state, 'UNSUPPORTED');
});

test('AC-CAR-09-02 only an active, verified account with the needed profile uses the API; every other account state names its fallback reason', () => {
  assert.deepEqual(pick(active, 'CREATE_SHIPMENT'), {
    state: 'API_READY',
    channel: 'API',
    reason: null,
  });
  const cases: [Partial<FallbackAccount>, string][] = [
    [{ status: 'TESTING' }, 'ACCOUNT_NOT_VERIFIED'],
    [{ status: 'DRAFT' }, 'ACCOUNT_NOT_VERIFIED'],
    [{ status: 'active' }, 'ACCOUNT_NOT_VERIFIED'],
    [{ environment: null }, 'ACCOUNT_NOT_VERIFIED'],
    [{ status: 'SOMETHING_NEW' }, 'ACCOUNT_NOT_VERIFIED'],
    [{ status: 'DEGRADED' }, 'TEMPORARILY_UNAVAILABLE'],
    [{ status: 'EXPIRED' }, 'ACCOUNT_INACTIVE'],
    [{ status: 'REVOKED' }, 'ACCOUNT_INACTIVE'],
    [{ status: 'INVALID' }, 'ACCOUNT_INACTIVE'],
    [{ permission_profile: 'OBSERVE' }, 'OBSERVE_ONLY'],
    [{ permission_profile: null }, 'ACCOUNT_NOT_VERIFIED'],
    [{ permission_profile: 'ADMIN' }, 'ACCOUNT_NOT_VERIFIED'],
  ];
  for (const [change, reason] of cases) {
    assert.deepEqual(
      pick({ ...active, ...change }, 'CREATE_SHIPMENT'),
      { state: 'UNAVAILABLE', channel: 'MANUAL', reason },
      JSON.stringify(change)
    );
  }
  // Observe-only accounts still read tracking through the API.
  assert.equal(
    pick({ ...active, permission_profile: 'OBSERVE' }, 'TRACKING_POLLING').channel,
    'API'
  );
  // A missing profile fails closed even for observe capabilities (D4).
  assert.equal(pick({ ...active, permission_profile: null }, 'TRACKING_POLLING').channel, 'MANUAL');
});

function run(exception: unknown, correlationId?: string) {
  const sent: { status?: number; body?: unknown; headers: Record<string, string> } = {
    headers: {},
  };
  const res = {
    setHeader: (k: string, v: string) => (sent.headers[k.toLowerCase()] = v),
    status(code: number) {
      sent.status = code;
      return this;
    },
    json(body: unknown) {
      sent.body = body;
      return this;
    },
  };
  const host = {
    switchToHttp: () => ({ getRequest: () => ({ correlationId }), getResponse: () => res }),
  } as unknown as ArgumentsHost;
  new CarrierFallbackExceptionFilter().catch(exception, host);
  return sent;
}

test('AC-CAR-09-06 every error, including a non-HTTP defect, gets the canonical envelope with correlation and no internal detail', (t) => {
  t.mock.method(console, 'error', () => undefined);
  const secret = 'postgres://user:SECRET_FIXTURE@db';
  const defect = run(new Error(secret), 'req-1');
  assert.equal(defect.status, 500);
  assert.deepEqual(defect.body, {
    error: {
      code: 'INTERNAL_ERROR',
      message: 'Đã có lỗi hệ thống, vui lòng thử lại sau',
      retryable: true,
    },
    meta: { correlation_id: 'req-1' },
  });
  assert.ok(!JSON.stringify(defect.body).includes('SECRET_FIXTURE'));
  assert.equal(run('thrown string', 'req-2').status, 500);

  const canonical = run(new CanonicalApiException(404, 'RESOURCE_NOT_FOUND', 'x'), 'req-3');
  assert.equal(canonical.status, 404);
  assert.deepEqual(JSON.parse(JSON.stringify(canonical.body)), {
    error: { code: 'RESOURCE_NOT_FOUND', message: 'x', retryable: false },
    meta: { correlation_id: 'req-3' },
  });

  const plain = run(new NotFoundException(secret));
  assert.equal(plain.status, 404);
  const body = plain.body as { error: { code: string }; meta: { correlation_id: string } };
  assert.equal(body.error.code, 'RESOURCE_NOT_FOUND');
  assert.ok(!JSON.stringify(body).includes('SECRET_FIXTURE'));
  // A generated correlation is echoed in the header and the envelope.
  assert.ok(body.meta.correlation_id);
  assert.equal(Object.values(plain.headers).includes(body.meta.correlation_id), true);
  assert.equal(run(new HttpException('teapot', 418)).status, 418);
});
