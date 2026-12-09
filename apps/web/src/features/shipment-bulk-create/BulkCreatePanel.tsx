'use client';

import React, { useContext, useEffect, useState } from 'react';
import { ShellPermissions } from '@/components/shell/AppShell';
import { listAccountOptions, type CarrierAccountOption } from '../carriers/accounts/options-api';
import { accountLabel } from '../settlement-policies/account-names';
import { RISK, WARN } from '../shipment-drafts/DraftOutcome';
import type { BulkFailure } from './bulk-api';
import { MAX_ROWS, readSelection, writeSelection, type Selected } from './bulk-store';
import { BulkRows } from './BulkRows';
import { batchAction } from './row-outcome';
import { useBulkJob } from './useBulkJob';

type Accounts =
  | { kind: 'loading' }
  | { kind: 'failed' | 'forbidden'; correlationId: string | null }
  | { kind: 'ok'; rows: CarrierAccountOption[] };

const FAILURE: Record<BulkFailure, string> = {
  unauthenticated: 'Phiên đăng nhập đã hết hạn.',
  forbidden: 'Bạn không có quyền tạo vận đơn (403).',
  rejected: 'Lô gửi bị từ chối vì chưa hợp lệ; chưa có dòng nào được gửi.',
  key_conflict: 'Khóa của lô này đã dùng cho lô khác hoặc người khác; chưa có dòng nào chạy.',
  not_found: 'Không tìm thấy tác vụ gửi hàng loạt của bạn.',
  unknown: 'Không nhận được kết quả rõ ràng. Chưa rõ các dòng đã được gửi hay chưa.',
};

/** D15–D19: the selected drafts, one account, one frozen job and every row's outcome. */
export function BulkCreatePanel({ token, onExpired }: { token: string; onExpired: () => void }) {
  const canPrint = useContext(ShellPermissions)?.includes('shipment:print_handover') ?? false;
  const { state, send, resend, refresh, finish, release } = useBulkJob(token, onExpired);
  const { frozen, job, error, busy } = state;
  const [selection, setSelection] = useState<Selected[]>(() => readSelection(token));
  const [accounts, setAccounts] = useState<Accounts>({ kind: 'loading' });
  const [chosen, setChosen] = useState('');

  // FEAT-SHP-02 D16: only ACTIVE accounts with the ACTION profile; the API still decides use.
  useEffect(() => {
    if (frozen) return;
    let live = true;
    void listAccountOptions(token).then((r) => {
      if (!live) return;
      if (r.kind === 'expired') onExpired();
      if (r.kind !== 'ok')
        return setAccounts({
          kind: r.kind === 'forbidden' ? 'forbidden' : 'failed',
          correlationId: r.correlationId,
        });
      const rows = r.options.filter(
        (a) => a.status === 'ACTIVE' && a.permission_profile === 'ACTION'
      );
      setAccounts({ kind: 'ok', rows });
    });
    return () => {
      live = false;
    };
  }, [token, frozen, onExpired]);

  const remove = (id: string) => {
    const left = selection.filter((s) => s.draft_id !== id);
    if (writeSelection(token, left)) setSelection(left);
  };
  const action = batchAction(job, frozen !== null);
  // 400 or 409 to a start that never had a job: resending can only be refused again.
  const refused = !job && (error?.kind === 'rejected' || error?.kind === 'key_conflict');

  if (!frozen) {
    const rows = selection.slice(0, MAX_ROWS);
    return (
      <form
        className="space-y-3"
        aria-busy={busy}
        onSubmit={(e) => {
          e.preventDefault();
          if (chosen) send(rows.map((r) => ({ ...r, carrier_account_id: chosen })));
        }}
      >
        {rows.length === 0 ? (
          <p role="status" className="text-sm" data-testid="bulk-empty">
            Chưa chọn bản nháp nào. Mở từng bản nháp và bấm “Chọn để gửi hàng loạt”.
          </p>
        ) : (
          <ol className="space-y-1" data-testid="bulk-selection">
            {rows.map((r, i) => (
              <li key={r.draft_id} className="flex flex-wrap items-center gap-2 text-sm">
                <span>
                  {i + 1}. <span className="font-mono break-all">{r.draft_id}</span> · phiên bản{' '}
                  {r.version}
                </span>
                <button type="button" className="btn-secondary" onClick={() => remove(r.draft_id)}>
                  Bỏ chọn
                </button>
              </li>
            ))}
          </ol>
        )}
        {accounts.kind === 'loading' && <p className="text-sm">Đang tải tài khoản hãng…</p>}
        {accounts.kind === 'forbidden' && (
          <p role="alert" className={RISK}>
            Bạn không có quyền xem tài khoản hãng (403), nên chưa thể gửi từ đây.
            {accounts.correlationId && ` Mã tra cứu: ${accounts.correlationId}`}
          </p>
        )}
        {accounts.kind === 'failed' && (
          <p role="alert" className={WARN}>
            Không tải được danh sách tài khoản hãng, nên chưa thể gửi.
            {accounts.correlationId && ` Mã tra cứu: ${accounts.correlationId}`}
          </p>
        )}
        {accounts.kind === 'ok' && (
          <div className="space-y-1">
            <label htmlFor="bulk-account" className="block text-sm font-medium">
              Tài khoản hãng vận chuyển cho cả lô
            </label>
            <select
              id="bulk-account"
              className="modern-input"
              value={chosen}
              onChange={(e) => setChosen(e.target.value)}
            >
              <option value="">Chọn tài khoản</option>
              {accounts.rows.map((a) => (
                <option key={a.id} value={a.id}>
                  {accountLabel(a.carrier_code, a.alias, a.id)} ({a.environment})
                </option>
              ))}
            </select>
          </div>
        )}
        {state.unprepared && (
          <p role="alert" className={RISK} data-testid="bulk-unprepared">
            Không giữ được lô này trong bộ nhớ phiên của thẻ, nên chưa gửi gì đi.
          </p>
        )}
        <button
          type="submit"
          className="btn-primary"
          data-testid="bulk-send"
          disabled={!chosen || rows.length === 0 || busy}
        >
          Gửi tạo vận đơn cho {rows.length} bản nháp
        </button>
      </form>
    );
  }

  return (
    <div className="space-y-3" aria-busy={busy}>
      <BulkRows
        key={frozen.key}
        rows={frozen.rows}
        job={job}
        allowPrintSelection={canPrint && job?.status === 'COMPLETED' && !error && !busy}
      />
      {error && (
        <div role="alert" className={RISK} data-testid="bulk-error">
          <p>{FAILURE[error.kind]}</p>
          {error.correlationId && (
            <p className="text-xs">
              Mã tra cứu: <span className="font-mono break-all">{error.correlationId}</span>
            </p>
          )}
        </div>
      )}
      {job?.status === 'STALLED' && (
        <p role="alert" className={WARN}>
          Lô đã dừng giữa chừng. Gửi lại đúng lô này để chạy tiếp các dòng chưa có kết quả.
        </p>
      )}
      {!refused && (action === 'resend' || error) && (
        <button
          type="button"
          className="btn-primary"
          data-testid="bulk-resend"
          onClick={resend}
          disabled={busy}
        >
          {busy ? 'Đang gửi…' : 'Gửi lại đúng lô này'}
        </button>
      )}
      {error && frozen.jobId && (
        <button type="button" className="btn-secondary" onClick={refresh} disabled={busy}>
          Tải lại tiến độ
        </button>
      )}
      {refused && (
        <button
          type="button"
          className="btn-secondary"
          data-testid="bulk-release"
          onClick={release}
        >
          Bỏ lô này và chọn lại
        </button>
      )}
      {action === 'finish' && (
        <button
          type="button"
          className="btn-secondary"
          data-testid="bulk-finish"
          onClick={() => {
            finish();
            setSelection(readSelection(token));
          }}
        >
          Bắt đầu lô mới
        </button>
      )}
    </div>
  );
}
