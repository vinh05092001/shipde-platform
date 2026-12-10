import { isProductionEnvironment } from '@shipde/config';
import { ForbiddenException, UnauthorizedException } from '@nestjs/common';
import type { CookieOptions, Request, Response } from 'express';
import { parseBearerToken } from '../auth/token.util';

export const WEB_ORIGIN_SETTING = 'shipde web origin';
export const SESSION_COOKIE = '__Host-shipde_session';
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const OPTIONS: CookieOptions = { httpOnly: true, secure: true, sameSite: 'lax', path: '/' };

export function browserWebOrigin(value: string | undefined): string | undefined {
  if (!value) return;
  const url = URL.parse(value);
  if (url?.protocol === 'https:' || url?.protocol === 'http:') return url.origin;
}

function trustedOrigin(req: Request): boolean {
  const origin = req.app?.get(WEB_ORIGIN_SETTING);
  const fallback = isProductionEnvironment() ? 'https://shipde.vn' : 'http://localhost:3000';
  const expected =
    typeof origin === 'string' ? origin : browserWebOrigin(process.env.FRONTEND_URL || fallback);
  return !!expected && req.headers.origin === expected;
}

export function readSessionCredential(req: Request) {
  if (req.headers.authorization !== undefined)
    return { token: parseBearerToken(req.headers.authorization), fromCookie: false };
  const values = (req.headers.cookie ?? '')
    .split(';')
    .map((part) => part.trim())
    .filter((part) => part.startsWith(`${SESSION_COOKIE}=`));
  const token = values.length === 1 ? values[0].slice(SESSION_COOKIE.length + 1) : undefined;
  return { token, fromCookie: token !== undefined };
}

export function requireCookieOrigin(req: Request): void {
  if (SAFE_METHODS.has(req.method) || trustedOrigin(req)) return;
  throw new ForbiddenException({
    error: { code: 'FORBIDDEN', message: 'Nguồn yêu cầu không được phép', retryable: false },
  });
}

/** A non-credential browser session reference prevents stale tabs using another tab's new cookie. */
export function requireMatchingCookieSession(req: Request, sessionId: string): void {
  const expected = req.headers['x-shipde-session'];
  if (expected === undefined || expected === sessionId) return;
  throw new UnauthorizedException({
    error: {
      code: 'SESSION_INVALID',
      message: 'Phiên đăng nhập đã thay đổi',
      retryable: false,
      next_action: 'LOGIN',
    },
  });
}

export function setSessionCookie(req: Request, res: Response, result: unknown): void {
  res.setHeader('Cache-Control', 'private, no-store');
  if (!trustedOrigin(req)) return;
  const data = (
    result as { data?: { status?: string; access_token?: string; expires_in?: number } }
  )?.data;
  if (
    data?.status !== 'AUTHENTICATED' ||
    typeof data.access_token !== 'string' ||
    typeof data.expires_in !== 'number' ||
    !Number.isSafeInteger(data.expires_in) ||
    data.expires_in <= 0
  )
    return;
  res.cookie(SESSION_COOKIE, data.access_token, { ...OPTIONS, maxAge: data.expires_in * 1000 });
}

export function clearSessionCookie(res: Response): void {
  res.clearCookie(SESSION_COOKIE, OPTIONS);
}
