'use client';

import Link from 'next/link';
import React from 'react';
import { FEE_PAYERS, type ShipmentDraft } from './draft-api';
import { Lookup, OK, RISK, SaveOutcome, UNSURE, WARN } from './DraftOutcome';
import {
  changedFields,
  LABEL,
  NOTE_MAX,
  noteLength,
  PAYER_LABEL,
  type FieldName,
} from './draft-form';
import { DraftVersions } from './DraftVersions';
import { useDraftEditor } from './useDraftEditor';

const STATUS_LABEL = {
  DRAFT: 'Bản nháp',
  CREATING: 'Đang gửi tạo vận đơn',
  CREATED: 'Đã tạo vận đơn',
  CREATE_FAILED: 'Tạo vận đơn thất bại',
  CREATE_OUTCOME_UNKNOWN: 'Chưa rõ kết quả tạo vận đơn',
  DISCARDED: 'Đã hủy bản nháp',
} as const;
const LOAD_TEXT: Record<string, string> = {
  forbidden: 'Bạn không có quyền xem hoặc sửa bản nháp vận đơn (403).',
  not_found: 'Không tìm thấy bản nháp này trong phạm vi của bạn.',
  unauthenticated: 'Phiên đăng nhập đã hết hạn.',
};

/**
 * What the editor tells an action below it (FEAT-SHP-02 D15): the draft as last read, whether the
 * form holds nothing unsaved or unknown, and a fresh re-read of the draft.
 */
export interface DraftActionContext {
  draft: ShipmentDraft;
  ready: boolean;
  refresh: () => void;
}

/** SCR-SHIP-01 draft section: the current version, a versioned save and the saved versions. */
export function DraftSection({
  id,
  token,
  onExpired,
  action,
}: {
  id: string;
  token: string;
  onExpired: () => void;
  action?: (context: DraftActionContext) => React.ReactNode;
}) {
  const { state, edit, save, retry, reload, reloadFresh, reopen, discard } = useDraftEditor(
    token,
    id,
    onExpired
  );
  const { draft, values, problems } = state;

  // D13(e): the settled frozen PATCH is still in this tab's storage, so a reload here would offer
  // it again. Nothing is offered, no retry; a new tab starts with empty session storage.
  if (state.stranded)
    return (
      <div role="alert" className={RISK} data-testid="draft-stranded">
        <p>
          Trình duyệt không cho xoá lần lưu cũ khỏi bộ nhớ phiên của thẻ này, nên thẻ này không thể
          tiếp tục sửa bản nháp an toàn. Đừng tải lại trang trong thẻ này: hãy đóng thẻ và mở lại
          trang bản nháp trong một thẻ mới để xem phiên bản mới nhất.
        </p>
      </div>
    );

  if (!draft || !values) {
    if (state.loadError)
      return (
        <div role="alert" className={RISK} data-testid="draft-load-error">
          <p>
            {LOAD_TEXT[state.loadError.kind] ??
              `Không tải được bản nháp.${state.unsure ? '' : ' Dữ liệu chưa thay đổi.'}`}
            {state.unsure && ` ${UNSURE}`}
          </p>
          <Lookup error={state.loadError} />
          {!['forbidden', 'not_found', 'unauthenticated'].includes(state.loadError.kind) && (
            <button
              type="button"
              className="btn-secondary"
              onClick={reopen}
              disabled={state.loading}
            >
              Thử lại
            </button>
          )}
        </div>
      );
    return (
      <p role="status" aria-busy="true" className="text-sm text-[var(--text-muted)]">
        Đang tải bản nháp vận đơn…
      </p>
    );
  }

  const editable = draft.status === 'DRAFT' && !state.locked;
  const frozen =
    !editable || state.saving || state.frozen !== null || state.reloadOnly || state.loading;
  const listed = (Object.keys(problems) as (FieldName | 'dimensions')[]).filter((k) => problems[k]);
  const input = (name: FieldName, numeric = true) => (
    <div className="space-y-1">
      <label htmlFor={`draft-${name}`} className="block text-sm font-medium">
        {LABEL[name]}
      </label>
      <input
        id={`draft-${name}`}
        className="modern-input tabular-nums"
        inputMode={numeric ? 'numeric' : undefined}
        value={values[name]}
        readOnly={frozen}
        aria-invalid={Boolean(problems[name])}
        aria-describedby={problems[name] ? `draft-${name}-error` : undefined}
        onChange={(e) => edit(name, e.target.value)}
      />
      {problems[name] && (
        <p id={`draft-${name}-error`} className="text-sm text-[var(--status-risk-text)]">
          {problems[name]}
        </p>
      )}
    </div>
  );

  return (
    <section
      aria-labelledby="draft-heading"
      className="max-w-3xl space-y-4"
      data-testid="draft-section"
    >
      <div className="flex flex-wrap items-center gap-3">
        <h2 id="draft-heading" className="text-lg font-semibold text-[var(--text-primary)]">
          Bản nháp vận đơn
        </h2>
        <span className={draft.status === 'DRAFT' ? 'badge-info' : 'badge-warn'}>
          {STATUS_LABEL[draft.status]}
        </span>
        <span className="text-sm tabular-nums" data-testid="draft-version">
          Phiên bản {draft.version}
        </span>
      </div>
      <p className="text-sm text-[var(--text-muted)]">
        Đơn gốc:{' '}
        <Link
          href={`/orders/${encodeURIComponent(draft.source_order_id)}`}
          className="font-medium text-[var(--text-primary)] underline underline-offset-2"
        >
          Xem đơn gốc
        </Link>
      </p>
      {draft.status !== 'DRAFT' && (
        <p role="status" className={WARN}>
          {draft.status === 'DISCARDED'
            ? 'Bản nháp đã bị hủy nên không sửa được nữa.'
            : 'Bản nháp đã được gửi tạo vận đơn nên không sửa được nữa.'}
        </p>
      )}
      {state.locked && (
        <p role="alert" className={RISK} data-testid="draft-forbidden">
          Bạn không có quyền sửa bản nháp này (403).{' '}
          {state.unsure ? UNSURE : 'Dữ liệu chưa thay đổi.'}
        </p>
      )}
      <form
        noValidate
        aria-busy={state.saving}
        className="space-y-4"
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        {listed.length > 0 && (
          <div role="alert" className={RISK} data-testid="draft-problems">
            <p>Có {listed.length} trường cần sửa trước khi lưu:</p>
            <ul className="list-disc pl-5">
              {listed.map((k) => (
                <li key={k}>{problems[k]}</li>
              ))}
            </ul>
          </div>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          {input('weight_gram')}
          <div className="space-y-1">
            <label htmlFor="draft-fee_payer" className="block text-sm font-medium">
              {LABEL.fee_payer}
            </label>
            <select
              id="draft-fee_payer"
              className="modern-input"
              value={values.fee_payer}
              disabled={frozen}
              onChange={(e) => edit('fee_payer', e.target.value)}
            >
              {FEE_PAYERS.map((p) => (
                <option key={p} value={p}>
                  {PAYER_LABEL[p]}
                </option>
              ))}
            </select>
          </div>
        </div>
        <fieldset className="space-y-2">
          <legend className="text-sm font-medium">Kích thước (để trống cả ba nếu chưa đo)</legend>
          <div className="grid gap-4 sm:grid-cols-3">
            {input('length_cm')}
            {input('width_cm')}
            {input('height_cm')}
          </div>
          {problems.dimensions && (
            <p className="text-sm text-[var(--status-risk-text)]">{problems.dimensions}</p>
          )}
        </fieldset>
        <div className="grid gap-4 sm:grid-cols-2">
          {input('declared_value_vnd')}
          {input('cod_vnd')}
        </div>
        <div className="space-y-1">
          <label htmlFor="draft-note" className="block text-sm font-medium">
            {LABEL.note}
          </label>
          {/* No maxLength: the browser counts UTF-16 units and would cut the note silently. */}
          <textarea
            id="draft-note"
            className="modern-input"
            rows={3}
            value={values.note}
            readOnly={frozen}
            aria-invalid={Boolean(problems.note)}
            aria-describedby={`draft-note-count${problems.note ? ' draft-note-error' : ''}`}
            onChange={(e) => edit('note', e.target.value)}
          />
          <p id="draft-note-count" className="text-xs tabular-nums text-[var(--text-muted)]">
            {noteLength(values.note)}/{NOTE_MAX} ký tự
          </p>
          {problems.note && (
            <p id="draft-note-error" className="text-sm text-[var(--status-risk-text)]">
              {problems.note}
            </p>
          )}
        </div>
        {state.notice?.kind === 'saved' && (
          <p role="status" className={OK} data-testid="draft-saved">
            Đã lưu phiên bản {state.notice.version}.
          </p>
        )}
        {state.notice?.kind === 'unchanged' && (
          <p role="status" className={WARN}>
            Chưa có thay đổi nào so với phiên bản {draft.version}.
          </p>
        )}
        {state.notice?.kind === 'unprepared' && (
          <p role="alert" className={RISK} data-testid="draft-unprepared">
            Không chuẩn bị được lần lưu an toàn trong thẻ này (bộ nhớ phiên của trình duyệt bị đầy
            hoặc bị chặn), nên chưa gửi gì đi. Giá trị bạn nhập vẫn còn; giải phóng bộ nhớ hoặc mở
            lại trang rồi lưu lại.
          </p>
        )}
        {state.notice?.kind === 'reloaded' && (
          <p role="status" className={WARN} data-testid="draft-reloaded">
            Đã tải phiên bản {state.notice.version}. Giá trị bạn nhập vẫn giữ nguyên; kiểm tra rồi
            lưu lại.
          </p>
        )}
        <SaveOutcome state={state} actions={{ retry, reload, reloadFresh, discard }} />
        {editable && !state.frozen && !state.reloadOnly && (
          <button type="submit" className="btn-primary" data-testid="draft-save" disabled={frozen}>
            {state.saving ? 'Đang lưu…' : 'Lưu phiên bản mới'}
          </button>
        )}
        {state.saving && state.frozen && (
          <p role="status" className="text-sm">
            Đang lưu…
          </p>
        )}
      </form>
      {action?.({
        draft,
        ready:
          editable &&
          !frozen &&
          !state.unsure &&
          !state.saveError &&
          changedFields(values, draft).length === 0,
        refresh: reloadFresh,
      })}
      <DraftVersions id={id} token={token} revision={state.revision} onExpired={onExpired} />
    </section>
  );
}
