'use client';

import { useCallback, useEffect, useLayoutEffect, useRef, useSyncExternalStore } from 'react';
import {
  attachDraft,
  enterDraft,
  flushDraft,
  getServerDraftSnapshot,
  leaveDraft,
  ownedDraft,
  pauseDraft,
  subscribeDraft,
  type DraftOwner,
} from './draft-store';

let holders = 0;

/**
 * The support form's text and its server draft (FEAT-COM-08 B). The text lives in draft-store
 * memory, so the AppShell remount on sign-out keeps it; it is autosaved after typing pauses and
 * before the page is left or hidden.
 */
export function useSupportDraft(
  owner: DraftOwner | null,
  onSignedOut: () => void,
  frozen: boolean
) {
  const token = owner?.token ?? null;
  const merchantId = owner?.merchantId ?? null;
  const userId = owner?.userId ?? null;
  // Checked during render: the store takes the new owner only in the effect below (D8).
  const read = useCallback(() => ownedDraft(merchantId, userId), [merchantId, userId]);
  const snapshot = useSyncExternalStore(subscribeDraft, read, getServerDraftSnapshot);

  useLayoutEffect(() => {
    holders += 1;
    enterDraft();
    return () => {
      holders -= 1;
      flushDraft(false);
      // A remount releases and takes the draft in one commit; only a real leave finds no holder.
      // Leaving never erases unsent text: it is forgotten only once the server holds it.
      setTimeout(() => {
        if (holders === 0) leaveDraft();
      }, 0);
    };
  }, []);

  // AuthContext recreates logout on render. Refresh the handler without reattaching the draft.
  const signOutRef = useRef(onSignedOut);
  useLayoutEffect(() => {
    signOutRef.current = onSignedOut;
  }, [onSignedOut]);

  useEffect(() => {
    attachDraft(token && merchantId && userId ? { token, merchantId, userId } : null, () =>
      signOutRef.current()
    );
  }, [token, merchantId, userId]);

  useEffect(() => pauseDraft(frozen), [frozen]);

  useEffect(() => {
    const hide = () => {
      if (document.visibilityState === 'hidden') flushDraft(true);
    };
    const leave = () => flushDraft(true);
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('pagehide', leave);
    return () => {
      document.removeEventListener('visibilitychange', hide);
      window.removeEventListener('pagehide', leave);
    };
  }, []);

  return snapshot;
}
