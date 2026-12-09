import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { createAccessLogMiddleware } from './observability/access-log.middleware';
import { installCrashHandlers } from './observability/crash-handlers';
import { CorrelationMiddleware } from './correlation/correlation.middleware';
import { enableWebCors } from './cors';
import { applyServerTimeouts } from './http/server-timeouts';
import { applySecurityHeaders } from './security-headers';
import { configureTrustedProxies, warnIfTrustedProxiesDefaulted } from './utils/ip.util';
import {
  validateConfig,
  loadLocalEnvFiles,
  formatStructuredLog,
  ConfigValidationError,
  initTelemetry,
  serverLimitDefaults,
} from '@shipde/config';

export async function bootstrap(): Promise<void> {
  initTelemetry('shipde-api');

  loadLocalEnvFiles('api', __dirname);

  let config;
  try {
    config = validateConfig();
  } catch (err: any) {
    if (err instanceof ConfigValidationError) {
      console.error(
        formatStructuredLog({
          level: 'error',
          service: 'api',
          message: `Fatal configuration error on startup: ${err.message}`,
        })
      );
    } else {
      console.error(
        formatStructuredLog({
          level: 'error',
          service: 'api',
          message: 'Unknown error validating environment configuration',
        })
      );
    }
    process.exit(1);
  }

  process.env.NODE_ENV = config.NODE_ENV;
  const { AppModule } = await import('./app.module');
  const { applyBodyParsers } = await import('./body-parsers');
  const { API_METRICS, MetricsServer } = await import('./observability/observability.module');
  const app = await NestFactory.create<NestExpressApplication>(AppModule, {
    logger: false, // Structured JSON logs are handled directly
  });

  app.set('trust proxy', config.TRUST_PROXY_HOPS);
  // Client IP for rate limits and audit comes only from X-Real-IP sent by these proxies (P0-1).
  // Configured before any middleware so every later reader of the client IP uses the trusted list.
  configureTrustedProxies(config.TRUSTED_PROXY_CIDRS);
  warnIfTrustedProxiesDefaulted();
  app.use(new CorrelationMiddleware().use);
  app.use(createAccessLogMiddleware(app.get(API_METRICS)));
  applySecurityHeaders(app, config.NODE_ENV);
  // CORS first, so a body-parser rejection still carries the allowed-origin headers (#670).
  enableWebCors(app, config.FRONTEND_URL);
  const limits = config.SERVER_LIMITS ?? serverLimitDefaults;
  applyBodyParsers(
    app,
    config.MAX_ATTACHMENT_SIZE_BYTES,
    config.MAX_IMPORT_FILE_SIZE_BYTES,
    limits.API_JSON_BODY_LIMIT_BYTES
  );
  // Slow-client and keep-alive timeouts (infra/prod/hardening/timeout-budget.md).
  applyServerTimeouts(app.getHttpServer(), limits);

  app.enableShutdownHooks();

  // Loopback in production (LISTEN_HOST): only Caddy on this host reaches the API port.
  await (config.LISTEN_HOST
    ? app.listen(config.PORT, config.LISTEN_HOST)
    : app.listen(config.PORT));
  await app.get(MetricsServer).listen(config.METRICS_PORT);

  console.log(
    formatStructuredLog({
      level: 'info',
      service: 'api',
      message: `Ship Dễ API service started successfully on port ${config.PORT}`,
      metadata: {
        port: config.PORT,
        listenHost: config.LISTEN_HOST ?? 'all interfaces',
        nodeEnv: config.NODE_ENV,
        carrierMode: config.CARRIER_MODE,
      },
    })
  );
}

if (require.main === module) {
  installCrashHandlers();
  bootstrap().catch(() => {
    console.error(
      formatStructuredLog({
        level: 'error',
        service: 'api',
        message: 'Unhandled exception during API bootstrap',
      })
    );
    process.exit(1);
  });
}
