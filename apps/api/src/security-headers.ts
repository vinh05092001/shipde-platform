import type { NestExpressApplication } from '@nestjs/platform-express';
import type { NextFunction, Request, Response } from 'express';

export const BASELINE_API_SECURITY_HEADERS: ReadonlyArray<readonly [string, string]> = [
  ['X-Content-Type-Options', 'nosniff'],
  ['X-Frame-Options', 'DENY'],
  ['Referrer-Policy', 'no-referrer'],
  ['Cross-Origin-Resource-Policy', 'same-site'],
  ['Permissions-Policy', 'camera=(), microphone=(), geolocation=()'],
];

export const PRODUCTION_HSTS_HEADER = 'max-age=31536000; includeSubDomains';

/**
 * Applies defensive HTTP response headers and disables Express's X-Powered-By
 * header across all API responses. HSTS is enabled only in production so local
 * HTTP development and loopback test suites remain unaffected.
 */
export function applySecurityHeaders(app: NestExpressApplication, nodeEnv: string): void {
  app.disable('x-powered-by');
  const isProd = nodeEnv === 'production';

  app.use((_req: Request, res: Response, next: NextFunction) => {
    for (const [key, value] of BASELINE_API_SECURITY_HEADERS) {
      res.setHeader(key, value);
    }
    if (isProd) {
      res.setHeader('Strict-Transport-Security', PRODUCTION_HSTS_HEADER);
    }
    next();
  });
}
