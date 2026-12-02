import assert from 'node:assert/strict';
import { test } from 'node:test';
import { classify, type ProbeOutcome } from '../carrier-accounts/carrier-probe';
import { connectionEvidence } from '../carrier-accounts/connection-evidence';
import { effectiveCapabilities, type EvidenceRow } from './capability-catalog';
import { decideCapability } from './capability-check';

const at = new Date('2026-12-02T03:00:00.000Z');
const evidence = (patch: Partial<EvidenceRow>): EvidenceRow => ({
  environment: 'production',
  capability: 'QUOTE',
  support: 'SUPPORTED',
  evidence_level: 'VERIFIED_PARTNER',
  source: 'CARRIER_CALL',
  source_ref: 'cmd-1',
  observed_at: at,
  ...patch,
});
const view = (carrier: string, environment: string, code: string, rows: EvidenceRow[] = []) =>
  effectiveCapabilities(carrier, environment, rows).find((v) => v.capability === code);

test('AC-CAR-06-06 a connection test result becomes AUTHENTICATE and SHOP_ACCESS evidence', () => {
  const ok = { support: 'SUPPORTED', evidence_level: 'VERIFIED_PARTNER' };
  const denied = { support: 'UNSUPPORTED', evidence_level: 'VERIFIED_PARTNER' };
  const unknown = { support: 'TEMPORARILY_UNAVAILABLE', evidence_level: 'UNVERIFIED' };
  const cases: [ProbeOutcome, object, object][] = [
    [{ kind: 'AUTHENTICATED', shops: ['12345'] }, ok, ok],
    [{ kind: 'AUTHENTICATED', shops: ['7'] }, ok, denied],
    [{ kind: 'AUTHENTICATED', shops: ['7'], truncated: true }, ok, unknown],
    [{ kind: 'REJECTED' }, denied, denied],
    [{ kind: 'TIMEOUT' }, unknown, unknown],
    [{ kind: 'RATE_LIMITED' }, unknown, unknown],
    [{ kind: 'UNAVAILABLE' }, unknown, unknown],
    [{ kind: 'INVALID_RESPONSE' }, unknown, unknown],
  ];
  for (const [outcome, auth, shop] of cases) {
    assert.deepEqual(connectionEvidence(classify(outcome, '12345')), [
      { capability: 'AUTHENTICATE', ...auth },
      { capability: 'SHOP_ACCESS', ...shop },
    ]);
  }
});

test('AC-CAR-06-07 the check refuses unsupported or production-unverified capabilities', () => {
  const refused = (outcome: string) => ({ allowed: false, outcome });
  // Production: public documentation alone never allows a command.
  const documented = view('GHN', 'production', 'QUOTE');
  assert.deepEqual(
    decideCapability('production', documented),
    refused('PARTNER_CONFIRMATION_REQUIRED')
  );
  const docRow = evidence({
    source: 'OFFICIAL_DOCUMENTATION',
    evidence_level: 'VERIFIED_OFFICIAL',
  });
  assert.deepEqual(
    decideCapability('production', view('GHN', 'production', 'QUOTE', [docRow])),
    refused('PARTNER_CONFIRMATION_REQUIRED')
  );
  const verified = view('GHN', 'production', 'QUOTE', [evidence({})]);
  assert.deepEqual(decideCapability('production', verified), { allowed: true });
  // Sandbox: documented support at an official or partner level is enough.
  assert.deepEqual(decideCapability('sandbox', view('GHN', 'sandbox', 'QUOTE')), { allowed: true });
  const community = evidence({ environment: 'sandbox', evidence_level: 'COMMUNITY_INDICATION' });
  assert.deepEqual(
    decideCapability('sandbox', view('GHN', 'sandbox', 'QUOTE', [community])),
    refused('PARTNER_CONFIRMATION_REQUIRED')
  );
  // Recorded or default refusals pass through in both environments.
  for (const environment of ['sandbox', 'production']) {
    assert.deepEqual(
      decideCapability(environment, view('GHN', environment, 'SETTLEMENT_API')),
      refused('UNSUPPORTED')
    );
    assert.deepEqual(
      decideCapability(environment, view('JT', environment, 'CREATE')),
      refused('PARTNER_CONFIRMATION_REQUIRED')
    );
    const down = evidence({ environment, support: 'TEMPORARILY_UNAVAILABLE' });
    assert.deepEqual(
      decideCapability(environment, view('GHN', environment, 'QUOTE', [down])),
      refused('TEMPORARILY_UNAVAILABLE')
    );
    // No default and no evidence (probe codes, unknown carrier): nothing proves support.
    assert.deepEqual(
      decideCapability(environment, view('GHN', environment, 'AUTHENTICATE')),
      refused('UNSUPPORTED')
    );
    assert.deepEqual(
      decideCapability(environment, view('ACME', environment, 'QUOTE')),
      refused('UNSUPPORTED')
    );
  }
  // An unknown environment never allows.
  assert.deepEqual(decideCapability('staging', verified), refused('UNSUPPORTED'));
});
