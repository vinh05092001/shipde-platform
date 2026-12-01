import { HttpStatus } from '@nestjs/common';
import { NotificationSeverityEnum } from '@prisma/client';
import { NotificationSeverity } from '@shipde/contracts';
import { AppConfig } from '@shipde/config';
import { CanonicalApiException } from '../auth/auth.service';

export const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface CursorPayload {
  r: number; // severity_rank
  c: string; // created_at ISO
  i: string; // id
}

export interface DeliveryCursorPayload {
  c: string; // created_at ISO
  i: string; // id
}

export function encodeCursor(payload: CursorPayload | DeliveryCursorPayload): string {
  return Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
}

export function decodeNotificationCursor(cursor: string): CursorPayload {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (
      typeof parsed?.r !== 'number' ||
      typeof parsed?.c !== 'string' ||
      Number.isNaN(Date.parse(parsed.c)) ||
      typeof parsed?.i !== 'string' ||
      !UUID_REGEX.test(parsed.i)
    ) {
      throw new Error('Malformed cursor');
    }
    return parsed as CursorPayload;
  } catch {
    throw new CanonicalApiException(
      HttpStatus.BAD_REQUEST,
      'VALIDATION_ERROR',
      'Cursor phân trang không hợp lệ',
      false,
      undefined,
      [{ field: 'cursor', code: 'INVALID_CURSOR', message: 'cursor không hợp lệ' }]
    );
  }
}

export function decodeDeliveryCursor(cursor: string): DeliveryCursorPayload {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    if (
      typeof parsed?.c !== 'string' ||
      Number.isNaN(Date.parse(parsed.c)) ||
      typeof parsed?.i !== 'string' ||
      !UUID_REGEX.test(parsed.i)
    ) {
      throw new Error('Malformed cursor');
    }
    return parsed as DeliveryCursorPayload;
  } catch {
    throw new CanonicalApiException(
      HttpStatus.BAD_REQUEST,
      'VALIDATION_ERROR',
      'Cursor phân trang không hợp lệ',
      false,
      undefined,
      [{ field: 'cursor', code: 'INVALID_CURSOR', message: 'cursor không hợp lệ' }]
    );
  }
}

export function toLowerSeverity(s: NotificationSeverityEnum): NotificationSeverity {
  return s.toLowerCase() as NotificationSeverity;
}

function getListLimits(config: AppConfig): { defaultLimit: number; maxLimit: number } {
  return {
    defaultLimit: config.NOTIFICATION_LIST_DEFAULT_LIMIT ?? 20,
    maxLimit: config.NOTIFICATION_LIST_MAX_LIMIT ?? 100,
  };
}

export function parseLimit(config: AppConfig, raw: string | number | undefined): number {
  const { defaultLimit, maxLimit } = getListLimits(config);
  if (raw === undefined || raw === null || raw === '') return defaultLimit;
  const str = typeof raw === 'number' ? String(raw) : String(raw).trim();
  if (!/^\d+$/.test(str)) {
    throw new CanonicalApiException(
      HttpStatus.BAD_REQUEST,
      'VALIDATION_ERROR',
      'Tham số limit phải là số nguyên dương',
      false,
      undefined,
      [{ field: 'limit', code: 'INVALID_INTEGER', message: 'limit phải là số nguyên dương' }]
    );
  }
  const n = Number(str);
  if (!Number.isSafeInteger(n) || n < 1 || n > maxLimit) {
    throw new CanonicalApiException(
      HttpStatus.BAD_REQUEST,
      'VALIDATION_ERROR',
      `Tham số limit phải nằm trong khoảng 1..${maxLimit}`,
      false,
      undefined,
      [{ field: 'limit', code: 'OUT_OF_RANGE', message: `limit phải từ 1 đến ${maxLimit}` }]
    );
  }
  return n;
}
