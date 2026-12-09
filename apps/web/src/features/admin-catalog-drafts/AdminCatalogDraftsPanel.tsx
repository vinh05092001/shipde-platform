'use client';

import Link from 'next/link';
import { useState } from 'react';
import { CorrelationId, ForbiddenPanel } from '@/components/notifications/StatePanels';
import { SessionScreen, type SessionInvalid } from '@/features/cod-ledger/SessionScreen';
import { isUuid } from '@/features/cod-ledger/cod-ledger-api';
import { beginLedgerSession, isCurrentSession } from '@/features/cod-ledger/session-end';
import {
  type CarrierCatalogDraft,
  type CarrierCatalogRow,
  type CarrierCatalogRowKind,
  type CarrierCatalogRowValues,
  createCatalogDraft,
  editCatalogDraftRow,
  isValidCatalogRevision,
  ROW_KINDS,
  validateCreateDraftInput,
  validateRowEditInput,
} from './admin-catalog-drafts-api';

const KIND_LABELS: Record<CarrierCatalogRowKind, string> = {
  carriers: 'Hãng vận chuyển (carriers)',
  services: 'Dịch vụ hãng (services)',
  statuses: 'Trạng thái chuẩn (statuses)',
  'fee-components': 'Thành phần phí (fee-components)',
  mappings: 'Ánh xạ tương thích (mappings)',
};

const CREATE_ERROR_ID = 'adm01-create-error';
const EDIT_ERROR_ID = 'adm01-edit-error';

type FormError = {
  message: string;
  correlationId: string | null;
  /** The input a rejected local check points at; null for server answers. */
  field?: string;
};

/** aria-invalid and aria-describedby for the input the current error points at. */
function fieldMarks(error: FormError | null, id: string, errorId: string) {
  return error?.field === id ? { 'aria-invalid': true as const, 'aria-describedby': errorId } : {};
}

/** The input to mark for a rejected row edit, checked in validateRowEditInput's order. */
function invalidEditField(revision: string, rowId: string, kind: CarrierCatalogRowKind): string {
  if (!isValidCatalogRevision(revision.trim())) return 'adm01-edit-revision';
  if (!isUuid(rowId.trim())) return 'adm01-edit-id';
  if (kind === 'mappings') return 'adm01-val-canon';
  return kind === 'statuses' ? 'adm01-val-label' : 'adm01-val-name';
}

/** Focus the first invalid input once the error is rendered. */
function focusField(id: string) {
  requestAnimationFrame(() => document.getElementById(id)?.focus());
}

function AdminCatalogDraftsWorkspace({
  token,
  onSessionInvalid,
}: {
  token: string;
  onSessionInvalid: SessionInvalid;
}) {
  const [forbiddenCid, setForbiddenCid] = useState<string | null | undefined>(undefined);

  // Create draft state
  const [newRevision, setNewRevision] = useState('');
  const [creating, setCreating] = useState(false);
  const [createdDraft, setCreatedDraft] = useState<{
    data: CarrierCatalogDraft;
    correlationId: string | null;
  } | null>(null);
  const [createError, setCreateError] = useState<FormError | null>(null);

  // Edit draft row state
  const [editRevision, setEditRevision] = useState('');
  const [editKind, setEditKind] = useState<CarrierCatalogRowKind>('carriers');
  const [editRowId, setEditRowId] = useState('');
  const [fieldName, setFieldName] = useState('');
  const [fieldLabel, setFieldLabel] = useState('');
  const [fieldDescription, setFieldDescription] = useState('');
  const [fieldIsActive, setFieldIsActive] = useState<'unchanged' | 'true' | 'false'>('unchanged');
  const [fieldIsRefundable, setFieldIsRefundable] = useState<'unchanged' | 'true' | 'false'>(
    'unchanged'
  );
  const [fieldVatApplicable, setFieldVatApplicable] = useState<'unchanged' | 'true' | 'false'>(
    'unchanged'
  );
  const [fieldDisposition, setFieldDisposition] = useState<'MAPPED' | 'UNMAPPED'>('MAPPED');
  const [fieldCanonicalCode, setFieldCanonicalCode] = useState('');
  const [editing, setEditing] = useState(false);
  const [editedRow, setEditedRow] = useState<{
    data: CarrierCatalogRow;
    correlationId: string | null;
  } | null>(null);
  const [editError, setEditError] = useState<FormError | null>(null);

  const navLinks = [
    { href: '/admin/catalog', label: 'Danh sách phiên bản danh mục' },
    { href: '/admin/tracking-status-mappings', label: 'Ánh xạ trạng thái vận trình' },
    { href: '/admin/audit', label: 'Nhật ký kiểm toán nền tảng' },
  ];

  async function handleCreateDraft(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmed = newRevision.trim();
    const err = validateCreateDraftInput(trimmed);
    if (err) {
      setCreateError({ message: err, correlationId: null, field: 'adm01-new-revision' });
      focusField('adm01-new-revision');
      return;
    }

    const session = beginLedgerSession(token);
    setCreating(true);
    setCreateError(null);
    setCreatedDraft(null);
    try {
      const res = await createCatalogDraft(token, { catalog_revision: trimmed });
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
        setCreateError({
          message:
            res.kind === 'conflict'
              ? 'Phiên bản danh mục này đã tồn tại (CATALOG_REVISION_EXISTS).'
              : res.kind === 'validation'
                ? 'Tên phiên bản nháp không hợp lệ hoặc không lớn hơn phiên bản đang chạy (live).'
                : 'Không thể khởi tạo phiên bản nháp danh mục hãng lúc này.',
          correlationId: res.correlationId,
        });
        return;
      }
      setCreatedDraft({ data: res.data, correlationId: res.correlationId });
      setEditRevision(res.data.catalog_revision);
    } finally {
      if (isCurrentSession(session)) setCreating(false);
    }
  }

  function buildRowValues(): CarrierCatalogRowValues {
    const values: CarrierCatalogRowValues = {};
    if (editKind === 'carriers' || editKind === 'services' || editKind === 'fee-components') {
      if (fieldName.trim()) values.name = fieldName.trim();
    }
    if (editKind === 'statuses') {
      if (fieldLabel.trim()) values.label = fieldLabel.trim();
    }
    if (editKind !== 'mappings' && fieldDescription.trim()) {
      values.description = fieldDescription.trim();
    }
    if (editKind === 'carriers' || editKind === 'services') {
      if (fieldIsActive !== 'unchanged') values.is_active = fieldIsActive === 'true';
    }
    if (editKind === 'fee-components') {
      if (fieldIsRefundable !== 'unchanged') values.is_refundable = fieldIsRefundable === 'true';
      if (fieldVatApplicable !== 'unchanged') {
        values.vat_applicable = fieldVatApplicable === 'true';
      }
    }
    if (editKind === 'mappings') {
      values.disposition = fieldDisposition;
      values.canonical_code =
        fieldDisposition === 'UNMAPPED' ? null : fieldCanonicalCode.trim() || null;
    }
    return values;
  }

  async function handleEditRow(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const values = buildRowValues();
    const err = validateRowEditInput({
      revision: editRevision,
      kind: editKind,
      rowId: editRowId,
      values,
    });
    if (err) {
      const field = invalidEditField(editRevision, editRowId, editKind);
      setEditError({ message: err, correlationId: null, field });
      focusField(field);
      return;
    }

    const session = beginLedgerSession(token);
    setEditing(true);
    setEditError(null);
    setEditedRow(null);
    try {
      const res = await editCatalogDraftRow(
        token,
        editRevision.trim(),
        editKind,
        editRowId.trim(),
        values
      );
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
        setEditError({
          message:
            res.kind === 'conflict'
              ? 'Phiên bản này không phải bản nháp nên không thể chỉnh sửa (CATALOG_REVISION_NOT_EDITABLE).'
              : res.kind === 'not_found'
                ? 'Không tìm thấy dòng danh mục trong phiên bản nháp đã chọn.'
                : res.kind === 'validation'
                  ? 'Trường chỉnh sửa không hợp lệ với loại dòng danh mục.'
                  : 'Không thể cập nhật dòng danh mục lúc này.',
          correlationId: res.correlationId,
        });
        return;
      }
      setEditedRow({ data: res.data, correlationId: res.correlationId });
    } finally {
      if (isCurrentSession(session)) setEditing(false);
    }
  }

  if (forbiddenCid !== undefined) {
    return (
      <ForbiddenPanel
        message="Quản trị bản nháp danh mục hãng vận chuyển chỉ dành cho quản trị viên nền tảng (PLATFORM_ADMIN)."
        correlationId={forbiddenCid}
        links={navLinks}
      />
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-slate-600">
          Sao chép phiên bản đang phục vụ thành bản nháp (<span className="font-mono">DRAFT</span>)
          và chỉnh sửa từng dòng có ghi nhật ký kiểm toán nền tảng mà không ảnh hưởng tới cửa hàng
          đang vận hành (BR-CAR-01, D7–D12).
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

      {/* Create draft revision */}
      <section
        aria-labelledby="adm01-create-heading"
        className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-4"
      >
        <h2 id="adm01-create-heading" className="text-base font-semibold text-slate-900">
          Khởi tạo phiên bản danh mục nháp mới
        </h2>
        <form
          onSubmit={(e) => void handleCreateDraft(e)}
          className="flex flex-wrap items-end gap-3"
        >
          <div className="min-w-64 flex-1">
            <label
              htmlFor="adm01-new-revision"
              className="block text-xs font-medium text-slate-700"
            >
              Mã phiên bản nháp (CATALOG-YYYY-MM-DD)
            </label>
            <input
              id="adm01-new-revision"
              type="text"
              value={newRevision}
              onChange={(e) => {
                setNewRevision(e.target.value);
                if (createError?.field) setCreateError(null);
              }}
              placeholder="CATALOG-2026-12-15"
              {...fieldMarks(createError, 'adm01-new-revision', CREATE_ERROR_ID)}
              className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900"
            />
          </div>
          <button
            type="submit"
            disabled={creating}
            className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {creating ? 'Đang sao chép từ bản live...' : 'Tạo bản nháp từ bản live'}
          </button>
        </form>

        {createError ? (
          <div
            id={CREATE_ERROR_ID}
            role="alert"
            className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900 space-y-1"
          >
            <p className="font-medium">{createError.message}</p>
            {createError.correlationId ? <CorrelationId value={createError.correlationId} /> : null}
          </div>
        ) : null}

        {createdDraft ? (
          <div
            role="status"
            className="rounded-lg border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-950 space-y-2"
          >
            <p className="font-semibold">
              Đã tạo bản nháp {createdDraft.data.catalog_revision} (sao chép từ{' '}
              {createdDraft.data.source_revision})
            </p>
            <p className="text-xs">
              Hãng: {createdDraft.data.counts.carriers} · Dịch vụ:{' '}
              {createdDraft.data.counts.services} · Trạng thái: {createdDraft.data.counts.statuses}{' '}
              · Phí: {createdDraft.data.counts.fee_components} · Ánh xạ:{' '}
              {createdDraft.data.counts.mappings} (chưa ánh xạ:{' '}
              {createdDraft.data.counts.unmapped_mappings})
            </p>
            {createdDraft.correlationId ? (
              <CorrelationId value={createdDraft.correlationId} />
            ) : null}
          </div>
        ) : null}
      </section>

      {/* Edit draft row */}
      <section
        aria-labelledby="adm01-edit-heading"
        className="rounded-xl border border-slate-200 bg-white p-5 shadow-xs space-y-4"
      >
        <h2 id="adm01-edit-heading" className="text-base font-semibold text-slate-900">
          Chỉnh sửa một dòng trong phiên bản nháp
        </h2>
        <form
          onSubmit={(e) => void handleEditRow(e)}
          onChange={() => {
            if (editError?.field) setEditError(null);
          }}
          className="space-y-4"
        >
          <div className="grid gap-3 sm:grid-cols-3">
            <div>
              <label
                htmlFor="adm01-edit-revision"
                className="block text-xs font-medium text-slate-700"
              >
                Mã phiên bản nháp
              </label>
              <input
                id="adm01-edit-revision"
                {...fieldMarks(editError, 'adm01-edit-revision', EDIT_ERROR_ID)}
                type="text"
                value={editRevision}
                onChange={(e) => setEditRevision(e.target.value)}
                placeholder="CATALOG-2026-12-15"
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900"
              />
            </div>
            <div>
              <label htmlFor="adm01-edit-kind" className="block text-xs font-medium text-slate-700">
                Bảng danh mục
              </label>
              <select
                id="adm01-edit-kind"
                value={editKind}
                onChange={(e) => setEditKind(e.target.value as CarrierCatalogRowKind)}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900"
              >
                {ROW_KINDS.map((kind) => (
                  <option key={kind} value={kind}>
                    {KIND_LABELS[kind]}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label htmlFor="adm01-edit-id" className="block text-xs font-medium text-slate-700">
                Mã dòng cần sửa (UUID)
              </label>
              <input
                id="adm01-edit-id"
                {...fieldMarks(editError, 'adm01-edit-id', EDIT_ERROR_ID)}
                type="text"
                value={editRowId}
                onChange={(e) => setEditRowId(e.target.value)}
                placeholder="xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx"
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-xs text-slate-900"
              />
            </div>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            {editKind === 'carriers' || editKind === 'services' || editKind === 'fee-components' ? (
              <div>
                <label
                  htmlFor="adm01-val-name"
                  className="block text-xs font-medium text-slate-700"
                >
                  Tên hiển thị (name)
                </label>
                <input
                  id="adm01-val-name"
                  {...fieldMarks(editError, 'adm01-val-name', EDIT_ERROR_ID)}
                  type="text"
                  value={fieldName}
                  onChange={(e) => setFieldName(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-900"
                />
              </div>
            ) : null}

            {editKind === 'statuses' ? (
              <div>
                <label
                  htmlFor="adm01-val-label"
                  className="block text-xs font-medium text-slate-700"
                >
                  Nhãn trạng thái (label)
                </label>
                <input
                  id="adm01-val-label"
                  {...fieldMarks(editError, 'adm01-val-label', EDIT_ERROR_ID)}
                  type="text"
                  value={fieldLabel}
                  onChange={(e) => setFieldLabel(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-900"
                />
              </div>
            ) : null}

            {editKind !== 'mappings' ? (
              <div>
                <label
                  htmlFor="adm01-val-desc"
                  className="block text-xs font-medium text-slate-700"
                >
                  Mô tả (description)
                </label>
                <input
                  id="adm01-val-desc"
                  type="text"
                  value={fieldDescription}
                  onChange={(e) => setFieldDescription(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-900"
                />
              </div>
            ) : null}

            {editKind === 'carriers' || editKind === 'services' ? (
              <div>
                <label
                  htmlFor="adm01-val-active"
                  className="block text-xs font-medium text-slate-700"
                >
                  Trạng thái hoạt động (is_active)
                </label>
                <select
                  id="adm01-val-active"
                  value={fieldIsActive}
                  onChange={(e) =>
                    setFieldIsActive(e.target.value as 'unchanged' | 'true' | 'false')
                  }
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-900"
                >
                  <option value="unchanged">Không thay đổi</option>
                  <option value="true">Hoạt động (true)</option>
                  <option value="false">Ngưng (false)</option>
                </select>
              </div>
            ) : null}

            {editKind === 'fee-components' ? (
              <>
                <div>
                  <label
                    htmlFor="adm01-val-refundable"
                    className="block text-xs font-medium text-slate-700"
                  >
                    Có thể hoàn phí (is_refundable)
                  </label>
                  <select
                    id="adm01-val-refundable"
                    value={fieldIsRefundable}
                    onChange={(e) =>
                      setFieldIsRefundable(e.target.value as 'unchanged' | 'true' | 'false')
                    }
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-900"
                  >
                    <option value="unchanged">Không thay đổi</option>
                    <option value="true">Có (true)</option>
                    <option value="false">Không (false)</option>
                  </select>
                </div>
                <div>
                  <label
                    htmlFor="adm01-val-vat"
                    className="block text-xs font-medium text-slate-700"
                  >
                    Áp dụng VAT (vat_applicable)
                  </label>
                  <select
                    id="adm01-val-vat"
                    value={fieldVatApplicable}
                    onChange={(e) =>
                      setFieldVatApplicable(e.target.value as 'unchanged' | 'true' | 'false')
                    }
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-900"
                  >
                    <option value="unchanged">Không thay đổi</option>
                    <option value="true">Có (true)</option>
                    <option value="false">Không (false)</option>
                  </select>
                </div>
              </>
            ) : null}

            {editKind === 'mappings' ? (
              <>
                <div>
                  <label
                    htmlFor="adm01-val-disp"
                    className="block text-xs font-medium text-slate-700"
                  >
                    Trạng thái ánh xạ (disposition)
                  </label>
                  <select
                    id="adm01-val-disp"
                    value={fieldDisposition}
                    onChange={(e) => setFieldDisposition(e.target.value as 'MAPPED' | 'UNMAPPED')}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm text-slate-900"
                  >
                    <option value="MAPPED">MAPPED</option>
                    <option value="UNMAPPED">UNMAPPED</option>
                  </select>
                </div>
                <div>
                  <label
                    htmlFor="adm01-val-canon"
                    className="block text-xs font-medium text-slate-700"
                  >
                    Mã chuẩn (canonical_code — để trống nếu UNMAPPED)
                  </label>
                  <input
                    id="adm01-val-canon"
                    {...fieldMarks(editError, 'adm01-val-canon', EDIT_ERROR_ID)}
                    type="text"
                    value={fieldCanonicalCode}
                    disabled={fieldDisposition === 'UNMAPPED'}
                    onChange={(e) => setFieldCanonicalCode(e.target.value)}
                    placeholder="VD: DELIVERY_FAILED"
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 font-mono text-xs text-slate-900 disabled:bg-slate-100"
                  />
                </div>
              </>
            ) : null}
          </div>

          <button
            type="submit"
            disabled={editing}
            className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-50"
          >
            {editing ? 'Đang lưu chỉnh sửa...' : 'Lưu chỉnh sửa dòng nháp'}
          </button>
        </form>

        {editError ? (
          <div
            id={EDIT_ERROR_ID}
            role="alert"
            className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-sm text-rose-900 space-y-1"
          >
            <p className="font-medium">{editError.message}</p>
            {editError.correlationId ? <CorrelationId value={editError.correlationId} /> : null}
          </div>
        ) : null}

        {editedRow ? (
          <div
            role="status"
            className="rounded-lg border border-emerald-200 bg-emerald-50 p-4 text-sm text-emerald-950 space-y-1"
          >
            <p className="font-semibold">
              Đã cập nhật dòng {editedRow.data.kind} ({editedRow.data.id}) trong{' '}
              {editedRow.data.catalog_revision}.
            </p>
            {editedRow.correlationId ? <CorrelationId value={editedRow.correlationId} /> : null}
          </div>
        ) : null}
      </section>
    </div>
  );
}

export function AdminCatalogDraftsPanel() {
  return (
    <SessionScreen
      title="Khởi tạo & chỉnh sửa bản nháp danh mục hãng"
      intro="Tạo phiên bản danh mục nháp sao chép từ bản live và cập nhật từng dòng danh mục có ghi nhận nhật ký kiểm toán nền tảng."
    >
      {(token, onSessionInvalid) => (
        <AdminCatalogDraftsWorkspace token={token} onSessionInvalid={onSessionInvalid} />
      )}
    </SessionScreen>
  );
}
