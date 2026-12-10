'use client';

import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import type { CarrierStatementImport, CarrierStatementImportSummary } from '@shipde/contracts';
import { STATUS_TEXT } from './labels';
import { shortTime } from './read-labels';
import { ReadFailurePanel } from './ReadFailurePanel';
import { createReadSession } from './read-session';
import { StatementPromotionSection } from './StatementPromotionSection';
import { StatementResult } from './StatementResult';
import { isAccountId } from './statement-file';
import { getImport, listImports, type ReadFailure } from './statement-reads-api';
import { usePagedRead } from './use-paged-read';

type Opened =
  | { id: string; busy: true }
  | { id: string; busy: false; data: CarrierStatementImport; correlationId: string | null }
  | { id: string; busy: false; failure: ReadFailure };

/** The revision list of one account (D35): newest first, one row per import. */
export function ImportHistoryTable({
  items,
  onOpen,
}: {
  items: CarrierStatementImportSummary[];
  onOpen: (id: string) => void;
}) {
  return (
    <div className="overflow-x-auto">
      <table className="w-full text-sm">
        <caption className="text-left font-medium">Các bản đã nhập (mới nhất trước)</caption>
        <thead>
          <tr className="text-left text-(--text-secondary)">
            <th scope="col">Bản</th>
            <th scope="col">Trạng thái</th>
            <th scope="col">Tệp</th>
            <th scope="col">Thời điểm</th>
            <th scope="col">Dòng / lỗi / cảnh báo</th>
            <th scope="col">Số lô</th>
            <th scope="col">
              <span className="sr-only">Mở</span>
            </th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <tr key={item.id} data-testid="history-row">
              <th scope="row">{item.revision}</th>
              <td>
                <span className={STATUS_TEXT[item.status].badge}>
                  {STATUS_TEXT[item.status].label}
                </span>
              </td>
              <td className="break-all">
                {item.file_name} ({item.file_size_bytes} byte)
              </td>
              <td>{shortTime(item.created_at)}</td>
              <td>
                {item.line_count} / {item.error_line_count} / {item.warning_line_count}
              </td>
              <td>{item.batches.length}</td>
              <td>
                <button type="button" className="btn-secondary" onClick={() => onOpen(item.id)}>
                  Mở bản {item.revision}
                </button>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * SCR-IMPORT-01 statement history, Slice B2 (D34): an account's revisions and one import, read
 * through the A2 GETs only (lines are B2b). Mount with `key={token}` so a new sign-in starts empty.
 */
export function StatementHistory({ token, onSignIn }: { token: string; onSignIn: () => void }) {
  const inputId = useId();
  const sessionRef = useRef<ReturnType<typeof createReadSession> | null>(null);
  useEffect(() => {
    const active = createReadSession(token);
    sessionRef.current = active;
    return () => {
      active.end();
      sessionRef.current = null;
    };
  }, [token]);
  const session = useMemo<ReturnType<typeof createReadSession>>(
    () => ({
      end: () => sessionRef.current?.end(),
      run: (panel, read) => sessionRef.current?.run(panel, read) ?? Promise.resolve(null),
      drop: (panel) => sessionRef.current?.drop(panel),
    }),
    []
  );
  const list = usePagedRead<CarrierStatementImportSummary>(session, 'list');
  const [input, setInput] = useState('');
  const [account, setAccount] = useState<string | null>(null);
  const [opened, setOpened] = useState<Opened | null>(null);
  const [openDropped, setOpenDropped] = useState(false);
  const openSeq = useRef(0);
  // The import being opened: a repeated "Mở bản" for it never sends a second GET.
  const opening = useRef<string | null>(null);
  const valid = isAccountId(input);

  const start = (accountId: string) => {
    setAccount(accountId);
    setOpened(null);
    setOpenDropped(false);
    openSeq.current += 1;
    opening.current = null;
    session.drop('import');
    void list.load((t) => listImports(t, accountId, null), false);
  };
  const more = () => {
    const cursor = list.state.nextCursor;
    if (account && cursor) void list.load((t) => listImports(t, account, cursor), true);
  };
  const open = async (id: string) => {
    if (opening.current === id) return;
    opening.current = id;
    const mine = ++openSeq.current;
    setOpened({ id, busy: true });
    setOpenDropped(false);
    const result = await session.run('import', (t) => getImport(t, id));
    if (mine !== openSeq.current) return;
    opening.current = null;
    if (result === null) {
      setOpened(null);
      setOpenDropped(true);
      return;
    }
    setOpened(
      result.ok
        ? { id, busy: false, data: result.data, correlationId: result.correlationId }
        : { id, busy: false, failure: result }
    );
  };

  return (
    <section aria-labelledby="statement-history-heading" className="modern-card space-y-4 p-5">
      <h2 id="statement-history-heading" className="text-base font-semibold">
        Lịch sử bảng kê
      </h2>
      <form
        className="flex flex-col gap-3 sm:flex-row sm:items-end"
        onSubmit={(event) => {
          event.preventDefault();
          if (valid && !list.state.busy) start(input.trim().toLowerCase());
        }}
      >
        <div className="space-y-1 sm:flex-1">
          <label htmlFor={inputId} className="block text-sm font-medium">
            Mã tài khoản hãng
          </label>
          <input
            id={inputId}
            value={input}
            onChange={(event) => setInput(event.target.value)}
            aria-invalid={input !== '' && !valid}
            autoComplete="off"
            spellCheck={false}
            className="modern-input w-full font-mono"
          />
        </div>
        <button type="submit" className="btn-secondary" disabled={!valid || list.state.busy}>
          Xem lịch sử
        </button>
      </form>
      <div aria-live="polite" className="space-y-1 text-sm">
        {input !== '' && !valid && (
          <p data-testid="history-account-invalid">Mã tài khoản hãng không đúng định dạng.</p>
        )}
        {list.state.busy && <p role="status">Đang tải lịch sử…</p>}
        {(list.state.dropped || openDropped) && (
          <p data-testid="history-dropped">
            Phiên đăng nhập đã đổi. Tải lại trang để xem đúng phiên.
          </p>
        )}
      </div>
      {account &&
        !list.state.busy &&
        !list.state.failure &&
        list.state.items.length === 0 &&
        !list.state.dropped && (
          <p data-testid="history-empty" className="text-sm">
            Tài khoản này chưa có bảng kê nào được nhập.
          </p>
        )}
      {list.state.items.length > 0 && (
        <ImportHistoryTable items={list.state.items} onOpen={(id) => void open(id)} />
      )}
      {list.state.nextCursor && !list.state.busy && !list.state.failure && (
        <button type="button" className="btn-secondary" data-testid="history-more" onClick={more}>
          Xem thêm
        </button>
      )}
      {list.state.failure && (
        <ReadFailurePanel
          failure={list.state.failure}
          onRetry={list.retry}
          onRestart={() => account && start(account)}
          onSignIn={onSignIn}
        />
      )}
      {opened?.busy && <p role="status">Đang mở bảng kê…</p>}
      {opened && !opened.busy && 'failure' in opened && (
        <ReadFailurePanel
          failure={opened.failure}
          onRetry={() => void open(opened.id)}
          onSignIn={onSignIn}
        />
      )}
      {opened && !opened.busy && 'data' in opened && (
        <>
          <StatementResult
            data={opened.data}
            duplicate={false}
            correlationId={opened.correlationId}
          />
          <StatementPromotionSection
            key={`${opened.data.id}:${opened.data.revision}`}
            token={token}
            statement={opened.data}
            onSignIn={onSignIn}
            embedded
          />
        </>
      )}
    </section>
  );
}
