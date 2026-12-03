import { Inject, Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { formatStructuredLog } from '@shipde/config';
import { PrismaService } from '../prisma/prisma.service';
import { purgeExpiredCallEvents } from './call-retention';
import { sweepOutages } from './outage-incidents';

/** Once a minute: well inside the 15-minute window, so an outage is announced while it matters. */
export const MAINTENANCE_INTERVAL_MS = 60000;

/** Background outage sweep (AC-07) and call-event retention (AC-08) in the API process (D9). */
@Injectable()
export class CarrierHealthMaintenance implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(@Inject(PrismaService) private readonly db: PrismaService) {}

  onModuleInit() {
    this.timer = setInterval(() => void this.tick(), MAINTENANCE_INTERVAL_MS);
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
      const sweep = await sweepOutages(this.db);
      if (sweep.failed) this.log('carrier outage sweep skipped tenants', { tenants: sweep.failed });
      await purgeExpiredCallEvents(this.db);
    } catch (err) {
      // Only the error class: driver messages can echo query arguments.
      this.log('carrier health maintenance failed', {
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
