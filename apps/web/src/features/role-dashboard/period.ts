'use client';

import { useCallback, useSyncExternalStore } from 'react';

/**
 * Period chips for SCR-DASH-01. The dashboard API returns only today's and the last seven days'
 * order counts, so those are the only periods offered; 30 days needs an API change (follow-up).
 * Stored as `?period=7d`; the default (today) keeps the URL clean.
 */
export const PERIODS = ['today', '7d'] as const;
export type Period = (typeof PERIODS)[number];
export const DEFAULT_PERIOD: Period = 'today';
export const PERIOD_PARAM = 'period';
const URL_EVENT = 'shipde:urlchange';

export function parsePeriod(search: string): Period {
  const raw = new URLSearchParams(search).get(PERIOD_PARAM);
  return (PERIODS as readonly string[]).includes(raw ?? '') ? (raw as Period) : DEFAULT_PERIOD;
}

/** The current URL with `period` set (or removed for the default), keeping every other param. */
export function hrefWithPeriod(
  location: Pick<Location, 'pathname' | 'search' | 'hash'>,
  next: Period
) {
  const params = new URLSearchParams(location.search);
  if (next === DEFAULT_PERIOD) params.delete(PERIOD_PARAM);
  else params.set(PERIOD_PARAM, next);
  const query = params.toString();
  return `${location.pathname}${query ? `?${query}` : ''}${location.hash}`;
}

function subscribe(onChange: () => void) {
  window.addEventListener('popstate', onChange);
  window.addEventListener(URL_EVENT, onChange);
  return () => {
    window.removeEventListener('popstate', onChange);
    window.removeEventListener(URL_EVENT, onChange);
  };
}

/** Period read from and written to the URL; each change is a history entry, so Back undoes it. */
export function usePeriodParam(): [Period, (next: Period) => void] {
  const period = useSyncExternalStore(
    subscribe,
    () => parsePeriod(window.location.search),
    () => DEFAULT_PERIOD
  );
  const setPeriod = useCallback((next: Period) => {
    if (next === parsePeriod(window.location.search)) return;
    window.history.pushState(null, '', hrefWithPeriod(window.location, next));
    window.dispatchEvent(new Event(URL_EVENT));
  }, []);
  return [period, setPeriod];
}
