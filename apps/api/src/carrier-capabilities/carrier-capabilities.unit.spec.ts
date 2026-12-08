import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { test } from 'node:test';
import { effectiveCapabilities, type EvidenceRow } from './capability-catalog';
import { evidenceInput, type CapabilityEvidenceInput } from './capability-registry';

const at = new Date('2026-12-01T03:00:00.000Z');
function row(patch: Partial<EvidenceRow> = {}): EvidenceRow {
  return {
    environment: 'sandbox',
    capability: 'QUOTE',
    support: 'SUPPORTED',
    evidence_level: 'VERIFIED_PARTNER',
    source: 'CARRIER_CALL',
    source_ref: 'cmd-1',
    observed_at: at,
    ...patch,
  };
}
const pick = (views: ReturnType<typeof effectiveCapabilities>, code: string) =>
  views.find((v) => v.capability === code);

test('AC-CAR-06-03 catalog defaults follow the capability matrix and account evidence wins in its own environment', () => {
  const ghn = effectiveCapabilities('GHN', 'sandbox', []);
  assert.equal(ghn.length, 17);
  assert.deepEqual(pick(ghn, 'QUOTE'), {
    capability: 'QUOTE',
    support: 'SUPPORTED',
    evidence_level: 'VERIFIED_OFFICIAL',
    source: 'CATALOG_DEFAULT',
    source_ref: 'CARRIER-CAPABILITY-MATRIX@2026-08-24',
    observed_at: null,
    verified_for_account: false,
  });
  assert.equal(pick(ghn, 'AUTHENTICATE'), undefined);
  assert.equal(pick(ghn, 'SETTLEMENT_API')?.support, 'UNSUPPORTED');
  assert.equal(pick(ghn, 'CLAIM_TICKET')?.support, 'PARTNER_CONFIRMATION_REQUIRED');
  const jt = effectiveCapabilities('JT', 'production', []);
  assert.ok(jt.every((v) => v.evidence_level === 'UNVERIFIED' && !v.verified_for_account));
  assert.equal(
    pick(effectiveCapabilities('GHTK', 'sandbox', []), 'REDELIVERY')?.support,
    'PARTNER_CONFIRMATION_REQUIRED'
  );

  const rows = [
    row(),
    row({ capability: 'AUTHENTICATE', source: 'CONNECTION_TEST' }),
    row({ capability: 'CREATE', support: 'UNSUPPORTED' }),
    row({ capability: 'CANCEL', evidence_level: 'COMMUNITY_INDICATION' }),
    row({ capability: 'LABEL', environment: 'production' }),
  ];
  const views = effectiveCapabilities('GHN', 'sandbox', rows);
  assert.equal(views[0].capability, 'AUTHENTICATE');
  assert.deepEqual(pick(views, 'QUOTE'), {
    capability: 'QUOTE',
    support: 'SUPPORTED',
    evidence_level: 'VERIFIED_PARTNER',
    source: 'CARRIER_CALL',
    source_ref: 'cmd-1',
    observed_at: at.toISOString(),
    verified_for_account: true,
  });
  assert.equal(pick(views, 'AUTHENTICATE')?.verified_for_account, true);
  assert.equal(pick(views, 'CREATE')?.verified_for_account, false);
  assert.equal(pick(views, 'CANCEL')?.verified_for_account, false);
  // Production evidence never describes the sandbox account.
  assert.equal(pick(views, 'LABEL')?.source, 'CATALOG_DEFAULT');
});

test('AC-CAR-06-04 invalid evidence is rejected naming only the field', () => {
  const secret = 'tok_' + randomUUID();
  const base: CapabilityEvidenceInput = {
    merchant_id: randomUUID(),
    account_id: randomUUID(),
    environment: 'sandbox',
    capability: 'QUOTE',
    support: 'SUPPORTED',
    evidence_level: 'VERIFIED_PARTNER',
    source: 'CONNECTION_TEST',
    observed_at: at,
  };
  assert.equal(evidenceInput({ ...base, source_ref: undefined }).source_ref, null);
  const cases: [keyof CapabilityEvidenceInput, unknown][] = [
    ['merchant_id', secret],
    ['account_id', secret],
    ['environment', secret],
    ['capability', secret],
    ['support', secret],
    ['evidence_level', 'VERIFIED'],
    ['source', 'CATALOG_DEFAULT'],
    ['source_ref', 'x'.repeat(201)],
    ['source_ref', secret + '\n'],
    ['observed_at', new Date(Number.NaN)],
  ];
  for (const [field, value] of cases) {
    assert.throws(
      () => evidenceInput({ ...base, [field]: value } as CapabilityEvidenceInput),
      (err: Error) =>
        err.message === `Invalid capability evidence: ${field}` && !err.message.includes(secret)
    );
  }
});

test('capability errors keep status and never echo unexpected exception text', async () => {
  const { HttpException } = await import('@nestjs/common');
  const { CarrierCapabilitiesExceptionFilter } = await import(
    './carrier-capabilities-exception.filter'
  );
  let status: number;
  let body: { error: unknown; meta: { correlation_id: string } };
  const response = {
    status(code: number) {
      status = code;
      return this;
    },
    json(payload: typeof body) {
      body = payload;
    },
  };
  const host = {
    switchToHttp: () => ({
      getRequest: () => ({ correlationId: 'fixture-correlation' }),
      getResponse: () => response,
    }),
  };
  const filter = new CarrierCapabilitiesExceptionFilter();
  const run = (exception: unknown) => {
    filter.catch(exception, host as never);
    return { status, body };
  };
  assert.deepEqual(run(new HttpException('private diagnostic', 404)), {
    status: 404,
    body: {
      error: { code: 'HTTP_ERROR', message: 'Yêu cầu không được xử lý', retryable: false },
      meta: { correlation_id: 'fixture-correlation' },
    },
  });
  const unexpected = run(new HttpException('private diagnostic', 503));
  assert.equal(unexpected.status, 503);
  assert.deepEqual(unexpected.body.error, {
    code: 'INTERNAL_ERROR',
    message: 'Đã có lỗi ngoài dự kiến; hãy thử lại sau',
    retryable: true,
  });
  const known = { code: 'FORBIDDEN', message: 'Không có quyền', retryable: false };
  assert.deepEqual(run(new HttpException({ error: known }, 403)).body.error, known);
});
