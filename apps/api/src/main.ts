import * as path from 'path';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { API_METRICS, MetricsServer } from './observability/observability.module';
import { createAccessLogMiddleware } from './observability/access-log.middleware';
import { installCrashHandlers } from './observability/crash-handlers';
import { CorrelationMiddleware } from './correlation/correlation.middleware';
import { AppModule } from './app.module';
import { applyBodyParsers } from './body-parsers';
import { enableWebCors } from './cors';
import { applyServerTimeouts } from './http/server-timeouts';
import { applySecurityHeaders } from './security-headers';
import { configureTrustedProxies, warnIfTrustedProxiesDefaulted } from './utils/ip.util';
import {
  validateConfig,
  formatStructuredLog,
  ConfigValidationError,
  initTelemetry,
  serverLimitDefaults,
} from '@shipde/config';

export async function bootstrap(): Promise<void> {
  initTelemetry('shipde-api');

  // Explicitly load .env file from root monorepo or local directory (Node 24 native, Finding 2)
  if (typeof (process as any).loadEnvFile === 'function') {
    const candidateEnvPaths = [
      path.resolve(process.cwd(), '../../.env'),
      path.resolve(__dirname, '../../.env'),
      path.resolve(__dirname, '../../../.env'),
      path.resolve(process.cwd(), '.env'),
    ];
    for (const envPath of candidateEnvPaths) {
      try {
        (process as any).loadEnvFile(envPath);
      } catch (err: any) {
        if (err.code !== 'ENOENT') {
          console.warn(
            formatStructuredLog({
              level: 'warn',
              service: 'api',
              message: `Failed to load .env from ${envPath}: ${err.message}`,
            })
          );
        }
      }
    }
  }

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

  await app.listen(config.PORT);
  await app.get(MetricsServer).listen(config.METRICS_PORT);

  console.log(
    formatStructuredLog({
      level: 'info',
      service: 'api',
      message: `Ship Dễ API service started successfully on port ${config.PORT}`,
      metadata: {
        port: config.PORT,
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
