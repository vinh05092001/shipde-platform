import * as path from 'path';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { AppModule } from './app.module';
import { registerImportUploadParser } from './imports/import-body-parser';
import { registerQuoteBodyParser } from './quotes/quote-body-parser';
import { uploadBodyLimit } from './attachments/attachments.dto';
import { enableWebCors } from './cors';
import {
  validateConfig,
  formatStructuredLog,
  ConfigValidationError,
  initTelemetry,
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
  // CORS first, so a body-parser rejection still carries the allowed-origin headers (#670).
  enableWebCors(app, config.FRONTEND_URL);
  registerImportUploadParser(app, config);
  // FEAT-QTE-01: the live-quote route reads its own body to keep its error envelope; before the
  // global JSON parser. After merge with main this moves into applyBodyParsers (body-parsers.ts).
  registerQuoteBodyParser(app);
  // Nest's 100 KB JSON default would answer 413 before the attachment size check (FEAT-COM-06).
  app.useBodyParser('json', { limit: uploadBodyLimit(config.MAX_ATTACHMENT_SIZE_BYTES) });

  app.enableShutdownHooks();

  await app.listen(config.PORT);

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
  bootstrap().catch((err) => {
    console.error(
      formatStructuredLog({
        level: 'error',
        service: 'api',
        message: `Unhandled exception during API bootstrap: ${err.message}`,
      })
    );
    process.exit(1);
  });
}
