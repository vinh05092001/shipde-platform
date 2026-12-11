'use client';

import { useEffect, useState } from 'react';
import type { SessionInvalid } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession, isCurrentSession } from '@/features/cod-ledger/session-end';
import { listBankReferenceMatches } from '@/features/bank-reference-matches/bank-reference-matches-api';
import {
  listBankStatementImportLines,
  listBankStatementImports,
} from '@/features/bank-statements/bank-statements-api';
import { BatchReadError } from '@/features/settlement-batches/batch-api';
import { BankAllocationError, fetchBankAllocations } from './bank-allocations-api';

export type PickerContext = { token: string; onSessionInvalid: SessionInvalid };
export type BankChoice = {
  id: string;
  reference: string | null;
  postedAt: string | null;
  amount: number;
  remaining: number;
  exact: { account: string; ref: string } | null;
};
export type Choice = { id: string; label: string };
type Read<T> = { key: string; value: T } | { key: string; error: string; reference: string | null };
const UUID = /[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}/gi;
export const businessLabel = (value: string) => value.replace(UUID, 'Mã kỹ thuật');
export const defaultAllocationAmount = (line: number | null, batch: number | null) => {
  if (line === null || batch === null) return '';
  const amount = Math.min(line, batch);
  return Number.isSafeInteger(amount) && amount > 0 ? String(amount) : '';
};

class PickerReadError extends Error {
  constructor(
    readonly kind: string,
    readonly correlationId: string | null
  ) {
    super(kind);
  }
}

function unwrap<T>(
  result: { ok: true; data: T } | { ok: false; kind: string; correlationId: string | null }
): T {
  if (result.ok) return result.data;
  throw new PickerReadError(result.kind, result.correlationId);
}

export function usePickerRead<T>(
  { token, onSessionInvalid }: PickerContext,
  key: string | null,
  load: (signal: AbortSignal) => Promise<T>
) {
  const [attempt, retry] = useState(0);
  const requestKey = JSON.stringify([token, key, attempt]);
  const [answer, setAnswer] = useState<Read<T> | null>(null);
  useEffect(() => {
    if (key === null) return;
    const ctrl = new AbortController();
    const session = beginLedgerSession(token);
    const current = () => !ctrl.signal.aborted && isCurrentSession(session);
    void load(ctrl.signal).then(
      (value) => {
        if (current()) setAnswer({ key: requestKey, value });
      },
      (error: unknown) => {
        if (!current()) return;
        const known =
          error instanceof PickerReadError ||
          error instanceof BankAllocationError ||
          error instanceof BatchReadError;
        const kind = known ? error.kind : null;
        const reference = known ? error.correlationId : null;
        if (kind === 'session' || kind === 'stale-session' || kind === 'unauthorized') {
          onSessionInvalid(session, reference);
          return;
        }
        setAnswer({
          key: requestKey,
          reference,
          error:
            kind === 'forbidden'
              ? 'Bạn chưa có quyền xem danh sách này.'
              : 'Chưa tải được dữ liệu. Hãy thử lại.',
        });
      }
    );
    return () => ctrl.abort();
  }, [key, load, onSessionInvalid, requestKey, token]);
  return { answer: answer?.key === requestKey ? answer : null, retry: () => retry((n) => n + 1) };
}

export async function statementPage(token: string, cursor: string | null, signal: AbortSignal) {
  const data = unwrap(await listBankStatementImports(token, { cursor, limit: 50 }, signal));
  return {
    next: data.next_cursor,
    options: data.items
      .filter((i) => i.status === 'STAGED')
      .map((i) => ({
        id: i.id,
        label: `${businessLabel(i.file_name)} · Lần nhập ${i.revision}`,
      })),
  };
}

export async function bankChoices(
  token: string,
  importId: string,
  cursor: string | null,
  creation: boolean,
  signal: AbortSignal
) {
  const [pageResult, matchResult] = await Promise.all([
    listBankStatementImportLines(
      token,
      importId,
      { direction: 'CREDIT', cursor, limit: 20 },
      signal
    ),
    listBankReferenceMatches(token, { mode: 'import', importId }, signal),
  ]);
  const page = unwrap(pageResult);
  const links = unwrap(matchResult);
  if (page.import_id !== importId) throw new PickerReadError('invalid', null);
  const candidates = page.items.flatMap((line) => {
    if (line.direction !== 'CREDIT' || line.status === 'ERROR' || line.is_duplicate) return [];
    const joined = links.items.filter(
      (l) =>
        l.import_id === importId &&
        l.row_number === line.row_number &&
        l.transaction_id === line.transaction_id
    );
    const ids = new Set(joined.map((link) => link.bank_line_id));
    if (ids.size !== 1) return [];
    const [id] = ids;
    const exact = joined.filter((l) => l.match_kind === 'EXACT_REFERENCE');
    return [
      {
        line,
        id,
        exact:
          !links.has_more && exact.length === 1
            ? { account: exact[0].carrier_account_id, ref: exact[0].batch_ref }
            : null,
      },
    ];
  });
  const choices: BankChoice[] = [];
  for (let i = 0; i < candidates.length; i += 4) {
    signal.throwIfAborted();
    const group = await Promise.all(
      candidates.slice(i, i + 4).map(async ({ line, id, exact }) => {
        const totals = (await fetchBankAllocations({ mode: 'line', bankLineId: id }, signal)).list
          .line;
        if (!totals || totals.bank_line_id !== id || totals.transaction_id !== line.transaction_id)
          throw new PickerReadError('invalid', null);
        return {
          id,
          reference: line.transaction_id,
          postedAt: line.posted_at,
          amount: totals.amount_vnd,
          remaining: totals.remaining_vnd,
          exact,
        };
      })
    );
    choices.push(...group.filter((choice) => !creation || choice.remaining > 0));
  }
  return {
    choices,
    next: page.next_cursor,
    truncated: links.has_more,
    unresolved: page.items.some(
      (line) =>
        line.direction === 'CREDIT' &&
        line.status !== 'ERROR' &&
        !line.is_duplicate &&
        !candidates.some((known) => known.line.row_number === line.row_number)
    ),
  };
}
/** The staged batch's true allocatable net can differ from the carrier's reported amount. */
export async function readSelectedBatch(
  carrierAccountId: string,
  batchRef: string,
  signal: AbortSignal
) {
  const { list } = await fetchBankAllocations(
    { mode: 'batch', carrierAccountId, batchRef },
    signal
  );
  if (list.pending_statement_import_id && !list.batch) return null;
  if (
    !list.batch ||
    list.batch.carrier_account_id !== carrierAccountId ||
    list.batch.batch_ref !== batchRef
  )
    throw new BankAllocationError('invalid', null);
  return list.batch.remaining_vnd;
}
