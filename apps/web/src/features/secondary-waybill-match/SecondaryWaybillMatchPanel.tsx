'use client';

import Link from 'next/link';
import { useRef, useState } from 'react';
import { ArrowUpRight, FileSearch, RefreshCw, Search, ScanLine } from 'lucide-react';
import { CorrelationId } from '@/components/notifications/StatePanels';
import { EmptyState } from '@/components/ui/EmptyState';
import { FilterBar, type FilterField } from '@/components/ui/FilterBar';
import { SectionCard } from '@/components/ui/SectionCard';
import { StatusBadge, shipmentStatusTone, type StatusTone } from '@/components/ui/StatusBadge';
import {
  CarrierAccountField,
  useCarrierAccountOptions,
  type AccountChoice,
} from '@/features/carriers/accounts/CarrierAccountPicker';
import { ENVIRONMENT_LABEL } from '@/features/carriers/accounts/form';
import type { CarrierAccountOption } from '@/features/carriers/accounts/options-api';
import { SessionScreen, type SessionInvalid } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession, isCurrentSession } from '@/features/cod-ledger/session-end';
import { CARRIER_LABEL, SHIPMENT_STATUS_LABEL } from '@/features/exceptions/labels';
import {
  lookupWaybillMatch,
  validateWaybillMatchQuery,
  type WaybillMatch,
  type WaybillMatchField,
} from './secondary-waybill-match-api';

const NAV_LINKS = [
  { href: '/reconciliation/carrier-statements', label: 'Bảng kê hãng vận chuyển' },
  { href: '/reconciliation/audit-dashboard', label: 'Bảng điều khiển đối soát' },
];

const REASON_LABELS: Record<NonNullable<WaybillMatch['reason']>, string> = {
  NO_CANDIDATE:
    'Không có vận đơn khớp trên tài khoản hãng đã chọn. Mã được so khớp chính xác, có phân biệt chữ hoa và chữ thường.',
  AMBIGUOUS_CANDIDATES:
    'Có từ 2 vận đơn trở lên cùng khớp. Hệ thống không tự chọn; hãy xử lý trong hàng đợi ghép tay.',
  NO_SOURCE_ORDER_ID: 'Không khớp theo mã vận đơn. Nhập mã đơn hàng nguồn để thử quy tắc phụ.',
};

const MATCH_STATUS: Record<WaybillMatch['status'], { label: string; tone: StatusTone }> = {
  MATCHED: { label: 'Khớp duy nhất', tone: 'ok' },
  AMBIGUOUS: { label: 'Có nhiều kết quả khớp', tone: 'warn' },
  NO_MATCH: { label: 'Không tìm thấy kết quả', tone: 'neutral' },
};

const RULE_LABEL: Record<WaybillMatch['rule'], string> = {
  PRIMARY_EXACT: 'Quy tắc chính: mã vận đơn',
  SECONDARY_EXACT: 'Quy tắc phụ: mã đơn hàng nguồn',
};

const INPUT = 'modern-input h-10 w-full min-w-0 rounded-md px-3';

function matchAccountChoices(options: CarrierAccountOption[]): AccountChoice[] {
  const labels = options.map(
    ({ carrier_code, alias, environment }) =>
      `${CARRIER_LABEL[carrier_code]} · ${alias} · ${ENVIRONMENT_LABEL[environment]}`
  );
  const counts = new Map<string, number>();
  const positions = new Map<string, number>();
  for (const label of labels) counts.set(label, (counts.get(label) ?? 0) + 1);
  return options.map(({ id }, index) => {
    const label = labels[index];
    if (counts.get(label) === 1) return { id, label };
    const position = (positions.get(label) ?? 0) + 1;
    positions.set(label, position);
    return { id, label: `${label} · Mục ${position}` };
  });
}

function SecondaryWaybillMatchWorkspace({
  token,
  onSessionInvalid,
}: {
  token: string;
  onSessionInvalid: SessionInvalid;
}) {
  const [carrierAccountId, setCarrierAccountId] = useState('');
  const accountOptions = useCarrierAccountOptions(token, undefined, matchAccountChoices);
  const [waybill, setWaybill] = useState('');
  const [sourceOrderId, setSourceOrderId] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [clientError, setClientError] = useState<string | null>(null);
  const [errorField, setErrorField] = useState<WaybillMatchField | null>(null);
  const fieldRefs = {
    waybill: useRef<HTMLInputElement>(null),
    sourceOrderId: useRef<HTMLInputElement>(null),
  };
  // The account picker is a select, or the typed UUID when its list cannot load.
  const accountRef = useRef<HTMLInputElement | HTMLSelectElement | null>(null);
  const invalidProps = (field: WaybillMatchField) =>
    errorField === field
      ? { 'aria-invalid': true as const, 'aria-describedby': 'waybill-match-form-error' }
      : {};
  const clearMark = (field: WaybillMatchField) => {
    if (errorField === field) {
      setErrorField(null);
      setClientError(null);
    }
  };
  const [forbiddenCid, setForbiddenCid] = useState<string | null | undefined>(undefined);
  const [notFoundCid, setNotFoundCid] = useState<string | null | undefined>(undefined);
  const [serverError, setServerError] = useState<{
    message: string;
    correlationId: string | null;
  } | null>(null);
  const [result, setResult] = useState<{
    data: WaybillMatch;
    correlationId: string | null;
  } | null>(null);

  async function executeLookup() {
    const validationError = validateWaybillMatchQuery({
      carrierAccountId,
      waybill,
      sourceOrderId,
    });
    if (validationError) {
      const { field, message } = validationError;
      setClientError(message);
      setErrorField(field);
      (field === 'carrierAccountId' ? accountRef : fieldRefs[field]).current?.focus();
      return;
    }
    setErrorField(null);

    const session = beginLedgerSession(token);
    setClientError(null);
    setNotFoundCid(undefined);
    setServerError(null);
    setSubmitting(true);
    try {
      const res = await lookupWaybillMatch(token, {
        carrierAccountId,
        waybill,
        sourceOrderId,
      });
      if (!isCurrentSession(session)) return;
      if (!res.ok) {
        if (res.kind === 'unauthorized') {
          onSessionInvalid(session, res.correlationId);
          return;
        }
        if (res.kind === 'forbidden') {
          setForbiddenCid(res.correlationId);
          return;
        }
        if (res.kind === 'not_found') {
          setResult(null);
          setNotFoundCid(res.correlationId);
          return;
        }
        setServerError({
          message:
            res.kind === 'validation'
              ? 'Thông tin tra cứu chưa hợp lệ. Hãy kiểm tra tài khoản hãng, mã vận đơn và mã đơn hàng nguồn.'
              : res.kind === 'network'
                ? 'Không thể kết nối tới máy chủ để tra cứu đối khớp vận đơn.'
                : 'Đã xảy ra lỗi hệ thống khi tra cứu đối khớp vận đơn.',
          correlationId: res.correlationId,
        });
        return;
      }
      setResult({ data: res.data, correlationId: res.correlationId });
    } finally {
      if (isCurrentSession(session)) setSubmitting(false);
    }
  }

  function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    void executeLookup();
  }

  const updateAccount = (value: string) => {
    setCarrierAccountId(value);
    clearMark('carrierAccountId');
  };
  const navLinks = NAV_LINKS.map((link) => (
    <Link key={link.href} href={link.href} className="btn-secondary">
      <ArrowUpRight size={16} aria-hidden="true" /> {link.label}
    </Link>
  ));

  if (forbiddenCid !== undefined) {
    return (
      <div role="alert" data-testid="state-forbidden">
        <EmptyState
          kind="forbidden"
          title="Bạn chưa có quyền tra cứu đối khớp vận đơn"
          description="Tài khoản chưa được cấp quyền chạy hoặc xem kiểm toán đối soát."
          action={<div className="flex flex-wrap justify-center gap-2">{navLinks}</div>}
        >
          <CorrelationId disclosure value={forbiddenCid} />
        </EmptyState>
      </div>
    );
  }

  const controls: FilterField[] = [
    {
      id: 'account-id',
      label: 'Tài khoản hãng vận chuyển',
      kind: 'select',
      value: carrierAccountId,
      renderControl: (inputId) => {
        const noteId = `${inputId}-accounts-note`;
        if (accountOptions.kind === 'loading' || accountOptions.kind === 'ok') {
          const state =
            accountOptions.kind === 'ok' &&
            carrierAccountId &&
            !accountOptions.options.some(({ id }) => id === carrierAccountId)
              ? {
                  ...accountOptions,
                  options: [
                    ...accountOptions.options,
                    { id: carrierAccountId, label: 'Tài khoản đã chọn' },
                  ],
                }
              : accountOptions;
          // The shared field keeps a prior value selectable even with an empty response.
          const retainedInEmpty =
            state !== accountOptions &&
            accountOptions.kind === 'ok' &&
            !accountOptions.options.length;
          const describedBy =
            [
              invalidProps('carrierAccountId')['aria-describedby'],
              retainedInEmpty ? noteId : undefined,
            ]
              .filter(Boolean)
              .join(' ') || undefined;
          return (
            <>
              <CarrierAccountField
                state={state}
                controlRef={accountRef}
                invalid={errorField === 'carrierAccountId'}
                describedBy={describedBy}
                id={inputId}
                value={carrierAccountId}
                onChange={updateAccount}
                className={INPUT}
              />
              {retainedInEmpty && (
                <p
                  id={noteId}
                  role="status"
                  data-testid="account-picker-empty"
                  className="text-meta text-(--text-secondary)"
                >
                  Chưa có tài khoản hãng nào trong phạm vi của bạn
                </p>
              )}
            </>
          );
        }

        const help =
          accountOptions.kind === 'forbidden'
            ? 'Bạn không có quyền xem danh sách tài khoản hãng.'
            : accountOptions.kind === 'expired'
              ? 'Phiên đăng nhập đã hết hạn nên không tải được danh sách. Hãy đăng nhập lại.'
              : 'Không tải được danh sách tài khoản hãng.';
        return (
          <>
            <p
              id={noteId}
              role="alert"
              data-testid={`account-picker-${accountOptions.kind}`}
              className="text-meta text-(--text-secondary)"
            >
              {help} Bạn có thể nhập mã tài khoản hãng để tra cứu.
            </p>
            <input
              ref={(input) => {
                accountRef.current = input;
              }}
              {...invalidProps('carrierAccountId')}
              aria-describedby={
                errorField === 'carrierAccountId' ? `waybill-match-form-error ${noteId}` : noteId
              }
              id={inputId}
              type="text"
              className={`${INPUT} font-mono`}
              value={carrierAccountId}
              placeholder="Nhập mã tài khoản hãng"
              autoComplete="off"
              spellCheck={false}
              onChange={(event) => updateAccount(event.target.value)}
            />
            <CorrelationId disclosure value={accountOptions.correlationId} />
          </>
        );
      },
    },
    {
      id: 'waybill',
      label: 'Mã vận đơn',
      kind: 'text',
      value: waybill,
      renderControl: (inputId) => (
        <input
          ref={fieldRefs.waybill}
          {...invalidProps('waybill')}
          id={inputId}
          type="text"
          placeholder="Ví dụ: GHN999888"
          value={waybill}
          onChange={(event) => {
            setWaybill(event.target.value);
            clearMark('waybill');
          }}
          className={`${INPUT} font-mono`}
        />
      ),
    },
    {
      id: 'source-order-id',
      label: 'Mã đơn hàng nguồn (tùy chọn)',
      kind: 'text',
      value: sourceOrderId,
      renderControl: (inputId) => (
        <input
          ref={fieldRefs.sourceOrderId}
          {...invalidProps('sourceOrderId')}
          id={inputId}
          type="text"
          placeholder="Ví dụ: DH-2026-001"
          value={sourceOrderId}
          onChange={(event) => {
            setSourceOrderId(event.target.value);
            clearMark('sourceOrderId');
          }}
          className={`${INPUT} font-mono`}
        />
      ),
    },
  ];

  return (
    <div className="grid min-w-0 gap-4">
      <nav aria-label="Trang đối soát liên quan" className="flex flex-wrap gap-2">
        {navLinks}
      </nav>

      <SectionCard title="Thông tin tra cứu" icon={Search}>
        <p className="mb-3 text-sm text-(--text-secondary)">
          Hệ thống tìm theo mã vận đơn chuẩn hóa trước. Nếu không khớp, mã đơn hàng nguồn được đối
          chiếu chính xác, có phân biệt chữ hoa và chữ thường. Quy tắc phụ chỉ nhận một vận đơn duy
          nhất trên cùng tài khoản hãng.
        </p>
        <FilterBar
          label="Tra cứu đối khớp vận đơn"
          idPrefix="match"
          fields={controls}
          showClear={false}
          onSubmit={handleSubmit}
          onChange={() => {}}
          onClear={() => {}}
          trailing={
            <button type="submit" disabled={submitting} className="btn-primary">
              <Search size={16} aria-hidden="true" />
              {submitting ? 'Đang đối khớp...' : 'Kiểm tra đối khớp'}
            </button>
          }
        />
        {clientError && (
          <p
            id="waybill-match-form-error"
            role="alert"
            className="mt-2 text-sm text-(--status-risk-text)"
          >
            {clientError}
          </p>
        )}
      </SectionCard>

      {notFoundCid !== undefined && (
        <div role="alert">
          <EmptyState
            icon={FileSearch}
            title="Không tìm thấy tài khoản hoặc vận đơn"
            description="Tài khoản hãng có thể không tồn tại hoặc vận đơn nằm ngoài phạm vi chi nhánh, kho được cấp quyền."
          >
            <CorrelationId disclosure value={notFoundCid} />
          </EmptyState>
        </div>
      )}

      {serverError && (
        <EmptyState
          kind="error"
          testId="state-error"
          title="Không thể tra cứu đối khớp vận đơn"
          description={serverError.message}
          action={
            <button type="button" className="btn-secondary" onClick={() => void executeLookup()}>
              <RefreshCw size={16} aria-hidden="true" /> Thử lại
            </button>
          }
        >
          <CorrelationId disclosure value={serverError.correlationId} />
        </EmptyState>
      )}

      {result && (
        <div role="status" aria-label="Kết quả đối khớp">
          <SectionCard
            title="Kết quả đối khớp"
            icon={FileSearch}
            actions={
              <>
                <StatusBadge {...MATCH_STATUS[result.data.status]} />
                <StatusBadge tone="info" label={RULE_LABEL[result.data.rule]} />
              </>
            }
          >
            <dl className="grid min-w-0 gap-3 text-sm sm:grid-cols-2">
              <div className="min-w-0">
                <dt className="text-meta text-(--text-secondary)">Mã vận đơn chuẩn hóa</dt>
                <dd
                  className="mt-1 truncate font-mono font-semibold"
                  title={result.data.normalized_waybill}
                >
                  {result.data.normalized_waybill}
                </dd>
              </div>
              <div className="min-w-0">
                <dt className="text-meta text-(--text-secondary)">Mã đơn nguồn đã gửi</dt>
                <dd
                  className="mt-1 truncate font-mono"
                  title={result.data.source_order_id ?? undefined}
                >
                  {result.data.source_order_id ?? 'Không nhập'}
                </dd>
              </div>
            </dl>

            {result.data.reason && (
              <EmptyState
                variant="plain"
                kind="filtered"
                title={
                  result.data.status === 'AMBIGUOUS'
                    ? 'Cần đối chiếu thủ công'
                    : 'Chưa có vận đơn khớp'
                }
                description={REASON_LABELS[result.data.reason]}
              />
            )}

            {result.data.shipment && (
              <div className="mt-4 space-y-2 border-t border-(--border-subtle) pt-3 text-sm">
                <p className="wrap-anywhere font-semibold">
                  Đã khớp duy nhất vận đơn {result.data.shipment.tracking_code} (
                  {CARRIER_LABEL[result.data.shipment.carrier_code]})
                </p>
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <p className="min-w-0 truncate" title={result.data.shipment.order_code}>
                    Mã đơn:{' '}
                    <span className="font-mono font-semibold">
                      {result.data.shipment.order_code}
                    </span>
                  </p>
                  <StatusBadge
                    tone={shipmentStatusTone(result.data.shipment.current_status)}
                    label={SHIPMENT_STATUS_LABEL[result.data.shipment.current_status]}
                  />
                </div>
                <div className="flex flex-wrap gap-2">
                  <Link
                    href={`/shipments/${encodeURIComponent(result.data.shipment.id)}/expected-fee`}
                    className="btn-secondary"
                  >
                    <ArrowUpRight size={16} aria-hidden="true" /> Xem cước dự kiến vận đơn
                  </Link>
                  <Link
                    href={`/shipments/${encodeURIComponent(result.data.shipment.id)}/fee-discrepancies`}
                    className="btn-secondary"
                  >
                    <ArrowUpRight size={16} aria-hidden="true" /> Xem chênh lệch phí
                  </Link>
                </div>
              </div>
            )}

            <details
              key={`${result.data.carrier_account_id}:${result.data.normalized_waybill}:${result.data.source_order_id ?? ''}:${result.correlationId ?? ''}`}
              className="mt-4 border-t border-(--border-subtle) pt-3 text-meta text-(--text-secondary)"
            >
              <summary className="cursor-pointer">Chi tiết kỹ thuật</summary>
              <p className="mt-2 break-all">
                Mã tài khoản hãng: <code>{result.data.carrier_account_id}</code>
              </p>
              <CorrelationId value={result.correlationId} />
            </details>
          </SectionCard>
        </div>
      )}
    </div>
  );
}

export function SecondaryWaybillMatchPanel() {
  return (
    <SessionScreen
      title="Tra cứu đối khớp vận đơn"
      intro="Kiểm tra vận đơn trên bảng kê theo mã vận đơn hoặc mã đơn hàng nguồn."
      headerIcon={ScanLine}
      discloseReference
    >
      {(token, onSessionInvalid) => (
        <SecondaryWaybillMatchWorkspace token={token} onSessionInvalid={onSessionInvalid} />
      )}
    </SessionScreen>
  );
}
