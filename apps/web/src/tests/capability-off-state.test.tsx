import * as assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { failureOf } from '@/features/carrier-performance/api';
import {
  CarrierPerformanceBody,
  type CarrierPerformanceBodyProps,
} from '@/features/carrier-performance/CarrierPerformancePanel';
import { outcomeOf } from '@/features/claim-submit/submit-claim-api';
import { submitView } from '@/features/claim-submit/submit-view';
import { runRoutingDecision } from '@/features/routing-decision/routing-decision-api';
import {
  CapabilityGate,
  capabilityOffMessage,
  capabilityOffOf,
} from '@/features/shop-entitlements/capability-off';
import {
  ShopEntitlementsContext,
  UNKNOWN_ENTITLEMENTS,
} from '@/features/shop-entitlements/shop-entitlements';

/**
 * FEAT-ADM-06 (UI QA 10/12 N1): a capability the platform switched off shows "Ship Dễ đã tắt tính
 * năng…" instead of the role-permission text; a plain 403 keeps its role text.
 */
const off = (capability?: unknown) => ({
  error: { code: 'CAPABILITY_DISABLED', message: 'x', retryable: false, capability },
});
const roleDenied = { error: { code: 'FORBIDDEN', message: 'x', retryable: false } };
const OFF_TEXT = /Ship Dễ đã tắt tính năng/;

test('capabilityOffOf reads only CAPABILITY_DISABLED, keeps known ids, else UNKNOWN', () => {
  assert.equal(capabilityOffOf(off('CLAIMS')), 'CLAIMS');
  assert.equal(capabilityOffOf(off('NOPE')), 'UNKNOWN');
  assert.equal(capabilityOffOf(off()), 'UNKNOWN');
  assert.equal(capabilityOffOf(roleDenied), null);
  assert.equal(capabilityOffOf(null), null);
  assert.equal(capabilityOffOf('CAPABILITY_DISABLED'), null);
  assert.match(
    capabilityOffMessage('AUTO_ROUTING'),
    /Ship Dễ đã tắt tính năng “Tự động chọn hãng”/
  );
  assert.match(capabilityOffMessage('UNKNOWN'), /Ship Dễ đã tắt tính năng này cho cửa hàng/);
});

function renderReport(error: ReturnType<typeof failureOf>, reportOn: boolean | null): string {
  const props: CarrierPerformanceBodyProps = {
    view: { phase: 'failed', error },
    draftFrom: '2026-11-01',
    draftTo: '2026-11-30',
    clientIssues: [],
    requestedWindow: null,
    staleDraft: false,
    onFromChange: () => {},
    onToChange: () => {},
    onApply: () => {},
    onResetDefault: () => {},
    onRetry: () => {},
  };
  const entitlements =
    reportOn === null
      ? UNKNOWN_ENTITLEMENTS
      : { capabilities: { CARRIER_PERFORMANCE_READ: reportOn }, limits: null };
  return renderToStaticMarkup(
    <ShopEntitlementsContext.Provider value={entitlements}>
      <CarrierPerformanceBody {...props} />
    </ShopEntitlementsContext.Provider>
  );
}

test('carrier performance: a 403 with the report switched off shows the capability-off state', () => {
  // The report answers FORBIDDEN (ADM-06 L1); /me says the platform switched it off.
  const locked = renderReport(failureOf(403, 'corr-403', roleDenied), false);
  assert.match(locked, /data-testid="state-capability-off"/);
  assert.match(locked, /Ship Dễ đã tắt tính năng “Báo cáo hiệu suất hãng”/);
  assert.doesNotMatch(locked, /shipment:track_exceptions/);
  assert.match(locked, /corr-403/);

  // A CAPABILITY_DISABLED body is enough on its own.
  const coded = failureOf(403, 'corr-cap', off('CARRIER_PERFORMANCE_READ'));
  assert.equal(coded.kind, 'capability_off');
  assert.match(renderReport(coded, null), /data-testid="state-capability-off"/);

  // A role refusal with the report on (or unknown) keeps the role text.
  for (const on of [true, null]) {
    const html = renderReport(failureOf(403, 'corr-role', roleDenied), on);
    assert.match(html, /data-testid="state-forbidden"/);
    assert.match(html, /shipment:track_exceptions/);
    assert.doesNotMatch(html, OFF_TEXT);
  }
});

test('/reports gate: explicit off shows the capability-off state, on or unknown mounts the report', () => {
  const gate = (value: boolean | null) =>
    renderToStaticMarkup(
      <ShopEntitlementsContext.Provider
        value={
          value === null
            ? UNKNOWN_ENTITLEMENTS
            : { capabilities: { CARRIER_PERFORMANCE_READ: value }, limits: null }
        }
      >
        <CapabilityGate capability="CARRIER_PERFORMANCE_READ" title="Báo cáo hiệu suất hãng">
          <p>report-mounted</p>
        </CapabilityGate>
      </ShopEntitlementsContext.Provider>
    );
  assert.match(gate(false), /data-testid="state-capability-off"/);
  assert.doesNotMatch(gate(false), /report-mounted/);
  assert.match(gate(true), /report-mounted/);
  assert.match(gate(null), /report-mounted/);
});

test('claim submit: CAPABILITY_DISABLED is its own locked outcome, FORBIDDEN keeps role text', () => {
  const answered = (body: unknown) => ({
    outcome: 'answered' as const,
    status: 403,
    body,
    headerCorrelation: 'corr-h',
  });
  const offOutcome = outcomeOf(answered(off('CLAIMS')), 'c1', 'f');
  assert.equal(offOutcome.kind, 'capability-off');
  const view = submitView({ key: null, sending: false, outcome: offOutcome });
  assert.equal(view.canConfirm, false);
  assert.match(view.detail ?? '', /Ship Dễ đã tắt tính năng “Gửi khiếu nại”/);

  const role = outcomeOf(answered(roleDenied), 'c1', 'f');
  assert.equal(role.kind, 'forbidden');
  assert.doesNotMatch(
    submitView({ key: null, sending: false, outcome: role }).detail ?? '',
    OFF_TEXT
  );
});

test('routing decision: CAPABILITY_DISABLED maps to capability_off, FORBIDDEN to forbidden', async () => {
  const realFetch = globalThis.fetch;
  try {
    for (const [body, kind] of [
      [off('AUTO_ROUTING'), 'capability_off'],
      [roleDenied, 'forbidden'],
    ] as const) {
      globalThis.fetch = (async () =>
        new Response(JSON.stringify(body), { status: 403 })) as unknown as typeof fetch;
      const res = await runRoutingDecision('t', {} as never);
      assert.equal(res.kind, kind);
      if (res.kind === 'capability_off') assert.equal(res.capability, 'AUTO_ROUTING');
    }
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('routing policy save: enabling with AUTO_ROUTING off says Ship Dễ switched it off', async () => {
  const { saveRoutingPolicy, RoutingPolicySaveError } = await import(
    '@/features/routing-policy/routing-policy-api'
  );
  const realFetch = globalThis.fetch;
  try {
    for (const [body, text] of [
      [off('AUTO_ROUTING'), /Ship Dễ đã tắt tính năng “Tự động chọn hãng”/],
      [roleDenied, /Vai trò của bạn chưa được cấp quyền/],
    ] as const) {
      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ ...body, meta: { correlation_id: 'corr-p' } }), {
          status: 403,
        })) as unknown as typeof fetch;
      const failure = await saveRoutingPolicy(
        't',
        { expected_version: 0, enabled: true, strategy: 'BALANCED' },
        new AbortController().signal
      ).catch((e: unknown) => e);
      assert.ok(failure instanceof RoutingPolicySaveError);
      assert.equal(failure.kind, 'forbidden');
      assert.match(failure.message, text);
      assert.equal(failure.correlationId, 'corr-p');
    }
  } finally {
    globalThis.fetch = realFetch;
  }
});
