'use client';

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { CorrelationId, ErrorPanel, ForbiddenPanel } from '@/components/notifications/StatePanels';
import { SessionScreen, type SessionInvalid } from '@/features/cod-ledger/SessionScreen';
import { beginLedgerSession, isCurrentSession } from '@/features/cod-ledger/session-end';
import {
  CANONICAL_CARRIERS,
  type CarrierCode,
  listUnmappedTrackingStatuses,
  publishTrackingStatusMappingVersion,
  resolveTrackingStatus,
  TRACKING_CANONICAL_STATUSES,
  type TrackingCanonicalStatus,
  type TrackingStatusMappingEntry,
  type TrackingStatusMappingVersionPublished,
  type TrackingStatusResolution,
  type UnmappedStatusPage,
  publishInputProblem,
} from './tracking-status-mappings-api';

type QueueState =
  | { kind: 'loading' }
  | { kind: 'ready'; page: UnmappedStatusPage; correlationId: string | null }
  | { kind: 'forbidden'; correlationId: string | null }
  | { kind: 'error'; message: string; correlationId: string | null };

interface DraftEntryRow {
  id: number;
  rawStatus: string;
  canonicalStatus: TrackingCanonicalStatus | '';
}

const CANONICAL_LABELS: Record<TrackingCanonicalStatus, string> = {
  READY_TO_PICK: 'READY_TO_PICK (Chờ lấy hàng)',
  PICKING: 'PICKING (Đang lấy hàng)',
  PICKED: 'PICKED (Đã lấy hàng)',
  IN_TRANSIT: 'IN_TRANSIT (Đang trung chuyển)',
  OUT_FOR_DELIVERY: 'OUT_FOR_DELIVERY (Đang giao hàng)',
  DELIVERED: 'DELIVERED (Đã giao)',
  DELIVERY_FAILED: 'DELIVERY_FAILED (Giao thất bại)',
  RETURNING: 'RETURNING (Đang hoàn)',
  RETURNED: 'RETURNED (Đã hoàn)',
  CANCELLED: 'CANCELLED (Đã hủy)',
  LOST: 'LOST (Thất lạc)',
  DAMAGED: 'DAMAGED (Hư hỏng)',
};

const PUBLISH_FIELD_IDS = {
  carrier_code: 'trk03-pub-carrier',
  version: 'trk03-pub-version',
  source: 'trk03-pub-source',
  evidence_ref: 'trk03-pub-evidence',
  effective_from: 'trk03-pub-effective',
} as const;

function TrackingStatusMappingsWorkspace({
  token,
  onSessionInvalid,
}: {
  token: string;
  onSessionInvalid: SessionInvalid;
}) {
  const [carrierFilter, setCarrierFilter] = useState<CarrierCode | ''>('');
  const [page, setPage] = useState(1);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [queueState, setQueueState] = useState<QueueState>({ kind: 'loading' });

  // Publish version form state
  const [pubCarrier, setPubCarrier] = useState<'GHN' | 'GHTK' | 'VIETTEL_POST' | 'JT'>('GHN');
  const [pubVersion, setPubVersion] = useState('');
  const [pubEffectiveFrom, setPubEffectiveFrom] = useState('');
  const [pubSource, setPubSource] = useState('');
  const [pubEvidenceRef, setPubEvidenceRef] = useState('');
  const [draftEntries, setDraftEntries] = useState<DraftEntryRow[]>([
    { id: 1, rawStatus: '', canonicalStatus: '' },
  ]);
  const [nextRowId, setNextRowId] = useState(2);
  const [publishing, setPublishing] = useState(false);
  const [publishNotice, setPublishNotice] = useState<{
    tone: 'success' | 'error';
    message: string;
    published?: TrackingStatusMappingVersionPublished;
    correlationId: string | null;
  } | null>(null);

  // Resolve lookup tester state
  const [resCarrier, setResCarrier] = useState<'GHN' | 'GHTK' | 'VIETTEL_POST' | 'JT'>('GHN');
  const [resRawStatus, setResRawStatus] = useState('');
  const [resAt, setResAt] = useState('');
  const [resolving, setResolving] = useState(false);
  // Id of the field a rejected submit points at (aria-invalid + focus); cleared when it is edited.
  const [pubInvalid, setPubInvalid] = useState<string | null>(null);
  const [resInvalid, setResInvalid] = useState(false);
  const [resolveResult, setResolveResult] = useState<
    | { ok: true; data: TrackingStatusResolution; correlationId: string | null }
    | { ok: false; message: string; correlationId: string | null }
    | null
  >(null);

  const navLinks = [
    { href: '/admin/audit', label: 'Nhật ký kiểm toán nền tảng' },
    { href: '/admin/jobs', label: 'Tác vụ nền tảng' },
    { href: '/exceptions', label: 'Hộp công việc ngoại lệ' },
  ];

  useEffect(() => {
    const controller = new AbortController();
    const session = beginLedgerSession(token);
    void listUnmappedTrackingStatuses(
      token,
      { carrierCode: carrierFilter, page, pageSize: 50 },
      controller.signal
    )
      .then((res) => {
        if (!isCurrentSession(session)) return;
        if (!res.ok) {
          if (res.kind === 'unauthorized') {
            onSessionInvalid(session, res.correlationId);
            return;
          }
          if (res.kind === 'forbidden') {
            setQueueState({ kind: 'forbidden', correlationId: res.correlationId });
            return;
          }
          setQueueState({
            kind: 'error',
            message:
              res.kind === 'network'
                ? 'Không thể kết nối máy chủ để tải hàng đợi trạng thái chưa ánh xạ.'
                : 'Không thể tải danh sách trạng thái hãng chưa ánh xạ.',
            correlationId: res.correlationId,
          });
          return;
        }
        setQueueState({ kind: 'ready', page: res.data, correlationId: res.correlationId });
      })
      .catch((error: unknown) => {
        if (error instanceof DOMException && error.name === 'AbortError') return;
        if (!isCurrentSession(session)) return;
        setQueueState({
          kind: 'error',
          message: 'Không thể tải danh sách trạng thái hãng chưa ánh xạ.',
          correlationId: null,
        });
      });
    return () => controller.abort();
  }, [carrierFilter, onSessionInvalid, page, reloadNonce, token]);

  function addToPublishDraft(carrier: CarrierCode, rawStatus: string) {
    if (carrier === 'GHN' || carrier === 'GHTK' || carrier === 'VIETTEL_POST' || carrier === 'JT') {
      setPubCarrier(carrier);
    }
    setDraftEntries((prev) => {
      if (prev.some((row) => row.rawStatus === rawStatus)) return prev;
      if (prev.length === 1 && prev[0]?.rawStatus === '') {
        return [{ id: prev[0].id, rawStatus, canonicalStatus: '' }];
      }
      return [...prev, { id: nextRowId, rawStatus, canonicalStatus: '' }];
    });
    setNextRowId((id) => id + 1);
  }

  async function handlePublish(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const entries: TrackingStatusMappingEntry[] = [];
    const reject = (fieldId: string, message: string) => {
      setPubInvalid(fieldId);
      setPublishNotice({ tone: 'error', message, correlationId: null });
      document.getElementById(fieldId)?.focus();
    };
    for (const [index, row] of draftEntries.entries()) {
      if (row.canonicalStatus === '') {
        reject(
          `trk03-canon-${row.id}`,
          `Chọn trạng thái chuẩn cho dòng ${index + 1} trước khi phát hành. Chưa có phiên bản nào được phát hành từ lần bấm này.`
        );
        return;
      }
      entries.push({ raw_status: row.rawStatus, canonical_status: row.canonicalStatus });
    }
    const payload = {
      carrier_code: pubCarrier,
      version: pubVersion,
      ...(pubEffectiveFrom.trim() ? { effective_from: pubEffectiveFrom.trim() } : {}),
      source: pubSource,
      evidence_ref: pubEvidenceRef,
      entries,
    };
    const problem = publishInputProblem(payload);
    if (problem) {
      const row = problem.entry === undefined ? draftEntries[0] : draftEntries[problem.entry];
      const fieldId =
        problem.field === 'entries'
          ? `trk03-${problem.part === 'canonical_status' ? 'canon' : 'raw'}-${row?.id ?? 1}`
          : PUBLISH_FIELD_IDS[problem.field];
      reject(fieldId, problem.message);
      return;
    }
    setPubInvalid(null);

    const session = beginLedgerSession(token);
    setPublishing(true);
    setPublishNotice(null);
    try {
      const res = await publishTrackingStatusMappingVersion(token, payload);
      if (!isCurrentSession(session)) return;
      if (!res.ok) {
        if (res.kind === 'unauthorized') {
          onSessionInvalid(session, res.correlationId);
          return;
        }
        if (res.kind === 'forbidden') {
          setPublishNotice({
            tone: 'error',
            message:
              'Chỉ quản trị viên nền tảng (PLATFORM_ADMIN) mới được phát hành phiên bản ánh xạ.',
            correlationId: res.correlationId,
          });
          return;
        }
        setPublishNotice({
          tone: 'error',
          message:
            res.kind === 'conflict'
              ? 'Phiên bản bị xung đột (trùng nhãn phiên bản hoặc mốc hiệu lực không lớn hơn phiên bản mới nhất của hãng).'
              : res.kind === 'validation'
                ? 'Dữ liệu phát hành phiên bản không hợp lệ (kiểm tra mốc thời gian không ở quá khứ và không trùng raw_status).'
                : res.kind === 'too_large'
                  ? 'Nội dung phiên bản vượt quá giới hạn 1 MiB.'
                  : 'Không thể phát hành phiên bản ánh xạ trạng thái lúc này.',
          correlationId: res.correlationId,
        });
        return;
      }
      setPublishNotice({
        tone: 'success',
        message: `Đã phát hành phiên bản ${res.data.version} cho ${res.data.carrier_code} (${res.data.entries.length} trạng thái, hiệu lực từ ${res.data.effective_from}).`,
        published: res.data,
        correlationId: res.correlationId,
      });
      setPubVersion('');
      setQueueState({ kind: 'loading' });
      setReloadNonce((n) => n + 1);
    } finally {
      if (isCurrentSession(session)) setPublishing(false);
    }
  }

  async function handleResolve(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!resRawStatus.trim()) {
      setResInvalid(true);
      document.getElementById('trk03-res-raw')?.focus();
      setResolveResult({
        ok: false,
        message: 'Vui lòng nhập nguyên văn mã trạng thái gốc của hãng để tra cứu.',
        correlationId: null,
      });
      return;
    }
    setResInvalid(false);
    const session = beginLedgerSession(token);
    setResolving(true);
    setResolveResult(null);
    try {
      const res = await resolveTrackingStatus(token, {
        carrierCode: resCarrier,
        rawStatus: resRawStatus,
        at: resAt.trim() || undefined,
      });
      if (!isCurrentSession(session)) return;
      if (!res.ok) {
        if (res.kind === 'unauthorized') {
          onSessionInvalid(session, res.correlationId);
          return;
        }
        setResolveResult({
          ok: false,
          message:
            res.kind === 'forbidden'
              ? 'Tra cứu trạng thái yêu cầu phiên cửa hàng có quyền shipment:track_exceptions.'
              : res.kind === 'validation'
                ? 'Tham số tra cứu không hợp lệ (kiểm tra mã hãng, raw_status hoặc mốc thời gian RFC 3339).'
                : 'Không thể tra cứu ánh xạ trạng thái lúc này.',
          correlationId: res.correlationId,
        });
        return;
      }
      setResolveResult({ ok: true, data: res.data, correlationId: res.correlationId });
    } finally {
      if (isCurrentSession(session)) setResolving(false);
    }
  }

  /** Marks the field a rejected publish points at and ties it to the error message. */
  const pubMark = (id: string) =>
    pubInvalid === id
      ? ({ 'aria-invalid': true, 'aria-describedby': 'trk03-publish-error' } as const)
      : {};
  const clearPub = (id: string) => {
    if (pubInvalid === id) setPubInvalid(null);
  };

  if (queueState.kind === 'forbidden') {
    return (
      <ForbiddenPanel
        message="Màn hình quản trị ánh xạ trạng thái hãng chỉ dành cho quản trị viên nền tảng (PLATFORM_ADMIN)."
        correlationId={queueState.correlationId}
        links={navLinks}
      />
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-slate-600">
          Ánh xạ trạng thái theo phiên bản bất biến (append-only, tiến về tương lai). Trạng thái lạ
          luôn giữ nguyên bản gốc và đánh dấu <span className="font-mono">UNMAPPED</span>, tuyệt đối
          không suy đoán mặc định (BR-TRK-03, CAR-GAP-06).
        </p>
        <div className="flex flex-wrap gap-3 text-sm">
          {navLinks.map((link) => (
            <Link
              key={link.href}
              href={link.href}
              className="font-medium text-blue-700 underline-offset-2 hover:underline"
            >
              {link.label}
            </Link>
          ))}
        </div>
      </div>

      {/* Unmapped queue section */}
      <section
        aria-labelledby="trk03-queue-heading"
        className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-4"
      >
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 id="trk03-queue-heading" className="text-base font-semibold text-slate-900">
              Hàng đợi trạng thái hãng chưa ánh xạ
            </h2>
            <p className="text-xs text-slate-600">
              Sắp xếp mới xuất hiện nhất trước, kèm kết quả đọc hiện tại (current) theo phiên bản
              đang có hiệu lực.
            </p>
          </div>
          <div className="flex flex-wrap items-end gap-2">
            <div>
              <label
                htmlFor="trk03-carrier-filter"
                className="block text-xs font-medium text-slate-700"
              >
                Lọc hãng vận chuyển
              </label>
              <select
                id="trk03-carrier-filter"
                value={carrierFilter}
                onChange={(e) => {
                  setCarrierFilter(e.target.value as CarrierCode | '');
                  setPage(1);
                  setQueueState({ kind: 'loading' });
                }}
                className="mt-1 rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-900"
              >
                <option value="">Tất cả hãng</option>
                {CANONICAL_CARRIERS.map((code) => (
                  <option key={code} value={code}>
                    {code}
                  </option>
                ))}
              </select>
            </div>
            <button
              type="button"
              onClick={() => {
                setQueueState({ kind: 'loading' });
                setReloadNonce((n) => n + 1);
              }}
              className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
            >
              Làm mới
            </button>
          </div>
        </div>

        {queueState.kind === 'loading' ? (
          <p className="text-sm text-slate-600">Đang tải hàng đợi trạng thái chưa ánh xạ...</p>
        ) : queueState.kind === 'error' ? (
          <ErrorPanel
            title="Không thể tải hàng đợi trạng thái chưa ánh xạ"
            error={{ message: queueState.message, correlationId: queueState.correlationId }}
            onRetry={() => {
              setQueueState({ kind: 'loading' });
              setReloadNonce((n) => n + 1);
            }}
          />
        ) : queueState.page.items.length === 0 ? (
          <p className="text-sm text-slate-600">
            Chưa có trạng thái thô chưa ánh xạ nào khớp bộ lọc hiện tại.
          </p>
        ) : (
          <div className="space-y-3">
            <p className="text-xs text-slate-600">
              Tổng {queueState.page.total} trạng thái · Trang {queueState.page.page}
            </p>
            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-slate-200 text-xs uppercase text-slate-500">
                    <th className="py-2 pr-3">Hãng</th>
                    <th className="py-2 pr-3">Raw status (nguyên văn)</th>
                    <th className="py-2 pr-3">Số lần gặp</th>
                    <th className="py-2 pr-3">Lý do gần nhất</th>
                    <th className="py-2 pr-3">Đọc hiện tại</th>
                    <th className="py-2">Thao tác</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {queueState.page.items.map((row) => (
                    <tr key={`${row.carrier_code}:${row.raw_status}`}>
                      <td className="py-2.5 pr-3 font-mono text-xs font-semibold text-slate-900">
                        {row.carrier_code}
                      </td>
                      <td className="py-2.5 pr-3 font-mono text-xs text-slate-900">
                        {row.raw_status}
                      </td>
                      <td className="py-2.5 pr-3 text-xs text-slate-700">{row.seen_count}</td>
                      <td className="py-2.5 pr-3 font-mono text-xs text-slate-700">
                        {row.last_reason}
                      </td>
                      <td className="py-2.5 pr-3 text-xs">
                        {row.current.disposition === 'MAPPED' ? (
                          <span className="font-mono font-medium text-emerald-800">
                            MAPPED → {row.current.canonical_status} ({row.current.mapping_version})
                          </span>
                        ) : (
                          <span className="font-mono font-medium text-amber-800">
                            UNMAPPED ({row.current.reason})
                          </span>
                        )}
                      </td>
                      <td className="py-2.5">
                        <button
                          type="button"
                          onClick={() => addToPublishDraft(row.carrier_code, row.raw_status)}
                          className="rounded-md border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
                        >
                          Đưa vào bản phát hành
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {queueState.correlationId ? <CorrelationId value={queueState.correlationId} /> : null}
          </div>
        )}
      </section>

      {/* Publish new mapping version */}
      <section
        aria-labelledby="trk03-publish-heading"
        className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-4"
      >
        <h2 id="trk03-publish-heading" className="text-base font-semibold text-slate-900">
          Phát hành phiên bản ánh xạ trạng thái mới (append-only)
        </h2>

        <form onSubmit={(e) => void handlePublish(e)} className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label
                htmlFor="trk03-pub-carrier"
                className="block text-xs font-medium text-slate-700"
              >
                Hãng vận chuyển (mã chuẩn)
              </label>
              <select
                id="trk03-pub-carrier"
                {...pubMark('trk03-pub-carrier')}
                value={pubCarrier}
                onChange={(e) => {
                  clearPub('trk03-pub-carrier');
                  setPubCarrier(e.target.value as 'GHN' | 'GHTK' | 'VIETTEL_POST' | 'JT');
                }}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
              >
                {CANONICAL_CARRIERS.map((code) => (
                  <option key={code} value={code}>
                    {code}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label
                htmlFor="trk03-pub-version"
                className="block text-xs font-medium text-slate-700"
              >
                Nhãn phiên bản (1–40 ký tự)
              </label>
              <input
                id="trk03-pub-version"
                {...pubMark('trk03-pub-version')}
                type="text"
                value={pubVersion}
                onChange={(e) => {
                  clearPub('trk03-pub-version');
                  setPubVersion(e.target.value);
                }}
                placeholder="VD: GHN-2026-12-06-v2"
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
              />
            </div>
            <div>
              <label
                htmlFor="trk03-pub-source"
                className="block text-xs font-medium text-slate-700"
              >
                Nguồn ánh xạ (source)
              </label>
              <input
                id="trk03-pub-source"
                {...pubMark('trk03-pub-source')}
                type="text"
                value={pubSource}
                onChange={(e) => {
                  clearPub('trk03-pub-source');
                  setPubSource(e.target.value);
                }}
                placeholder="VD: GHN API Spec v2.4"
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
              />
            </div>
            <div>
              <label
                htmlFor="trk03-pub-evidence"
                className="block text-xs font-medium text-slate-700"
              >
                Tham chiếu bằng chứng (evidence_ref)
              </label>
              <input
                id="trk03-pub-evidence"
                {...pubMark('trk03-pub-evidence')}
                type="text"
                value={pubEvidenceRef}
                onChange={(e) => {
                  clearPub('trk03-pub-evidence');
                  setPubEvidenceRef(e.target.value);
                }}
                placeholder="VD: TICKET-TRK-2026-1206"
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
              />
            </div>
            <div className="sm:col-span-2">
              <label
                htmlFor="trk03-pub-effective"
                className="block text-xs font-medium text-slate-700"
              >
                Thời điểm hiệu lực (tùy chọn, RFC 3339 — mặc định thời điểm hiện tại)
              </label>
              <input
                id="trk03-pub-effective"
                {...pubMark('trk03-pub-effective')}
                type="text"
                value={pubEffectiveFrom}
                onChange={(e) => {
                  clearPub('trk03-pub-effective');
                  setPubEffectiveFrom(e.target.value);
                }}
                placeholder="2026-12-07T00:00:00Z"
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900"
              />
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-800">
                Danh sách cặp ánh xạ ({draftEntries.length})
              </span>
              <button
                type="button"
                onClick={() => {
                  setDraftEntries((prev) => [
                    ...prev,
                    { id: nextRowId, rawStatus: '', canonicalStatus: '' },
                  ]);
                  setNextRowId((id) => id + 1);
                }}
                className="rounded-md border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Thêm dòng ánh xạ
              </button>
            </div>

            {draftEntries.map((row, idx) => (
              <div key={row.id} className="grid gap-2 sm:grid-cols-12 items-end">
                <div className="sm:col-span-5">
                  <label htmlFor={`trk03-raw-${row.id}`} className="block text-xs text-slate-600">
                    Raw status #{idx + 1} (giữ nguyên hoa/thường)
                  </label>
                  <input
                    id={`trk03-raw-${row.id}`}
                    {...pubMark(`trk03-raw-${row.id}`)}
                    type="text"
                    value={row.rawStatus}
                    onChange={(e) => {
                      clearPub(`trk03-raw-${row.id}`);
                      setDraftEntries((prev) =>
                        prev.map((item) =>
                          item.id === row.id ? { ...item, rawStatus: e.target.value } : item
                        )
                      );
                    }}
                    placeholder="VD: delivery_fail"
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 font-mono text-xs text-slate-900"
                  />
                </div>
                <div className="sm:col-span-5">
                  <label htmlFor={`trk03-canon-${row.id}`} className="block text-xs text-slate-600">
                    Trạng thái chuẩn #{idx + 1}
                  </label>
                  <select
                    id={`trk03-canon-${row.id}`}
                    aria-required="true"
                    {...pubMark(`trk03-canon-${row.id}`)}
                    value={row.canonicalStatus}
                    onChange={(e) => {
                      clearPub(`trk03-canon-${row.id}`);
                      setDraftEntries((prev) =>
                        prev.map((item) =>
                          item.id === row.id
                            ? {
                                ...item,
                                canonicalStatus: e.target.value as DraftEntryRow['canonicalStatus'],
                              }
                            : item
                        )
                      );
                    }}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs text-slate-900"
                  >
                    <option value="">Chọn trạng thái chuẩn</option>
                    {TRACKING_CANONICAL_STATUSES.map((st) => (
                      <option key={st} value={st}>
                        {CANONICAL_LABELS[st]}
                      </option>
                    ))}
                  </select>
                </div>
                <div className="sm:col-span-2">
                  <button
                    type="button"
                    disabled={draftEntries.length <= 1}
                    onClick={() =>
                      setDraftEntries((prev) => prev.filter((item) => item.id !== row.id))
                    }
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                  >
                    Xóa
                  </button>
                </div>
              </div>
            ))}
          </div>

          <button
            type="submit"
            disabled={publishing}
            className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {publishing ? 'Đang phát hành phiên bản...' : 'Phát hành phiên bản ánh xạ'}
          </button>

          {publishNotice ? (
            <div
              id="trk03-publish-error"
              role={publishNotice.tone === 'error' ? 'alert' : 'status'}
              className={`rounded-lg border p-3 text-sm space-y-1 ${
                publishNotice.tone === 'error'
                  ? 'border-rose-200 bg-rose-50 text-rose-900'
                  : 'border-emerald-200 bg-emerald-50 text-emerald-950'
              }`}
            >
              <p className="font-medium">{publishNotice.message}</p>
              {publishNotice.correlationId ? (
                <CorrelationId value={publishNotice.correlationId} />
              ) : null}
            </div>
          ) : null}
        </form>
      </section>

      {/* Live resolve tester */}
      <section
        aria-labelledby="trk03-resolve-heading"
        className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-4"
      >
        <h2 id="trk03-resolve-heading" className="text-base font-semibold text-slate-900">
          Tra cứu thử ánh xạ theo thời điểm (read-only)
        </h2>
        <form
          onSubmit={(e) => void handleResolve(e)}
          className="grid gap-3 sm:grid-cols-4 items-end"
        >
          <div>
            <label htmlFor="trk03-res-carrier" className="block text-xs font-medium text-slate-700">
              Hãng
            </label>
            <select
              id="trk03-res-carrier"
              value={resCarrier}
              onChange={(e) =>
                setResCarrier(e.target.value as 'GHN' | 'GHTK' | 'VIETTEL_POST' | 'JT')
              }
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-900"
            >
              {CANONICAL_CARRIERS.map((code) => (
                <option key={code} value={code}>
                  {code}
                </option>
              ))}
            </select>
          </div>
          <div>
            <label htmlFor="trk03-res-raw" className="block text-xs font-medium text-slate-700">
              Raw status
            </label>
            <input
              id="trk03-res-raw"
              type="text"
              value={resRawStatus}
              aria-invalid={resInvalid ? true : undefined}
              aria-describedby={resInvalid ? 'trk03-resolve-error' : undefined}
              onChange={(e) => {
                setResInvalid(false);
                setResRawStatus(e.target.value);
              }}
              placeholder="delivery_fail"
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 font-mono text-xs text-slate-900"
            />
          </div>
          <div>
            <label htmlFor="trk03-res-at" className="block text-xs font-medium text-slate-700">
              Mốc thời gian (tùy chọn)
            </label>
            <input
              id="trk03-res-at"
              type="text"
              value={resAt}
              onChange={(e) => setResAt(e.target.value)}
              placeholder="2026-12-06T01:00:00Z"
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 font-mono text-xs text-slate-900"
            />
          </div>
          <button
            type="submit"
            disabled={resolving}
            className="rounded-lg border border-slate-900 bg-white px-4 py-1.5 text-sm font-medium text-slate-900 hover:bg-slate-50 disabled:opacity-50"
          >
            {resolving ? 'Đang tra cứu...' : 'Tra cứu trạng thái'}
          </button>
        </form>

        {resolveResult ? (
          resolveResult.ok ? (
            <div
              role="status"
              className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-xs text-slate-800 space-y-1"
            >
              <p className="font-semibold">
                {resolveResult.data.disposition === 'MAPPED'
                  ? `MAPPED → ${resolveResult.data.canonical_status} (phiên bản ${resolveResult.data.mapping_version})`
                  : `UNMAPPED (${resolveResult.data.reason}) — giữ nguyên "${resolveResult.data.raw_status}"`}
              </p>
              <p className="font-mono text-slate-600">
                resolved_at: {resolveResult.data.resolved_at}
              </p>
              {resolveResult.correlationId ? (
                <CorrelationId value={resolveResult.correlationId} />
              ) : null}
            </div>
          ) : (
            <div
              id="trk03-resolve-error"
              role="alert"
              className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-900 space-y-1"
            >
              <p>{resolveResult.message}</p>
              {resolveResult.correlationId ? (
                <CorrelationId value={resolveResult.correlationId} />
              ) : null}
            </div>
          )
        ) : null}
      </section>
    </div>
  );
}

export function TrackingStatusMappingsPanel() {
  return (
    <SessionScreen
      title="Quản trị ánh xạ trạng thái hãng vận chuyển"
      intro="Theo dõi hàng đợi trạng thái thô chưa ánh xạ, phát hành phiên bản ánh xạ mới bất biến có nguồn kiểm chứng và tra cứu ánh xạ theo thời điểm."
    >
      {(token, onSessionInvalid) => (
        <TrackingStatusMappingsWorkspace token={token} onSessionInvalid={onSessionInvalid} />
      )}
    </SessionScreen>
  );
}
