'use client';

import Link from 'next/link';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { formatDateTime } from '../shipment-drafts/date-time';
import { OK, RISK, WARN } from '../shipment-drafts/DraftOutcome';
import { CARRIER_LABEL } from '../shipment-recovery/labels';
import { checkLinkForm, LinkError, linkWaybill, type LinkField, type LinkInput } from './api';
import { FAILURE_TEXT, FIELD_TEXT, LOAD_TEXT, SOURCE_LABEL, UNSURE } from './labels';
import { afterAnswer, type Phase } from './outcome';
import { useLinkContext } from './useLinkContext';

function Lookup({ id }: { id: string | null }) {
  return id ? (
    <p className="text-xs">
      Mã tra cứu: <span className="font-mono break-all">{id}</span>
    </p>
  ) : null;
}

/** SCR-SHIP-01 link form (FEAT-SHP-04 Slice B, D10) over linkShipmentWaybill. */
export function WaybillLinkForm(props: { draftId: string; token: string; onExpired: () => void }) {
  const { draftId, token, onExpired } = props;
  const [attempt, setAttempt] = useState(0);
  const [phase, setPhase] = useState<Phase>({ kind: 'editing', error: null });
  const [values, setValues] = useState({ accountId: '', waybill: '', source: '' });
  const [checked, setChecked] = useState(false);
  const [locked, setLocked] = useState(false);
  const busy = useRef(false);
  const alive = useRef<AbortController | null>(null);
  const onStatus = useCallback(
    (kind: 'expired' | 'forbidden') => (kind === 'forbidden' ? setLocked(true) : onExpired()),
    [onExpired]
  );
  const load = useLinkContext(token, draftId, attempt, onStatus);
  useEffect(() => () => alive.current?.abort(), []);

  const send = useCallback(
    (sent: LinkInput, retry: boolean) => {
      if (busy.current) return;
      busy.current = true;
      const controller = new AbortController();
      alive.current = controller;
      setPhase({ kind: 'pending', sent, retry });
      const status = (code: number) =>
        (code === 401 || code === 403) && onStatus(code === 401 ? 'expired' : 'forbidden');
      linkWaybill(token, draftId, sent, status, controller.signal)
        .then(
          (answer) => afterAnswer(sent, retry, answer),
          (caught: unknown) => {
            if (controller.signal.aborted) return null;
            const error = caught instanceof LinkError ? caught : new LinkError('unknown', null);
            return afterAnswer(sent, retry, error);
          }
        )
        .then((next) => {
          busy.current = false;
          if (!next || controller.signal.aborted) return;
          setPhase(next);
          if (next.kind === 'editing' && next.error?.kind === 'version_conflict')
            setAttempt((n) => n + 1);
        });
    },
    [token, draftId, onStatus]
  );

  if (load.phase === 'failed' && !locked)
    return (
      <div role="alert" className={RISK} data-testid="link-load-error">
        <p>{LOAD_TEXT[load.kind]}</p>
        <Lookup id={load.correlationId} />
        {load.kind === 'unavailable' && (
          <button type="button" className="btn-secondary" onClick={() => setAttempt((n) => n + 1)}>
            Thử lại
          </button>
        )}
      </div>
    );
  const context =
    load.phase === 'ready' ? load.context : load.phase === 'loading' ? load.last : null;
  if (phase.kind === 'linked') {
    const { link, correlationId } = phase;
    return (
      <div role="status" className={OK} data-testid="link-success">
        <p className="font-medium">Đã liên kết vận đơn {link.waybill_code}.</p>
        <p>
          {CARRIER_LABEL[link.carrier_code]} · {SOURCE_LABEL[link.source]} · phiên bản{' '}
          {link.draft_version} · {formatDateTime(link.linked_at) ?? 'chưa rõ thời gian'}
        </p>
        <Link className="btn-primary" href={`/shipments/${link.shipment_id}/tracking`}>
          Xem vận đơn
        </Link>
        <Lookup id={correlationId} />
      </div>
    );
  }
  if (locked || phase.kind === 'ended') {
    const error = phase.kind === 'ended' ? phase.error : null;
    const unsure = phase.kind === 'ended' ? phase.unsure : phase.kind === 'unknown';
    return (
      <div role="alert" className={WARN} data-testid="link-ended">
        <p>
          {FAILURE_TEXT[locked ? 'forbidden' : (error?.kind ?? 'forbidden')]} {unsure && UNSURE}
        </p>
        <Lookup id={error?.correlationId ?? null} />
        <Link className="btn-secondary" href={`/shipment-drafts/${encodeURIComponent(draftId)}`}>
          Về bản nháp
        </Link>
      </div>
    );
  }
  if (!context) return <p role="status">Đang tải bản nháp…</p>;
  if (context.status !== 'DRAFT')
    return (
      <div role="status" className={WARN} data-testid="link-not-draft">
        <p>{FAILURE_TEXT.not_editable}</p>
        <Link className="btn-secondary" href={`/shipment-drafts/${encodeURIComponent(draftId)}`}>
          Về bản nháp
        </Link>
      </div>
    );
  if (context.accounts.length === 0)
    return (
      <div role="status" className={WARN} data-testid="link-no-account">
        <p>Bạn chưa có tài khoản hãng nào dùng được cho kho gửi của đơn này.</p>
        <Link className="btn-secondary" href="/settings/carriers">
          Kết nối hãng vận chuyển
        </Link>
      </div>
    );

  const frozen = phase.kind === 'pending' || phase.kind === 'unknown';
  const shown = frozen ? phase.sent : null;
  const form = shown
    ? { accountId: shown.carrier_account_id, waybill: shown.waybill_code, source: shown.source }
    : values;
  const error = phase.kind === 'editing' || phase.kind === 'unknown' ? phase.error : null;
  const serverFields: LinkField[] =
    error?.kind === 'waybill_taken' ? ['waybill_code'] : (error?.fields ?? []);
  const fields = new Set([...(checked ? checkLinkForm(form) : []), ...serverFields]);
  const message = (field: LinkField) =>
    error?.kind === 'waybill_taken' && field === 'waybill_code'
      ? FIELD_TEXT.waybill_taken
      : field === 'carrier_account_id' && error?.accountNotUsable
        ? FIELD_TEXT.account_not_usable
        : FIELD_TEXT[field];
  const edit = (key: keyof typeof values) => (e: { target: { value: string } }) => {
    setValues((v) => ({ ...v, [key]: e.target.value }));
    if (phase.kind === 'editing' && phase.error) setPhase({ kind: 'editing', error: null });
  };
  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    if (phase.kind === 'unknown') return send(phase.sent, true);
    if (frozen || load.phase !== 'ready') return;
    setChecked(true);
    if (checkLinkForm(values).length > 0) return;
    send(
      {
        version: context.version,
        carrier_account_id: values.accountId,
        waybill_code: values.waybill,
        source: values.source as LinkInput['source'],
      },
      false
    );
  };
  const fieldProps = (field: LinkField) => ({
    id: `link-${field}`,
    disabled: frozen,
    'aria-invalid': fields.has(field) || undefined,
    'aria-describedby': fields.has(field) ? `link-${field}-error` : undefined,
  });
  const fieldError = (field: LinkField) =>
    fields.has(field) && (
      <p id={`link-${field}-error`} className="text-xs text-[var(--status-risk-text)]">
        {message(field)}
      </p>
    );

  return (
    <form className="max-w-xl space-y-3" onSubmit={submit} noValidate data-testid="link-form">
      <p className="text-sm text-[var(--text-muted)]">
        Dùng khi vận đơn đã được tạo trên cổng hãng hoặc thủ công. Bản nháp phiên bản{' '}
        {context.version} sẽ trở thành vận đơn mang mã này.
      </p>
      <div className="space-y-1">
        <label htmlFor="link-carrier_account_id">Tài khoản hãng</label>
        <select
          className="input"
          value={form.accountId}
          onChange={edit('accountId')}
          {...fieldProps('carrier_account_id')}
        >
          <option value="">Chọn tài khoản</option>
          {context.accounts.map((a) => (
            <option key={a.account_id} value={a.account_id}>
              {CARRIER_LABEL[a.carrier_code]} · tài khoản …{a.account_id.slice(-6)}
            </option>
          ))}
        </select>
        {fieldError('carrier_account_id')}
      </div>
      <div className="space-y-1">
        <label htmlFor="link-waybill_code">Mã vận đơn</label>
        <input
          className="input font-mono"
          autoComplete="off"
          value={form.waybill}
          onChange={edit('waybill')}
          {...fieldProps('waybill_code')}
        />
        {fieldError('waybill_code')}
      </div>
      <div className="space-y-1">
        <label htmlFor="link-source">Nơi tạo vận đơn</label>
        <select
          className="input"
          value={form.source}
          onChange={edit('source')}
          {...fieldProps('source')}
        >
          <option value="">Chọn nơi tạo</option>
          <option value="CARRIER_PORTAL">{SOURCE_LABEL.CARRIER_PORTAL}</option>
          <option value="MANUAL">{SOURCE_LABEL.MANUAL}</option>
        </select>
        {fieldError('source')}
      </div>
      {error && error.kind !== 'waybill_taken' && (
        <div
          role="alert"
          className={phase.kind === 'unknown' ? RISK : WARN}
          data-testid="link-error"
        >
          <p>
            {FAILURE_TEXT[error.kind]}
            {error.kind === 'version_conflict' && error.currentVersion
              ? ` Phiên bản hiện tại: ${error.currentVersion}.`
              : ''}
            {phase.kind === 'unknown' && error.kind !== 'unknown' ? ` ${UNSURE}` : ''}
          </p>
          <Lookup id={error.correlationId} />
        </div>
      )}
      <button
        type="submit"
        className="btn-primary"
        disabled={phase.kind === 'pending' || (phase.kind === 'editing' && load.phase !== 'ready')}
        data-testid="link-submit"
      >
        {phase.kind === 'pending'
          ? 'Đang liên kết…'
          : phase.kind === 'unknown'
            ? 'Thử lại'
            : 'Liên kết vận đơn'}
      </button>
    </form>
  );
}
