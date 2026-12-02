import type { CarrierFallbackItem } from '@shipde/contracts';

/** Evidence date of CARRIER-CAPABILITY-MATRIX.md, pinned so a response names its source. */
export const MATRIX_EVIDENCE_DATE = '2026-08-24';

type Capability = CarrierFallbackItem['capability'];
type Evidence = CarrierFallbackItem['evidence'];
type Reason = CarrierFallbackItem['reason'];

/** Matrix row order. `observe` capabilities only read carrier data (D4). */
const CAPABILITIES: { capability: Capability; observe: boolean }[] = [
  { capability: 'ADDRESS_MAPPING', observe: true },
  { capability: 'SERVICEABILITY', observe: true },
  { capability: 'LIVE_QUOTE', observe: true },
  { capability: 'EDD_SLA', observe: true },
  { capability: 'CREATE_SHIPMENT', observe: false },
  { capability: 'LOOKUP_BY_REFERENCE', observe: true },
  { capability: 'UPDATE_SHIPMENT', observe: false },
  { capability: 'CANCEL_BEFORE_PICKUP', observe: false },
  { capability: 'LABEL', observe: false },
  { capability: 'PICKUP', observe: false },
  { capability: 'TRACKING_POLLING', observe: true },
  { capability: 'STATUS_WEBHOOK', observe: true },
  { capability: 'UPDATE_COD', observe: false },
  { capability: 'REDELIVERY', observe: false },
  { capability: 'RETURN_COMMAND', observe: false },
  { capability: 'SETTLEMENT', observe: true },
  { capability: 'CLAIM_TICKET', observe: false },
];

/**
 * One letter per CAPABILITIES row: O verified official, P partner confirmation required,
 * U unverified. Qualified cells take their weakest part (D2): GHN claim "O ticket surface;
 * business fit P" is P, GHTK "P/response-dependent" is P, GHTK "O/partial" is O.
 */
const MATRIX: Record<string, string> = {
  GHN: 'OOOOOOOOOOOOOOOUP',
  GHTK: 'OOOPOPPOOPOOPPPUP',
  VIETTEL_POST: 'PPPPPPPPPPPPPPPUP',
  JT: 'PPPPPPPPPPPPPPPUP',
};

const EVIDENCE: Record<string, Evidence> = {
  O: 'VERIFIED_OFFICIAL',
  P: 'PARTNER_CONFIRMATION_REQUIRED',
  U: 'UNVERIFIED',
};

/** The subset of a carrier account row the plan depends on. */
export interface FallbackAccount {
  carrier_code: string;
  status: string;
  environment: string | null;
  permission_profile: string | null;
}

/** Permission profiles CAR-02 grants; a missing or unknown profile proves nothing (D4). */
const PROFILES = new Set(['ACTION', 'OBSERVE']);

/**
 * State machine ST-CARRIER-ACCOUNT. Only ACTIVE can call the carrier; DEGRADED is a temporary
 * outage (BR-AVL-02); TESTING and DRAFT are unverified. Legacy lowercase or unknown statuses,
 * rows without an environment (CAR-02 D10) and rows without a known permission profile cannot
 * prove verification, so they fail closed for every capability, observe ones included.
 */
function accountReason(account: FallbackAccount): Reason {
  if (account.environment === null) return 'ACCOUNT_NOT_VERIFIED';
  if (account.permission_profile === null || !PROFILES.has(account.permission_profile)) {
    return 'ACCOUNT_NOT_VERIFIED';
  }
  switch (account.status) {
    case 'ACTIVE':
      return null;
    case 'DEGRADED':
      return 'TEMPORARILY_UNAVAILABLE';
    case 'DRAFT':
    case 'TESTING':
      return 'ACCOUNT_NOT_VERIFIED';
    case 'EXPIRED':
    case 'REVOKED':
    case 'INVALID':
      return 'ACCOUNT_INACTIVE';
    default:
      return 'ACCOUNT_NOT_VERIFIED';
  }
}

/**
 * Decides, per capability, whether Ship Dễ may call the carrier API or must route the user to
 * an explicit manual (carrier portal) or file fallback. Unsupported evidence is checked before the
 * account so an outage is never reported as unsupported, nor the reverse (BR-AVL-02).
 */
export function fallbackPlan(account: FallbackAccount): CarrierFallbackItem[] {
  const row = MATRIX[account.carrier_code] ?? 'U'.repeat(CAPABILITIES.length);
  const unavailable = accountReason(account);
  return CAPABILITIES.map(({ capability, observe }, index) => {
    const evidence = EVIDENCE[row[index]] ?? 'UNVERIFIED';
    const fallback = capability === 'SETTLEMENT' ? 'FILE' : 'MANUAL';
    if (evidence !== 'VERIFIED_OFFICIAL') {
      return { capability, evidence, state: 'UNSUPPORTED', channel: fallback, reason: evidence };
    }
    const reason =
      unavailable ?? (observe || account.permission_profile === 'ACTION' ? null : 'OBSERVE_ONLY');
    if (reason) return { capability, evidence, state: 'UNAVAILABLE', channel: fallback, reason };
    return { capability, evidence, state: 'API_READY', channel: 'API', reason: null };
  });
}
