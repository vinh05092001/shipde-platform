import { HttpStatus } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { CanonicalApiException } from '../../auth/auth.service';
import {
  activityActions,
  isActivityId,
  projectActivity,
  type RecordedActivity,
} from './projection';

export interface ActivityQuery {
  cursor?: unknown;
  limit?: unknown;
}

function invalidPage(): never {
  throw new CanonicalApiException(
    HttpStatus.BAD_REQUEST,
    'VALIDATION_ERROR',
    'Tham số phân trang không hợp lệ',
    false,
    'Vui lòng tải lại trang đầu của lịch sử'
  );
}

function pageLimit(value: unknown) {
  if (value === undefined) return 25;
  if (typeof value !== 'string' || !/^[1-9]\d{0,2}$/.test(value) || Number(value) > 100)
    invalidPage();
  return Number(value);
}

function encodeCursor(shop: string, branch: string, row: RecordedActivity) {
  return Buffer.from(JSON.stringify([shop, branch, row.occurred_at, row.id])).toString('base64url');
}

function continuation(value: unknown, shop: string, branch: string) {
  if (value === undefined) return Prisma.empty;
  if (typeof value !== 'string' || !value.length || value.length > 256) invalidPage();
  const bytes = Buffer.from(value, 'base64url');
  if (bytes.toString('base64url') !== value) invalidPage();
  let decoded: unknown;
  try {
    decoded = JSON.parse(bytes.toString('utf8'));
  } catch {
    invalidPage();
  }
  if (!Array.isArray(decoded) || decoded.length !== 4) invalidPage();
  const [merchantId, branchId, time, id] = decoded;
  if (merchantId !== shop || branchId !== branch || !isActivityId(id)) invalidPage();
  if (typeof time !== 'string' || !/^[1-9]\d{3}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/.test(time))
    invalidPage();
  const milliseconds = time.slice(0, -4) + 'Z';
  const date = new Date(milliseconds);
  if (!Number.isFinite(date.getTime()) || date.toISOString() !== milliseconds) invalidPage();
  return Prisma.sql`AND (created_at, id) < (${time}::timestamptz, ${id}::uuid)`;
}

export async function readActivityPage(
  tx: Prisma.TransactionClient,
  shop: string,
  branch: string,
  query: ActivityQuery
) {
  const limit = pageLimit(query.limit);
  const boundary = continuation(query.cursor, shop, branch);
  // timestamptz retains microseconds. A JS Date in the cursor could skip events
  // between two milliseconds, even with an ID tie-breaker.
  // Branch mutations used to store the request UUID as typed. Lower- and upper-case forms are
  // matched by equality, so the (merchant_id, entity_type, entity_id) index seeks both.
  const rows = await tx.$queryRaw<RecordedActivity[]>`
    SELECT id, action, user_id, reason, old_value, new_value,
           to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS occurred_at
      FROM audit_logs
     WHERE merchant_id = ${shop}::uuid AND entity_type = 'branch' AND entity_id IN (${branch}, ${branch.toUpperCase()})
       AND action IN (${Prisma.join(activityActions)})
       ${boundary}
     ORDER BY created_at DESC, id DESC
     LIMIT ${limit + 1}`;
  const page = rows.slice(0, limit);
  return {
    items: page.map(projectActivity),
    next_cursor: rows.length > limit ? encodeCursor(shop, branch, page[limit - 1]) : null,
  };
}
