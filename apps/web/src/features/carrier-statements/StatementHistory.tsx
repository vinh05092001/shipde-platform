'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { CarrierStatementImport, CarrierStatementImportSummary } from '@shipde/contracts';
import {
  CarrierAccountField,
  useCarrierAccountOptions,
} from '@/features/carriers/accounts/CarrierAccountPicker';
import { OPTIONS_PAGE_SIZE } from '@/features/carriers/accounts/options-api';
import { SectionCard } from '@/components/ui/SectionCard';
import { FilterBar, type FilterField } from '@/components/ui/FilterBar';
import { StatusBadge } from '@/components/ui/StatusBadge';
import { EmptyState } from '@/components/ui/EmptyState';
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
    <div className="min-w-0">
      <table className="block w-full text-sm lg:table">
        <caption className="sr-only">Các bản đã nhập (mới nhất trước)</caption>
        <thead className="sr-only bg-(--bg-subtle) text-left text-(--text-secondary) lg:not-sr-only lg:table-header-group">
          <tr>
            {[
              'Bản',
              'Tệp bảng kê',
              'Trạng thái',
              'Thời điểm',
              'Dòng / lỗi / cảnh báo',
              'Số lô',
              'Thao tác',
            ].map((title) => (
              <th key={title} scope="col" className="px-3 py-2 font-medium">
                {title}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="block divide-y divide-(--border-subtle) lg:table-row-group">
          {items.map((item) => (
            <tr
              key={item.id}
              data-testid="history-row"
              className="grid min-w-0 grid-cols-2 items-center gap-2 py-3 lg:table-row lg:[&>*]:px-3 lg:[&>*]:py-2"
            >
              <th scope="row" className="text-left tabular-nums">
                <span className="lg:sr-only">Bản </span>
                {item.revision}
              </th>
              <td className="col-span-2 min-w-0 break-all lg:max-w-xs">
                {item.file_name}{' '}
                <span className="block text-xs text-(--text-secondary)">
                  {item.file_size_bytes} byte
                </span>
              </td>
              <td className="col-start-2 row-start-1 justify-self-end">
                <StatusBadge
                  tone={item.status === 'BLOCKED' ? 'risk' : 'ok'}
                  label={STATUS_TEXT[item.status].label}
                />
              </td>
              <td className="col-span-2 tabular-nums">
                <time dateTime={item.created_at}>{shortTime(item.created_at)}</time>
              </td>
              <td className="tabular-nums">
                <span className="block text-xs text-(--text-secondary) lg:hidden">
                  Dòng / lỗi / cảnh báo
                </span>
                {item.line_count} / {item.error_line_count} / {item.warning_line_count}
              </td>
              <td className="tabular-nums">
                <span className="block text-xs text-(--text-secondary) lg:hidden">Số lô</span>
                {item.batches.length}
              </td>
              <td className="col-span-2 text-right">
                <button
                  type="button"
                  className="btn-secondary whitespace-nowrap"
                  onClick={() => onOpen(item.id)}
                >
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
  const accounts = useCarrierAccountOptions(token);
  const [enterCode, setEnterCode] = useState(false);
  const manual = enterCode || (accounts.kind !== 'ok' && accounts.kind !== 'loading');
  const [status, setStatus] = useState('');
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
  const [account, setAccount] = useState('');
  const [opened, setOpened] = useState<Opened | null>(null);
  const [openDropped, setOpenDropped] = useState(false);
  const openSeq = useRef(0);
  // The import being opened: a repeated "Mở bản" for it never sends a second GET.
  const opening = useRef<string | null>(null);
  const valid = isAccountId(input);

  const start = (accountId: string) => {
    setStatus('');
    setAccount(accountId);
    setOpened(null);
    setOpenDropped(false);
    openSeq.current += 1;
    opening.current = null;
    session.drop('import');
    if (accountId) void list.load((t) => listImports(t, accountId, null), false);
    else list.reset();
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

  const rows = list.state.items;
  const visible = rows.filter((item) => !status || item.status === status);
  const fields: FilterField[] = [];
  if (rows.length)
    fields.push({
      id: 'status',
      kind: 'segments',
      label: 'Trạng thái các bản đã tải',
      value: status,
      options: [
        { value: '', label: 'Tất cả', count: rows.length },
        ...(['STAGED', 'BLOCKED'] as const).map((value) => ({
          value,
          label: STATUS_TEXT[value].label,
          count: rows.filter((row) => row.status === value).length,
        })),
      ],
    });
  fields.push({
    id: 'account',
    kind: 'select',
    label: 'Tài khoản hãng',
    value: input,
    appliedValue: account,
    options:
      accounts.kind === 'ok' && !manual
        ? accounts.options.map(({ id, label }) => ({ value: id, label }))
        : [{ value: account, label: 'Tài khoản đã nhập' }],
    renderControl: (id) =>
      enterCode ? (
        <input
          id={id}
          className="modern-input font-mono"
          autoComplete="off"
          spellCheck={false}
          value={input}
          aria-invalid={input !== '' && !valid}
          onChange={(event) => setInput(event.target.value)}
        />
      ) : (
        <CarrierAccountField
          discloseReference
          id={id}
          state={accounts}
          value={input}
          invalid={input !== '' && !valid}
          onChange={(value) => {
            setInput(value);
            if (accounts.kind === 'ok') start(value);
          }}
        />
      ),
  });
  const clear = () => {
    setInput('');
    start('');
  };
  const changeStatus = (value: string) => {
    setStatus(value);
    if (opened && value && !rows.some((row) => row.id === opened.id && row.status === value)) {
      openSeq.current += 1;
      opening.current = null;
      session.drop('import');
      setOpened(null);
    }
  };
  return (
    <SectionCard
      title="Lịch sử bảng kê"
      description="Chọn tài khoản để xem các bản nhập từ mới đến cũ. Số đếm theo trạng thái tính trên các bản đã tải."
    >
      <div className="space-y-3">
        <FilterBar
          label="Lọc lịch sử bảng kê"
          idPrefix="statement-history"
          fields={fields}
          onChange={(id, value) => (id === 'status' ? changeStatus(value) : clear())}
          onClear={clear}
          onSubmit={() => {
            if (manual && valid && !list.state.busy) start(input.trim().toLowerCase());
          }}
          trailing={
            <>
              {accounts.kind === 'ok' && accounts.options.length === OPTIONS_PAGE_SIZE && (
                <button
                  type="button"
                  className="btn-secondary"
                  onClick={() => {
                    clear();
                    setEnterCode(!enterCode);
                  }}
                >
                  {enterCode ? 'Chọn từ danh sách' : 'Nhập mã tài khoản khác'}
                </button>
              )}
              {manual && (
                <button
                  type="submit"
                  className="btn-secondary"
                  disabled={!valid || list.state.busy}
                >
                  Xem lịch sử
                </button>
              )}
            </>
          }
        />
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
            <EmptyState
              variant="plain"
              testId="history-empty"
              title="Chưa có bảng kê"
              description="Chọn tệp CSV để nhập bảng kê đầu tiên cho tài khoản này."
              action={
                <a className="btn-secondary" href="#statement-upload">
                  Đến phần tải lên
                </a>
              }
            />
          )}
        {rows.length > 0 && !visible.length && (
          <EmptyState
            variant="plain"
            kind="filtered"
            description="Các bản đã tải chưa có trạng thái này."
            action={
              <button type="button" className="btn-secondary" onClick={() => changeStatus('')}>
                Xem mọi trạng thái
              </button>
            }
          />
        )}
        {visible.length > 0 && (
          <ImportHistoryTable items={visible} onOpen={(id) => void open(id)} />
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
              embedded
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
      </div>
    </SectionCard>
  );
}
