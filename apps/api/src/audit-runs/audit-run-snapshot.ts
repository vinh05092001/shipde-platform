import { createHash } from 'node:crypto';
import type { AuditRun } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import type { FeeRead } from '../expected-fees/expected-fee-inputs';
import { expectedFeeView, type FeeInputs } from '../expected-fees/expected-fee-view';

/** The rule set a run applies and its version (D5); a rule change bumps the version. */
export const RULE_SET = 'EXPECTED_BASE_FREIGHT';
export const RULE_VERSION = 1;

type Snapshot = Pick<AuditRun, 'inputs' | 'rules'>;
type Dimensions = NonNullable<AuditRun['inputs']['shipment']['dimensions']>;

const day = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : null);
const midnight = (d: string) => new Date(`${d}T00:00:00.000Z`);

/** Snapshot money stays a signed safe integer (an invalid negative tier is evidence too), else 500. */
function money(amount: bigint): number {
  const max = BigInt(Number.MAX_SAFE_INTEGER);
  if (amount < -max || amount > max)
    throw new CanonicalApiException(500, 'INTERNAL_ERROR', 'Không lưu được lần đối soát', false);
  return Number(amount);
}

/**
 * The parcel sides as the calculation reads them: each a finite number or null. Anything the
 * calculation would refuse stays refused (a missing or non-numeric side is null, so still
 * DIMENSIONS_INVALID); no dimensions at all stay null (D6).
 */
function dimensions(raw: unknown): Dimensions | null {
  if (raw === null || raw === undefined) return null;
  const d = typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
  const side = (k: string) => {
    const v = Object.hasOwn(d, k) ? d[k] : undefined;
    return typeof v === 'number' && Number.isFinite(v) ? v : null;
  };
  return { length: side('length'), width: side('width'), height: side('height') };
}

/** D6: the inputs and rules one calculation read, as plain JSON in a fixed key order. */
export function snapshotOf(read: FeeRead): Snapshot {
  const { shipment } = read;
  return {
    inputs: {
      shipment: {
        id: shipment.id,
        tracking_code: shipment.tracking_code,
        carrier_code: shipment.carrier_code,
        carrier_account_id: shipment.carrier_account_id,
        created_at: shipment.created_at.toISOString(),
        declared_weight_g: shipment.declared_weight_g,
        charged_weight_g: shipment.charged_weight_g,
        dimensions: dimensions(shipment.dimensions),
      },
      origin: { warehouse_id: read.origin.warehouse_id, province: read.origin.province },
      destination: { order_id: read.destination.order_id, province: read.destination.province },
      route_type: read.route,
    },
    rules: {
      rule_set: RULE_SET,
      rule_version: RULE_VERSION,
      rate_date: read.rate_date,
      rate_cards: read.cards.map((c) => ({
        id: c.id,
        version: c.version,
        effective_from: day(c.effective_from) as string,
        effective_to: day(c.effective_to),
        volumetric_divisor: c.volumetric_divisor,
      })),
      tiers: read.tiers.map((t) => ({
        weight_from_g: t.weight_from_g,
        weight_to_g: t.weight_to_g,
        base_fee: money(t.base_fee),
        step_fee: money(t.step_fee),
        step_weight_g: t.step_weight_g,
      })),
    },
  };
}

/** The calculation's inputs rebuilt from a snapshot alone. */
export function feeInputsOf({ inputs, rules }: Snapshot): FeeInputs {
  const { shipment } = inputs;
  return {
    shipment: {
      id: shipment.id,
      carrier_code: shipment.carrier_code,
      tracking_code: shipment.tracking_code,
      declared_weight_g: shipment.declared_weight_g,
      charged_weight_g: shipment.charged_weight_g,
      dimensions: shipment.dimensions,
    },
    cards: rules.rate_cards.map((c) => ({
      id: c.id,
      version: c.version,
      effective_from: midnight(c.effective_from),
      effective_to: c.effective_to === null ? null : midnight(c.effective_to),
      volumetric_divisor: c.volumetric_divisor,
    })),
    route: inputs.route_type,
    tiers: rules.tiers.map((t) => ({
      weight_from_g: t.weight_from_g,
      weight_to_g: t.weight_to_g,
      base_fee: BigInt(t.base_fee),
      step_fee: BigInt(t.step_fee),
      step_weight_g: t.step_weight_g,
    })),
  };
}

/**
 * D6: the result is calculated from the snapshot itself, never from the live rows, so a stored run
 * always reproduces from what it stored. The hash identifies the snapshot (DATA-DICTIONARY
 * AuditRun.input_snapshot_hash): an unchanged hash on a rerun means the same inputs and rules.
 */
export function runOf(read: FeeRead) {
  const snapshot = snapshotOf(read);
  const input_snapshot_hash = createHash('sha256').update(JSON.stringify(snapshot)).digest('hex');
  return { ...snapshot, input_snapshot_hash, result: expectedFeeView(feeInputsOf(snapshot)) };
}
