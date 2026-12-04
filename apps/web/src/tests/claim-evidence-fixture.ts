// FEAT-CLM-02 Slice B: one on-contract evidence read, shared by the claim-evidence unit tests.
export const CLAIM = '11111111-1111-4111-8111-111111111111';
const SHIPMENT = '22222222-2222-4222-8222-222222222222';
const POLICY = '55555555-5555-4555-8555-555555555555';

export const source = (kind: string, n: number, at = '2026-12-01T02:00:00Z') => ({
  kind,
  ref_id: `66666666-6666-4666-8666-${String(n).padStart(12, '0')}`,
  recorded_at: at,
});

const CODES = [
  'PACKING_PHOTO',
  'PACKING_VIDEO',
  'INVOICE',
  'DELIVERY_PROOF',
  'RETURN_RECEIPT_PHOTO',
  'CARRIER_STATEMENT',
  'CORRESPONDENCE',
];

/** Items in checklist order; `found` gives the sources per code, `required` the policy's codes. */
export const items = (found: Record<string, unknown[]> = {}, required: string[] = []) =>
  CODES.map((code) => ({
    code,
    available: (found[code]?.length ?? 0) > 0,
    required: required.includes(code),
    sources: found[code] ?? [],
    truncated: false,
  }));

const policy = { id: POLICY, version: 3, effective_from: '2026-11-01', effective_to: null };

/**
 * A partial claim: the policy requires delivery proof, return receipt photo and carrier statement;
 * the statement row is missing.
 */
export const partialItems = () =>
  items(
    {
      DELIVERY_PROOF: [source('TRACKING_EVENT', 1, '2026-11-29T10:00:00Z')],
      RETURN_RECEIPT_PHOTO: [
        source('RETURN_ATTACHMENT', 2, '2026-12-02T03:00:00Z'),
        source('RETURN_RECORD', 3, '2026-12-01T09:30:00Z'),
      ],
    },
    ['DELIVERY_PROOF', 'RETURN_RECEIPT_PHOTO', 'CARRIER_STATEMENT']
  );

export const checklist = (over: Record<string, unknown> = {}) => ({
  claim_id: CLAIM,
  shipment_id: SHIPMENT,
  claim_type: 'DAMAGED',
  claim_status: 'DRAFT',
  available_count: 2,
  items: partialItems(),
  completeness: {
    verdict: 'INCOMPLETE',
    reason: null,
    policy_day: '2026-12-01',
    policy,
    required_count: 3,
    missing: ['CARRIER_STATEMENT'],
  },
  ...over,
});

/** Nothing stored and no policy: every item unavailable, verdict UNKNOWN with `reason`. */
export const unknownChecklist = (reason = 'NO_APPROVED_POLICY') =>
  checklist({
    available_count: 0,
    items: items(),
    completeness: {
      verdict: 'UNKNOWN',
      reason,
      policy_day: '2026-12-01',
      policy: null,
      required_count: 0,
      missing: [],
    },
  });

export const ok = (
  data: unknown = checklist(),
  meta: unknown = { correlation_id: 'corr-200', evaluated_at: '2026-12-04T05:00:00.123Z' }
) => ({ data, meta });
