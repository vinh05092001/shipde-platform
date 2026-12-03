import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  effectiveCapabilities,
  type EvidenceRow,
} from '../carrier-capabilities/capability-catalog';
import { fallbackPlan, type FallbackAccount, type LiveSignals } from './fallback-plan';

const active: FallbackAccount = {
  carrier_code: 'GHN',
  status: 'ACTIVE',
  environment: 'sandbox',
  permission_profile: 'ACTION',
};

function live(patch: Partial<LiveSignals> = {}, account = active, rows: EvidenceRow[] = []) {
  const views = effectiveCapabilities(account.carrier_code, account.environment ?? '', rows);
  return {
    health: 'HEALTHY',
    openCircuits: new Set<string>(),
    registry: new Map(views.map((v) => [v.capability, v])),
    ...patch,
  };
}

function pick(account: FallbackAccount, signals: LiveSignals, capability: string) {
  const item = fallbackPlan(account, signals).find((i) => i.capability === capability);
  assert.ok(item, capability);
  return { state: item.state, channel: item.channel, reason: item.reason };
}

const TEMPORARY = { state: 'UNAVAILABLE', channel: 'MANUAL', reason: 'TEMPORARILY_UNAVAILABLE' };
const READY = { state: 'API_READY', channel: 'API', reason: null };

test('AC-CAR-09-07 an open breaker makes only its own capability temporarily unavailable', () => {
  const signals = live({ openCircuits: new Set(['CREATE']) });
  assert.deepEqual(pick(active, signals, 'CREATE_SHIPMENT'), TEMPORARY);
  assert.deepEqual(pick(active, signals, 'CANCEL_BEFORE_PICKUP'), READY);
  assert.deepEqual(pick(active, signals, 'TRACKING_POLLING'), READY);
  const polling = live({ openCircuits: new Set(['TRACKING_POLL']) });
  assert.deepEqual(pick(active, polling, 'TRACKING_POLLING'), TEMPORARY);
  assert.deepEqual(pick(active, polling, 'CREATE_SHIPMENT'), READY);
  // With no live outage every verified GHN capability stays on the API.
  assert.deepEqual(pick(active, live(), 'CREATE_SHIPMENT'), READY);
});

test('AC-CAR-09-07 degraded or down health makes every verified capability of that account temporarily unavailable, never unsupported', () => {
  for (const health of ['DEGRADED', 'DOWN']) {
    const signals = live({ health });
    assert.deepEqual(pick(active, signals, 'CREATE_SHIPMENT'), TEMPORARY);
    assert.deepEqual(pick(active, signals, 'TRACKING_POLLING'), TEMPORARY);
    // BR-AVL-02: an outage never changes an unsupported capability.
    assert.deepEqual(pick(active, signals, 'CLAIM_TICKET'), {
      state: 'UNSUPPORTED',
      channel: 'MANUAL',
      reason: 'PARTNER_CONFIRMATION_REQUIRED',
    });
    assert.equal(pick(active, signals, 'SETTLEMENT').channel, 'FILE');
    // The account state still names its own reason first.
    assert.equal(
      pick({ ...active, status: 'EXPIRED' }, signals, 'LABEL').reason,
      'ACCOUNT_INACTIVE'
    );
  }
  for (const health of ['HEALTHY', 'STALE', 'UNKNOWN']) {
    assert.deepEqual(pick(active, live({ health }), 'CREATE_SHIPMENT'), READY);
  }
});

test('AC-CAR-09-07 the CAR-06 registry decides support and per-account verification', () => {
  const at = new Date('2026-12-01T00:00:00.000Z');
  const row = (capability: string, support: string, source = 'CARRIER_CALL'): EvidenceRow => ({
    environment: 'sandbox',
    capability,
    support,
    evidence_level: 'VERIFIED_OFFICIAL',
    source,
    source_ref: null,
    observed_at: at,
  });
  const recorded = live({}, active, [
    row('CREATE', 'TEMPORARILY_UNAVAILABLE'),
    row('LABEL', 'PARTNER_CONFIRMATION_REQUIRED'),
    row('CANCEL', 'UNSUPPORTED'),
  ]);
  assert.deepEqual(pick(active, recorded, 'CREATE_SHIPMENT'), TEMPORARY);
  assert.deepEqual(pick(active, recorded, 'LABEL'), {
    state: 'UNSUPPORTED',
    channel: 'MANUAL',
    reason: 'PARTNER_CONFIRMATION_REQUIRED',
  });
  assert.equal(pick(active, recorded, 'CANCEL_BEFORE_PICKUP').reason, 'UNVERIFIED');

  // Production: documentation proves feasibility, not this account, so commands are not verified.
  const production = { ...active, environment: 'production' };
  const docsOnly = live({}, production);
  assert.deepEqual(pick(production, docsOnly, 'CREATE_SHIPMENT'), {
    state: 'UNAVAILABLE',
    channel: 'MANUAL',
    reason: 'ACCOUNT_NOT_VERIFIED',
  });
  assert.deepEqual(pick(production, docsOnly, 'TRACKING_POLLING'), READY);
  const proven = live({}, production, [
    { ...row('CREATE', 'SUPPORTED'), environment: 'production' },
  ]);
  assert.deepEqual(pick(production, proven, 'CREATE_SHIPMENT'), READY);
  // Sandbox evidence never describes a production account.
  const sandboxOnly = live({}, production, [row('CREATE', 'SUPPORTED')]);
  assert.equal(pick(production, sandboxOnly, 'CREATE_SHIPMENT').reason, 'ACCOUNT_NOT_VERIFIED');
});
