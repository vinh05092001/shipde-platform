'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import type {
  ReturnConditionCorrectionInput,
  ReturnConditionInput,
  ReturnConditionRecord,
} from '@shipde/contracts';
import { AlertTriangle, CheckCircle2, ClipboardCheck, Lock, RefreshCw } from 'lucide-react';
import {
  CorrelationId,
  ErrorPanel,
  ForbiddenPanel,
  LoadingPanel,
} from '@/components/notifications/StatePanels';
import { clientRequestId } from '@/features/cod-ledger/cod-ledger-api';
import type { SessionInvalid } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession, isCurrentSession } from '@/features/cod-ledger/session-end';
import { useSessionRequest } from '@/features/cod-ledger/useSessionRequest';
import {
  CORRECTION_REASONS,
  correctReturnCondition,
  DAMAGE_LABELS,
  DAMAGE_STATES,
  ISSUE_LABELS,
  ITEM_LABELS,
  ITEM_STATES,
  loadReturnCondition,
  PACKAGE_LABELS,
  PACKAGE_STATES,
  parseQuantityInput,
  REASON_LABELS,
  recordReturnCondition,
  ReturnConditionMutationError,
  SEAL_LABELS,
  SEAL_STATES,
  type ConditionMutationKind,
} from './return-condition-api';

const dateTimeFmt = new Intl.DateTimeFormat('vi-VN', {
  dateStyle: 'short',
  timeStyle: 'short',
});

function formatTime(iso: string): string {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : dateTimeFmt.format(d);
}

interface FeedbackState {
  tone: 'success' | 'warn' | 'error';
  message: string;
  correlationId: string | null;
  reloadable?: boolean;
}

function AnswersFields({
  pkg,
  seal,
  item,
  qtyRaw,
  damage,
  disabled,
  onChange,
}: {
  pkg: ReturnConditionInput['package'];
  seal: ReturnConditionInput['seal'];
  item: ReturnConditionInput['item'];
  qtyRaw: string;
  damage: ReturnConditionInput['damage'];
  disabled: boolean;
  onChange: (patch: {
    pkg?: ReturnConditionInput['package'];
    seal?: ReturnConditionInput['seal'];
    item?: ReturnConditionInput['item'];
    qtyRaw?: string;
    damage?: ReturnConditionInput['damage'];
  }) => void;
}) {
  return (
    <div className="grid gap-4 sm:grid-cols-2">
      <div className="space-y-1.5">
        <label htmlFor="cond-package" className="block text-sm font-semibold">
          Bao bì ngoài
        </label>
        <select
          id="cond-package"
          value={pkg}
          disabled={disabled}
          onChange={(e) => onChange({ pkg: e.target.value as ReturnConditionInput['package'] })}
          className="w-full rounded-lg border border-(--border-subtle) px-3 py-2 text-sm"
        >
          {PACKAGE_STATES.map((s) => (
            <option key={s} value={s}>
              {PACKAGE_LABELS[s]}
            </option>
          ))}
        </select>
      </div>

      <div className="space-y-1.5">
        <label htmlFor="cond-seal" className="block text-sm font-semibold">
          Tem niêm phong
        </label>
        <select
          id="cond-seal"
          value={seal}
          disabled={disabled}
          onChange={(e) => onChange({ seal: e.target.value as ReturnConditionInput['seal'] })}
          className="w-full rounded-lg border border-(--border-subtle) px-3 py-2 text-sm"
        >
          {SEAL_STATES.map((s) => (
            <option key={s} value={s}>
              {SEAL_LABELS[s]}
            </option>
          ))}
        </select>
      </div>

      <div className="space-y-1.5">
        <label htmlFor="cond-item" className="block text-sm font-semibold">
          Hàng hóa bên trong
        </label>
        <select
          id="cond-item"
          value={item}
          disabled={disabled}
          onChange={(e) => {
            const nextItem = e.target.value as ReturnConditionInput['item'];
            onChange({
              item: nextItem,
              qtyRaw: nextItem === 'EMPTY' ? '0' : qtyRaw === '0' ? '1' : qtyRaw,
            });
          }}
          className="w-full rounded-lg border border-(--border-subtle) px-3 py-2 text-sm"
        >
          {ITEM_STATES.map((s) => (
            <option key={s} value={s}>
              {ITEM_LABELS[s]}
            </option>
          ))}
        </select>
      </div>

      <div className="space-y-1.5">
        <label htmlFor="cond-qty" className="block text-sm font-semibold">
          Số lượng thực nhận
        </label>
        <input
          id="cond-qty"
          type="number"
          inputMode="numeric"
          min={0}
          max={99999}
          step={1}
          disabled={disabled || item === 'EMPTY'}
          value={qtyRaw}
          onChange={(e) => onChange({ qtyRaw: e.target.value })}
          className="w-full rounded-lg border border-(--border-subtle) px-3 py-2 text-sm tabular-nums"
        />
      </div>

      <div className="space-y-1.5 sm:col-span-2">
        <label htmlFor="cond-damage" className="block text-sm font-semibold">
          Mức độ hư hại hàng hóa
        </label>
        <select
          id="cond-damage"
          value={damage}
          disabled={disabled}
          onChange={(e) => onChange({ damage: e.target.value as ReturnConditionInput['damage'] })}
          className="w-full rounded-lg border border-(--border-subtle) px-3 py-2 text-sm"
        >
          {DAMAGE_STATES.map((s) => (
            <option key={s} value={s}>
              {DAMAGE_LABELS[s]}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}

function RecordChecklistForm({
  token,
  receiptId,
  onSaved,
  onReload,
  onSessionInvalid,
}: {
  token: string;
  receiptId: string;
  onSaved: () => void;
  onReload: () => void;
  onSessionInvalid: SessionInvalid;
}) {
  const [pkg, setPkg] = useState<ReturnConditionInput['package']>('INTACT');
  const [seal, setSeal] = useState<ReturnConditionInput['seal']>('INTACT');
  const [item, setItem] = useState<ReturnConditionInput['item']>('MATCHES');
  const [qtyRaw, setQtyRaw] = useState('1');
  const [damage, setDamage] = useState<ReturnConditionInput['damage']>('NONE');
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<FeedbackState | null>(null);
  const keyRef = useRef<string>(clientRequestId());
  const savingRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => () => abortRef.current?.abort(), []);

  const qty = parseQuantityInput(qtyRaw);
  const qtyConsistent = qty !== null && (item === 'EMPTY') === (qty === 0);

  async function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (savingRef.current || !qtyConsistent || qty === null) return;

    savingRef.current = true;
    setSaving(true);
    setFeedback(null);

    const session = beginLedgerSession(token);
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      await recordReturnCondition(
        token,
        receiptId,
        { package: pkg, seal, item, received_quantity: qty, damage },
        keyRef.current,
        controller.signal
      );
      if (controller.signal.aborted || !isCurrentSession(session)) return;
      keyRef.current = clientRequestId();
      onSaved();
    } catch (caught: unknown) {
      if (!isCurrentSession(session)) return;
      if (
        caught instanceof ReturnConditionMutationError &&
        (caught.kind === 'session' || caught.kind === 'stale-session')
      ) {
        onSessionInvalid(session, caught.correlationId);
        return;
      }
      if (controller.signal.aborted) return;
      const err =
        caught instanceof ReturnConditionMutationError
          ? caught
          : new ReturnConditionMutationError('unavailable', null);
      const reloadable = err.kind === 'already-recorded' || err.kind === 'conflict';
      const warnKinds: ConditionMutationKind[] = ['forbidden', 'already-recorded', 'conflict'];
      setFeedback({
        tone: warnKinds.includes(err.kind) ? 'warn' : 'error',
        message: err.message,
        correlationId: err.correlationId,
        reloadable,
      });
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      savingRef.current = false;
      setSaving(false);
    }
  }

  return (
    <div className="space-y-4">
      {feedback && (
        <section
          role="alert"
          data-testid={`condition-feedback-${feedback.tone}`}
          className={
            feedback.tone === 'warn'
              ? 'flex flex-wrap items-start justify-between gap-3 rounded-xl border border-(--status-warn-border) bg-(--status-warn-bg) p-4 text-sm'
              : 'flex flex-wrap items-start justify-between gap-3 rounded-xl border border-(--status-risk-border) bg-(--status-risk-bg) p-4 text-sm'
          }
        >
          <div className="space-y-1">
            <p className="font-semibold">{feedback.message}</p>
            <CorrelationId value={feedback.correlationId} />
          </div>
          {feedback.reloadable && (
            <button type="button" className="btn-secondary shrink-0" onClick={onReload}>
              Tải lại biên bản
            </button>
          )}
        </section>
      )}

      <form
        onSubmit={handleSubmit}
        aria-labelledby="record-condition-heading"
        className="modern-card space-y-5 p-4 sm:p-5"
      >
        <div>
          <h2 id="record-condition-heading" className="flex items-center gap-2 font-semibold">
            <ClipboardCheck aria-hidden="true" className="h-5 w-5 text-(--status-ok-text)" />
            Lập biên bản kiểm tra tình trạng kiện hoàn
          </h2>
          <p className="mt-0.5 text-sm text-(--text-secondary)">
            Phiếu nhận chưa có biên bản tình trạng. Hãy kiểm đủ 5 tiêu chí trước khi lưu.
          </p>
        </div>

        <AnswersFields
          pkg={pkg}
          seal={seal}
          item={item}
          qtyRaw={qtyRaw}
          damage={damage}
          disabled={saving}
          onChange={(patch) => {
            if (patch.pkg !== undefined) setPkg(patch.pkg);
            if (patch.seal !== undefined) setSeal(patch.seal);
            if (patch.item !== undefined) setItem(patch.item);
            if (patch.qtyRaw !== undefined) setQtyRaw(patch.qtyRaw);
            if (patch.damage !== undefined) setDamage(patch.damage);
            keyRef.current = clientRequestId();
          }}
        />

        {!qtyConsistent && (
          <p className="text-xs font-semibold text-(--status-warn-text)">
            Kiện rỗng phải có số lượng bằng 0; kiện có hàng phải có số lượng từ 1 đến 99.999.
          </p>
        )}

        <div className="flex flex-wrap items-center justify-end gap-2 border-t border-(--border-subtle) pt-4">
          <button
            type="submit"
            className="btn-primary"
            disabled={saving || !qtyConsistent}
            aria-busy={saving}
          >
            {saving ? 'Đang lưu biên bản…' : 'Lưu biên bản kiểm hàng'}
          </button>
        </div>
      </form>
    </div>
  );
}

function RecordedChecklistView({
  token,
  receiptId,
  initial,
  onReload,
  onSessionInvalid,
}: {
  token: string;
  receiptId: string;
  initial: ReturnConditionRecord;
  onReload: () => void;
  onSessionInvalid: SessionInvalid;
}) {
  const [record, setRecord] = useState<ReturnConditionRecord>(initial);
  const [editing, setEditing] = useState(false);
  const [pkg, setPkg] = useState(initial.checklist.package);
  const [seal, setSeal] = useState(initial.checklist.seal);
  const [item, setItem] = useState(initial.checklist.item);
  const [qtyRaw, setQtyRaw] = useState(String(initial.checklist.quantity.received));
  const [damage, setDamage] = useState(initial.checklist.damage);
  const [reason, setReason] = useState<ReturnConditionCorrectionInput['reason']>('MISCOUNTED');
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<FeedbackState | null>(null);
  const keyRef = useRef<string>(clientRequestId());
  const savingRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => () => abortRef.current?.abort(), []);

  const { checklist } = record;
  const qty = parseQuantityInput(qtyRaw);
  const qtyConsistent = qty !== null && (item === 'EMPTY') === (qty === 0);
  const changed =
    pkg !== checklist.package ||
    seal !== checklist.seal ||
    item !== checklist.item ||
    qty !== checklist.quantity.received ||
    damage !== checklist.damage;

  async function handleCorrect(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (savingRef.current || !qtyConsistent || !changed || qty === null) return;

    savingRef.current = true;
    setSaving(true);
    setFeedback(null);

    const session = beginLedgerSession(token);
    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const updated = await correctReturnCondition(
        token,
        receiptId,
        {
          package: pkg,
          seal,
          item,
          received_quantity: qty,
          damage,
          reason,
          revision: record.revision,
        },
        keyRef.current,
        controller.signal
      );
      if (controller.signal.aborted || !isCurrentSession(session)) return;
      keyRef.current = clientRequestId();
      setRecord(updated.record);
      setEditing(false);
      setFeedback({
        tone: 'success',
        message: `Đã lưu hiệu chỉnh biên bản lên phiên bản ${updated.record.revision}.`,
        correlationId: updated.correlationId,
      });
    } catch (caught: unknown) {
      if (!isCurrentSession(session)) return;
      if (
        caught instanceof ReturnConditionMutationError &&
        (caught.kind === 'session' || caught.kind === 'stale-session')
      ) {
        onSessionInvalid(session, caught.correlationId);
        return;
      }
      if (controller.signal.aborted) return;
      const err =
        caught instanceof ReturnConditionMutationError
          ? caught
          : new ReturnConditionMutationError('unavailable', null);
      const reloadable = err.kind === 'revision-stale' || err.kind === 'conflict';
      const warnKinds: ConditionMutationKind[] = [
        'second-person',
        'forbidden',
        'revision-stale',
        'conflict',
      ];
      setFeedback({
        tone: warnKinds.includes(err.kind) ? 'warn' : 'error',
        message: err.message,
        correlationId: err.correlationId,
        reloadable,
      });
    } finally {
      if (abortRef.current === controller) abortRef.current = null;
      savingRef.current = false;
      setSaving(false);
    }
  }

  return (
    <div className="space-y-6">
      {feedback && (
        <section
          role={feedback.tone === 'success' ? 'status' : 'alert'}
          data-testid={`condition-feedback-${feedback.tone}`}
          className={
            feedback.tone === 'success'
              ? 'flex flex-wrap items-start justify-between gap-3 rounded-xl border border-(--status-ok-border) bg-(--status-ok-bg) p-4 text-sm'
              : feedback.tone === 'warn'
                ? 'flex flex-wrap items-start justify-between gap-3 rounded-xl border border-(--status-warn-border) bg-(--status-warn-bg) p-4 text-sm'
                : 'flex flex-wrap items-start justify-between gap-3 rounded-xl border border-(--status-risk-border) bg-(--status-risk-bg) p-4 text-sm'
          }
        >
          <div className="flex items-start gap-2.5">
            {feedback.tone === 'success' ? (
              <CheckCircle2
                aria-hidden="true"
                className="mt-0.5 h-5 w-5 shrink-0 text-(--status-ok-text)"
              />
            ) : (
              <Lock
                aria-hidden="true"
                className="mt-0.5 h-5 w-5 shrink-0 text-(--status-warn-text)"
              />
            )}
            <div className="space-y-1">
              <p className="font-semibold">{feedback.message}</p>
              <CorrelationId value={feedback.correlationId} />
            </div>
          </div>
          {feedback.reloadable && (
            <button type="button" className="btn-secondary shrink-0" onClick={onReload}>
              Tải lại bản mới nhất
            </button>
          )}
        </section>
      )}

      <section aria-labelledby="condition-result-heading" className="modern-card p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 id="condition-result-heading" className="font-semibold">
              Kết quả kiểm tra hàng hoàn · <span className="font-mono">{checklist.waybill}</span>
            </h2>
            <p className="mt-0.5 text-sm text-(--text-secondary) tabular-nums">
              Phiên bản {record.revision} · Kiểm lúc {formatTime(checklist.checked_at)}
            </p>
          </div>
          <span
            data-testid="condition-outcome-badge"
            className={
              checklist.outcome === 'OK'
                ? 'inline-flex items-center rounded-full border border-(--status-ok-border) bg-(--status-ok-bg) px-3 py-1 text-xs font-semibold text-(--status-ok-text)'
                : 'inline-flex items-center rounded-full border border-(--status-risk-border) bg-(--status-risk-bg) px-3 py-1 text-xs font-semibold text-(--status-risk-text)'
            }
          >
            {checklist.outcome === 'OK' ? 'Đạt chuẩn (OK)' : 'Có bất thường (ISSUE)'}
          </span>
        </div>

        <dl className="mt-4 grid gap-3 border-t border-(--border-subtle) pt-4 sm:grid-cols-2 lg:grid-cols-5">
          <div>
            <dt className="text-xs text-(--text-secondary)">Bao bì ngoài</dt>
            <dd className="mt-1 text-sm font-semibold">{PACKAGE_LABELS[checklist.package]}</dd>
          </div>
          <div>
            <dt className="text-xs text-(--text-secondary)">Tem niêm phong</dt>
            <dd className="mt-1 text-sm font-semibold">{SEAL_LABELS[checklist.seal]}</dd>
          </div>
          <div>
            <dt className="text-xs text-(--text-secondary)">Hàng hóa</dt>
            <dd className="mt-1 text-sm font-semibold">{ITEM_LABELS[checklist.item]}</dd>
          </div>
          <div>
            <dt className="text-xs text-(--text-secondary)">Số lượng nhận / dự kiến</dt>
            <dd className="mt-1 text-sm font-semibold tabular-nums">
              {checklist.quantity.received} /{' '}
              {checklist.quantity.expected === null ? 'Chưa xác minh' : checklist.quantity.expected}
            </dd>
          </div>
          <div>
            <dt className="text-xs text-(--text-secondary)">Mức độ hư hại</dt>
            <dd className="mt-1 text-sm font-semibold">{DAMAGE_LABELS[checklist.damage]}</dd>
          </div>
        </dl>

        {checklist.issues.length > 0 && (
          <div className="mt-4 flex flex-wrap gap-2 border-t border-(--border-subtle) pt-3">
            {checklist.issues.map((issue) => (
              <span
                key={issue}
                className="inline-flex items-center rounded-full border border-(--status-risk-border) bg-(--status-risk-bg) px-2.5 py-0.5 text-xs font-semibold text-(--status-risk-text)"
              >
                {ISSUE_LABELS[issue]}
              </span>
            ))}
          </div>
        )}

        <div className="mt-4 flex flex-wrap items-center justify-end gap-2 border-t border-(--border-subtle) pt-3">
          <button
            type="button"
            className="btn-secondary"
            onClick={() => setEditing((current) => !current)}
          >
            {editing ? 'Đóng khung hiệu chỉnh' : 'Hiệu chỉnh (người thứ hai)'}
          </button>
        </div>
      </section>

      {editing && (
        <form
          onSubmit={handleCorrect}
          aria-labelledby="correct-condition-heading"
          className="modern-card space-y-5 p-4 sm:p-5"
        >
          <div>
            <h2 id="correct-condition-heading" className="font-semibold">
              Hiệu chỉnh biên bản (yêu cầu người thứ hai)
            </h2>
            <p className="mt-0.5 text-sm text-(--text-secondary)">
              Bản cũ được lưu nguyên vẹn trong lịch sử hiệu chỉnh; người hiệu chỉnh phải khác người
              ghi gần nhất.
            </p>
          </div>

          <AnswersFields
            pkg={pkg}
            seal={seal}
            item={item}
            qtyRaw={qtyRaw}
            damage={damage}
            disabled={saving}
            onChange={(patch) => {
              if (patch.pkg !== undefined) setPkg(patch.pkg);
              if (patch.seal !== undefined) setSeal(patch.seal);
              if (patch.item !== undefined) setItem(patch.item);
              if (patch.qtyRaw !== undefined) setQtyRaw(patch.qtyRaw);
              if (patch.damage !== undefined) setDamage(patch.damage);
              keyRef.current = clientRequestId();
            }}
          />

          <div className="space-y-1.5">
            <label htmlFor="cond-reason" className="block text-sm font-semibold">
              Lý do hiệu chỉnh
            </label>
            <select
              id="cond-reason"
              value={reason}
              disabled={saving}
              onChange={(e) => {
                setReason(e.target.value as ReturnConditionCorrectionInput['reason']);
                keyRef.current = clientRequestId();
              }}
              className="w-full rounded-lg border border-(--border-subtle) px-3 py-2 text-sm"
            >
              {CORRECTION_REASONS.map((r) => (
                <option key={r} value={r}>
                  {REASON_LABELS[r]}
                </option>
              ))}
            </select>
          </div>

          <div className="flex flex-wrap items-center justify-end gap-2 border-t border-(--border-subtle) pt-4">
            <button
              type="submit"
              className="btn-primary"
              disabled={saving || !qtyConsistent || !changed}
              aria-busy={saving}
            >
              {saving ? 'Đang lưu hiệu chỉnh…' : 'Lưu hiệu chỉnh'}
            </button>
          </div>
        </form>
      )}

      {record.corrections.length > 0 && (
        <section aria-labelledby="corrections-history-heading" className="modern-card p-4 sm:p-5">
          <h2 id="corrections-history-heading" className="mb-3 font-semibold">
            Lịch sử hiệu chỉnh ({record.corrections.length})
          </h2>
          <div className="overflow-x-auto">
            <table
              aria-labelledby="corrections-history-heading"
              className="w-full min-w-max text-sm"
            >
              <thead className="text-(--text-secondary)">
                <tr>
                  <th scope="col" className="pb-2 pr-3 text-left">
                    Phiên bản
                  </th>
                  <th scope="col" className="pb-2 px-2 text-left">
                    Lý do
                  </th>
                  <th scope="col" className="pb-2 px-2 text-left">
                    Kết quả cũ
                  </th>
                  <th scope="col" className="pb-2 pl-2 text-right">
                    Thời điểm
                  </th>
                </tr>
              </thead>
              <tbody>
                {record.corrections.map((c) => (
                  <tr key={c.revision} className="border-t border-(--border-subtle)">
                    <th scope="row" className="py-2 pr-3 text-left tabular-nums">
                      v{c.revision}
                    </th>
                    <td className="py-2 px-2">{REASON_LABELS[c.reason]}</td>
                    <td className="py-2 px-2 text-(--text-secondary)">
                      {c.previous.outcome} · SL cũ: {c.previous.received_quantity}
                    </td>
                    <td className="py-2 pl-2 text-right tabular-nums text-(--text-secondary)">
                      {formatTime(c.corrected_at)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
    </div>
  );
}

export function ReturnConditionPanel({
  receiptId,
  token,
  onSessionInvalid,
}: {
  receiptId: string;
  token: string;
  onSessionInvalid: SessionInvalid;
}) {
  const [attempt, setAttempt] = useState(0);
  const query = useMemo(() => ({ receiptId, attempt }), [receiptId, attempt]);

  const { loading, data, failure } = useSessionRequest(
    token,
    query,
    loadReturnCondition,
    onSessionInvalid
  );

  const reload = () => setAttempt((current) => current + 1);

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3 text-sm">
          <Link href="/returns/expected" className="text-(--text-secondary) underline">
            Hàng hoàn chờ nhập kho
          </Link>
          <Link
            href={`/returns/${encodeURIComponent(receiptId)}/custody`}
            className="text-(--text-secondary) underline"
          >
            Chuỗi lưu giữ kiện hoàn
          </Link>
        </div>
        <button type="button" className="btn-secondary" disabled={loading} onClick={reload}>
          <RefreshCw aria-hidden="true" className="mr-1.5 inline h-4 w-4" />
          Tải lại
        </button>
      </div>

      {loading && <LoadingPanel label="Đang tải biên bản kiểm tra tình trạng kiện hoàn…" />}

      {!loading && data?.status === 'not-found' && (
        <section role="alert" data-testid="state-not-found" className="modern-card space-y-3 p-6">
          <h2 className="flex items-center gap-2 font-semibold">
            <AlertTriangle aria-hidden="true" className="h-5 w-5 text-(--status-warn-text)" />
            Không tìm thấy phiếu nhận hoàn (404)
          </h2>
          <p className="text-sm text-(--text-secondary)">
            Phiếu nhận hàng hoàn không tồn tại, chưa được quét nhận hoặc nằm ngoài phạm vi kho của
            bạn.
          </p>
          <CorrelationId value={data.correlationId} />
          <Link href="/returns/expected" className="btn-secondary">
            Về danh sách hàng hoàn
          </Link>
        </section>
      )}

      {!loading && data?.status === 'not-recorded' && (
        <RecordChecklistForm
          token={token}
          receiptId={receiptId}
          onSaved={reload}
          onReload={reload}
          onSessionInvalid={onSessionInvalid}
        />
      )}

      {!loading && data?.status === 'recorded' && (
        <RecordedChecklistView
          key={`${attempt}-${data.record.revision}`}
          token={token}
          receiptId={receiptId}
          initial={data.record}
          onReload={reload}
          onSessionInvalid={onSessionInvalid}
        />
      )}

      {!loading && !data && failure && failure.error.kind === 'forbidden' && (
        <ForbiddenPanel
          message="Vai trò của bạn chưa được cấp quyền xem hoặc lập biên bản kiểm tra hàng hoàn."
          correlationId={failure.correlationId}
          links={[{ href: '/', label: 'Về bảng điều khiển' }]}
        />
      )}

      {!loading && !data && failure && failure.error.kind !== 'forbidden' && (
        <ErrorPanel
          title="Chưa tải được biên bản kiểm tra hàng hoàn"
          error={{
            message: 'Hãy thử tải lại biên bản kiểm tra.',
            correlationId: failure.correlationId,
          }}
          onRetry={reload}
        />
      )}
    </div>
  );
}
