import type { Branch, Import, Prisma } from '@prisma/client';
import { isValidWarehouseCode } from '@shipde/contracts';
import { CanonicalApiException } from '../auth/auth.service';
import { PHONE_REGEX } from '../branches/branches.dto';
import { isUuid } from '../branches/branches.service';

export function blocked(message: string): never {
  throw new CanonicalApiException(400, 'IMPORT_BLOCKED', message);
}

function object(value: Prisma.JsonValue) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

const PAGE_SIZE = 500;
// Bounds the per-row writes held under the merchant lock well below the 120 s transaction timeout.
export const MAX_PROMOTION_ROWS = 5_000;
const branchSelect = { id: true, code: true, status: true, is_default: true, phone: true } as const;
type Target = Pick<Branch, keyof typeof branchSelect>;

function branchData(value: Prisma.JsonValue, identifier: string | null) {
  const data = object(value);
  if (!identifier || !isValidWarehouseCode(identifier) || identifier !== data.code)
    blocked('Thiếu hoặc sai mã phạm vi chi nhánh.');
  const optional = (key: string) => {
    const val = data[key];
    if (val == null) return undefined;
    if (typeof val !== 'string') blocked('Dữ liệu chi nhánh không hợp lệ.');
    return val;
  };
  const { name, address_line, district, city, is_default, status } = data;
  if (
    typeof name !== 'string' ||
    !name ||
    typeof address_line !== 'string' ||
    !address_line ||
    typeof district !== 'string' ||
    !district ||
    typeof city !== 'string' ||
    !city ||
    (status != null && status !== 'ACTIVE' && status !== 'INACTIVE') ||
    (is_default != null && typeof is_default !== 'boolean')
  )
    blocked('Dữ liệu chi nhánh không hợp lệ.');
  // Normalize exactly as the branch API does, so the value fits the VARCHAR(32) phone columns.
  const raw = optional('contact_phone');
  const phone = raw === undefined ? undefined : raw.trim().replace(/[\s.-]/g, '') || null;
  if (phone && !PHONE_REGEX.test(phone)) blocked('Số điện thoại chi nhánh không hợp lệ.');
  return {
    code: identifier.toUpperCase(),
    name,
    address_line,
    district,
    city,
    address: address_line,
    status: status ?? undefined,
    is_default: is_default ?? undefined,
    ward: optional('ward'),
    contact_name: optional('contact_name'),
    contact_phone: phone,
    phone,
  };
}

type Change = { row: number; data: ReturnType<typeof branchData>; existing?: Target };

export async function planBranches(tx: Prisma.TransactionClient, imp: Import, grants: string[]) {
  const changes = new Map<string, Change>();
  const denied = new Set<number>();
  const codes = new Set(grants.filter((g) => !isUuid(g)).map((g) => g.toUpperCase()));
  const ids = new Set(grants.filter(isUuid).map((g) => g.toLowerCase()));
  const allowed = (code: string, branch?: Target) =>
    codes.has('*') || codes.has(code.toUpperCase()) || (branch && ids.has(branch.id.toLowerCase()));
  const tenant = { merchant_id: imp.merchant_id };
  if (imp.total_rows > MAX_PROMOTION_ROWS)
    blocked(`Mỗi lần áp dụng tối đa ${MAX_PROMOTION_ROWS} dòng.`);
  let warnings = 0;
  let after = 0;
  let chosen: Change | undefined;
  for (;;) {
    const rows = await tx.importRow.findMany({
      where: { import_id: imp.id, import: tenant, row_number: { gt: after } },
      orderBy: { row_number: 'asc' },
      take: PAGE_SIZE,
      select: { normalized_data: true, scope_identifier: true, status: true, row_number: true },
    });
    if (!rows.length) break;
    const page = rows.map((r) => {
      if (r.status === 'WARNING') warnings++;
      else if (r.status !== 'VALID') blocked('Tệp chứa dòng chưa hợp lệ.');
      return { row: r.row_number, data: branchData(r.normalized_data, r.scope_identifier) };
    });
    const existing = await tx.branch.findMany({
      where: { ...tenant, code: { in: page.map((r) => r.data.code), mode: 'insensitive' } },
      select: branchSelect,
      take: page.length + 1,
    });
    const byCode = new Map(existing.map((b) => [b.code.toUpperCase(), b]));
    if (existing.length !== byCode.size) blocked('Mã chi nhánh không duy nhất.');
    for (const entry of page) {
      const { code, is_default } = entry.data;
      if (changes.has(code)) blocked('Trùng mã chi nhánh trong tệp.');
      const change = { ...entry, existing: byCode.get(code) };
      if (!allowed(code, change.existing)) denied.add(entry.row);
      if (is_default) {
        if (chosen) blocked('Tệp chứa nhiều chi nhánh mặc định.');
        chosen = change;
      }
      changes.set(code, change);
    }
    after = rows[rows.length - 1].row_number;
    if (rows.length < PAGE_SIZE) break;
  }
  const totals = object(imp.control_totals);
  const counts = {
    total_rows: changes.size,
    warning_rows: warnings,
    valid_rows: changes.size - warnings,
    error_rows: 0,
  };
  for (const key of Object.keys(counts) as (keyof typeof counts)[]) {
    if (!changes.size || imp[key] !== counts[key] || totals[key] !== counts[key])
      blocked('Tổng kiểm soát không khớp với các dòng đã xác thực.');
  }

  const defaults = await tx.branch.findMany({
    where: { ...tenant, is_default: true },
    take: 2,
    select: branchSelect,
  });
  if (defaults.length > 1) blocked('Nhiều chi nhánh mặc định hiện hữu.');
  const current = defaults[0];
  if (!chosen && !current && !(await tx.branch.count({ where: tenant })))
    chosen =
      [...changes.values()].find((c) => c.data.status !== 'INACTIVE') ??
      changes.values().next().value;
  const displaced = current && chosen && current.id !== chosen.existing?.id ? current : undefined;
  if (displaced && chosen && !allowed(displaced.code, displaced)) denied.add(chosen.row);
  if (denied.size) {
    throw new CanonicalApiException(
      403,
      'SCOPE_UNAUTHORIZED',
      'Dòng nằm ngoài phạm vi chi nhánh.',
      false,
      undefined,
      [...denied].map((row) => ({
        field: `rows[${row}].scope_identifier`,
        code: 'SCOPE_UNAUTHORIZED',
        message: 'Ngoài phạm vi được cấp.',
      }))
    );
  }
  const retained = current && changes.get(current.code.toUpperCase());
  if (
    retained &&
    !chosen &&
    (retained.data.is_default === false || retained.data.status === 'INACTIVE')
  )
    blocked('Cần chỉ định chi nhánh mặc định hoạt động thay thế.');
  if (chosen) {
    if ((chosen.data.status ?? chosen.existing?.status) === 'INACTIVE')
      blocked('Chi nhánh mặc định phải hoạt động.');
    chosen.data.is_default = true;
  }
  return { changes, displaced, replacementRow: chosen?.row };
}
