import { sessionFetch as fetch } from '@/lib/session-transport';
import type { RecommendationWeights } from '@shipde/contracts';
import { isObject } from '@/features/cod-ledger/cod-ledger-api';
import type { ComparedQuoteOption } from '@/features/quote-comparison/quote-comparison-api';
import {
  decodeRecommendationWeights,
  RECOMMENDATION_WEIGHTS_PATH,
} from '@/features/recommendation-weights/recommendation-weights-api';

const API_BASE = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
const SAFE_ID = /^[A-Za-z0-9._:-]{1,128}$/;

export interface EffectiveWeightRatio {
  costWeight: number;
  speedWeight: number;
  reliabilityWeight: number;
  reliabilityApplied: false;
  fallbackEqualWeights: boolean;
  effectiveCostPct: number;
  effectiveSpeedPct: number;
}

export interface OptionScoreBreakdown {
  option: ComparedQuoteOption;
  priceScore: number;
  speedScore: number | null;
  weightedScore: number | null;
  isTopWeighted: boolean;
  reasons: string[];
}

export interface RecommendationBreakdownSummary {
  weights: RecommendationWeights;
  effective: EffectiveWeightRatio;
  rows: OptionScoreBreakdown[];
}

export type FetchWeightsResult =
  | { kind: 'ok'; weights: RecommendationWeights; correlationId: string | null }
  | { kind: 'unauthorized'; correlationId: string | null }
  | { kind: 'forbidden'; correlationId: string | null }
  | { kind: 'unavailable'; correlationId: string | null };

export function computeEffectiveWeights(weights: RecommendationWeights): EffectiveWeightRatio {
  const sum = weights.cost_weight + weights.speed_weight;
  if (sum <= 0) {
    return {
      costWeight: weights.cost_weight,
      speedWeight: weights.speed_weight,
      reliabilityWeight: weights.reliability_weight,
      reliabilityApplied: false,
      fallbackEqualWeights: true,
      effectiveCostPct: 50,
      effectiveSpeedPct: 50,
    };
  }
  const effectiveCostPct = Math.round((weights.cost_weight * 1000) / sum) / 10;
  const effectiveSpeedPct = Math.round((weights.speed_weight * 1000) / sum) / 10;
  return {
    costWeight: weights.cost_weight,
    speedWeight: weights.speed_weight,
    reliabilityWeight: weights.reliability_weight,
    reliabilityApplied: false,
    fallbackEqualWeights: false,
    effectiveCostPct,
    effectiveSpeedPct,
  };
}

function linearScale(value: number, low: number, high: number): number {
  return high === low ? 1 : (high - value) / (high - low);
}

/**
 * Pure BR-SEL-02 / BR-SEL-03 explainable breakdown matching FEAT-SEL-03 D10 scoring.
 * Reliability weight is recorded transparently with `reliabilityApplied: false` until carrier
 * performance history has a live minimum-sample source.
 */
export function buildRecommendationBreakdown(
  options: readonly ComparedQuoteOption[],
  weights: RecommendationWeights
): RecommendationBreakdownSummary {
  const effective = computeEffectiveWeights(weights);
  if (options.length === 0) {
    return { weights, effective, rows: [] };
  }

  let minFee = Infinity;
  let maxFee = -Infinity;
  let minTimedFee = Infinity;
  let maxTimedFee = -Infinity;
  let minDays = Infinity;
  let maxDays = -Infinity;
  for (const option of options) {
    minFee = Math.min(minFee, option.total_fee_vnd);
    maxFee = Math.max(maxFee, option.total_fee_vnd);
    if (option.sla_days === null) continue;
    minTimedFee = Math.min(minTimedFee, option.total_fee_vnd);
    maxTimedFee = Math.max(maxTimedFee, option.total_fee_vnd);
    minDays = Math.min(minDays, option.sla_days.max_days);
    maxDays = Math.max(maxDays, option.sla_days.max_days);
  }

  const wCost = effective.fallbackEqualWeights ? 50 : weights.cost_weight;
  const wSpeed = effective.fallbackEqualWeights ? 50 : weights.speed_weight;
  const weightScale = 100 / (wCost + wSpeed);

  const scored = options.map((option) => {
    // Untimed quotes keep their price-only explanation. Only timed quotes compete on weight.
    const pScale =
      option.sla_days === null
        ? linearScale(option.total_fee_vnd, minFee, maxFee)
        : linearScale(option.total_fee_vnd, minTimedFee, maxTimedFee);
    const priceScore = Math.round(pScale * 100);
    let speedScore: number | null = null;
    let weightedScore: number | null = null;
    if (option.sla_days !== null) {
      const sScale = linearScale(option.sla_days.max_days, minDays, maxDays);
      speedScore = Math.round(sScale * 100);
      weightedScore = Math.round((wCost * pScale + wSpeed * sScale) * weightScale);
    }
    return { option, priceScore, speedScore, weightedScore };
  });

  const maxWeighted = scored.reduce<number | null>(
    (best, row) =>
      row.weightedScore !== null && (best === null || row.weightedScore > best)
        ? row.weightedScore
        : best,
    null
  );

  const rows: OptionScoreBreakdown[] = scored.map((row) => {
    const isTopWeighted = row.weightedScore !== null && row.weightedScore === maxWeighted;
    const reasons: string[] = [];
    if (row.option.total_fee_vnd === minFee) {
      reasons.push('Chi phí tổng thấp nhất trong các tuyến khả dụng (điểm giá 100/100).');
    } else {
      reasons.push(`Điểm chi phí ${row.priceScore}/100 so với khoảng giá báo được.`);
    }

    if (row.option.sla_days === null) {
      reasons.push('Hãng không công bố SLA nên không chấm điểm tốc độ và điểm cân bằng.');
    } else if (row.option.sla_days.max_days === minDays) {
      reasons.push('Thời gian giao tối đa ngắn nhất trong các tuyến có SLA (điểm tốc độ 100/100).');
    } else {
      reasons.push(
        `Điểm tốc độ ${row.speedScore}/100 theo SLA tối đa ${row.option.sla_days.max_days} ngày.`
      );
    }

    if (isTopWeighted && row.weightedScore !== null) {
      reasons.push(
        `Đạt điểm đề xuất cao nhất (${row.weightedScore}/100) theo hồ sơ trọng số ${
          weights.source === 'SHOP' ? `cửa hàng v${weights.version}` : 'mặc định v0'
        }.`
      );
    }

    return {
      option: row.option,
      priceScore: row.priceScore,
      speedScore: row.speedScore,
      weightedScore: row.weightedScore,
      isTopWeighted,
      reasons,
    };
  });

  rows.sort((a, b) => {
    if (a.weightedScore === null && b.weightedScore !== null) return 1;
    if (a.weightedScore !== null && b.weightedScore === null) return -1;
    if (
      a.weightedScore !== null &&
      b.weightedScore !== null &&
      b.weightedScore !== a.weightedScore
    ) {
      return b.weightedScore - a.weightedScore;
    }
    return a.option.total_fee_vnd - b.option.total_fee_vnd;
  });

  return { weights, effective, rows };
}

function readCorrelation(response: Response, body: unknown): string | null {
  if (isObject(body) && isObject(body.meta)) {
    const corr = body.meta.correlation_id;
    if (typeof corr === 'string' && SAFE_ID.test(corr)) return corr;
  }
  const header = response.headers.get('x-correlation-id');
  return header && SAFE_ID.test(header) ? header : null;
}

export async function fetchShopRecommendationWeights(
  token: string,
  signal?: AbortSignal
): Promise<FetchWeightsResult> {
  let response: Response;
  try {
    response = await fetch(`${API_BASE}${RECOMMENDATION_WEIGHTS_PATH}`, {
      cache: 'no-store',
      signal,
      headers: {
        Accept: 'application/json',
        Authorization: `Bearer ${token}`,
      },
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    return { kind: 'unavailable', correlationId: null };
  }

  const body: unknown = await response.json().catch(() => null);
  const correlationId = readCorrelation(response, body);

  if (response.status === 401) return { kind: 'unauthorized', correlationId };
  if (response.status === 403) return { kind: 'forbidden', correlationId };
  if (response.status === 200) {
    const weights = decodeRecommendationWeights(body);
    if (weights) return { kind: 'ok', weights, correlationId };
  }
  return { kind: 'unavailable', correlationId };
}
