import { HttpStatus } from '@nestjs/common';
import type { Prisma, RoleEnum } from '@prisma/client';
import { ExportErrorCode, type ExportRowResult } from '@shipde/contracts';
import { resolveExportMaxRows } from '@shipde/config';
import { maskIdentifier } from '../invitations/invitations.service';
import type { CreateExportJobDto } from './exports.dto';
import { PrismaService } from '../prisma/prisma.service';
import { CanonicalApiException } from '../auth/auth.service';

/** Fails closed above the sync row ceiling unless the request asked to clamp (BR-COM05-09). */
export function rowLimitNote(
  totalMatching: number,
  maxRows: number,
  dto: CreateExportJobDto
): string | undefined {
  if (totalMatching <= maxRows) return undefined;
  if (dto.filters?.clamp !== true) {
    throw new CanonicalApiException(
      HttpStatus.BAD_REQUEST,
      ExportErrorCode.EXPORT_LIMIT_EXCEEDED,
      `Số lượng bản ghi (${totalMatching}) vượt quá giới hạn xuất tối đa (${maxRows}). Vui lòng thu hẹp bộ lọc.`
    );
  }
  return `Kết quả xuất đã được giới hạn ở ${maxRows} bản ghi đầu tiên do vượt quá số lượng tối đa cho phép (${totalMatching} bản ghi phù hợp)`;
}

export async function readUserRows(
  prisma: PrismaService,
  merchantId: string,
  dto: CreateExportJobDto,
  hasPiiUnmask: boolean
) {
  const maxRows = resolveExportMaxRows();
  const exportedRows: Record<string, unknown>[] = [];
  const rowResults: ExportRowResult[] = [];
  const headers = [
    { key: 'id', label: 'User ID' },
    { key: 'full_name', label: 'Họ và tên' },
    { key: 'email', label: 'Email' },
    { key: 'phone', label: 'Số điện thoại' },
    { key: 'role', label: 'Vai trò' },
    { key: 'status', label: 'Trạng thái' },
    { key: 'created_at', label: 'Ngày tạo' },
  ];

  const userWhere: Prisma.UserWhereInput = { merchant_id: merchantId };
  if (dto.filters?.status && typeof dto.filters.status === 'string') {
    userWhere.status = dto.filters.status;
  }
  if (dto.filters?.role && typeof dto.filters.role === 'string') {
    userWhere.role = dto.filters.role as RoleEnum;
  }

  const totalMatching = await prisma.user.count({ where: userWhere });
  const truncationNote = rowLimitNote(totalMatching, maxRows, dto);

  const users = await prisma.user.findMany({
    where: userWhere,
    take: maxRows,
    orderBy: { created_at: 'asc' },
  });

  for (let i = 0; i < users.length; i++) {
    const u = users[i];
    const emailVal = hasPiiUnmask ? u.email || '' : maskIdentifier(u.email);
    const phoneVal = hasPiiUnmask ? u.phone || '' : maskIdentifier(u.phone);

    exportedRows.push({
      id: u.id,
      full_name: u.full_name,
      email: emailVal,
      phone: phoneVal,
      role: u.role,
      status: u.status,
      created_at: u.created_at.toISOString(),
    });

    rowResults.push({
      row_index: i + 1,
      entity_id: u.id,
      status: 'succeeded',
    });
  }
  return { headers, exportedRows, rowResults, truncationNote };
}
