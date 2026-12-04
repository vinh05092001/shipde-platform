import { Inject, Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { formatStructuredLog } from '@shipde/config';
import { PrismaService } from '../prisma/prisma.service';
import { sweepCredentialExpiry } from './credential-expiry';

/** Once a minute: an expired token is marked and announced shortly after its declared date. */
export const EXPIRY_INTERVAL_MS = 60000;

/** Background credential expiry sweep in the API process (D12), as the CAR-07 maintenance. */
@Injectable()
export class CredentialExpiryMaintenance implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(@Inject(PrismaService) private readonly db: PrismaService) {}

  onModuleInit() {
    this.timer = setInterval(() => void this.tick(), EXPIRY_INTERVAL_MS);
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
      const sweep = await sweepCredentialExpiry(this.db);
      if (sweep.failed)
        this.log('credential expiry sweep skipped accounts', { accounts: sweep.failed });
    } catch (err) {
      // Only the error class: driver messages can echo query arguments.
      this.log('credential expiry sweep failed', {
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
