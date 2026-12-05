import type { CreateExportJobRequest, ExportJobItem } from '@shipde/contracts';
import type { ExportRequestError } from './api';

export type WarehouseStatusFilter = '' | 'active' | 'inactive';

export interface WarehouseExportFilters {
  status: WarehouseStatusFilter;
  clamp: boolean;
}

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
      : outOfScope > 0 || otherFailed > 0
        ? 'partial'
        : 'success';
  return { kind, exported, outOfScope, otherFailed, truncated };
}

export interface RequestProblem {
  kind: 'forbidden' | 'validation' | 'session' | 'error';
  message: string;
  /** The same frozen command may be sent again (the job may exist under that key). */
  retry: boolean;
  limitExceeded?: boolean;
  statusInvalid?: boolean;
}

const FORBIDDEN_MESSAGE =
  'Bạn chưa có quyền iam:shop_config nên không thể xuất danh sách kho. Liên hệ chủ shop để được cấp quyền.';

export function requestProblem(error: ExportRequestError): RequestProblem {
  if (error.status === 403) return { kind: 'forbidden', message: FORBIDDEN_MESSAGE, retry: false };
  if (error.status === 401)
    return {
      kind: 'session',
      message: 'Phiên đăng nhập đã hết hạn. Đăng nhập lại rồi xuất lại; chưa có tệp nào được tạo.',
      retry: false,
    };
  if (error.status === 400 && error.code === 'EXPORT_LIMIT_EXCEEDED')
    return {
      kind: 'validation',
      message:
        'Số kho khớp bộ lọc vượt giới hạn của một lần xuất. Thu hẹp bộ lọc trạng thái hoặc chọn chỉ xuất phần đầu danh sách.',
      retry: false,
      limitExceeded: true,
    };
  if (error.status === 400)
    return {
      kind: 'validation',
      message: 'Yêu cầu xuất chưa hợp lệ. Kiểm tra bộ lọc được đánh dấu rồi xuất lại.',
      retry: false,
      statusInvalid: error.fields.some((f) => f.field === 'filters.status'),
    };
  return {
    kind: 'error',
    message:
      'Chưa tạo được tệp xuất, danh sách kho không bị thay đổi. Thử lại sau ít phút; lần thử lại dùng đúng yêu cầu vừa gửi.',
    retry: error.status !== 409 && error.status !== 410,
  };
}

export interface DownloadProblem {
  forbidden: boolean;
  message: string;
}

export function downloadProblem(error: ExportRequestError): DownloadProblem {
  if (error.status === 403 && error.code === 'SCOPE_FORBIDDEN')
    return {
      forbidden: false,
      message:
        'Phạm vi kho của bạn đã thay đổi nên không thể tải tệp này. Tạo tệp xuất mới để lấy danh sách theo phạm vi hiện tại.',
    };
  if (error.status === 403) return { forbidden: true, message: FORBIDDEN_MESSAGE };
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
export function exportFileName(job: ExportJobItem): string {
  const name = job.file_name;
  return typeof name === 'string' && /^[A-Za-z0-9_.-]{1,120}\.csv$/.test(name)
    ? name
    : 'shipde_warehouses.csv';
}
