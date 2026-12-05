import type { INestApplication } from '@nestjs/common';

function webOrigin(frontendUrl: string): string {
  const url = URL.canParse(frontendUrl) ? new URL(frontendUrl) : undefined;
  // Other schemes have the origin "null", which sandboxed pages also send
  if (url?.protocol !== 'http:' && url?.protocol !== 'https:') {
    throw new Error('FRONTEND_URL must be an absolute http or https URL');
  }
  return url.origin;
}

/** Lets only the web app at FRONTEND_URL call the API from a browser, with bearer tokens. */
export function enableWebCors(app: INestApplication, frontendUrl: string): void {
  app.enableCors({
    // An array, so other origins get no allow-origin header at all
    origin: [webOrigin(frontendUrl)],
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
    // Idempotency-Key: commands such as POST /orders require it (INTERNAL-API idempotency rule)
    allowedHeaders: ['Authorization', 'Content-Type', 'Idempotency-Key'],
    exposedHeaders: ['x-correlation-id'],
    credentials: false,
  });
}
