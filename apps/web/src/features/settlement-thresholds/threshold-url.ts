import { isUuid } from '@/features/cod-ledger/cod-ledger-api';
import { isValidCalendarDate } from './settlement-thresholds-api';

/**
 * URL parameters: the version list filter (sent to the API as `carrier_account_id`) and the
 * effective lookup (account and day). Invalid values open as empty; other parameters are kept.
 */
export const LIST_PARAM = 'carrier_account_id';
export const LOOKUP_ACCOUNT_PARAM = 'effective_account_id';
export const LOOKUP_DATE_PARAM = 'effective_on';
export const DEFAULT_LOOKUP_DATE = '2026-12-06';

export function urlState(search: string) {
  const params = new URLSearchParams(search);
  const uuid = (key: string) => {
    const value = params.get(key)?.trim() ?? '';
    return isUuid(value) ? value : '';
  };
  const day = params.get(LOOKUP_DATE_PARAM)?.trim() ?? '';
  return {
    account: uuid(LIST_PARAM),
    lookupAccount: uuid(LOOKUP_ACCOUNT_PARAM),
    lookupDate: isValidCalendarDate(day) ? day : '',
  };
}

/** Pushes one history entry with `values` set (empty ones removed), keeping other parameters. */
export function pushUrl(values: Record<string, string>) {
  const url = new URL(window.location.href);
  for (const [key, value] of Object.entries(values)) {
    if (value) url.searchParams.set(key, value);
    else url.searchParams.delete(key);
  }
  if (url.href !== window.location.href) window.history.pushState(null, '', url);
}
