'use client';

import {
  locationMutationError,
  LocationHeader,
  LocationStatus,
  LocationFilters,
  LocationTable,
  CellText,
  LocationActions,
  type LocationAction,
  type LocationColumn,
  type LocationControls,
} from './LocationList';
import { SectionCard } from './ui/SectionCard';
import { EmptyState } from './ui/EmptyState';
import { StatusBadge } from './ui/StatusBadge';
import { BranchCodeConflictError } from '@/features/branch-list/branch-mutation-error';

import {
  BRANCH_COLUMN_LABELS,
  branchColumnValue,
  type BranchColumn,
} from '@/features/branch-list/branch-saved-views';

import {
  ShopBulkToolbar,
  ShopBulkCheckbox,
  useShopBulkEnabled,
} from '@/features/shop-bulk-status/ShopBulkStatus';

import Link from 'next/link';
import React, { useState, useMemo } from 'react';
import { useDialogFocus } from '@/features/carriers/catalog/useDialogFocus';
import {
  Building2,
  Plus,
  Edit3,
  CheckCircle2,
  AlertTriangle,
  ShieldAlert,
  RefreshCw,
  X,
  Save,
  Star,
  Phone,
  Search,
  Power,
  Info,
  History,
} from 'lucide-react';
import type { Branch, CreateBranchInput, UpdateBranchInput } from '@shipde/contracts';
import { type BranchFormState, validateBranchForm } from '@shipde/contracts';
import { useLimitMessage } from '@/features/shop-entitlements/shop-entitlements';
import { LimitNotice } from '@/features/shop-entitlements/LimitNotice';

export interface BranchManagementViewProps {
  branches?: Branch[];
  loading?: boolean;
  canEdit?: boolean;
  scopedStores?: string[] | null;
  error?: string | null;
  success?: string | null;
  initialFormOpen?: boolean;
  initialEditingBranch?: Branch | null;
  initialFormState?: Partial<BranchFormState>;
  initialValidationErrors?: Record<string, string>;
  onRefresh?: () => void;
  onCreate?: (input: CreateBranchInput) => Promise<void>;
  onUpdate?: (id: string, input: UpdateBranchInput) => Promise<void>;
  onActivate?: (id: string) => Promise<void>;
  onDeactivate?: (id: string) => Promise<void>;
  /**
   * FEAT-COM-02 B3: the server pages and filters the rows. The status tabs are driven by the
   * caller, rows are shown as received, and the client-only search and per-page counts are hidden.
   */
  visibleColumns?: BranchColumn[] | null;
  controls?: LocationControls;
  serverList?: {
    status: 'ALL' | 'ACTIVE' | 'INACTIVE';
    /** Matching branches across all pages; null until the server has answered. */
    total: number | null;
    onStatusChange: (status: 'ALL' | 'ACTIVE' | 'INACTIVE') => void;
  };
  /** Opens the branch's activity history (FEAT-COM-07); read-only readers get it too. */
  onViewActivity?: (branch: Branch) => void;
}

export function BranchManagementView({
  branches = [],
  loading = false,
  canEdit = false,
  scopedStores = null,
  error = null,
  success = null,
  initialFormOpen = false,
  initialEditingBranch = null,
  initialFormState = {},
  initialValidationErrors = {},
  onRefresh,
  onCreate,
  onUpdate,
  onActivate,
  onDeactivate,
  visibleColumns,
  controls,
  serverList,
  onViewActivity,
}: BranchManagementViewProps) {
  // FEAT-ADM-06: a reached branch limit disables creating; editing and status stay available.
  const limitMsg = useLimitMessage('max_branches');
  // Filter & Search states
  const [localStatusFilter, setLocalStatusFilter] = useState<'ALL' | 'ACTIVE' | 'INACTIVE'>('ALL');
  const statusFilter = serverList ? serverList.status : localStatusFilter;
  const setStatusFilter = (next: 'ALL' | 'ACTIVE' | 'INACTIVE') =>
    serverList ? serverList.onStatusChange(next) : setLocalStatusFilter(next);
  // A server-paged list holds one page, so only the server total says whether any branch exists.
  const noBranchesYet = serverList
    ? serverList.status === 'ALL' && serverList.total === 0
    : branches.length === 0;
  const [searchQuery, setSearchQuery] = useState('');

  // Modal / Form state
  const [isFormOpen, setIsFormOpen] = useState(initialFormOpen);
  const [editingBranch, setEditingBranch] = useState<Branch | null>(initialEditingBranch);
  const [submitting, setSubmitting] = useState(false);
  const [actionLoadingId, setActionLoadingId] = useState<string | null>(null);

  // Form field states
  const [formState, setFormState] = useState<BranchFormState>({
    name: initialEditingBranch?.name || initialFormState.name || '',
    code: initialEditingBranch?.code || initialFormState.code || '',
    address: initialEditingBranch?.address || initialFormState.address || '',
    phone: initialEditingBranch?.phone || initialFormState.phone || '',
    is_default: initialEditingBranch?.is_default ?? initialFormState.is_default ?? false,
    status: initialEditingBranch?.status || initialFormState.status || 'ACTIVE',
  });

  const [validationErrors, setValidationErrors] =
    useState<Record<string, string>>(initialValidationErrors);
  const [modalError, setModalError] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [localSuccess, setLocalSuccess] = useState<string | null>(null);

  // Edit rights follow the latest answer (D12.2): an open form closes once an answered page
  // says the user may no longer edit, instead of reappearing after the reload.
  if (isFormOpen && !loading && !canEdit) {
    setIsFormOpen(false);
    setEditingBranch(null);
  }

  const viewError = localError ?? error;
  const viewSuccess = localSuccess ?? success;
  const setViewError = (val: string | null) => setLocalError(val);
  const setViewSuccess = (val: string | null) => setLocalSuccess(val);

  // Derived filtered branches
  const filteredBranches = useMemo(() => {
    if (serverList) return branches;
    return branches.filter((branch) => {
      // Status filter
      if (statusFilter !== 'ALL' && branch.status !== statusFilter) {
        return false;
      }
      // Search query
      if (searchQuery.trim()) {
        const query = searchQuery.toLowerCase().trim();
        const matchName = branch.name.toLowerCase().includes(query);
        const matchCode = branch.code.toLowerCase().includes(query);
        const matchAddress = branch.address ? branch.address.toLowerCase().includes(query) : false;
        const matchPhone = branch.phone ? branch.phone.includes(query) : false;
        return matchName || matchCode || matchAddress || matchPhone;
      }
      return true;
    });
  }, [branches, statusFilter, searchQuery, serverList]);

  const isRestrictedScope = useMemo(() => {
    return Array.isArray(scopedStores) && scopedStores.length > 0 && !scopedStores.includes('*');
  }, [scopedStores]);

  // Open Create Form
  const handleOpenCreate = () => {
    if (!canEdit) return;
    setEditingBranch(null);
    setFormState({
      name: '',
      code: '',
      address: '',
      phone: '',
      is_default: noBranchesYet, // Auto-default if first branch
      status: 'ACTIVE',
    });
    setValidationErrors({});
    setModalError(null);
    setIsFormOpen(true);
  };

  // Open Edit Form
  const handleOpenEdit = (branch: Branch) => {
    if (!canEdit) return;
    setEditingBranch(branch);
    setFormState({
      name: branch.name,
      code: branch.code,
      address: branch.address || '',
      phone: branch.phone || '',
      is_default: branch.is_default,
      status: branch.status,
    });
    setValidationErrors({});
    setModalError(null);
    setIsFormOpen(true);
  };

  const handleCloseForm = () => {
    setIsFormOpen(false);
    setEditingBranch(null);
    setValidationErrors({});
    setModalError(null);
  };

  const formDialogRef = useDialogFocus(isFormOpen, () => {
    if (!submitting) handleCloseForm();
  });

  const handleFormFieldChange = (field: keyof BranchFormState, value: any) => {
    setFormState((prev) => ({
      ...prev,
      [field]: field === 'code' && typeof value === 'string' ? value.toUpperCase().trim() : value,
    }));
    if (validationErrors[field]) {
      setValidationErrors((prev) => {
        const next = { ...prev };
        delete next[field];
        return next;
      });
    }
  };

  // Submit Create or Update
  const handleFormSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canEdit) return;
    setModalError(null);

    const { isValid, errors } = validateBranchForm(formState);
    setValidationErrors(errors);
    if (!isValid) return;

    setSubmitting(true);
    try {
      if (editingBranch) {
        if (onUpdate) {
          await onUpdate(editingBranch.id, {
            name: formState.name.trim(),
            code: formState.code.trim().toUpperCase(),
            address: formState.address.trim() || null,
            phone: formState.phone.trim() || null,
            is_default: formState.is_default,
            status: formState.status,
          });
          setViewSuccess(`Đã cập nhật chi nhánh "${formState.name}" thành công`);
        }
      } else {
        if (onCreate) {
          await onCreate({
            name: formState.name.trim(),
            code: formState.code.trim().toUpperCase(),
            address: formState.address.trim() || null,
            phone: formState.phone.trim() || null,
            is_default: formState.is_default,
            status: formState.status,
          });
          setViewSuccess(`Đã tạo mới chi nhánh "${formState.name}" thành công`);
        }
      }
      handleCloseForm();
    } catch (err) {
      if (err instanceof BranchCodeConflictError) {
        setValidationErrors({ code: err.message });
      } else {
        setModalError(
          locationMutationError(err, 'Có lỗi xảy ra khi lưu chi nhánh. Vui lòng kiểm tra lại.')
        );
      }
    } finally {
      setSubmitting(false);
    }
  };

  // Toggle Activate / Deactivate
  const handleToggleStatus = async (branch: Branch) => {
    if (!canEdit) return;

    if (branch.status === 'ACTIVE') {
      if (branch.is_default) {
        setViewError(
          'Không thể tạm ngưng hoạt động của chi nhánh mặc định. Vui lòng chỉ định một chi nhánh khác làm mặc định trước.'
        );
        return;
      }
      setActionLoadingId(branch.id);
      setViewError(null);
      try {
        if (onDeactivate) {
          await onDeactivate(branch.id);
          setViewSuccess(`Đã tạm ngưng hoạt động chi nhánh "${branch.name}"`);
        }
      } catch (err) {
        setViewError(locationMutationError(err, 'Không thể tạm ngưng chi nhánh'));
      } finally {
        setActionLoadingId(null);
      }
    } else {
      setActionLoadingId(branch.id);
      setViewError(null);
      try {
        if (onActivate) {
          await onActivate(branch.id);
          setViewSuccess(`Đã kích hoạt hoạt động chi nhánh "${branch.name}"`);
        }
      } catch (err) {
        setViewError(locationMutationError(err, 'Không thể kích hoạt chi nhánh'));
      } finally {
        setActionLoadingId(null);
      }
    }
  };

  // Quick action: Set as default
  const handleSetDefault = async (branch: Branch) => {
    if (!canEdit || branch.is_default) return;
    setActionLoadingId(branch.id);
    setViewError(null);
    try {
      if (onUpdate) {
        await onUpdate(branch.id, { is_default: true });
        setViewSuccess(`Đã đặt chi nhánh "${branch.name}" làm mặc định`);
      }
    } catch (err) {
      setViewError(locationMutationError(err, 'Không thể đặt chi nhánh làm mặc định'));
    } finally {
      setActionLoadingId(null);
    }
  };

  const actions = (branch: Branch): LocationAction[] => {
    const active = branch.status === 'ACTIVE';
    const busy = actionLoadingId === branch.id;
    return [
      ...(onViewActivity
        ? [
            {
              label: 'Lịch sử hoạt động',
              icon: History,
              testId: 'view-activity-button-' + branch.id,
              run: () => onViewActivity(branch),
            },
          ]
        : []),
      ...(canEdit
        ? [
            {
              label: 'Chỉnh sửa',
              icon: Edit3,
              testId: 'edit-branch-button-' + branch.id,
              run: () => handleOpenEdit(branch),
            },
            ...(!branch.is_default && active
              ? [
                  {
                    label: 'Đặt mặc định',
                    icon: Star,
                    testId: 'set-default-button-' + branch.id,
                    disabled: busy,
                    run: () => handleSetDefault(branch),
                  },
                ]
              : []),
            {
              label: active ? 'Tạm ngưng' : 'Kích hoạt lại',
              icon: Power,
              testId: (active ? 'deactivate' : 'activate') + '-branch-button-' + branch.id,
              disabled: busy || (active && branch.is_default),
              hint:
                active && branch.is_default
                  ? 'Chi nhánh mặc định không thể tạm ngưng hoạt động'
                  : undefined,
              run: () => handleToggleStatus(branch),
            },
          ]
        : []),
    ];
  };
  const statusBadge = (row: Branch) => (
    <LocationStatus active={row.status === 'ACTIVE'} testId={'status-badge-' + row.id} />
  );
  const columns: LocationColumn<Branch>[] = visibleColumns
    ? visibleColumns.map((column) => ({
        label: BRANCH_COLUMN_LABELS[column],
        width: column === 'status' ? 'w-40' : undefined,
        render: (row) =>
          column === 'status' ? (
            statusBadge(row)
          ) : (
            <CellText primary={branchColumnValue(row, column)} mono={column === 'code'} />
          ),
      }))
    : [
        {
          label: 'Chi nhánh',
          render: (row) => <CellText primary={row.name} secondary={row.code} secondaryMono />,
        },
        {
          label: 'Địa chỉ',
          render: (row) => <CellText primary={row.address || 'Chưa cập nhật địa chỉ'} />,
        },
        {
          label: 'Điện thoại',
          render: (row) => <CellText primary={row.phone || 'Chưa cập nhật'} />,
        },
        {
          label: 'Trạng thái',
          width: 'w-40',
          render: (row) => (
            <div className="flex flex-col items-start gap-1">
              {statusBadge(row)}
              {row.is_default && (
                <StatusBadge
                  className="rounded-full!"
                  testId={'default-badge-' + row.id}
                  tone="brand"
                  icon={Star}
                  label="Mặc định"
                />
              )}
            </div>
          ),
        },
      ];
  const bulkEnabled = useShopBulkEnabled();
  if (bulkEnabled)
    columns.unshift({
      label: 'Chọn',
      width: 'w-14',
      render: (row) => <ShopBulkCheckbox row={row} />,
    });
  if (canEdit || onViewActivity)
    columns.push({
      label: 'Thao tác',
      action: true,
      width: 'w-20',
      render: (row) => <LocationActions name={row.name} rowId={row.id} actions={actions(row)} />,
    });
  const filtered = statusFilter !== 'ALL' || !!searchQuery;
  const changeStatus = (value: string) => {
    const next = value as typeof statusFilter;
    setStatusFilter(next);
  };
  const clearFilters = () => {
    if (controls) controls.clear();
    else {
      changeStatus('ALL');
      setSearchQuery('');
    }
  };

  return (
    <div className="space-y-4">
      <LocationHeader
        kind="branch"
        loading={loading}
        onRefresh={onRefresh}
        onCreate={canEdit ? handleOpenCreate : undefined}
        limit={limitMsg}
      />
      {canEdit && <LimitNotice limitKey="max_branches" message={limitMsg} />}

      {/* Forbidden Warning Banner */}
      {!loading && !canEdit && (
        <div
          className="bg-amber-50 border border-amber-200 rounded-xl p-4 flex items-start gap-3"
          data-testid="branch-forbidden-banner"
        >
          <ShieldAlert className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
          <div>
            <p className="text-xs font-bold text-amber-900">Giới hạn quyền cấu hình chi nhánh</p>
            <p className="text-xs text-amber-700 mt-0.5">
              Tài khoản của bạn chỉ có quyền xem danh sách chi nhánh. Cần quyền cấu hình cửa hàng để
              thêm hoặc chỉnh sửa chi nhánh.
            </p>
          </div>
        </div>
      )}

      {/* Store Scoped Info Banner */}
      {isRestrictedScope && (
        <div
          className="bg-teal-50 border border-teal-200 rounded-xl p-4 flex items-start gap-3"
          data-testid="branch-scoped-banner"
        >
          <Info className="w-5 h-5 text-teal-600 shrink-0 mt-0.5" />
          <div>
            <p className="text-xs font-bold text-teal-900">Phạm vi truy cập theo phân quyền</p>
            <p className="text-xs text-teal-700 mt-0.5">
              Bạn được phân quyền tại {scopedStores?.length} chi nhánh.
            </p>
          </div>
        </div>
      )}

      {/* Server Error Banner with Retry */}
      {viewError && (
        <div
          className="bg-rose-50 border border-rose-200 rounded-xl p-4 flex items-center justify-between gap-3"
          data-testid="branch-error-banner"
        >
          <div className="flex items-center gap-3">
            <AlertTriangle className="w-5 h-5 text-rose-600 shrink-0" />
            <div>
              <p className="text-xs font-bold text-rose-900">Thông báo lỗi</p>
              <p className="text-xs text-rose-700 mt-0.5">{viewError}</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {onRefresh && (
              <button
                type="button"
                onClick={onRefresh}
                data-testid="retry-error-button"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-bold bg-white text-rose-700 border border-rose-300 rounded-lg hover:bg-rose-100 transition cursor-pointer"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                <span>Thử lại</span>
              </button>
            )}
            <button
              type="button"
              onClick={() => setViewError(null)}
              data-testid="dismiss-error-button"
              aria-label="Đóng thông báo lỗi"
              title="Đóng thông báo lỗi"
              className="p-1 text-rose-500 hover:text-rose-700 transition cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>
      )}

      {/* Success Banner */}
      {viewSuccess && (
        <div
          className="bg-emerald-50 border border-emerald-200 rounded-xl p-4 flex items-center justify-between gap-3"
          data-testid="branch-success-banner"
        >
          <div className="flex items-center gap-3">
            <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0" />
            <p className="text-xs font-bold text-emerald-900">{viewSuccess}</p>
          </div>
          <button
            type="button"
            onClick={() => setViewSuccess(null)}
            data-testid="dismiss-success-button"
            aria-label="Đóng thông báo thành công"
            title="Đóng thông báo thành công"
            className="p-1 text-emerald-600 hover:text-emerald-800 transition cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      <SectionCard
        flush
        title="Danh sách chi nhánh"
        description="Điểm gửi hàng và trạng thái hoạt động trong phạm vi của bạn."
        actions={
          !loading && (
            <span data-testid="branch-header-count" className="text-sm tabular-nums">
              {serverList?.total ?? branches.length} chi nhánh
            </span>
          )
        }
      >
        <LocationFilters
          kind="branch"
          status={statusFilter}
          setStatus={changeStatus}
          search={searchQuery}
          setSearch={setSearchQuery}
          controls={controls}
        />
        {controls?.savedViews}
        {bulkEnabled && (
          <div className="px-4">
            <ShopBulkToolbar />
          </div>
        )}
        {loading ? (
          <p
            role="status"
            data-testid="branch-loading-state"
            className="flex items-center gap-2 p-5 text-sm"
          >
            <RefreshCw aria-hidden size={16} className="animate-spin" />
            Đang tải danh sách chi nhánh...
          </p>
        ) : filteredBranches.length ? (
          <LocationTable
            rows={filteredBranches}
            columns={columns}
            testId="branch-list-grid"
            rowPrefix="branch-item-"
            label="Danh sách chi nhánh"
          />
        ) : (
          <EmptyState
            variant="plain"
            testId="branch-empty-state"
            icon={Building2}
            title={filtered ? 'Không tìm thấy chi nhánh phù hợp' : 'Chưa có chi nhánh nào'}
            description={
              filtered
                ? 'Xóa bộ lọc để xem lại danh sách.'
                : canEdit
                  ? 'Thêm chi nhánh đầu tiên để thiết lập điểm lấy hàng.'
                  : 'Liên hệ chủ shop để thêm chi nhánh đầu tiên.'
            }
            action={
              filtered ? (
                <button type="button" className="btn-secondary" onClick={clearFilters}>
                  Xóa lọc
                </button>
              ) : canEdit ? (
                <button
                  type="button"
                  className="btn-secondary"
                  data-testid="empty-create-branch-button"
                  disabled={!!limitMsg}
                  onClick={handleOpenCreate}
                >
                  <Plus size={16} aria-hidden />
                  Tạo chi nhánh đầu tiên
                </button>
              ) : (
                <Link href="/" className="btn-secondary">
                  Về tổng quan
                </Link>
              )
            }
          />
        )}
        {controls?.pager}
      </SectionCard>

      {/* Modal / Form for Create & Edit */}
      {isFormOpen && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/50 animate-in fade-in duration-150"
          data-testid="branch-form-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby="modal-title"
          ref={formDialogRef}
          tabIndex={-1}
        >
          <div className="bg-white rounded-2xl max-h-full overflow-y-auto max-w-lg w-full p-6 shadow-2xl border border-slate-200 space-y-5 animate-in zoom-in-95 duration-150">
            {/* Modal Header */}
            <div className="flex items-center justify-between pb-3 border-b border-slate-100">
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-lg bg-orange-50 text-orange-600 flex items-center justify-center">
                  <Building2 className="w-4 h-4" />
                </div>
                <div>
                  <h2
                    className="text-sm font-bold text-slate-900"
                    id="modal-title"
                    data-testid="modal-title"
                  >
                    {editingBranch ? 'Chỉnh sửa thông tin chi nhánh' : 'Thêm chi nhánh mới'}
                  </h2>
                  <p className="text-meta text-slate-500">
                    {editingBranch
                      ? `Cập nhật thông tin chi nhánh ${editingBranch.name}`
                      : 'Thiết lập địa điểm kho bãi hoặc điểm bán hàng trực tiếp'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={handleCloseForm}
                data-testid="close-modal-button"
                aria-label="Đóng cửa sổ"
                title="Đóng cửa sổ"
                disabled={submitting}
                className="p-1.5 text-slate-400 hover:text-slate-600 rounded-lg hover:bg-slate-100 transition cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Modal Error Alert */}
            {modalError && (
              <div
                className="bg-rose-50 border border-rose-200 rounded-xl p-3 flex items-start gap-2 text-rose-800 text-xs"
                data-testid="modal-error-banner"
              >
                <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                <span>{modalError}</span>
              </div>
            )}

            {/* Modal Form */}
            <form onSubmit={handleFormSubmit} className="space-y-4" data-testid="branch-form">
              {/* Branch Name */}
              <div>
                <label
                  htmlFor="input-branch-name"
                  className="block text-xs font-bold text-slate-700 mb-1"
                >
                  Tên chi nhánh <span className="text-rose-500">*</span>
                </label>
                <input
                  id="input-branch-name"
                  type="text"
                  value={formState.name}
                  onChange={(e) => handleFormFieldChange('name', e.target.value)}
                  placeholder="Ví dụ: Kho Tổng Sài Gòn"
                  data-testid="input-branch-name"
                  className={`w-full px-3 py-2 text-xs bg-white border rounded-xl focus:outline-hidden focus:ring-2 focus:ring-orange-500/20 focus:border-orange-500 transition ${
                    validationErrors.name ? 'border-rose-400 bg-rose-50/20' : 'border-slate-300'
                  }`}
                />
                {validationErrors.name && (
                  <p
                    className="text-meta font-semibold text-rose-600 mt-1"
                    data-testid="error-branch-name"
                  >
                    {validationErrors.name}
                  </p>
                )}
              </div>

              {/* Branch Code */}
              <div>
                <label
                  htmlFor="input-branch-code"
                  className="block text-xs font-bold text-slate-700 mb-1"
                >
                  Mã chi nhánh (Định danh duy nhất) <span className="text-rose-500">*</span>
                </label>
                <input
                  id="input-branch-code"
                  type="text"
                  value={formState.code}
                  onChange={(e) => handleFormFieldChange('code', e.target.value)}
                  placeholder="Ví dụ: HCM-KHO-01"
                  data-testid="input-branch-code"
                  aria-invalid={Boolean(validationErrors.code)}
                  aria-describedby={
                    validationErrors.code
                      ? 'branch-code-hint branch-code-error'
                      : 'branch-code-hint'
                  }
                  className={`w-full px-3 py-2 text-xs font-mono bg-white border rounded-xl focus:outline-hidden focus:ring-2 focus:ring-orange-500/20 focus:border-orange-500 transition ${
                    validationErrors.code ? 'border-rose-400 bg-rose-50/20' : 'border-slate-300'
                  }`}
                />
                <p id="branch-code-hint" className="text-meta text-slate-400 mt-0.5">
                  Tối thiểu 2 ký tự, chỉ gồm chữ cái viết hoa, số, gạch nối (-) hoặc gạch dưới (_).
                </p>
                {validationErrors.code && (
                  <p
                    className="text-meta font-semibold text-rose-600 mt-1"
                    id="branch-code-error"
                    role="alert"
                    data-testid="error-branch-code"
                  >
                    {validationErrors.code}
                  </p>
                )}
              </div>

              {/* Contact Phone */}
              <div>
                <label
                  htmlFor="input-branch-phone"
                  className="block text-xs font-bold text-slate-700 mb-1"
                >
                  Số điện thoại liên hệ
                </label>
                <input
                  id="input-branch-phone"
                  type="text"
                  value={formState.phone}
                  onChange={(e) => handleFormFieldChange('phone', e.target.value)}
                  placeholder="Ví dụ: 0901234567 hoặc +84901234567"
                  data-testid="input-branch-phone"
                  className={`w-full px-3 py-2 text-xs bg-white border rounded-xl focus:outline-hidden focus:ring-2 focus:ring-orange-500/20 focus:border-orange-500 transition ${
                    validationErrors.phone ? 'border-rose-400 bg-rose-50/20' : 'border-slate-300'
                  }`}
                />
                {validationErrors.phone && (
                  <p
                    className="text-meta font-semibold text-rose-600 mt-1"
                    data-testid="error-branch-phone"
                  >
                    {validationErrors.phone}
                  </p>
                )}
              </div>

              {/* Address */}
              <div>
                <label
                  htmlFor="input-branch-address"
                  className="block text-xs font-bold text-slate-700 mb-1"
                >
                  Địa chỉ chi nhánh / kho
                </label>
                <textarea
                  id="input-branch-address"
                  rows={2}
                  value={formState.address}
                  onChange={(e) => handleFormFieldChange('address', e.target.value)}
                  placeholder="Địa chỉ số nhà, đường, phường, quận, tỉnh thành..."
                  data-testid="input-branch-address"
                  className={`w-full px-3 py-2 text-xs bg-white border rounded-xl focus:outline-hidden focus:ring-2 focus:ring-orange-500/20 focus:border-orange-500 transition ${
                    validationErrors.address ? 'border-rose-400 bg-rose-50/20' : 'border-slate-300'
                  }`}
                />
                {validationErrors.address && (
                  <p
                    className="text-meta font-semibold text-rose-600 mt-1"
                    data-testid="error-branch-address"
                  >
                    {validationErrors.address}
                  </p>
                )}
              </div>

              {/* Options: Default & Status */}
              <div className="pt-2 border-t border-slate-100 space-y-3">
                <label
                  htmlFor="input-branch-default"
                  className="flex items-center gap-2 cursor-pointer"
                >
                  <input
                    id="input-branch-default"
                    type="checkbox"
                    checked={formState.is_default}
                    onChange={(e) => handleFormFieldChange('is_default', e.target.checked)}
                    data-testid="input-branch-default"
                    className="w-4 h-4 rounded-sm border-slate-300 text-orange-600 focus:ring-orange-500"
                  />
                  <div>
                    <span className="text-xs font-bold text-slate-800">
                      Đặt làm chi nhánh mặc định
                    </span>
                    <p className="text-meta text-slate-500">
                      Chi nhánh mặc định sẽ được chọn tự động khi tạo đơn hàng mới nếu không chỉ
                      định.
                    </p>
                  </div>
                </label>

                <div>
                  <label
                    htmlFor="input-branch-status"
                    className="block text-xs font-bold text-slate-700 mb-1"
                  >
                    Trạng thái hoạt động
                  </label>
                  <select
                    id="input-branch-status"
                    value={formState.status}
                    onChange={(e) =>
                      handleFormFieldChange('status', e.target.value as 'ACTIVE' | 'INACTIVE')
                    }
                    data-testid="input-branch-status"
                    className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-xl focus:outline-hidden focus:ring-2 focus:ring-orange-500/20 focus:border-orange-500 transition"
                  >
                    <option value="ACTIVE">Đang hoạt động</option>
                    <option value="INACTIVE">Tạm ngưng</option>
                  </select>
                </div>
              </div>

              {/* Form Action Buttons */}
              <div className="pt-4 flex items-center justify-end gap-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={handleCloseForm}
                  data-testid="cancel-branch-button"
                  disabled={submitting}
                  className="px-4 py-2 text-xs font-semibold bg-slate-100 hover:bg-slate-200 text-slate-700 rounded-xl transition cursor-pointer disabled:opacity-50"
                >
                  Hủy bỏ
                </button>
                <button
                  type="submit"
                  data-testid="submit-branch-button"
                  disabled={submitting}
                  className="inline-flex items-center gap-1.5 px-5 py-2 text-xs font-bold bg-orange-600 hover:bg-orange-700 text-white rounded-xl shadow-xs transition cursor-pointer disabled:opacity-50"
                >
                  {submitting ? (
                    <RefreshCw className="w-3.5 h-3.5 animate-spin" />
                  ) : (
                    <Save className="w-3.5 h-3.5" />
                  )}
                  <span>{editingBranch ? 'Lưu thay đổi' : 'Tạo chi nhánh'}</span>
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
