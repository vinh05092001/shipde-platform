import 'reflect-metadata';
import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { ArgumentsHost } from '@nestjs/common';
import { CanonicalApiException } from '../auth/auth.service';
import { policyInput } from './claim-policy-input';
import { ClaimPoliciesExceptionFilter } from './claim-policies.filter';

const valid = {
  carrier_code: 'GHN',
  claim_category: 'LOST',
  trigger_event: 'DELIVERED',
  deadline_days: 30,
  evidence_requirements: ['PACKING_PHOTO', 'INVOICE'],
  source_reference: 'Hop dong GHN 2026, dieu 7.2',
  effective_from: '2026-12-01',
};

function fieldOf(body: unknown): string | undefined {
  try {
    policyInput(body);
  } catch (err) {
    assert.ok(err instanceof CanonicalApiException);
    assert.equal(err.getStatus(), 400);
    assert.equal(err.code, 'VALIDATION_ERROR');
    assert.doesNotMatch(JSON.stringify(err.getResponse()), /SECRET-MARKER/);
    return err.fields?.[0]?.field;
  }
  return undefined;
}

test('AC-CLP-01-02 rejects each invalid create body by field name without echoing values', () => {
  const cases: [Record<string, unknown>, string][] = [
    [{ ...valid, merchant_id: 'SECRET-MARKER' }, 'merchant_id'],
    [{ ...valid, carrier_code: 'SECRET-MARKER' }, 'carrier_code'],
    [{ ...valid, claim_category: 'OTHER' }, 'claim_category'],
    [{ ...valid, trigger_event: 'CREATED' }, 'trigger_event'],
    [{ ...valid, deadline_days: 0 }, 'deadline_days'],
    [{ ...valid, deadline_days: 7.5 }, 'deadline_days'],
    [{ ...valid, evidence_requirements: [] }, 'evidence_requirements'],
    [{ ...valid, evidence_requirements: ['INVOICE', 'INVOICE'] }, 'evidence_requirements'],
    [{ ...valid, source_reference: '   ' }, 'source_reference'],
    [{ ...valid, effective_from: '2026-02-30' }, 'effective_from'],
    [{ ...valid, effective_to: '2026-11-30' }, 'effective_to'],
  ];
  for (const [body, field] of cases) assert.equal(fieldOf(body), field, field);
  assert.equal(fieldOf([]), 'body');
  const parsed = policyInput({ ...valid, source_reference: '  Dieu 7.2 ', effective_to: null });
  assert.equal(parsed.source_reference, 'Dieu 7.2');
  assert.equal(parsed.effective_from.toISOString(), '2026-12-01T00:00:00.000Z');
  assert.equal(parsed.effective_to, null);
});

function run(exception: unknown) {
  const sent: { status?: number; body?: Record<string, unknown> } = {};
  const res = {
    setHeader: () => res,
    status(code: number) {
      sent.status = code;
      return res;
    },
    json(body: Record<string, unknown>) {
      sent.body = body;
      return res;
    },
  };
  const host = {
    switchToHttp: () => ({
      getRequest: () => ({ correlationId: 'corr-unit-1' }),
      getResponse: () => res,
    }),
  } as unknown as ArgumentsHost;
  new ClaimPoliciesExceptionFilter().catch(exception, host);
  return sent;
}

test('AC-CLP-01-06 every error carries the canonical envelope; non-HTTP errors give no detail', () => {
  const canonical = run(new CanonicalApiException(404, 'NOT_FOUND', 'x'));
  assert.equal(canonical.status, 404);
  assert.deepEqual(canonical.body?.meta, { correlation_id: 'corr-unit-1' });
  assert.equal((canonical.body?.error as { code: string }).code, 'NOT_FOUND');

  const crash = run(new Error('relation "claim_policy_versions" SECRET-MARKER'));
  assert.equal(crash.status, 500);
  assert.equal((crash.body?.error as { code: string }).code, 'INTERNAL_ERROR');
  assert.deepEqual(crash.body?.meta, { correlation_id: 'corr-unit-1' });
  assert.doesNotMatch(JSON.stringify(crash.body), /SECRET-MARKER|claim_policy_versions|stack/);
});
