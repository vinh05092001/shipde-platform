import type { CreateExportJobRequest, ExportJobItem } from '@shipde/contracts';
import {
  capabilityOffMessage,
  type CapabilityOff,
} from '@/features/shop-entitlements/capability-off';
import type { ExportRequestError } from './api';

export type ExportDialogResource = 'warehouses' | 'users';

export type WarehouseStatusFilter = '' | 'active' | 'inactive';

export interface WarehouseExportFilters {
  status: WarehouseStatusFilter;
  clamp: boolean;
}

export type UserExportRoleFilter = '' | 'OWNER' | 'OPS_CSKH' | 'ACCOUNTANT' | 'WAREHOUSE';
export type UserExportStatusFilter =
  | ''
  | 'active'
  | 'suspended'
  | 'disabled'
  | 'pending_verification'
  | 'invited';

export interface UserExportFilters {
  role: UserExportRoleFilter;
  status: UserExportStatusFilter;
  clamp: boolean;
}

export const USER_EXPORT_ROLE_OPTIONS: readonly { value: UserExportRoleFilter; label: string }[] = [
  { value: '', label: 'Tất cả vai trò' },
  { value: 'OWNER', label: 'Chủ Shop (Owner)' },
  { value: 'OPS_CSKH', label: 'CSKH / Vận hành' },
  { value: 'ACCOUNTANT', label: 'Kế toán' },
  { value: 'WAREHOUSE', label: 'Thủ kho' },
];

/**
 * Stored `User.status` values are lowercase (`user-export.rows.ts` matches `userWhere.status`
 * directly against the column without case folding).
 */
export const USER_EXPORT_STATUS_OPTIONS: readonly {
  value: UserExportStatusFilter;
  label: string;
}[] = [
  { value: '', label: 'Tất cả trạng thái' },
  { value: 'active', label: 'Đang hoạt động' },
  { value: 'suspended', label: 'Tạm ngưng' },
  { value: 'disabled', label: 'Vô hiệu hóa' },
  { value: 'pending_verification', label: 'Chờ xác thực' },
  { value: 'invited', label: 'Đã mời' },
];

/** Only set filters are sent, so "all statuses" never travels as an empty string. */
export function warehouseExportBody(filters: WarehouseExportFilters): CreateExportJobRequest {
  const chosen: { status?: string; clamp?: boolean } = {};
  if (filters.status) chosen.status = filters.status;
  if (filters.clamp) chosen.clamp = true;
  return {
    resource: 'warehouses',
    format: 'csv',
    sync: true,
    ...(Object.keys(chosen).length > 0 ? { filters: chosen } : {}),
  };
}

/** Only set user filters are sent, matching `UserCsvExportRequest` (`role`, `status`, `clamp`). */
export function userExportBody(filters: UserExportFilters): CreateExportJobRequest {
  const chosen: { role?: string; status?: string; clamp?: boolean } = {};
  if (filters.role) chosen.role = filters.role;
  if (filters.status) chosen.status = filters.status;
  if (filters.clamp) chosen.clamp = true;
  return {
    resource: 'users',
    format: 'csv',
    sync: true,
    ...(Object.keys(chosen).length > 0 ? { filters: chosen } : {}),
  };
}

export type JobOutcome =
  | { kind: 'pending' }
  | { kind: 'failed'; code?: string }
  | {
      kind: 'success' | 'partial' | 'empty';
      exported: number;
      outOfScope: number;
      otherFailed: number;
      truncated: boolean;
    };

/** The row counts come from the job itself; out-of-scope rows are the SCOPE_FORBIDDEN skips. */
export function jobOutcome(job: ExportJobItem): JobOutcome {
  if (job.status === 'pending' || job.status === 'processing') return { kind: 'pending' };
  if (job.status !== 'completed') return { kind: 'failed', code: job.error_code };
  const rows = Array.isArray(job.row_results) ? job.row_results : [];
  const outOfScope = rows.filter(
    (r) => r.status === 'skipped' && r.error_code === 'SCOPE_FORBIDDEN'
  ).length;
  const exported = job.succeeded_rows;
  const otherFailed = Math.max(0, job.failed_rows - outOfScope);
  const truncated = typeof job.metadata?.truncation_note === 'string';
  const kind =
    exported === 0 && outOfScope === 0 && otherFailed === 0
      ? 'empty'
      : outOfScope > 0 || otherFailed > 0 || truncated
        ? 'partial'
        : 'success';
  return { kind, exported, outOfScope, otherFailed, truncated };
}

export interface RequestProblem {
  kind: 'forbidden' | 'capability_off' | 'validation' | 'session' | 'error';
  message: string;
  /** FEAT-ADM-06: the capability Ship Dễ switched off for the shop (kind 'capability_off'). */
  capability?: CapabilityOff;
  /** The same frozen command may be sent again (the job may exist under that key). */
  retry: boolean;
  limitExceeded?: boolean;
  roleInvalid?: boolean;
  statusInvalid?: boolean;
}

const RESOURCE_COPY: Record<
  ExportDialogResource,
  {
    forbiddenMessage: string;
    downloadForbiddenMessage: string;
    limitExceededMessage: string;
    createErrorMessage: string;
    defaultFileName: string;
  }
> = {
  warehouses: {
    forbiddenMessage:
      'Bạn chưa có quyền iam:shop_config nên không thể xuất danh sách kho. Liên hệ chủ shop để được cấp quyền.',
    downloadForbiddenMessage:
      'Bạn chưa có quyền iam:shop_config nên không thể xuất danh sách kho. Liên hệ chủ shop để được cấp quyền.',
    limitExceededMessage:
      'Số kho khớp bộ lọc vượt giới hạn của một lần xuất. Thu hẹp bộ lọc trạng thái hoặc chọn chỉ xuất phần đầu danh sách.',
    createErrorMessage:
      'Chưa tạo được tệp xuất, danh sách kho không bị thay đổi. Thử lại sau ít phút; lần thử lại dùng đúng yêu cầu vừa gửi.',
    defaultFileName: 'shipde_warehouses.csv',
  },
  users: {
    forbiddenMessage:
      'Bạn chưa có quyền iam:manage_users nên không thể xuất danh sách người dùng. Liên hệ chủ shop để được cấp quyền.',
    downloadForbiddenMessage:
      'Bạn không có quyền tải tệp xuất người dùng này (yêu cầu quyền iam:manage_users và quyền pii:unmask nếu tệp chứa thông tin chưa che). Liên hệ chủ shop để được cấp quyền.',
    limitExceededMessage:
      'Số người dùng khớp bộ lọc vượt giới hạn của một lần xuất. Thu hẹp bộ lọc vai trò hoặc trạng thái, hoặc chọn chỉ xuất phần đầu danh sách.',
    createErrorMessage:
      'Chưa tạo được tệp xuất, danh sách người dùng không bị thay đổi. Thử lại sau ít phút; lần thử lại dùng đúng yêu cầu vừa gửi.',
    defaultFileName: 'shipde_users.csv',
  },
};

export function forbiddenMessageFor(resource: ExportDialogResource): string {
  return RESOURCE_COPY[resource].forbiddenMessage;
}

export function requestProblem(
  error: ExportRequestError,
  resource: ExportDialogResource = 'warehouses'
): RequestProblem {
  const copy = RESOURCE_COPY[resource];
  if (error.status === 403 && error.capability)
    return {
      kind: 'capability_off',
      message: capabilityOffMessage(error.capability),
      retry: false,
      capability: error.capability,
    };
  if (error.status === 403)
    return { kind: 'forbidden', message: copy.forbiddenMessage, retry: false };
  if (error.status === 401)
    return {
      kind: 'session',
      message: 'Phiên đăng nhập đã hết hạn. Đăng nhập lại rồi xuất lại; chưa có tệp nào được tạo.',
      retry: false,
    };
  if (error.status === 400 && error.code === 'EXPORT_LIMIT_EXCEEDED')
    return {
      kind: 'validation',
      message: copy.limitExceededMessage,
      retry: false,
      limitExceeded: true,
    };
  if (error.status === 400)
    return {
      kind: 'validation',
      message: 'Yêu cầu xuất chưa hợp lệ. Kiểm tra bộ lọc được đánh dấu rồi xuất lại.',
      retry: false,
      roleInvalid: error.fields.some((f) => f.field === 'filters.role'),
      statusInvalid: error.fields.some((f) => f.field === 'filters.status'),
    };
  return {
    kind: 'error',
    message: copy.createErrorMessage,
    retry: error.status !== 409 && error.status !== 410,
  };
}

export interface DownloadProblem {
  forbidden: boolean;
  message: string;
}

export function downloadProblem(
  error: ExportRequestError,
  resource: ExportDialogResource = 'warehouses'
): DownloadProblem {
  const copy = RESOURCE_COPY[resource];
  if (error.status === 403 && error.code === 'SCOPE_FORBIDDEN')
    return {
      forbidden: false,
      message:
        'Phạm vi kho của bạn đã thay đổi nên không thể tải tệp này. Tạo tệp xuất mới để lấy danh sách theo phạm vi hiện tại.',
    };
  if (error.status === 403) return { forbidden: true, message: copy.downloadForbiddenMessage };
  if (error.status === 401)
    return { forbidden: false, message: 'Phiên đăng nhập đã hết hạn. Đăng nhập lại để tải tệp.' };
  if (error.status === 410)
    return { forbidden: false, message: 'Tệp đã hết hạn lưu trữ. Tạo tệp xuất mới để tải lại.' };
  if (error.status === 409)
    return { forbidden: false, message: 'Tệp chưa sẵn sàng. Thử tải lại sau ít giây.' };
  if (error.status === 404)
    return { forbidden: false, message: 'Không tìm thấy tệp xuất này. Tạo tệp xuất mới.' };
  return { forbidden: false, message: 'Chưa tải được tệp. Thử tải lại sau ít phút.' };
}

/** The saved name comes from the job only when it is a plain file name; otherwise a fixed one. */
export function exportFileName(job: Pick<ExportJobItem, 'resource' | 'file_name'>): string {
  const name = job.file_name;
  const fallback =
    job.resource === 'audit_logs'
      ? 'nhat-ky-kiem-toan.csv'
      : RESOURCE_COPY[job.resource].defaultFileName;
  return typeof name === 'string' && /^[A-Za-z0-9_.-]{1,120}\.csv$/.test(name) ? name : fallback;
}

export function saveExportFile(blob: Blob, filename: string): void {
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 0);
}
