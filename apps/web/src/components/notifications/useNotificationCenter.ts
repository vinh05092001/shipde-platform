'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { NotificationItemDto } from '@shipde/contracts';
import {
  NotificationApiError,
  fetchNotifications,
  fetchRecipientProfile,
  fetchUnreadCount,
  markAllNotificationsRead,
  markNotificationRead,
  type NotificationFilters,
  type RecipientProfile,
} from './notifications-api';

export const NO_FILTERS: NotificationFilters = { unreadOnly: false, severity: '', eventType: '' };

interface Loaded {
  /** The filters this answer belongs to; an answer for other filters is never shown. */
  filters: NotificationFilters;
  reload: number;
  items: NotificationItemDto[];
  nextCursor: string | null;
  unreadCount: number | null;
  /** null when the profile could not be loaded. */
  profile: RecipientProfile | null;
  error: NotificationApiError | null;
}

export function toApiError(error: unknown): NotificationApiError {
  return error instanceof NotificationApiError
    ? error
    : new NotificationApiError('unavailable', 'Đã xảy ra lỗi ngoài dự kiến.');
}

export const isDenied = (error: NotificationApiError | null | undefined) =>
  error?.kind === 'unauthenticated' || error?.kind === 'forbidden';

/** The profile is optional when it fails to load, but a refusal still hides the screen. */
export function nullUnlessDenied(caught: unknown): null {
  const error = toApiError(caught);
  if (isDenied(error)) throw error;
  return null;
}

/**
 * Server state for the notification center. Read state and the unread count always come from the API.
 * Mount with `key={token}`: a new session or tenant then starts empty, and old answers are dropped.
 */
export function useNotificationCenter(token: string) {
  const [filters, setFilters] = useState<NotificationFilters>(NO_FILTERS);
  const [reload, setReload] = useState(0);
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [actionError, setActionError] = useState<NotificationApiError | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const mounted = useRef(true);
  /** Only the newest list or count answer may be used. */
  const listVersion = useRef(0);

  useEffect(() => {
    mounted.current = true;
    const refresh = () => setReload((value) => value + 1);
    window.addEventListener('online', refresh);
    return () => {
      mounted.current = false;
      window.removeEventListener('online', refresh);
    };
  }, []);

  useEffect(() => {
    const abort = new AbortController();
    listVersion.current += 1;
    const load = async () => {
      const base = { filters, reload, items: [], nextCursor: null, unreadCount: null };
      try {
        const [page, unreadCount, profile] = await Promise.all([
          fetchNotifications(token, filters, null, abort.signal),
          fetchUnreadCount(token, abort.signal),
          fetchRecipientProfile(token, abort.signal).catch(nullUnlessDenied),
        ]);
        if (abort.signal.aborted) return;
        setLoaded({
          ...base,
          items: page.items,
          nextCursor: page.next_cursor,
          unreadCount,
          profile,
          error: null,
        });
      } catch (error) {
        if (abort.signal.aborted) return;
        setLoaded({ ...base, profile: null, error: toApiError(error) });
      }
    };
    void load();
    return () => abort.abort();
  }, [token, filters, reload]);

  const run = useCallback(
    async (id: string, action: () => Promise<void>) => {
      if (busy) return;
      setBusy(id);
      setActionError(null);
      setAnnouncement('');
      try {
        await action();
      } catch (error) {
        if (mounted.current) setActionError(toApiError(error));
      } finally {
        if (mounted.current) setBusy(null);
      }
    },
    [busy]
  );

  const markRead = (id: string) =>
    run(id, async () => {
      const committed = await markNotificationRead(token, id);
      if (!mounted.current) return;
      setLoaded(
        (prev) =>
          prev && {
            ...prev,
            items: prev.items.map((item) =>
              item.id === committed.id
                ? { ...item, read_at: committed.read_at, status: committed.status }
                : item
            ),
          }
      );
      setAnnouncement('Đã đánh dấu thông báo là đã đọc.');
      // Reload the page and the count together. This also drops a list answer that was requested
      // before the change, and removes the row from an unread-only list.
      setReload((value) => value + 1);
    });

  const markAllRead = () =>
    run('read-all', async () => {
      await markAllNotificationsRead(token);
      if (!mounted.current) return;
      setAnnouncement('Đã đánh dấu tất cả thông báo là đã đọc.');
      setReload((value) => value + 1);
    });

  const loadMore = () =>
    run('load-more', async () => {
      if (!loaded?.nextCursor) return;
      const version = listVersion.current;
      const page = await fetchNotifications(token, loaded.filters, loaded.nextCursor);
      if (!mounted.current || version !== listVersion.current) return;
      setLoaded((prev) => {
        if (!prev) return prev;
        const known = new Set(prev.items.map((item) => item.id));
        return {
          ...prev,
          items: [...prev.items, ...page.items.filter((item) => !known.has(item.id))],
          nextCursor: page.next_cursor,
        };
      });
      setAnnouncement(`Đã tải thêm ${page.items.length} thông báo.`);
    });

  // A session that stops working during an action also removes the content already on screen.
  const denied = [loaded?.error, actionError].find(isDenied);
  return {
    filters,
    setFilters,
    current: loaded && loaded.filters === filters ? loaded : null,
    refreshing: loaded?.filters !== filters || loaded?.reload !== reload,
    denied: denied ?? null,
    actionError,
    announcement,
    busy,
    retry: () => {
      // Rows loaded before a refusal stay hidden until a new load is allowed.
      if (denied) setLoaded(null);
      setActionError(null);
      setReload((value) => value + 1);
    },
    markRead,
    markAllRead,
    loadMore,
  };
}
