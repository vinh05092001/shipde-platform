import { useCallback, useEffect, useState } from 'react';
import {
  ownerChangeIn,
  ownerEpoch,
  screenOwner,
  sessionRequest,
  stillOwns,
} from '../claim-policies/session-request';
import { correlationOf } from '../claim-tracking/tracking-api';
import type { SessionInvalid } from '../cod-ledger/SessionScreen';
import { beginLedgerSession } from '../cod-ledger/session-end';
import { type Assignee, decodeAssignees } from '../exceptions/people-api';
import { decodeList, decodeSummary } from './queue';

type Read<T> =
  | { kind: 'loading' }
  | { kind: 'error'; reference: string }
  | { kind: 'loaded'; data: T };
type ReadRequest = (path: string, signal: AbortSignal) => ReturnType<typeof sessionRequest>;

function useRead<T>(
  path: string,
  read: ReadRequest,
  decode: (body: unknown) => T | null,
  revision: number
) {
  const [result, setResult] = useState<{ path: string; revision: number; value: Read<T> }>();
  useEffect(() => {
    const controller = new AbortController();
    const finish = (value: Read<T>) => {
      if (!controller.signal.aborted) setResult({ path, revision, value });
    };
    read(path, controller.signal)
      .then((answer) => {
        if (controller.signal.aborted || answer.outcome !== 'answered' || answer.status === 403)
          return;
        const data = answer.status === 200 ? decode(answer.body) : null;
        finish(
          data ? { kind: 'loaded', data } : { kind: 'error', reference: correlationOf(answer, '') }
        );
      })
      .catch(() => finish({ kind: 'error', reference: '' }));
    return () => controller.abort();
  }, [path, read, decode, revision]);
  return result?.path === path && result.revision === revision
    ? result.value
    : ({ kind: 'loading' } as const);
}

export function useClaimQueue(
  token: string,
  onSessionInvalid: SessionInvalid,
  paths: { list: string; summary: string }
) {
  const [owner] = useState(() => screenOwner(token));
  const [epoch] = useState(ownerEpoch);
  const [gate, setGate] = useState<'forbidden' | 'replaced' | null>(null);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const changed = (event: StorageEvent) => {
      if (ownerChangeIn(event)) setGate('replaced');
    };
    window.addEventListener('storage', changed);
    return () => window.removeEventListener('storage', changed);
  }, []);

  const read = useCallback<ReadRequest>(
    async (path, signal) => {
      const session = beginLedgerSession(token);
      const answer = await sessionRequest(stillOwns(owner, epoch) ? owner : null, path, {
        signal,
        onStatus(status, reference) {
          if (status === 403) setGate('forbidden');
          if (status === 401) onSessionInvalid(session, reference);
        },
      });
      if (!signal.aborted && answer.outcome === 'replaced') setGate('replaced');
      return answer;
    },
    [owner, epoch, token, onSessionInvalid]
  );

  const list = useRead(paths.list, read, decodeList, revision);
  const summary = useRead(paths.summary, read, decodeSummary, revision);
  const [assignees, setAssignees] = useState<Assignee[] | null>(null);
  const canReadAssignees = !gate && list.kind === 'loaded' && summary.kind === 'loaded';
  useEffect(() => {
    if (assignees !== null || !canReadAssignees || !stillOwns(owner, epoch)) return;
    const controller = new AbortController();
    // Shared shop-scoped roster with the same tracking grant. Its failure must not hide the queue.
    sessionRequest(owner, '/api/v1/exceptions/assignees', { signal: controller.signal })
      .then((answer) => {
        if (controller.signal.aborted || !stillOwns(owner, epoch)) return;
        const people =
          answer.outcome === 'answered' && answer.status === 200
            ? decodeAssignees(answer.body)
            : null;
        setAssignees(people ?? []);
      })
      .catch(() => {
        if (!controller.signal.aborted && stillOwns(owner, epoch)) setAssignees([]);
      });
    return () => controller.abort();
  }, [assignees, canReadAssignees, owner, epoch]);
  return { list, summary, gate, assignees, retry: () => setRevision((n) => n + 1) };
}
