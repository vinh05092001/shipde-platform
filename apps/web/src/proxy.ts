import { randomBytes } from 'node:crypto';
import { type NextRequest, NextResponse } from 'next/server';

function httpOrigin(value: string | undefined): string | undefined {
  const url = value && URL.canParse(value) ? new URL(value) : undefined;
  if (url?.protocol === 'https:' || url?.protocol === 'http:') return url.origin;
}

export function proxy(request: NextRequest) {
  if (process.env.NODE_ENV !== 'production') return NextResponse.next();

  const nonce = randomBytes(16).toString('base64');
  const connectSources = new Set(["'self'"]);
  for (const value of [
    process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001',
    process.env.NEXT_PUBLIC_PASEO_API_BASE || 'http://127.0.0.1:6767',
  ]) {
    const origin = httpOrigin(value);
    if (origin) connectSources.add(origin);
  }

  const policy = [
    "default-src 'self'",
    "base-uri 'none'",
    "object-src 'none'",
    "frame-ancestors 'none'",
    'frame-src https://www.google.com',
    "form-action 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'`,
    `style-src 'self' 'nonce-${nonce}' https://fonts.googleapis.com`,
    "style-src-attr 'unsafe-inline'",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data:",
    `connect-src ${[...connectSources].join(' ')}`,
  ].join('; ');

  const headers = new Headers(request.headers);
  headers.set('Content-Security-Policy', policy);
  const response = NextResponse.next({ request: { headers } });
  response.headers.set('Content-Security-Policy', policy);
  response.headers.set('Cache-Control', 'private, no-store');
  return response;
}

export const config = {
  matcher: '/((?!api/|_next/|favicon.ico|robots.txt|sitemap.xml).*)',
};
