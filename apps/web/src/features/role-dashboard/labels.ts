import type { RoleDashboard } from '@shipde/contracts';
import { formatCount, formatDate } from '../carrier-performance/labels';
import type { DashboardFailureKind } from './api';

export { formatCount, formatDate };

export const SCOPE_TEXT: Record<
  RoleDashboard['scope'],
  { label: string; description: string; badgeClass: string }
> = {
  SHOP: {
    label: 'Phạm vi: Toàn shop',
    description: 'Tính trên toàn bộ dữ liệu của shop.',
    badgeClass: 'badge-info',
  },
  GRANTED: {
    label: 'Phạm vi: Kho & chi nhánh được cấp quyền',
    description:
      'Chỉ tính dữ liệu thuộc chi nhánh và kho bạn được phân quyền; đơn không gắn chi nhánh hay kho không được tính.',
    badgeClass: 'badge-warn',
  },
};

export const FAILURE_TITLE: Record<DashboardFailureKind, string> = {
  expired: 'Phiên làm việc đã thay đổi',
  forbidden: 'Bạn không có quyền xem tổng quan',
  busy: 'Hệ thống đang bận',
  unavailable: 'Chưa tải được số liệu tổng quan',
};

export const FAILURE_TEXT: Record<DashboardFailureKind, string> = {
  expired:
    'Phiên đăng nhập này đã hết hạn hoặc được thay thế ở thẻ khác. Tải lại trang để tiếp tục.',
  forbidden:
    'Tài khoản của bạn chưa có quyền xem đơn nguồn (order:view) nên không xem được tổng quan theo vai trò. Không có dữ liệu nào bị thay đổi.',
  busy: 'Hệ thống đang bận hoặc tạm gián đoạn. Không có dữ liệu nào bị thay đổi; hãy thử lại sau ít giây.',
  unavailable:
    'Chưa tải được số liệu tổng quan hoặc phản hồi không đúng định dạng hợp đồng. Không có dữ liệu nào bị thay đổi; hãy thử lại.',
};
