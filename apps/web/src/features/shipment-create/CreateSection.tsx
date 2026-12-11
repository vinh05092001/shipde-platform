'use client';

import React, { useEffect, useRef, useState } from 'react';
import { listAccountOptions, type CarrierAccountOption } from '../carriers/accounts/options-api';
import type { ShipmentDraft } from '../shipment-drafts/draft-api';
import { OK, RISK, WARN } from '../shipment-drafts/DraftOutcome';
import { FAILURE_TEXT, failureText, panelOf, resumesOnOpen } from './create-outcome';
import { SettleForm } from './SettleForm';
import type { ComparisonChoice } from './comparison-choice';
import { quoteServiceLabel } from '../live-quotes/quote-service-label';
import { useCreateCommand } from './useCreateCommand';

export interface CreateSectionProps {
  token: string;
  choice?: ComparisonChoice | null;
  draft: ShipmentDraft;
  /** The form has nothing unsaved or unknown, so the version on screen is what gets booked (D15). */
  ready: boolean;
  /** Re-reads the draft so its status follows the command. */
  refresh: () => void;
  onExpired: () => void;
}

type Accounts =
  | { kind: 'loading' | 'failed' | 'forbidden' }
  | { kind: 'ok'; rows: CarrierAccountOption[] };

const Code = ({ id }: { id: string | null }) =>
  id ? (
    <p className="text-xs">
      Mã tra cứu: <span className="font-mono break-all">{id}</span>
    </p>
  ) : null;

/** SCR-SHIP-01 create action (FEAT-SHP-02 Slice B, D15–D18). */
export function CreateSection({
  token,
  draft,
  ready,
  refresh,
  onExpired,
  choice,
}: CreateSectionProps) {
  const { state, send, check, adopt } = useCreateCommand(token, draft.id, onExpired, refresh);
  const { command, error, frozen, sending } = state;
  const panel = panelOf(draft.status, command, frozen);
  const [accounts, setAccounts] = useState<Accounts>({ kind: 'loading' });
  const [chosen, setChosen] = useState('');
  const account =
    accounts.kind === 'ok' && choice?.kind === 'selected'
      ? accounts.rows.find((row) => row.id === choice.account)
      : undefined;

  // D16: only ACTIVE accounts with the ACTION profile are offered; the API still decides use.
  const wantAccounts = panel === 'send';
  useEffect(() => {
    if (!wantAccounts) return;
    let live = true;
    void listAccountOptions(token).then((r) => {
      if (!live) return;
      if (r.kind === 'expired') onExpired();
      const rows =
        r.kind === 'ok'
          ? r.options.filter((a) => a.status === 'ACTIVE' && a.permission_profile === 'ACTION')
          : [];
      if (r.kind === 'ok') setAccounts({ kind: 'ok', rows });
      else setAccounts({ kind: r.kind === 'forbidden' ? 'forbidden' : 'failed' });
    });
    return () => {
      live = false;
    };
  }, [token, wantAccounts, onExpired]);

  // D17: a reopened tab shows the recorded state of its command rather than an unknown one.
  const resumable = resumesOnOpen(draft.status, command, frozen);
  const resumed = useRef(false);
  useEffect(() => {
    if (!resumable || resumed.current) return;
    resumed.current = true;
    check();
  }, [resumable, check]);

  const errorBox = error && (
    <div role="alert" className={RISK} data-testid="create-error">
      <p>{failureText(error.kind, frozen !== null, error.currentVersion)}</p>
      <Code id={error.correlationId} />
    </div>
  );
  const checkButton = (
    <button
      type="button"
      className="btn-secondary"
      data-testid="create-check-again"
      onClick={check}
      disabled={sending}
    >
      {sending ? 'Đang kiểm tra…' : 'Kiểm tra lại với hãng'}
    </button>
  );

  // A settled or discarded draft this tab did not send: the editor's status line says it all.
  if (panel === 'none' && !error) return null;
  return (
    <section aria-labelledby="create-heading" className="space-y-3" data-testid="create-section">
      <h2 id="create-heading" className="text-lg font-semibold text-[var(--text-primary)]">
        Tạo vận đơn
      </h2>
      {panel === 'send' && (
        <form
          className="space-y-3"
          aria-busy={sending}
          onSubmit={(e) => {
            e.preventDefault();
            if (ready && chosen && !choice) send(draft.version, chosen);
          }}
        >
          {accounts.kind === 'loading' && (
            <p role="status" className="text-sm">
              Đang tải tài khoản hãng…
            </p>
          )}
          {accounts.kind === 'forbidden' && (
            <p role="alert" className={RISK} data-testid="create-accounts-forbidden">
              Bạn không có quyền xem tài khoản hãng (403), nên chưa thể gửi tạo vận đơn từ đây.
            </p>
          )}
          {accounts.kind === 'failed' && (
            <p role="alert" className={WARN} data-testid="create-accounts-failed">
              Không tải được danh sách tài khoản hãng bạn được dùng, nên chưa thể gửi tạo vận đơn.
            </p>
          )}
          {accounts.kind === 'ok' && accounts.rows.length === 0 && (
            <p role="status" className={WARN}>
              Chưa có tài khoản hãng nào đang hoạt động với quyền thao tác.
            </p>
          )}
          {accounts.kind === 'ok' && accounts.rows.length > 0 && (
            <div className="space-y-1">
              <label htmlFor="create-account" className="block text-sm font-medium">
                Tài khoản hãng vận chuyển
              </label>
              <select
                id="create-account"
                className="modern-input min-h-11"
                value={choice ? (account?.id ?? '') : chosen}
                disabled={sending || !!choice}
                onChange={(e) => setChosen(e.target.value)}
              >
                <option value="">Chọn tài khoản</option>
                {accounts.rows.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.carrier_code} · {a.alias} ({a.environment})
                  </option>
                ))}
              </select>
            </div>
          )}
          {choice && accounts.kind === 'ok' && (
            <div role="status" className={WARN}>
              {choice.kind === 'selected' && account ? (
                <>
                  <p>
                    Đã chọn: {account.carrier_code} {quoteServiceLabel(choice.service)} · Chưa có dữ
                    liệu
                  </p>
                  <p>
                    {
                      {
                        any: 'Tất cả cách bàn giao',
                        pickup: 'Hãng tới lấy',
                        dropoff: 'Tự mang ra bưu cục',
                      }[choice.handoff]
                    }
                  </p>
                  {account.carrier_code !== 'GHN' && <p>Hãng tự chọn dịch vụ</p>}
                  <p>Chưa xác minh được báo giá đã chọn. Hãy quay lại trang so sánh để kiểm tra.</p>
                </>
              ) : (
                <p>
                  Phương án từ trang so sánh không hợp lệ hoặc tài khoản hãng không còn khả dụng.
                </p>
              )}
            </div>
          )}
          {!ready && (
            <p role="status" className="text-sm text-[var(--text-muted)]">
              Lưu xong thay đổi của bản nháp trước khi gửi tạo vận đơn.
            </p>
          )}
          {state.unprepared && (
            <p role="alert" className={RISK} data-testid="create-unprepared">
              Không giữ được yêu cầu trong bộ nhớ phiên của thẻ này, nên chưa gửi gì đi.
            </p>
          )}
          {errorBox}
          <button
            type="submit"
            className="btn-primary min-h-11"
            data-testid="create-send"
            disabled={!ready || !chosen || sending || !!choice}
          >
            {sending ? 'Đang gửi…' : `Gửi tạo vận đơn (phiên bản ${draft.version})`}
          </button>
        </form>
      )}
      {panel === 'created' && command && (
        <div role="status" className={OK} data-testid="create-created">
          <p>
            Đã tạo vận đơn. Mã vận đơn:{' '}
            <span className="font-mono break-all">{command.waybill_code}</span>
          </p>
          {command.shipment_id === null && (
            <p>Cửa hàng đã có vận đơn cùng mã này nên không ghi thêm bản ghi vận chuyển mới.</p>
          )}
        </div>
      )}
      {panel === 'failed' && command?.failure_code && (
        <div role="alert" className={WARN} data-testid="create-failed">
          <p>Tạo vận đơn thất bại. {FAILURE_TEXT[command.failure_code]}</p>
          <p>Bước tiếp theo: tạo bản nháp mới từ đơn gốc rồi gửi lại.</p>
        </div>
      )}
      {(panel === 'check' || panel === 'manual' || panel === 'blocked') && (
        <div role="alert" className={RISK} data-testid={`create-${panel}`}>
          {panel === 'check' && command?.next_action === 'WAIT_FOR_RESULT' && (
            <p>Yêu cầu tạo vận đơn đang được xử lý. Chưa có kết quả từ hãng.</p>
          )}
          {panel === 'check' && command?.next_action !== 'WAIT_FOR_RESULT' && (
            <p>
              Chưa rõ hãng đã tạo vận đơn hay chưa. Không gửi tạo lại: kiểm tra lại sẽ hỏi hãng theo
              mã tham chiếu trước, và chỉ hệ thống mới quyết định có gửi lại hay không.
            </p>
          )}
          {panel === 'manual' && (
            <p>
              Chưa rõ hãng đã tạo vận đơn hay chưa và hệ thống không tự đối soát được nữa. Hãy đối
              chiếu với hãng theo mã tham chiếu rồi ghi kết quả bên dưới; không gửi tạo lại.
            </p>
          )}
          {panel === 'blocked' && (
            <p>
              Bản nháp đã được gửi tạo vận đơn ở nơi khác và chưa có kết quả. Hệ thống đang đối soát
              với hãng; không gửi tạo lại từ đây.
            </p>
          )}
          {command && (
            <p className="text-xs">
              Mã tham chiếu: <span className="font-mono break-all">{command.client_reference}</span>{' '}
              · lần gửi {command.attempt}
            </p>
          )}
          {panel === 'check' && checkButton}
          {panel === 'manual' && command && (
            <SettleForm
              token={token}
              command={command}
              onSettled={adopt}
              onChanged={check}
              onExpired={onExpired}
            />
          )}
          {panel === 'blocked' && (
            <button type="button" className="btn-secondary" onClick={refresh}>
              Tải lại trạng thái
            </button>
          )}
        </div>
      )}
      {panel !== 'send' && errorBox}
    </section>
  );
}
