'use client';

import { useEffect, useRef, useState } from 'react';
import { DraftError, fetchDraft, type ShipmentDraft } from '../shipment-drafts/draft-api';
import { fetchRecoveryPlan, RecoveryError } from '../shipment-recovery/api';
import type { ShipmentRecoveryAccount } from '@shipde/contracts';

export type LoadFailure = 'expired' | 'forbidden' | 'not_found' | 'unavailable';
export interface LinkContext {
  version: number;
  status: ShipmentDraft['status'];
  accounts: ShipmentRecoveryAccount[];
}
export type LoadState =
  | { phase: 'loading'; last: LinkContext | null }
  | { phase: 'ready'; context: LinkContext }
  | { phase: 'failed'; kind: LoadFailure; correlationId: string | null };

const requestId = () =>
  `web-${Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('')}`;

/** Both reads' failures in the screen's own terms; anything unrecognised is `unavailable`. */
function loadFailure(caught: unknown): { kind: LoadFailure; correlationId: string | null } {
  if (caught instanceof RecoveryError) return caught;
  if (caught instanceof DraftError) {
    const kind = caught.kind === 'unauthenticated' ? 'expired' : caught.kind;
    const known = kind === 'expired' || kind === 'forbidden' || kind === 'not_found';
    return { kind: known ? kind : 'unavailable', correlationId: caught.correlationId };
  }
  return { kind: 'unavailable', correlationId: null };
}

/**
 * The draft's current version and status (getShipmentDraft) and the accounts the link may use
 * (getShipmentDraftRecovery accounts, the D4 rule), read together (D10b). `attempt` re-reads;
 * the last context stays on screen while a re-read is pending.
 */
export function useLinkContext(
  token: string,
  draftId: string,
  attempt: number,
  onStatus: (kind: 'expired' | 'forbidden') => void
): LoadState {
  const key = `${token}|${draftId}|${attempt}`;
  const [result, setResult] = useState<{ key: string; state: LoadState } | null>(null);
  const [last, setLast] = useState<LinkContext | null>(null);
  const report = useRef(onStatus);
  useEffect(() => {
    report.current = onStatus;
  }, [onStatus]);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const draftStatus = (status: number) => {
      if (status === 401) report.current('expired');
      if (status === 403) report.current('forbidden');
    };
    const planStatus = (kind: RecoveryError['kind']) => {
      if (kind === 'expired' || kind === 'forbidden') report.current(kind);
    };
    Promise.all([
      fetchDraft(token, draftId, signal, draftStatus),
      fetchRecoveryPlan(token, draftId, requestId(), planStatus, signal),
    ]).then(
      ([draft, { plan }]) => {
        if (signal.aborted) return;
        const context = { version: draft.version, status: draft.status, accounts: plan.accounts };
        setLast(context);
        setResult({ key, state: { phase: 'ready', context } });
      },
      (caught: unknown) => {
        if (!signal.aborted) setResult({ key, state: { phase: 'failed', ...loadFailure(caught) } });
      }
    );
    return () => controller.abort();
  }, [key, token, draftId]);

  // A re-read keeps the last context on screen while it is pending.
  return result?.key === key ? result.state : { phase: 'loading', last };
}
