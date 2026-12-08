import { useCallback, useRef, useState } from 'react';
import type { Panel, createReadSession } from './read-session';
import type { Page, ReadFailure, ReadResult } from './statement-reads-api';

type ReadSession = ReturnType<typeof createReadSession>;
type PageRead<T> = (token: string) => Promise<ReadResult<Page<T>>>;

export interface PagedState<T> {
  items: T[];
  nextCursor: string | null;
  busy: boolean;
  failure: ReadFailure | null;
  /** The answer was dropped because the session changed (D37). */
  dropped: boolean;
}
const EMPTY = { items: [], nextCursor: null, busy: false, failure: null, dropped: false };

/**
 * One paged panel (D35, D36): `load(read, false)` starts over, `load(read, true)` appends the next
 * page. Only the panel's newest read is applied; `retry` repeats the last read exactly.
 */
export function usePagedRead<T>(session: ReadSession, panel: Panel) {
  const [state, setState] = useState<PagedState<T>>(EMPTY);
  const seq = useRef(0);
  const last = useRef<{ read: PageRead<T>; append: boolean } | null>(null);
  // A next-page read already in flight: a repeated "Xem thêm" never sends a second GET.
  const pending = useRef(false);

  const load = useCallback(
    async (read: PageRead<T>, append: boolean) => {
      if (append && pending.current) return;
      pending.current = true;
      const mine = ++seq.current;
      last.current = { read, append };
      setState((s) => ({ ...(append ? s : EMPTY), busy: true, failure: null, dropped: false }));
      const result = await session.run(panel, read);
      if (mine !== seq.current) return;
      pending.current = false;
      if (result === null) setState((s) => ({ ...s, busy: false, dropped: true }));
      else if (!result.ok) setState((s) => ({ ...s, busy: false, failure: result }));
      else
        setState((s) => ({
          items: append ? [...s.items, ...result.data.items] : result.data.items,
          nextCursor: result.data.nextCursor,
          busy: false,
          failure: null,
          dropped: false,
        }));
    },
    [session, panel]
  );

  const retry = useCallback(() => {
    if (last.current) void load(last.current.read, last.current.append);
  }, [load]);

  const reset = useCallback(() => {
    seq.current += 1;
    pending.current = false;
    session.drop(panel);
    last.current = null;
    setState(EMPTY);
  }, [session, panel]);

  return { state, load, retry, reset };
}
