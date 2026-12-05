'use client';

import { useCallback, useState } from 'react';
import type { LedgerSession } from '@/features/cod-ledger/session-end';
import { useSessionRequest } from '@/features/cod-ledger/useSessionRequest';
import { fetchCodDashboard, type DashboardQuery } from './cod-dashboard-api';

const DEFAULT_QUERY: DashboardQuery = { from: '', to: '', carrier: '' };

/**
 * Server state for the Batch/COD dashboard. The first query sends no window so the server's
 * default applies (D10); each apply, reset or retry is a new query object, handled as the COD
 * ledger's requests are (aborts, 401 reporting, sign-in generations).
 */
export function useCodDashboard(
  token: string,
  onSessionInvalid: (session: LedgerSession, correlationId: string | null) => void
) {
  const [query, setQuery] = useState<DashboardQuery>(DEFAULT_QUERY);
  const { loading, data, failure } = useSessionRequest(
    token,
    query,
    fetchCodDashboard,
    onSessionInvalid
  );
  const apply = useCallback((next: DashboardQuery) => setQuery({ ...next }), []);
  const reset = useCallback(() => setQuery({ ...DEFAULT_QUERY }), []);
  const retry = useCallback(() => setQuery((previous) => ({ ...previous })), []);
  return { query, apply, reset, retry, loading, data, failure };
}
