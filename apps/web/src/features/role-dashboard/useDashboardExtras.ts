'use client';

import { useCallback, useEffect, useState } from 'react';
import type { ShipmentListItem } from '@shipde/contracts';
import {
  COD_PERMISSION,
  type CodMismatch,
  ExtraReadError,
  fetchCodMismatch,
  fetchLatestShipments,
  fetchPickupsDue,
  LATEST_SHIPMENTS_PERMISSION,
  PICKUPS_PERMISSION,
  type PickupsDue,
} from './extras-api';

/** `off`: not permitted or refused, so nothing is shown and nothing is said about it. */
export type Extra<T> =
  | { phase: 'off' }
  | { phase: 'loading' }
  | { phase: 'ready'; value: T }
  | { phase: 'failed' };

export interface DashboardExtras {
  shipments: Extra<ShipmentListItem[]>;
  pickups: Extra<PickupsDue>;
  cod: Extra<CodMismatch>;
}

const OFF = { phase: 'off' } as const;
const LOADING = { phase: 'loading' } as const;

const FAILED = { phase: 'failed' } as const;

function useExtra<T>(
  enabled: boolean,
  run: (signal: AbortSignal) => Promise<T>,
  generation: string | null
): [Extra<T>, () => void] {
  const [retries, setRetries] = useState(0);
  // One read per dashboard answer (`generation`) and per retry; its answer is kept with its key,
  // so a newer read shows as loading until it answers and a late answer never replaces it.
  const key = enabled && generation !== null ? `${generation}#${retries}` : null;
  const [result, setResult] = useState<{ key: string; extra: Extra<T> } | null>(null);
  useEffect(() => {
    if (key === null) return;
    const controller = new AbortController();
    run(controller.signal).then(
      (value) => {
        if (!controller.signal.aborted) setResult({ key, extra: { phase: 'ready', value } });
      },
      (error: unknown) => {
        if (controller.signal.aborted) return;
        const hidden = error instanceof ExtraReadError && error.hidden;
        setResult({ key, extra: hidden ? OFF : FAILED });
      }
    );
    return () => controller.abort();
  }, [key, run]);
  const state: Extra<T> = key === null ? OFF : result?.key === key ? result.extra : LOADING;
  return [state, useCallback(() => setRetries((n) => n + 1), [])];
}

/**
 * D22: the overview's companion reads. They start once the dashboard answered (its business date
 * dates the pickups) and run again with every reload, each under its own shell permission.
 */
export function useDashboardExtras(
  token: string,
  permissions: readonly string[],
  businessDate: string | null,
  generation: string | null
) {
  const has = (code: string) => permissions.includes(code);
  const shipmentsRun = useCallback(
    (signal: AbortSignal) => fetchLatestShipments(token, signal),
    [token]
  );
  const pickupsRun = useCallback(
    (signal: AbortSignal) => fetchPickupsDue(token, businessDate ?? '', signal),
    [token, businessDate]
  );
  const codRun = useCallback((signal: AbortSignal) => fetchCodMismatch(token, signal), [token]);
  const [shipments, retryShipments] = useExtra(
    has(LATEST_SHIPMENTS_PERMISSION),
    shipmentsRun,
    generation
  );
  const [pickups, retryPickups] = useExtra(
    has(PICKUPS_PERMISSION) && businessDate !== null,
    pickupsRun,
    generation
  );
  const [cod, retryCod] = useExtra(has(COD_PERMISSION), codRun, generation);
  const extras: DashboardExtras = { shipments, pickups, cod };
  const retry = {
    shipments: retryShipments,
    todo: () => {
      if (pickups.phase === 'failed') retryPickups();
      if (cod.phase === 'failed') retryCod();
    },
  };
  return { extras, retry };
}
