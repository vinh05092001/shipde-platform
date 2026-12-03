import type { CarrierFallbackItem } from '@shipde/contracts';
import type { CapabilityView } from '../carrier-capabilities/capability-catalog';
import { decideCapability } from '../carrier-capabilities/capability-check';

/** Evidence date of CARRIER-CAPABILITY-MATRIX.md, pinned so a response names its source. */
export const MATRIX_EVIDENCE_DATE = '2026-08-24';

type Capability = CarrierFallbackItem['capability'];
type Evidence = CarrierFallbackItem['evidence'];
type Reason = CarrierFallbackItem['reason'];

/**
 * Matrix row order. `observe` capabilities only read carrier data (D4). `registry` names the same
 * capability in the FEAT-CAR-06 registry and FEAT-CAR-08 circuit vocabulary (D8).
 */
const CAPABILITIES: { capability: Capability; observe: boolean; registry: string }[] = [
  { capability: 'ADDRESS_MAPPING', observe: true, registry: 'ADDRESS_MAPPING' },
  { capability: 'SERVICEABILITY', observe: true, registry: 'SERVICEABILITY' },
  { capability: 'LIVE_QUOTE', observe: true, registry: 'QUOTE' },
  { capability: 'EDD_SLA', observe: true, registry: 'EDD' },
  { capability: 'CREATE_SHIPMENT', observe: false, registry: 'CREATE' },
  { capability: 'LOOKUP_BY_REFERENCE', observe: true, registry: 'LOOKUP_BY_CLIENT_REF' },
  { capability: 'UPDATE_SHIPMENT', observe: false, registry: 'UPDATE' },
  { capability: 'CANCEL_BEFORE_PICKUP', observe: false, registry: 'CANCEL' },
  { capability: 'LABEL', observe: false, registry: 'LABEL' },
  { capability: 'PICKUP', observe: false, registry: 'PICKUP' },
  { capability: 'TRACKING_POLLING', observe: true, registry: 'TRACKING_POLL' },
  { capability: 'STATUS_WEBHOOK', observe: true, registry: 'STATUS_WEBHOOK' },
  { capability: 'UPDATE_COD', observe: false, registry: 'UPDATE_COD' },
  { capability: 'REDELIVERY', observe: false, registry: 'REDELIVERY' },
  { capability: 'RETURN_COMMAND', observe: false, registry: 'RETURN' },
  { capability: 'SETTLEMENT', observe: true, registry: 'SETTLEMENT_API' },
  { capability: 'CLAIM_TICKET', observe: false, registry: 'CLAIM_TICKET' },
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

/**
 * Live inputs read with the account (FEAT-CAR-09 B, D8). `registry` holds the FEAT-CAR-06
 * effective capability views by registry name, or null when the account has no environment.
 */
export interface LiveSignals {
  /** FEAT-CAR-07 connector health status of the account. */
  health: string;
  /** FEAT-CAR-08 circuits of this account that are not closed, by registry capability. */
  openCircuits: ReadonlySet<string>;
  registry: ReadonlyMap<string, CapabilityView> | null;
}

/** Health verdicts that make every verified capability of the account temporarily unavailable. */
const OUTAGE_HEALTH = new Set(['DEGRADED', 'DOWN']);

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
 * an explicit manual (carrier portal) or file fallback. Unsupported evidence (the pinned matrix,
 * then the account's CAR-06 registry support) is checked before the account and the live signals,
 * so an outage is never reported as unsupported, nor the reverse (BR-AVL-02). Without `live` only
 * the A1 inputs decide.
 */
export function fallbackPlan(account: FallbackAccount, live?: LiveSignals): CarrierFallbackItem[] {
  const row = MATRIX[account.carrier_code] ?? 'U'.repeat(CAPABILITIES.length);
  const unavailable = accountReason(account);
  return CAPABILITIES.map(({ capability, observe, registry }, index): CarrierFallbackItem => {
    const evidence = EVIDENCE[row[index]] ?? 'UNVERIFIED';
    const fallback = capability === 'SETTLEMENT' ? 'FILE' : 'MANUAL';
    const refuse = (state: 'UNSUPPORTED' | 'UNAVAILABLE', reason: Reason): CarrierFallbackItem => ({
      capability,
      evidence,
      state,
      channel: fallback,
      reason,
    });
    if (evidence !== 'VERIFIED_OFFICIAL') return refuse('UNSUPPORTED', evidence);
    const view = live?.registry?.get(registry);
    if (live?.registry) {
      if (view?.support === 'PARTNER_CONFIRMATION_REQUIRED') {
        return refuse('UNSUPPORTED', 'PARTNER_CONFIRMATION_REQUIRED');
      }
      if (!view || view.support === 'UNSUPPORTED') return refuse('UNSUPPORTED', 'UNVERIFIED');
    }
    const reason =
      unavailable ?? (observe || account.permission_profile === 'ACTION' ? null : 'OBSERVE_ONLY');
    if (reason) return refuse('UNAVAILABLE', reason);
    if (live) {
      const temporary = view?.support === 'TEMPORARILY_UNAVAILABLE';
      // Command paths refuse what the registry has not proven for this account (CAR-06 D9).
      if (!temporary && !observe && view && account.environment !== null) {
        if (!decideCapability(account.environment, view).allowed) {
          return refuse('UNAVAILABLE', 'ACCOUNT_NOT_VERIFIED');
        }
      }
      if (temporary || OUTAGE_HEALTH.has(live.health) || live.openCircuits.has(registry)) {
        return refuse('UNAVAILABLE', 'TEMPORARILY_UNAVAILABLE');
      }
    }
    return { capability, evidence, state: 'API_READY', channel: 'API', reason: null };
  });
}
