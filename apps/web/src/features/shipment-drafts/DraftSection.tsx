'use client';

import React from 'react';
import { CONTENT_KEYS, FEE_PAYERS, type DraftError } from './draft-api';
import { LABEL, NOTE_MAX, PAYER_LABEL, type FieldName } from './draft-form';
import { DraftVersions } from './DraftVersions';
import { useDraftEditor } from './useDraftEditor';

const STATUS_LABEL = {
  DRAFT: 'Bản nháp',
  CREATING: 'Đang gửi tạo vận đơn',
  CREATED: 'Đã tạo vận đơn',
  CREATE_FAILED: 'Tạo vận đơn thất bại',
  CREATE_OUTCOME_UNKNOWN: 'Chưa rõ kết quả tạo vận đơn',
} as const;
const ALERT = 'rounded-lg border p-3 text-sm space-y-2';
const RISK = `${ALERT} border-[var(--status-risk-border)] bg-[var(--status-risk-bg)] text-[var(--status-risk-text)]`;
const WARN = `${ALERT} border-[var(--status-warn-border)] bg-[var(--status-warn-bg)] text-[var(--status-warn-text)]`;
const OK = `${ALERT} border-[var(--status-ok-border)] bg-[var(--status-ok-bg)] text-[var(--status-ok-text)]`;

function Lookup({ error }: { error: DraftError }) {
  return error.correlationId ? (
    <p className="text-xs">
      Mã tra cứu: <span className="font-mono break-all">{error.correlationId}</span>
    </p>
  ) : null;
}

const LOAD_TEXT: Record<string, string> = {
  forbidden: 'Bạn không có quyền xem hoặc sửa bản nháp vận đơn (403).',
  not_found: 'Không tìm thấy bản nháp này trong phạm vi của bạn.',
  unauthenticated: 'Phiên đăng nhập đã hết hạn.',
};

/** SCR-SHIP-01 draft section: the current version, a versioned save and the saved versions. */
export function DraftSection({
  id,
  token,
  onExpired,
}: {
  id: string;
  token: string;
  onExpired: () => void;
}) {
  const { state, edit, save, retry, reload, reloadFresh } = useDraftEditor(token, id, onExpired);
  const { draft, values, problems, saveError: err } = state;

  if (!draft || !values) {
    if (state.loadError)
      return (
        <div role="alert" className={RISK} data-testid="draft-load-error">
          <p>
            {LOAD_TEXT[state.loadError.kind] ?? 'Không tải được bản nháp. Dữ liệu chưa thay đổi.'}
          </p>
          <Lookup error={state.loadError} />
          {!['forbidden', 'not_found', 'unauthenticated'].includes(state.loadError.kind) && (
            <button
              type="button"
              className="btn-secondary"
              onClick={reloadFresh}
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
  const frozen = !editable || state.saving || state.frozen !== null || state.loading;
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
        Đơn gốc <span className="font-mono break-all">{draft.source_order_id}</span>
      </p>
      {draft.status !== 'DRAFT' && (
        <p role="status" className={WARN}>
          Bản nháp đã được gửi tạo vận đơn nên không sửa được nữa.
        </p>
      )}
      {state.locked && (
        <p role="alert" className={RISK} data-testid="draft-forbidden">
          Bạn không có quyền sửa bản nháp này (403). Dữ liệu chưa thay đổi.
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
          <textarea
            id="draft-note"
            className="modern-input"
            rows={3}
            maxLength={NOTE_MAX}
            value={values.note}
            readOnly={frozen}
            onChange={(e) => edit('note', e.target.value)}
          />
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
        {state.notice?.kind === 'reloaded' && (
          <p role="status" className={WARN} data-testid="draft-reloaded">
            Đã tải phiên bản {state.notice.version}. Giá trị bạn nhập vẫn giữ nguyên; kiểm tra rồi
            lưu lại.
          </p>
        )}
        {err?.kind === 'conflict' && (
          <div role="alert" className={WARN} data-testid="draft-conflict">
            <p>
              Bản nháp vừa được lưu ở nơi khác
              {err.currentVersion ? ` (phiên bản ${err.currentVersion})` : ''}. Chưa có gì được lưu
              từ lần này; giá trị bạn nhập vẫn còn.
            </p>
            <button
              type="button"
              className="btn-secondary"
              onClick={reload}
              disabled={state.loading}
            >
              Tải phiên bản mới nhất
            </button>
          </div>
        )}
        {err?.kind === 'not_editable' && (
          <div role="alert" className={WARN}>
            <p>Bản nháp đã được gửi tạo vận đơn, không lưu được thay đổi.</p>
            <button
              type="button"
              className="btn-secondary"
              onClick={reloadFresh}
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
            <p>Không rõ lần lưu vừa rồi đã ghi nhận chưa. Thử lại sẽ gửi đúng nội dung cũ.</p>
            {err && <Lookup error={err} />}
            <div className="flex flex-wrap gap-2">
              {!state.locked && (
                <button type="button" className="btn-primary" onClick={retry}>
                  Thử lưu lại
                </button>
              )}
              <button
                type="button"
                className="btn-secondary"
                onClick={reload}
                disabled={state.loading}
              >
                Tải phiên bản mới nhất
              </button>
            </div>
          </div>
        )}
        {editable && !state.frozen && (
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
      <DraftVersions id={id} token={token} revision={state.revision} onExpired={onExpired} />
    </section>
  );
}
