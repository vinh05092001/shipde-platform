import { HttpStatus } from '@nestjs/common';
import { CanonicalApiException } from '../auth/auth.service';
import { RAW_SOURCE_TYPES, type RawSourceType } from './raw-import-input';

/**
 * Security review 09/12 P1-3: SOURCE_ORDER files are the shop's order CSVs (recipient name,
 * phone, address). Beyond the import permission, reading one needs the order read permission and
 * `pii:unmask`, the same pair that unmasks recipient contacts in orders, search and exports;
 * storing or superseding one needs the order create permission.
 */
export const ORDER_FILE_READ_PERMISSIONS = ['order:view', 'pii:unmask'] as const;
export const ORDER_FILE_WRITE_PERMISSION = 'order:view_create';

const isOrderFile = (type: string) => type === 'SOURCE_ORDER';

/** Whether rows of `type` may be listed, read, lineage-read or downloaded. */
export function canReadSourceType(permissions: ReadonlySet<string>, type: string): boolean {
  return !isOrderFile(type) || ORDER_FILE_READ_PERMISSIONS.every((p) => permissions.has(p));
}

/** Whether a file of `type` may be uploaded or superseded. */
export function canWriteSourceType(permissions: ReadonlySet<string>, type: string): boolean {
  return !isOrderFile(type) || permissions.has(ORDER_FILE_WRITE_PERMISSION);
}

/** The source types this caller may see; hidden rows are left out of the list. */
export function readableSourceTypes(permissions: ReadonlySet<string>): RawSourceType[] {
  return RAW_SOURCE_TYPES.filter((type) => canReadSourceType(permissions, type));
}

export function orderFileForbidden() {
  return new CanonicalApiException(
    HttpStatus.FORBIDDEN,
    'FORBIDDEN',
    'Bạn không có quyền lưu tệp nguồn đơn hàng',
    false
  );
}
