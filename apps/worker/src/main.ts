import { NestFactory } from '@nestjs/core';
import {
  validateConfig,
  loadLocalEnvFiles,
  formatStructuredLog,
  ConfigValidationError,
  initTelemetry,
} from '@shipde/config';

export async function bootstrap(): Promise<void> {
  initTelemetry('shipde-worker');

  loadLocalEnvFiles('worker', __dirname);

  let config;
  try {
    config = validateConfig(process.env, 'worker');
  } catch (err: any) {
    if (err instanceof ConfigValidationError) {
      console.error(
        formatStructuredLog({
          level: 'error',
          service: 'worker',
          message: `Fatal configuration error on startup: ${err.message}`,
        })
      );
    } else {
      console.error(
        formatStructuredLog({
          level: 'error',
          service: 'worker',
          message: 'Unknown error validating environment configuration',
        })
      );
    }
    process.exit(1);
  }

  process.env.NODE_ENV = config.NODE_ENV;
  const { WorkerAppModule } = await import('./app.module');
  const app = await NestFactory.create(WorkerAppModule, {
    logger: false,
  });

  app.enableShutdownHooks();

  // Loopback in production (LISTEN_HOST): the health port is never reachable off-host.
  await (config.LISTEN_HOST
    ? app.listen(config.WORKER_HEALTH_PORT, config.LISTEN_HOST)
    : app.listen(config.WORKER_HEALTH_PORT));

  console.log(
    formatStructuredLog({
      level: 'info',
      service: 'worker',
      message: `Ship Dễ Worker service and health listener started on port ${config.WORKER_HEALTH_PORT}`,
      metadata: {
        workerHealthPort: config.WORKER_HEALTH_PORT,
        listenHost: config.LISTEN_HOST ?? 'all interfaces',
        nodeEnv: config.NODE_ENV,
      },
    })
  );
}

if (require.main === module) {
  bootstrap().catch((err) => {
    console.error(
      formatStructuredLog({
        level: 'error',
        service: 'worker',
        message: `Unhandled exception during Worker bootstrap: ${err.message}`,
      })
    );
    process.exit(1);
  });
}
