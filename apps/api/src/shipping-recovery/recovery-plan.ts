import type {
  ShipmentRecoveryAccount,
  ShipmentRecoveryIssue,
  ShipmentRecoveryPlan,
} from '@shipde/contracts';
import { fallbackPlan, type FallbackAccount } from '../carrier-fallback/fallback-plan';

type Outcome = ShipmentRecoveryAccount['outcome'];
type AccountAction = ShipmentRecoveryAccount['actions'][number];
type PlanAction = ShipmentRecoveryPlan['actions'][number];

/** A carrier account row as the plan needs it; the id never reaches the decision. */
export interface RecoveryAccount extends FallbackAccount {
  id: string;
  /** The Prisma carrier code enum, the same four values the contract lists. */
  carrier_code: ShipmentRecoveryAccount['carrier_code'];
}

/** The facts of the draft and its source order that decide whether options can be asked for. */
export interface RecoveryInput {
  /** The sender warehouse resolved to a shop row; null or '' when absent or unresolved. */
  warehouse_id: string | null;
  recipient_province: string | null;
  recipient_district: string | null;
  recipient_ward: string | null;
}

const blank = (value: string | null) => value === null || value.trim() === '';

/**
 * D3: the inputs every carrier serviceability call needs and an order may lack. Only presence is
 * read; the recipient values themselves never leave this function (no PII in the plan).
 */
export function inputIssues(input: RecoveryInput): ShipmentRecoveryIssue[] {
  const issues: ShipmentRecoveryIssue[] = [];
  if (!input.warehouse_id) issues.push({ field: 'sender_warehouse', code: 'REQUIRED' });
  for (const field of ['recipient_province', 'recipient_district', 'recipient_ward'] as const)
    if (blank(input[field])) issues.push({ field, code: 'REQUIRED' });
  return issues;
}

/**
 * D4, the serviceability decision table per account. The account state is read through the
 * FEAT-CAR-09 plan, so an outage stays UNKNOWN_ERROR and is never reported as unsupported
 * (BR-AVL-02), and an account the shop must repair is ACCOUNT_ACTION_REQUIRED. A carrier whose
 * serviceability or create API is not verified can still ship through its portal: MANUAL_ONLY.
 */
export function accountOutcome(account: RecoveryAccount): ShipmentRecoveryAccount {
  const plan = fallbackPlan(account);
  const serviceability = plan.find((item) => item.capability === 'SERVICEABILITY');
  const create = plan.find((item) => item.capability === 'CREATE_SHIPMENT');
  const row = (outcome: Outcome, reason: ShipmentRecoveryAccount['reason']) => {
    const actions: AccountAction[] =
      outcome === 'UNKNOWN_ERROR'
        ? ['RETRY', 'MANUAL_CARRIER']
        : outcome === 'ACCOUNT_ACTION_REQUIRED'
          ? ['FIX_CONNECTION', 'MANUAL_CARRIER']
          : outcome === 'MANUAL_ONLY'
            ? ['MANUAL_CARRIER']
            : [];
    return { account_id: account.id, carrier_code: account.carrier_code, outcome, reason, actions };
  };
  // Both capabilities exist in every plan; a missing one fails closed to the portal.
  if (!serviceability || !create) return row('MANUAL_ONLY', 'UNVERIFIED');
  if (serviceability.state === 'UNAVAILABLE')
    return serviceability.reason === 'TEMPORARILY_UNAVAILABLE'
      ? row('UNKNOWN_ERROR', serviceability.reason)
      : row('ACCOUNT_ACTION_REQUIRED', serviceability.reason);
  if (serviceability.state === 'UNSUPPORTED') return row('MANUAL_ONLY', serviceability.reason);
  if (create.state !== 'API_READY') return row('MANUAL_ONLY', create.reason);
  return row('CHECKABLE', null);
}

/**
 * D5: the draft-level recovery. There is no option to ask for when an input is missing or no
 * account can be checked; then the draft is kept (it is already saved) and the manual carrier path
 * is always offered, next to whatever repair each reason allows. Actions keep one fixed order.
 * D10.5: a carrier that refused the route or needs more input also calls for an edit.
 */
export function recoveryActions(
  issues: ShipmentRecoveryIssue[],
  accounts: ShipmentRecoveryAccount[],
  editable: boolean
): { no_option: boolean; actions: PlanAction[] } {
  const has = (outcome: Outcome) => accounts.some((a) => a.outcome === outcome);
  const no_option = issues.length > 0 || !has('CHECKABLE');
  const wanted: Record<PlanAction, boolean> = {
    EDIT_INPUT: (issues.length > 0 || has('UNSUPPORTED') || has('INPUT_REQUIRED')) && editable,
    CONNECT_CARRIER: accounts.length === 0,
    RETRY: has('UNKNOWN_ERROR'),
    FIX_CONNECTION: has('ACCOUNT_ACTION_REQUIRED'),
    CHECK_OPTIONS: !no_option,
    KEEP_DRAFT: no_option,
    MANUAL_CARRIER: no_option,
  };
  const actions = (Object.keys(wanted) as PlanAction[]).filter((action) => wanted[action]);
  return { no_option, actions };
}
