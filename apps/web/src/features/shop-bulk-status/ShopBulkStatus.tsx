'use client';

import { readBrowserSession } from '@/lib/session-transport';
import React, { createContext, useContext, useRef, useState } from 'react';
import { LoaderCircle } from 'lucide-react';
import type { BulkActionResponseData } from '@shipde/contracts';
import { useAuth } from '@/context/AuthContext';
import { Sheet } from '@/components/ui/sheet';
import { BULK_MAX_ITEMS } from '@/components/users/bulk-status/bulk-status-command';
import { saveBlob } from '@/features/raw-imports/raw-import-download';
import { useStoredSessionToken } from '@/features/branch-activity/useBranchActivity';
import { newIdempotencyKey } from '@/features/exports/api';
import {
  failureDetail,
  readOutcome,
  submitStatus,
  type ShopEntity,
  type StatusAction,
  type StatusCommand,
} from './status-command';

interface Row {
  id: string;
  merchant_id: string;
  name: string;
  code: string;
}
interface Props {
  entity: ShopEntity;
  rows?: Row[];
  allowed: boolean;
  reload: (saved?: boolean) => void;
  children: React.ReactNode;
}
type Phase =
  | { kind: 'confirm' | 'pending' | 'uncertain' | 'rejected'; command: StatusCommand }
  | { kind: 'result'; command: StatusCommand; data: BulkActionResponseData };
interface Selection {
  selected: string[];
  toggle: (id: string) => void;
  toolbar: React.ReactNode;
}
const Context = createContext<Selection | null>(null);
const CHECK =
  'h-4 w-4 shrink-0 accent-[var(--primary)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--primary)]';
const BUTTON =
  'btn-secondary focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--primary)]';

export function useShopBulkEnabled() {
  return useContext(Context) !== null;
}
export function ShopBulkToolbar() {
  return useContext(Context)?.toolbar ?? null;
}
export function ShopBulkCheckbox({ row }: { row: Row }) {
  const bulk = useContext(Context);
  if (!bulk) return null;
  return (
    <input
      type="checkbox"
      className={CHECK}
      aria-label={'Chọn ' + row.name + ' (' + row.code + ')'}
      checked={bulk.selected.includes(row.id)}
      onChange={() => bulk.toggle(row.id)}
    />
  );
}

export function ShopBulkStatus(props: Props) {
  const { token, merchant } = useAuth();
  const stored = useStoredSessionToken();
  if (!token || !merchant || stored !== token) return props.children;
  return (
    <StatusSelection
      key={JSON.stringify([token, merchant.id])}
      {...props}
      token={token}
      merchantId={merchant.id}
    />
  );
}

function StatusSelection({
  entity,
  rows,
  allowed,
  reload,
  children,
  token,
  merchantId,
}: Props & { token: string; merchantId: string }) {
  const { logout } = useAuth();
  const [page, setPage] = useState(rows);
  const [selected, setSelected] = useState<string[]>([]);
  const [phase, setPhase] = useState<Phase | null>(null);
  const [denied, setDenied] = useState(false);
  const busy = useRef(false);
  const refresh = useRef(false);
  const saved = useRef(false);
  if (page !== rows) {
    setPage(rows);
    setSelected([]);
    setPhase(null);
  }
  const noun = entity === 'branches' ? 'chi nhánh' : 'kho hàng';
  const enabled = allowed && !!rows?.length && rows.every((row) => row.merchant_id === merchantId);
  const currentSession = () => {
    try {
      return (
        readBrowserSession() === token &&
        JSON.parse(localStorage.getItem('shipde_merchant') ?? 'null')?.id === merchantId
      );
    } catch {
      return false;
    }
  };
  const finish = () => {
    if (busy.current) return;
    setPhase(null);
    if (phase?.command.action !== 'export_csv' && refresh.current) {
      setSelected([]);
      reload(saved.current);
      refresh.current = false;
      saved.current = false;
    }
  };
  const run = async (command: StatusCommand) => {
    if (busy.current || denied || !enabled || !currentSession()) return;
    const exporting = command.action === 'export_csv';
    // A page change clears the sheet. A late response must not reopen it.
    const settle = (next: Phase) =>
      setPhase((current) => (current?.command === command ? next : current));
    busy.current = true;
    setPhase({ kind: 'pending', command });
    try {
      const response = await submitStatus(command, token);
      if (!currentSession()) return;
      if (response.status === 401) {
        logout();
        return;
      }
      if (response.status === 403) {
        setDenied(true);
        setPhase(null);
        setSelected([]);
        if (!exporting && refresh.current) reload(saved.current);
        return;
      }
      if (response.status === 400 || response.status === 409) {
        settle({ kind: 'rejected', command });
        return;
      }
      const data = response.status === 200 ? readOutcome(await response.json(), command) : null;
      if (!currentSession()) return;
      if (!data) throw new Error('Incomplete bulk response');
      if (!exporting) {
        refresh.current = true;
        saved.current ||= data.success_count > 0;
      }
      settle({ kind: 'result', command, data });
    } catch {
      if (currentSession()) {
        if (!exporting) refresh.current = true;
        settle({ kind: 'uncertain', command });
      }
    } finally {
      busy.current = false;
    }
  };
  const start = (action: StatusAction, ids: string[]) => {
    if (!ids.length || ids.length > BULK_MAX_ITEMS || busy.current || !currentSession()) return;
    const command = { entity, action, ids, key: newIdempotencyKey() };
    if (action === 'deactivate') setPhase({ kind: 'confirm', command });
    else void run(command);
  };
  const toggle = (id: string) =>
    setSelected((prev) => (prev.includes(id) ? prev.filter((item) => item !== id) : [...prev, id]));
  const all = selected.length === rows?.length;
  const blocked = selected.length > BULK_MAX_ITEMS || phase?.kind === 'pending';
  const toolbar = (
    <section
      aria-label={'Chọn ' + noun}
      className="flex flex-wrap items-center gap-x-4 gap-y-2 border-y border-[var(--border-subtle)] py-2 text-sm"
    >
      <label className="inline-flex min-h-10 items-center gap-2 font-medium">
        <input
          type="checkbox"
          className={CHECK}
          checked={all}
          ref={(node) => {
            if (node) node.indeterminate = selected.length > 0 && !all;
          }}
          onChange={() => setSelected(all ? [] : (rows ?? []).map((row) => row.id))}
        />
        Chọn tất cả trên trang này
      </label>
      {selected.length > 0 && (
        <>
          <span role="status" className="tabular-nums">
            Đã chọn {selected.length} {noun}
          </span>
          {selected.length > BULK_MAX_ITEMS && (
            <span>
              Tối đa {BULK_MAX_ITEMS} {noun} mỗi lần.
            </span>
          )}
          <button
            type="button"
            disabled={blocked}
            className={BUTTON}
            onClick={() => start('activate', selected)}
          >
            Kích hoạt
          </button>
          <button
            type="button"
            disabled={blocked}
            className={BUTTON}
            onClick={() => start('deactivate', selected)}
          >
            Tạm ngưng
          </button>
          <button
            type="button"
            disabled={blocked}
            className={BUTTON}
            onClick={() => start('export_csv', selected)}
          >
            Xuất CSV đã chọn
          </button>
          <button type="button" className={BUTTON} onClick={() => setSelected([])}>
            Bỏ chọn
          </button>
        </>
      )}
    </section>
  );
  const value = enabled && !denied ? { selected, toggle, toolbar } : null;
  const count = phase?.command.ids.length;
  const exporting = phase?.command.action === 'export_csv';
  const csv =
    exporting && phase?.kind === 'result' && phase.data.success_count > 0
      ? phase.data.csv
      : undefined;
  const download = () => {
    if (csv && currentSession()) {
      const filename = entity === 'branches' ? 'chi-nhanh-da-chon.csv' : 'kho-hang-da-chon.csv';
      saveBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), filename);
    }
  };
  const verb = exporting
    ? 'Xuất CSV'
    : phase?.command.action === 'deactivate'
      ? 'Tạm ngưng'
      : 'Kích hoạt';
  return (
    <Context.Provider value={value}>
      {denied && (
        <p role="alert" className="text-sm text-[var(--status-risk-text)]">
          Bạn không có quyền thao tác hàng loạt với {noun}. Liên hệ người quản lý cửa hàng để kiểm
          tra quyền.
        </p>
      )}
      {children}
      {phase && value && (
        <Sheet
          open
          variant="command"
          onOpenChange={finish}
          title={
            phase.kind === 'result'
              ? (exporting ? 'Kết quả xuất CSV ' : 'Kết quả cập nhật ') + noun
              : verb + ' ' + count + ' ' + noun
          }
        >
          <div className="space-y-4 p-4 text-sm">
            {phase.kind === 'confirm' && (
              <>
                <p>
                  Bạn sắp tạm ngưng {count} {noun} đã chọn.{' '}
                  {entity === 'branches' ? 'Chi nhánh' : 'Kho hàng'} mặc định sẽ tiếp tục hoạt động.
                </p>
                <ul className="max-h-60 list-disc overflow-y-auto break-words pl-5">
                  {rows
                    ?.filter((row) => phase.command.ids.includes(row.id))
                    .map((row) => (
                      <li key={row.id}>
                        {row.name} ({row.code})
                      </li>
                    ))}
                </ul>
                <div className="flex flex-wrap gap-2">
                  <button type="button" className={BUTTON} onClick={finish}>
                    Quay lại
                  </button>
                  <button
                    type="button"
                    className="btn-primary"
                    onClick={() => void run(phase.command)}
                  >
                    Tạm ngưng {count} {noun}
                  </button>
                </div>
              </>
            )}
            {phase.kind === 'pending' && (
              <p role="status" className="flex items-center gap-2">
                <LoaderCircle aria-hidden className="h-4 w-4 animate-spin" />
                Đang xử lý {count} {noun}…
              </p>
            )}
            {phase.kind === 'uncertain' && (
              <>
                <p role="alert">
                  {exporting
                    ? 'Chưa xác minh được tệp CSV. Dữ liệu không thay đổi. Thử lại cùng yêu cầu để lấy tệp.'
                    : 'Chưa xác minh được kết quả cập nhật ' +
                      noun +
                      '. Thử lại cùng yêu cầu để kiểm tra kết quả.'}
                </p>
                <button type="button" className={BUTTON} onClick={() => void run(phase.command)}>
                  Thử lại yêu cầu
                </button>
              </>
            )}
            {phase.kind === 'rejected' && (
              <>
                <p role="alert">
                  Yêu cầu {exporting ? 'xuất CSV' : 'cập nhật'} {noun} bị từ chối. Kiểm tra số lượng
                  và các mục đã chọn trước khi gửi lại.
                </p>
                <button type="button" className={BUTTON} onClick={finish}>
                  Quay lại
                </button>
              </>
            )}
            {phase.kind === 'result' && (
              <>
                <p role="status" className="font-semibold tabular-nums">
                  {phase.data.success_count} {exporting ? 'dòng được xuất' : 'thành công'} ·{' '}
                  {phase.data.failure_count} {exporting ? 'dòng bị bỏ qua' : 'thất bại'}
                </p>
                <ul className="max-h-60 divide-y divide-[var(--border-subtle)] overflow-y-auto">
                  {phase.data.results.map((item) => {
                    const row = rows?.find((r) => r.id === item.id);
                    const note = (item.data as { note?: string } | null)?.note;
                    return (
                      <li key={item.id} className="space-y-1 py-2 break-words">
                        <p className="font-medium">
                          {row?.name} <span className="font-mono">{row?.code}</span>
                        </p>
                        <p
                          className={
                            item.status === 'FAILED'
                              ? 'text-[var(--status-risk-text)]'
                              : 'text-[var(--status-ok-text)]'
                          }
                        >
                          {item.status === 'FAILED'
                            ? (exporting ? 'Bỏ qua · ' : 'Thất bại · ') +
                              failureDetail(item.error!.code)
                            : exporting
                              ? 'Có trong tệp CSV'
                              : note === 'ALREADY_ACTIVE'
                                ? 'Đã hoạt động từ trước'
                                : note === 'ALREADY_INACTIVE'
                                  ? 'Đã tạm ngưng từ trước'
                                  : phase.command.action === 'activate'
                                    ? 'Đã kích hoạt'
                                    : 'Đã tạm ngưng'}
                        </p>
                      </li>
                    );
                  })}
                </ul>
                <div className="flex flex-wrap gap-2">
                  {csv && (
                    <button type="button" className="btn-primary" onClick={download}>
                      Tải CSV
                    </button>
                  )}
                  {phase.data.failed_ids.length > 0 && (
                    <button
                      type="button"
                      className={BUTTON}
                      onClick={() => start(phase.command.action, phase.data.failed_ids)}
                    >
                      Thử lại {phase.data.failed_ids.length} mục thất bại
                    </button>
                  )}
                  <button type="button" className={BUTTON} onClick={finish}>
                    Đóng kết quả
                  </button>
                </div>
              </>
            )}
          </div>
        </Sheet>
      )}
    </Context.Provider>
  );
}
