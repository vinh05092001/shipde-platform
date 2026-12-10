'use client';

import {
  Activity,
  BookOpen,
  ClipboardList,
  GitBranch,
  Layers,
  ListChecks,
  Plus,
  RefreshCw,
  Search,
  Send,
  Trash2,
} from 'lucide-react';
import Link from 'next/link';
import { useEffect, useState } from 'react';
import { CorrelationId, LoadingPanel } from '@/components/notifications/StatePanels';
import { EmptyState } from '@/components/ui/EmptyState';
import { FilterBar } from '@/components/ui/FilterBar';
import { SectionCard } from '@/components/ui/SectionCard';
import { StatCard } from '@/components/ui/StatCard';
import { CARRIER_LABEL, formatTime } from '@/features/tracking/labels';
import { CANONICAL_LABELS, MappingQueueRows, MappingResolution } from './MappingQueueRows';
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

function lookupCode(value: string | null) {
  return value ? (
    <>
      Mã tra cứu: <code className="break-all">{value}</code>
    </>
  ) : undefined;
}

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
    { href: '/admin/audit', label: 'Nhật ký kiểm toán nền tảng', icon: BookOpen },
    { href: '/admin/jobs', label: 'Tác vụ nền tảng', icon: Activity },
    { href: '/exceptions', label: 'Hộp công việc ngoại lệ', icon: ClipboardList },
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
            message: 'Chỉ quản trị viên nền tảng mới được phát hành phiên bản ánh xạ.',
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
                ? 'Dữ liệu phát hành phiên bản không hợp lệ (kiểm tra thời điểm không ở quá khứ và các mã gốc không trùng nhau).'
                : res.kind === 'too_large'
                  ? 'Nội dung phiên bản vượt quá giới hạn 1 MiB.'
                  : 'Không thể phát hành phiên bản ánh xạ trạng thái lúc này.',
          correlationId: res.correlationId,
        });
        return;
      }
      setPublishNotice({
        tone: 'success',
        message: `Đã phát hành phiên bản ${res.data.version} cho ${CARRIER_LABEL[res.data.carrier_code]} (${res.data.entries.length} trạng thái, hiệu lực từ ${formatTime(res.data.effective_from)}).`,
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
              ? 'Cần đăng nhập vào cửa hàng và có quyền theo dõi ngoại lệ giao hàng để tra cứu.'
              : res.kind === 'validation'
                ? 'Tham số tra cứu không hợp lệ (kiểm tra hãng, mã gốc hoặc mốc thời gian RFC 3339).'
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

  const navigation = (
    <nav aria-label="Trang quản trị liên quan" className="flex flex-wrap gap-2">
      {navLinks.map(({ href, label, icon: Icon }) => (
        <Link key={href} href={href} className="btn-secondary">
          <Icon aria-hidden="true" size={16} /> {label}
        </Link>
      ))}
    </nav>
  );

  if (queueState.kind === 'forbidden') {
    return (
      <div role="alert">
        <EmptyState
          kind="forbidden"
          title="Chỉ quản trị viên nền tảng mới có quyền xem"
          description="Tài khoản này chưa có quyền quản trị ánh xạ trạng thái hãng."
          testId="state-forbidden"
          action={navigation}
          details={lookupCode(queueState.correlationId)}
        />
      </div>
    );
  }

  const reloadQueue = () => {
    setQueueState({ kind: 'loading' });
    setReloadNonce((n) => n + 1);
  };
  const refreshButton = (label: string) => (
    <button type="button" className="btn-secondary" onClick={reloadQueue}>
      <RefreshCw size={16} aria-hidden="true" /> {label}
    </button>
  );
  const changeCarrier = (value: string) => {
    setCarrierFilter(value as CarrierCode | '');
    setPage(1);
    setQueueState({ kind: 'loading' });
  };

  const currentPage = queueState.kind === 'ready' ? queueState.page : null;
  const mapped =
    currentPage?.items.filter((row) => row.current.disposition === 'MAPPED').length ?? 0;
  const unmapped = (currentPage?.items.length ?? 0) - mapped;

  return (
    <div className="space-y-6">
      {navigation}
      {currentPage && (
        <div className="grid gap-3 sm:grid-cols-3">
          <StatCard
            label="Tổng trong hàng đợi"
            icon={Layers}
            value={currentPage.total}
            tone={currentPage.total ? 'brand' : 'neutral'}
          />
          <StatCard
            label="Đã ánh xạ"
            icon={ListChecks}
            value={mapped}
            hint="Trên trang này"
            tone={mapped ? 'ok' : 'neutral'}
          />
          <StatCard
            label="Chưa ánh xạ"
            icon={Activity}
            value={unmapped}
            hint="Trên trang này"
            tone={unmapped ? 'warn' : 'neutral'}
          />
        </div>
      )}

      <SectionCard
        title="Hàng đợi trạng thái hãng chưa ánh xạ"
        icon={ClipboardList}
        description="Mã mới xuất hiện nằm trên cùng. Kết quả dựa trên phiên bản đang có hiệu lực."
      >
        <div className="space-y-3">
          <FilterBar
            idPrefix="trk03"
            label="Lọc hàng đợi trạng thái hãng"
            fields={[
              {
                id: 'carrier-filter',
                kind: 'select',
                label: 'Lọc hãng vận chuyển',
                allLabel: 'Tất cả hãng',
                value: carrierFilter,
                options: CANONICAL_CARRIERS.map((code) => ({
                  value: code,
                  label: CARRIER_LABEL[code],
                })),
              },
            ]}
            onChange={(_id, value) => changeCarrier(value)}
            onClear={() => changeCarrier('')}
            trailing={refreshButton('Làm mới')}
          />
          {queueState.kind === 'loading' ? (
            <LoadingPanel label="Đang tải hàng đợi trạng thái chưa ánh xạ" />
          ) : queueState.kind === 'error' ? (
            <EmptyState
              kind="error"
              variant="plain"
              testId="state-error"
              title="Không thể tải hàng đợi trạng thái chưa ánh xạ"
              description={queueState.message}
              details={lookupCode(queueState.correlationId)}
              action={refreshButton('Thử lại')}
            />
          ) : (
            <>
              {queueState.page.items.length === 0 ? (
                <EmptyState
                  kind={carrierFilter ? 'filtered' : 'all-clear'}
                  variant="plain"
                  title="Không có trạng thái hãng cần đối chiếu"
                  description={carrierFilter ? 'Thử chọn hãng khác hoặc bỏ bộ lọc.' : undefined}
                />
              ) : (
                <>
                  <p className="text-meta text-(--text-secondary)">Trang {queueState.page.page}</p>
                  <MappingQueueRows rows={queueState.page.items} onStage={addToPublishDraft} />
                </>
              )}
              <CorrelationId disclosure value={queueState.correlationId} />
            </>
          )}
        </div>
      </SectionCard>

      <SectionCard
        title="Phát hành phiên bản ánh xạ trạng thái mới"
        icon={GitBranch}
        description="Phiên bản đã phát hành không chỉnh sửa được. Giữ nguyên mã hãng chưa có quy tắc, không tự đoán trạng thái."
      >
        <form onSubmit={(e) => void handlePublish(e)} className="space-y-4">
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label
                htmlFor="trk03-pub-carrier"
                className="block text-xs font-medium text-(--text-secondary)"
              >
                Hãng vận chuyển
              </label>
              <select
                id="trk03-pub-carrier"
                {...pubMark('trk03-pub-carrier')}
                value={pubCarrier}
                onChange={(e) => {
                  clearPub('trk03-pub-carrier');
                  setPubCarrier(e.target.value as 'GHN' | 'GHTK' | 'VIETTEL_POST' | 'JT');
                }}
                className="modern-input mt-1 w-full rounded-md px-3 py-2 text-sm"
              >
                {CANONICAL_CARRIERS.map((code) => (
                  <option key={code} value={code}>
                    {CARRIER_LABEL[code]}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label
                htmlFor="trk03-pub-version"
                className="block text-xs font-medium text-(--text-secondary)"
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
                placeholder="Ví dụ: GHN-2026-12-06-v2"
                className="modern-input mt-1 w-full rounded-md px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label
                htmlFor="trk03-pub-source"
                className="block text-xs font-medium text-(--text-secondary)"
              >
                Nguồn ánh xạ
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
                placeholder="Ví dụ: GHN API Spec v2.4"
                className="modern-input mt-1 w-full rounded-md px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label
                htmlFor="trk03-pub-evidence"
                className="block text-xs font-medium text-(--text-secondary)"
              >
                Tham chiếu bằng chứng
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
                placeholder="Ví dụ: Phiếu xác minh của hãng"
                className="modern-input mt-1 w-full rounded-md px-3 py-2 text-sm"
              />
            </div>
            <div className="sm:col-span-2">
              <label
                htmlFor="trk03-pub-effective"
                className="block text-xs font-medium text-(--text-secondary)"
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
                className="modern-input mt-1 w-full rounded-md px-3 py-2 text-sm"
              />
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-(--text-primary)">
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
                className="btn-secondary"
              >
                <Plus size={16} aria-hidden="true" /> Thêm dòng ánh xạ
              </button>
            </div>

            {draftEntries.map((row, idx) => (
              <div key={row.id} className="grid gap-2 sm:grid-cols-12 items-end">
                <div className="sm:col-span-5">
                  <label
                    htmlFor={`trk03-raw-${row.id}`}
                    className="block text-xs text-(--text-secondary)"
                  >
                    Mã gốc của hãng #{idx + 1} (giữ nguyên hoa/thường)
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
                    className="modern-input mt-1 w-full rounded-md px-3 py-2 text-sm"
                  />
                </div>
                <div className="sm:col-span-5">
                  <label
                    htmlFor={`trk03-canon-${row.id}`}
                    className="block text-xs text-(--text-secondary)"
                  >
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
                    className="modern-input mt-1 w-full rounded-md px-3 py-2 text-sm"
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
                    className="btn-secondary w-full"
                  >
                    <Trash2 size={16} aria-hidden="true" /> Xóa
                  </button>
                </div>
              </div>
            ))}
          </div>

          <button type="submit" disabled={publishing} className="btn-primary">
            <Send size={16} aria-hidden="true" />{' '}
            {publishing ? 'Đang phát hành phiên bản…' : 'Phát hành phiên bản ánh xạ'}
          </button>

          {publishNotice ? (
            <div
              id="trk03-publish-error"
              role={publishNotice.tone === 'error' ? 'alert' : 'status'}
              className={`rounded-lg border p-3 text-sm space-y-1 ${
                publishNotice.tone === 'error'
                  ? 'border-(--status-risk-border) bg-(--status-risk-bg) text-(--status-risk-text)'
                  : 'border-(--status-ok-border) bg-(--status-ok-bg) text-(--status-ok-text)'
              }`}
            >
              <p className="font-medium">{publishNotice.message}</p>
              {publishNotice.correlationId ? (
                <CorrelationId disclosure value={publishNotice.correlationId} />
              ) : null}
            </div>
          ) : null}
        </form>
      </SectionCard>

      <SectionCard
        title="Tra cứu thử ánh xạ theo thời điểm"
        icon={Search}
        description="Chỉ tra cứu, không thay đổi phiên bản đang có hiệu lực."
      >
        <div className="space-y-3">
          <form
            onSubmit={(e) => void handleResolve(e)}
            className="grid gap-3 sm:grid-cols-4 items-end"
          >
            <div>
              <label
                htmlFor="trk03-res-carrier"
                className="block text-xs font-medium text-(--text-secondary)"
              >
                Hãng
              </label>
              <select
                id="trk03-res-carrier"
                value={resCarrier}
                onChange={(e) =>
                  setResCarrier(e.target.value as 'GHN' | 'GHTK' | 'VIETTEL_POST' | 'JT')
                }
                className="modern-input mt-1 w-full rounded-md px-3 py-2 text-sm"
              >
                {CANONICAL_CARRIERS.map((code) => (
                  <option key={code} value={code}>
                    {CARRIER_LABEL[code]}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label
                htmlFor="trk03-res-raw"
                className="block text-xs font-medium text-(--text-secondary)"
              >
                Mã gốc của hãng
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
                className="modern-input mt-1 w-full rounded-md px-3 py-2 text-sm"
              />
            </div>
            <div>
              <label
                htmlFor="trk03-res-at"
                className="block text-xs font-medium text-(--text-secondary)"
              >
                Mốc thời gian (tùy chọn)
              </label>
              <input
                id="trk03-res-at"
                type="text"
                value={resAt}
                onChange={(e) => setResAt(e.target.value)}
                placeholder="2026-12-06T01:00:00Z"
                className="modern-input mt-1 w-full rounded-md px-3 py-2 text-sm"
              />
            </div>
            <button type="submit" disabled={resolving} className="btn-secondary">
              <Search size={16} aria-hidden="true" />{' '}
              {resolving ? 'Đang tra cứu…' : 'Tra cứu trạng thái'}
            </button>
          </form>

          {resolveResult ? (
            resolveResult.ok ? (
              <div
                role="status"
                className="rounded-lg border border-(--border-subtle) bg-(--bg-subtle) p-3 text-xs text-(--text-primary) space-y-1"
              >
                <MappingResolution value={resolveResult.data} />
                {resolveResult.data.disposition === 'UNMAPPED' && (
                  <p className="text-(--text-secondary)">
                    Giữ nguyên mã hãng:{' '}
                    <code className="break-all text-(--text-muted)">
                      {resolveResult.data.raw_status}
                    </code>
                  </p>
                )}
                <p className="tabular-nums text-(--text-secondary)">
                  Thời điểm tra cứu: {formatTime(resolveResult.data.resolved_at)}
                </p>
                <CorrelationId disclosure value={resolveResult.correlationId} />
              </div>
            ) : (
              <div
                id="trk03-resolve-error"
                role="alert"
                className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-900 space-y-1"
              >
                <p>{resolveResult.message}</p>
                {resolveResult.correlationId ? (
                  <CorrelationId disclosure value={resolveResult.correlationId} />
                ) : null}
              </div>
            )
          ) : null}
        </div>
      </SectionCard>
    </div>
  );
}

export function TrackingStatusMappingsPanel() {
  return (
    <SessionScreen
      title="Quản trị ánh xạ trạng thái hãng vận chuyển"
      intro="Đối chiếu mã trạng thái của hãng, phát hành quy tắc mới và tra cứu kết quả theo thời điểm."
      headerIcon={GitBranch}
      discloseReference
    >
      {(token, onSessionInvalid) => (
        <TrackingStatusMappingsWorkspace token={token} onSessionInvalid={onSessionInvalid} />
      )}
    </SessionScreen>
  );
}
