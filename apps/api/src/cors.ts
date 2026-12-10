import type { INestApplication } from '@nestjs/common';

import { browserWebOrigin, WEB_ORIGIN_SETTING } from './session/session-cookie';

export function enableWebCors(app: INestApplication, frontendUrl: string): void {
  const origin = browserWebOrigin(frontendUrl);
  if (!origin) throw new Error('FRONTEND_URL must be an absolute http or https URL');
  app.getHttpAdapter().getInstance().set(WEB_ORIGIN_SETTING, origin);
  app.enableCors({
    // An array, so other origins get no allow-origin header at all
    origin: [origin],
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
    // Idempotency-Key & X-Correlation-Id: web console sends both on protected API requests
    allowedHeaders: [
      'Authorization',
      'Content-Type',
      'Idempotency-Key',
      'X-Correlation-Id',
      'X-ShipDe-Session',
    ],
    exposedHeaders: ['x-correlation-id'],
    credentials: true,
  });
}
