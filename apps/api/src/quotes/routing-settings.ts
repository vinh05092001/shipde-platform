import type { Prisma, RoutingPolicyVersion } from '@prisma/client';
import { CanonicalApiException } from '../auth/auth.service';
import { toWeights } from '../recommendation-weights/recommendation-weights.service';
import type { BalancedWeights } from './quote-comparison';
import type { RoutingStrategy } from './routing-decision';
import { DEFAULT_POLICY } from './routing-policy-input';

/** D7: the shop's current routing policy as the API serves it. */
export interface RoutingPolicy {
  id: string | null;
  version: number;
  source: 'DEFAULT' | 'SHOP';
  enabled: boolean;
  strategy: RoutingStrategy;
  created_by: string | null;
  created_at: string | null;
}

type Weights = ReturnType<typeof toWeights>;

/** D9: where the decision's strategy came from. */
export interface PolicyUsed {
  source: 'REQUEST' | 'SHOP';
  version: number | null;
}

/** D10: the SEL-02 version the BALANCED score used; reliability has no source yet (BR-SEL-03). */
export type WeightsUsed = Pick<
  Weights,
  'id' | 'version' | 'source' | 'cost_weight' | 'speed_weight' | 'reliability_weight'
> & { reliability_applied: false };

/** The stored version, or the code default (version 0, D7) when the shop has saved none. */
export function toPolicy(row: RoutingPolicyVersion | null): RoutingPolicy {
  if (!row) {
    return {
      id: null,
      version: 0,
      source: 'DEFAULT',
      ...DEFAULT_POLICY,
      created_by: null,
      created_at: null,
    };
  }
  return {
    id: row.id,
    version: row.version,
    source: 'SHOP',
    enabled: row.enabled,
    strategy: row.strategy as RoutingStrategy,
    created_by: row.created_by,
    created_at: row.created_at.toISOString(),
  };
}

type SettingsReader = Pick<
  Prisma.TransactionClient,
  'routingPolicyVersion' | 'recommendationWeightVersion'
>;

/** The shop's current policy and effective SEL-02 weights, read in the caller's snapshot (D9, D10). */
export async function readRoutingSettings(tx: SettingsReader, merchantId: string) {
  const policy = await tx.routingPolicyVersion.findFirst({
    where: { merchant_id: merchantId },
    orderBy: { version: 'desc' },
  });
  const weights = await tx.recommendationWeightVersion.findFirst({
    where: { merchant_id: merchantId },
    orderBy: { version: 'desc' },
  });
  return { policy: toPolicy(policy), weights: toWeights(weights) };
}

/**
 * D9: a strategy in the request always decides (the operator chooses explicitly). Without one the
 * shop's policy decides only when it is enabled; otherwise 409 AUTO_ROUTING_DISABLED naming
 * `strategy`, raised before any carrier is asked.
 */
export function routeStrategy(
  requested: RoutingStrategy | null,
  policy: RoutingPolicy
): { strategy: RoutingStrategy; policy: PolicyUsed } {
  if (requested) return { strategy: requested, policy: { source: 'REQUEST', version: null } };
  if (!policy.enabled) {
    throw new CanonicalApiException(
      409,
      'AUTO_ROUTING_DISABLED',
      'Cửa hàng chưa bật tự động chọn hãng; hãy chọn chiến lược',
      false,
      undefined,
      [
        {
          field: 'strategy',
          code: 'REQUIRED',
          message: 'Chọn chiến lược hoặc bật tự động chọn hãng',
        },
      ]
    );
  }
  return { strategy: policy.strategy, policy: { source: 'SHOP', version: policy.version } };
}

/** D10: cost and speed weigh the BALANCED score; reliability is not applied without a source. */
export function balancedWeights(weights: Weights): BalancedWeights {
  return { price: weights.cost_weight, speed: weights.speed_weight };
}

export function weightsUsed(weights: Weights): WeightsUsed {
  const { id, version, source, cost_weight, speed_weight, reliability_weight } = weights;
  return {
    id,
    version,
    source,
    cost_weight,
    speed_weight,
    reliability_weight,
    reliability_applied: false,
  };
}
