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
  const countVersion = useRef(0);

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
    const count = ++countVersion.current;
    const load = async () => {
      const base = { filters, reload, items: [], nextCursor: null, unreadCount: null };
      try {
        const [page, unreadCount, profile] = await Promise.all([
          fetchNotifications(token, filters, null, abort.signal),
          fetchUnreadCount(token, abort.signal),
          fetchRecipientProfile(token, abort.signal).catch(() => null),
        ]);
        if (abort.signal.aborted) return;
        setLoaded((prev) => ({
          ...base,
          items: page.items,
          nextCursor: page.next_cursor,
          unreadCount: count === countVersion.current ? unreadCount : (prev?.unreadCount ?? null),
          profile,
          error: null,
        }));
      } catch (error) {
        if (abort.signal.aborted) return;
        setLoaded({ ...base, profile: null, error: toApiError(error) });
      }
    };
    void load();
    return () => abort.abort();
  }, [token, filters, reload]);

  const refreshCount = useCallback(async () => {
    const version = ++countVersion.current;
    const unreadCount = await fetchUnreadCount(token).catch(() => null);
    if (!mounted.current || version !== countVersion.current) return;
    setLoaded((prev) => prev && { ...prev, unreadCount });
  }, [token]);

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
      await refreshCount();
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
  const denied = [loaded?.error, actionError].find(
    (error) => error?.kind === 'unauthenticated' || error?.kind === 'forbidden'
  );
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
      setActionError(null);
      setReload((value) => value + 1);
    },
    markRead,
    markAllRead,
    loadMore,
  };
}
