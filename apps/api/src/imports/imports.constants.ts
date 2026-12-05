import { CanonicalApiException } from '../auth/auth.service';
export interface TemplateColumnDef {
  key: string;
  header: string;
  required: boolean;
  warnIfEmpty?: boolean;
  isScopeIdentifier?: boolean;
  description: string;
}

export interface TemplateDefinition {
  type: string;
  name: string;
  scopeField: string;
  columns: TemplateColumnDef[];
  sampleRows: Record<string, string>[];
}

export const TEMPLATE_DEFINITIONS: Record<string, TemplateDefinition> = {
  branches: {
    type: 'branches',
    name: 'Chi Nhánh (Branches)',
    scopeField: 'code',
    columns: [
      {
        key: 'code',
        header: 'Mã chi nhánh',
        required: true,
        isScopeIdentifier: true,
        description: 'Mã định danh chi nhánh (2-64 ký tự, chữ cái, số, -, _)',
      },
      {
        key: 'name',
        header: 'Tên chi nhánh',
        required: true,
        description: 'Tên chi nhánh cửa hàng (2-255 ký tự)',
      },
      {
        key: 'status',
        header: 'Trạng thái',
        required: false,
        description: 'active hoặc inactive (mặc định: active)',
      },
      {
        key: 'is_default',
        header: 'Mặc định',
        required: false,
        description: 'true hoặc false (mặc định: false)',
      },
      {
        key: 'contact_name',
        header: 'Người liên hệ',
        required: false,
        description: 'Họ tên người liên hệ chi nhánh',
      },
      {
        key: 'contact_phone',
        header: 'Số điện thoại',
        required: false,
        warnIfEmpty: true,
        description: 'Số điện thoại liên hệ hợp lệ theo định dạng VN',
      },
      {
        key: 'address_line',
        header: 'Địa chỉ',
        required: true,
        description: 'Số nhà, tên đường (3-500 ký tự)',
      },
      {
        key: 'ward',
        header: 'Phường/Xã',
        required: false,
        warnIfEmpty: true,
        description: 'Phường hoặc xã',
      },
      { key: 'district', header: 'Quận/Huyện', required: true, description: 'Quận hoặc huyện' },
      {
        key: 'city',
        header: 'Tỉnh/Thành phố',
        required: true,
        description: 'Tỉnh hoặc thành phố trực thuộc trung ương',
      },
    ],
    sampleRows: [
      {
        code: 'BR-HCM-01',
        name: 'Chi Nhánh Quận 1',
        status: 'active',
        is_default: 'true',
        contact_name: 'Nguyễn Văn A',
        contact_phone: '0901234567',
        address_line: '123 Lê Lợi',
        ward: 'Phường Bến Thành',
        district: 'Quận 1',
        city: 'TP. Hồ Chí Minh',
      },
      {
        code: 'BR-HN-01',
        name: 'Chi Nhánh Hoàn Kiếm',
        status: 'active',
        is_default: 'false',
        contact_name: 'Trần Thị B',
        contact_phone: '0912345678',
        address_line: '45 Tràng Tiền',
        ward: 'Phường Tràng Tiền',
        district: 'Quận Hoàn Kiếm',
        city: 'Hà Nội',
      },
    ],
  },
  warehouses: {
    type: 'warehouses',
    name: 'Kho hàng (Warehouses)',
    scopeField: 'code',
    columns: [
      {
        key: 'code',
        header: 'Mã kho',
        required: true,
        isScopeIdentifier: true,
        description: 'Mã kho từ 2 đến 64 ký tự',
      },
      { key: 'name', header: 'Tên kho', required: true, description: 'Tên kho từ 2 đến 255 ký tự' },
      { key: 'status', header: 'Trạng thái', required: false, description: 'active hoặc inactive' },
      { key: 'is_default', header: 'Mặc định', required: false, description: 'true hoặc false' },
      {
        key: 'contact_name',
        header: 'Người liên hệ',
        required: true,
        description: 'Họ tên người liên hệ kho',
      },
      {
        key: 'contact_phone',
        header: 'Số điện thoại',
        required: true,
        description: 'Số điện thoại liên hệ theo định dạng Việt Nam',
      },
      {
        key: 'address_line',
        header: 'Địa chỉ',
        required: true,
        description: 'Số nhà và tên đường nơi lấy hàng',
      },
      {
        key: 'ward',
        header: 'Phường/Xã',
        required: false,
        description: 'Phường hoặc xã nơi lấy hàng',
      },
      {
        key: 'district',
        header: 'Quận/Huyện',
        required: true,
        description: 'Quận hoặc huyện nơi lấy hàng',
      },
      {
        key: 'city',
        header: 'Tỉnh/Thành phố',
        required: true,
        description: 'Tỉnh hoặc thành phố nơi lấy hàng',
      },
    ],
    sampleRows: [
      {
        code: 'WH-HCM-01',
        name: 'Kho Tân Bình',
        status: 'active',
        is_default: 'false',
        contact_name: 'Quản lý kho',
        contact_phone: '0901234567',
        address_line: '12 Đường số 1',
        ward: 'Phường 2',
        district: 'Tân Bình',
        city: 'TP. Hồ Chí Minh',
      },
    ],
  },
};
export const SENSITIVE_IMPORT_AUDIT_FIELDS = new Set([
  'contact_phone',
  'contact_email',
  'contact_name',
  'phone',
  'email',
  'address_line',
  'address',
  'postal_code',
]);

export const IMPORT_TEMPLATE_TYPES = ['branches', 'warehouses'] as const;

export function isImportTemplate(type: string): type is (typeof IMPORT_TEMPLATE_TYPES)[number] {
  return type === 'branches' || type === 'warehouses';
}

export function importTemplate(type: string) {
  if (!isImportTemplate(type)) {
    throw new CanonicalApiException(
      400,
      'INVALID_TEMPLATE_TYPE',
      'Mẫu nhập khẩu không hợp lệ. Cho phép: branches, warehouses',
      false
    );
  }
  return TEMPLATE_DEFINITIONS[type];
}
