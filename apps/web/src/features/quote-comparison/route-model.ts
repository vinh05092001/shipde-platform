import { isUuid } from '@/features/cod-ledger/cod-ledger-api';
import type { ComparedQuoteOption, QuoteComparisonData } from './quote-types';
import type { Handoff } from './quote-facts';

const emptyRoute = {
  warehouse_id: '',
  draft_id: '',
  originProvince: '',
  originDistrict: '',
  originWard: '',
  destProvince: '',
  destDistrict: '',
  destWard: '',
  reference_version: '',
  weightGram: '',
  codVnd: '0',
  declaredValueVnd: '0',
  lengthCm: '',
  widthCm: '',
  heightCm: '',
};
export type RouteDraft = typeof emptyRoute;
export function readRoute(search: string): RouteDraft {
  const params = new URLSearchParams(search);
  const route = { ...emptyRoute };
  const aliases: Partial<Record<keyof RouteDraft, string>> = {
    weightGram: 'weight_gram',
    codVnd: 'cod_amount_vnd',
    declaredValueVnd: 'declared_value_vnd',
    lengthCm: 'length_cm',
    widthCm: 'width_cm',
    heightCm: 'height_cm',
    destProvince: 'destination_province_code',
    destDistrict: 'destination_district_code',
    destWard: 'destination_ward_code',
    originProvince: 'origin_province_code',
    originDistrict: 'origin_district_code',
    originWard: 'origin_ward_code',
  };
  for (const key of Object.keys(route) as (keyof RouteDraft)[]) {
    const alias = aliases[key];
    const value = params.get(key) ?? (alias ? params.get(alias) : null);
    if (value !== null && /^[\w.-]{0,128}$/.test(value)) route[key] = value;
  }
  if (route.draft_id && !isUuid(route.draft_id)) route.draft_id = '';
  return route;
}
export function routeQuery(route: RouteDraft) {
  return new URLSearchParams(
    Object.entries(route).filter(
      ([key, value]) => value !== '' || emptyRoute[key as keyof RouteDraft] !== ''
    )
  ).toString();
}
export type Filter = Handoff | 'ALL';
/** Carriers rarely state pickup/drop-off in a quote, so a filter hides only an explicit refusal.
 * Unverified rows stay visible (labelled "Chưa xác minh") and rank after confirmed ones. */
export function handoffRank(row: ComparedQuoteOption, filter: Filter) {
  if (filter === 'ALL') return 0;
  const status = row.handoff?.[filter === 'PICKUP' ? 'pickup' : 'dropoff'].status;
  return status === 'CONFIRMED' ? 0 : status === 'NOT_SUPPORTED' ? 2 : 1;
}
export function filterRows<T extends ComparedQuoteOption>(rows: T[], filter: Filter) {
  return rows.filter((row) => handoffRank(row, filter) < 2);
}
export function mergeRetry(
  previous: QuoteComparisonData,
  retry: QuoteComparisonData,
  id: string
): QuoteComparisonData {
  const additions = retry.options.filter((o) => o.carrier_account_id === id);
  const otherOptions = previous.options.filter((o) => o.carrier_account_id !== id);
  const changed = additions.length > 0 || otherOptions.length !== previous.options.length;
  // Badges and balanced scores belong to an entire cohort. An account-only response cannot rerank it.
  return {
    ...previous,
    results: [
      ...previous.results.filter((r) => r.carrier_account_id !== id),
      ...retry.results.filter((r) => r.carrier_account_id === id),
    ],
    options: changed
      ? [...otherOptions, ...additions].map((o) => ({ ...o, badges: [], balanced_score: null }))
      : previous.options,
  };
}
export function mapRows(data: QuoteComparisonData) {
  return data.options.map((option) => {
    const result = data.results.find(
      (r) =>
        r.availability === 'AVAILABLE' &&
        r.carrier_account_id === option.carrier_account_id &&
        r.carrier_code === option.carrier_code
    );
    const live = result?.options.find(
      (o) => o.service_code === option.service_code && o.total_fee_vnd === option.total_fee_vnd
    );
    const normalized = live?.normalized;
    const facts = { ...live, ...option };
    const fetchedAt = facts.fetched_at ?? normalized?.received_at;
    return {
      ...facts,
      handoff: fetchedAt ? facts.handoff : undefined,
      fetchedAt,
      normalized,
      key: JSON.stringify([option.carrier_account_id, option.service_code]),
    };
  });
}
export type QuoteRow = ReturnType<typeof mapRows>[number];

export const filters = {
  ALL: 'Tất cả',
  PICKUP: 'Hãng tới lấy',
  DROPOFF: 'Tự mang ra bưu cục',
} as const;

export function expired(row: QuoteRow, now: number) {
  return (
    row.normalized?.state === 'EXPIRED' ||
    (row.expires_at !== null && !(Date.parse(row.expires_at) > now))
  );
}

export function selectedHandoff(row: QuoteRow, filter: Filter): Handoff | 'UNKNOWN' {
  if (filter !== 'ALL') return filter;
  if (row.handoff?.pickup.status === 'CONFIRMED') return 'PICKUP';
  if (row.handoff?.dropoff.status === 'CONFIRMED') return 'DROPOFF';
  return 'UNKNOWN';
}

export function draftLink(row: QuoteRow, filter: Filter, draftId: string) {
  const handoff = selectedHandoff(row, filter);
  const params = new URLSearchParams({
    carrier_account_id: row.carrier_account_id,
    service_code: row.service_code,
    handoff: handoff === 'UNKNOWN' ? 'any' : handoff.toLowerCase(),
  });
  if (row.fetchedAt) params.set('compared_at', row.fetchedAt);
  const path = draftId && isUuid(draftId) ? '/shipment-drafts/' + draftId : '/orders/new';
  return path + '?' + params;
}
