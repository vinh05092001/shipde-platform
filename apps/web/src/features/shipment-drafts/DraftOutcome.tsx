'use client';

import React from 'react';
import { CONTENT_KEYS, type DraftError } from './draft-api';
import { LABEL, type FieldName } from './draft-form';
import type { EditorState } from './useDraftEditor';

const ALERT = 'rounded-lg border p-3 text-sm space-y-2';
export const RISK = `${ALERT} border-[var(--status-risk-border)] bg-[var(--status-risk-bg)] text-[var(--status-risk-text)]`;
export const WARN = `${ALERT} border-[var(--status-warn-border)] bg-[var(--status-warn-bg)] text-[var(--status-warn-text)]`;
export const OK = `${ALERT} border-[var(--status-ok-border)] bg-[var(--status-ok-bg)] text-[var(--status-ok-text)]`;

export function Lookup({ error }: { error: DraftError }) {
  return error.correlationId ? (
    <p className="text-xs">
      Mã tra cứu: <span className="font-mono break-all">{error.correlationId}</span>
    </p>
  ) : null;
}

/**
 * Said instead of "Dữ liệu chưa thay đổi" while an earlier save's outcome is unknown (D13e): that
 * save may already be stored, so nothing may claim the data is unchanged.
 */
export const UNSURE = 'Chưa rõ lần lưu trước đã được ghi nhận hay chưa.';

type Actions = Record<'retry' | 'reload' | 'reloadFresh' | 'discard', () => void>;

/**
 * What became of the last save or reload (D13 d, e): a 409 offers a merge reload, or only a fresh
 * one after a retried unknown save; an unknown outcome offers the exact retry or an explicit discard.
 */
export function SaveOutcome({ state, actions }: { state: EditorState; actions: Actions }) {
  const err = state.saveError;
  return (
    <>
      {state.loadError && (
        <div role="alert" className={RISK} data-testid="draft-reload-error">
          <p>
            Không tải được phiên bản mới nhất. {state.unsure ? UNSURE : 'Dữ liệu chưa thay đổi.'}
          </p>
          <Lookup error={state.loadError} />
        </div>
      )}
      {err?.kind === 'conflict' && (
        <div role="alert" className={WARN} data-testid="draft-conflict">
          <p>
            {state.reloadOnly ? 'Lần lưu trước có thể đã được ghi nhận, rồi bản' : 'Bản'} nháp vừa
            được lưu ở nơi khác
            {err.currentVersion ? ` (phiên bản ${err.currentVersion})` : ''}.{' '}
            {state.reloadOnly
              ? 'Để không ghi đè thay đổi đó, hãy tải phiên bản mới nhất rồi nhập lại thay đổi nếu vẫn cần.'
              : 'Chưa có gì được lưu từ lần này; giá trị bạn nhập vẫn còn.'}
          </p>
          <button
            type="button"
            className="btn-secondary"
            onClick={state.reloadOnly ? actions.reloadFresh : actions.reload}
            disabled={state.loading}
          >
            Tải phiên bản mới nhất
          </button>
        </div>
      )}
      {err?.kind === 'not_editable' && (
        <div role="alert" className={WARN}>
          <p>
            {state.unsure
              ? `Bản nháp đã được gửi tạo vận đơn hoặc đã bị hủy. ${UNSURE} Tải lại để xem phiên bản hiện tại.`
              : 'Bản nháp đã được gửi tạo vận đơn hoặc đã bị hủy, không lưu được thay đổi.'}
          </p>
          <button
            type="button"
            className="btn-secondary"
            onClick={actions.reloadFresh}
            disabled={state.loading}
          >
            Tải lại bản nháp
          </button>
        </div>
      )}
      {err?.kind === 'rejected' && (
        <div role="alert" className={RISK} data-testid="draft-rejected">
          <p>
            {err.fields.includes('NO_CHANGES')
              ? 'Máy chủ thấy không có thay đổi nào; chưa có gì được lưu.'
              : 'Máy chủ từ chối dữ liệu; chưa có gì được lưu. Kiểm tra: ' +
                (err.fields.filter((f) => CONTENT_KEYS.some((k) => k === f)) as FieldName[])
                  .map((f) => LABEL[f])
                  .join(', ')}
          </p>
          <Lookup error={err} />
        </div>
      )}
      {state.frozen && !state.saving && (
        <div role="alert" className={RISK} data-testid="draft-uncertain">
          <p>
            Không rõ lần lưu vừa rồi đã ghi nhận chưa. Thử lại sẽ gửi đúng nội dung cũ; bỏ lần lưu
            này sẽ tải phiên bản mới nhất và xoá giá trị bạn đã nhập.
          </p>
          {err && <Lookup error={err} />}
          <div className="flex flex-wrap gap-2">
            {!state.locked && (
              <button type="button" className="btn-primary" onClick={actions.retry}>
                Thử lưu lại
              </button>
            )}
            <button
              type="button"
              className="btn-secondary"
              onClick={actions.discard}
              disabled={state.loading}
            >
              Bỏ lần lưu này
            </button>
          </div>
        </div>
      )}
    </>
  );
}
