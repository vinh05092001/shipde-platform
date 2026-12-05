import { Inject, Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import {
  formatStructuredLog,
  resolveNotificationDeliveryConfig,
  type AppConfig,
} from '@shipde/config';
import { APP_CONFIG } from '../config.token';
import { PrismaService } from '../prisma/prisma.service';
import { sweepUnpaidAlerts } from './claim-unpaid-alerts';

/** D12: every 5 minutes, far inside the hour-scale aging tiers. */
export const UNPAID_ALERT_INTERVAL_MS = 300_000;

/** D12: the EVT-COM-09-14 producer in the API process, as FEAT-CAR-07 runs its outage sweep. */
@Injectable()
export class ClaimTrackingMaintenance implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private running = false;
  private readonly escalationHours: readonly number[];

  constructor(
    @Inject(PrismaService) private readonly db: PrismaService,
    @Inject(APP_CONFIG) config: AppConfig
  ) {
    this.escalationHours = resolveNotificationDeliveryConfig(config).escalationHours;
  }

  onModuleInit() {
    this.timer = setInterval(() => void this.tick(), UNPAID_ALERT_INTERVAL_MS);
    this.timer.unref();
  }

  onModuleDestroy() {
    clearInterval(this.timer);
  }

  /** One pass; a pass still running skips the next tick instead of overlapping it. */
  async tick() {
    if (this.running) return;
    this.running = true;
    try {
      const pass = await sweepUnpaidAlerts(this.db, this.escalationHours);
      if (pass.failed) this.log('claim unpaid alert sweep skipped claims', { claims: pass.failed });
    } catch (err) {
      // Only the error class: driver messages can echo query arguments.
      this.log('claim unpaid alert sweep failed', {
        error: (err as object)?.constructor?.name ?? 'unknown',
      });
    } finally {
      this.running = false;
    }
  }

  private log(message: string, metadata: Record<string, unknown>) {
    console.error(formatStructuredLog({ level: 'error', service: 'api', message, metadata }));
  }
}
