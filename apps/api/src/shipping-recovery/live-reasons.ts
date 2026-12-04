import type { ShipmentRecoveryAccount } from '@shipde/contracts';
import type { EligibilityRules } from '../serviceability/eligibility-rules';
import { fromProbe, precheck, type Candidate, type Verdict } from '../serviceability/evaluate';
import {
  parseServiceabilityInput,
  type ServiceabilityInput,
} from '../serviceability/serviceability-input';
import {
  probeRequest,
  probeWithDeadline,
  type ServiceabilityProbe,
} from '../serviceability/serviceability-probe';
import { MAX_ACCOUNTS } from '../serviceability/serviceability.service';

type Reason = NonNullable<ShipmentRecoveryAccount['reason']>;
type Codes = {
  province_code: string | null;
  district_code: string | null;
  ward_code: string | null;
};

/** The facts of the draft's current version and both addresses that a live check needs (D10.3). */
export interface LiveFacts {
  origin: Codes | null;
  destination: Codes;
  version: {
    weight_gram: number;
    length_cm: number | null;
    width_cm: number | null;
    height_cm: number | null;
    cod_vnd: bigint;
  } | null;
}

/** What the read hands to the carriers after its snapshot commits. */
export interface LiveCheck {
  input: ServiceabilityInput;
  candidates: Candidate[];
}

/** The FEAT-AVL-01 reason codes the recovery contract carries for a live answer (D10.6). */
const LIVE_REASONS: readonly Reason[] = [
  'ADDRESS_LEVEL_REQUIRED',
  'ROUTE_NOT_SERVED',
  'WEIGHT_LIMIT_EXCEEDED',
  'SIZE_LIMIT_EXCEEDED',
  'COD_LIMIT_EXCEEDED',
  'GOODS_PROHIBITED',
  'GOODS_NOT_ALLOWED_FOR_SERVICE',
  'CARRIER_REJECTED',
];

/**
 * D10.3: the FEAT-AVL-01 check body built from the draft, validated by FEAT-AVL-01's own parser.
 * Goods are GENERAL because no order or draft stores a declaration. Null when anything does not
 * validate (an address never confirmed to a province code, say): then no carrier is asked.
 */
export function liveInput(facts: LiveFacts): ServiceabilityInput | null {
  const { origin, destination, version } = facts;
  if (!origin || !version) return null;
  // An absent code or side is left out, as a client would; the parser then judges it.
  const present = (fields: Record<string, unknown>) =>
    Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== null));
  const { weight_gram, length_cm, width_cm, height_cm, cod_vnd: cod } = version;
  const parsed = parseServiceabilityInput({
    origin: present(origin),
    destination: present(destination),
    parcel: { weight_g: weight_gram, ...present({ length_cm, width_cm, height_cm }) },
    cod_amount_vnd: cod >= 0n && cod <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(cod) : -1,
    goods_categories: ['GENERAL'],
  });
  return parsed.input ?? null;
}

/**
 * D10.4: a CHECKABLE account takes the live answer only when every service of it is UNSUPPORTED or
 * INPUT_REQUIRED. Anything available or undecided (a timeout, a carrier error, no adapter) keeps it
 * CHECKABLE, so a timeout is never reported as unsupported and never removes the option.
 */
export function mergeLive(
  account: ShipmentRecoveryAccount,
  verdicts: Verdict[],
  editable: boolean
): ShipmentRecoveryAccount {
  if (account.outcome !== 'CHECKABLE' || verdicts.length === 0) return account;
  const refused = (v: Verdict) =>
    v.availability === 'UNSUPPORTED' || v.availability === 'INPUT_REQUIRED';
  if (!verdicts.every(refused)) return account;
  const outcome = verdicts.some((v) => v.availability === 'INPUT_REQUIRED')
    ? 'INPUT_REQUIRED'
    : 'UNSUPPORTED';
  const code = verdicts.find((v) => v.availability === outcome)?.reasons[0]?.code;
  const reason = LIVE_REASONS.find((known) => known === code);
  // A reason the contract does not carry is not shown as a refusal (fail safe, stays CHECKABLE).
  if (!reason) return account;
  const actions: ShipmentRecoveryAccount['actions'] = editable
    ? ['EDIT_INPUT', 'MANUAL_CARRIER']
    : ['MANUAL_CARRIER'];
  return { ...account, outcome, reason, actions };
}

/**
 * D10.2: asks FEAT-AVL-01 about the first CHECKABLE accounts (at most its MAX_ACCOUNTS), every
 * service in parallel within the probe deadline, and merges the answers. Without a live check the
 * accounts are returned as they are.
 */
export async function withLiveReasons(
  accounts: ShipmentRecoveryAccount[],
  live: LiveCheck | null,
  deps: { rules: EligibilityRules; probe: ServiceabilityProbe; now: Date },
  editable: boolean
): Promise<ShipmentRecoveryAccount[]> {
  if (!live) return accounts;
  const asked = new Set(
    accounts
      .filter((a) => a.outcome === 'CHECKABLE')
      .slice(0, MAX_ACCOUNTS)
      .map((a) => a.account_id)
  );
  const candidates = live.candidates.filter((c) => asked.has(c.account.id));
  const verdicts = await Promise.all(
    candidates.map(
      async (candidate) =>
        precheck(candidate, live.input, deps.rules, deps.now) ??
        fromProbe(await probeWithDeadline(deps.probe, probeRequest(candidate, live.input)))
    )
  );
  return accounts.map((account) => {
    if (!asked.has(account.account_id)) return account;
    const mine = verdicts.filter((_, i) => candidates[i].account.id === account.account_id);
    return mergeLive(account, mine, editable);
  });
}
