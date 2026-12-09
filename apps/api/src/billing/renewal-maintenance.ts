import { Inject, Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { graceCutoff, graceDays } from './renewal-rules';

@Injectable()
export class RenewalMaintenance implements OnModuleInit, OnModuleDestroy {
  private timer?: NodeJS.Timeout;
  constructor(@Inject(PrismaService) private readonly db: PrismaService) {}
  onModuleInit() {
    this.timer = setInterval(
      () => void this.sweep().catch(() => console.error('Billing expiry sweep failed')),
      60000
    );
    this.timer.unref();
  }
  onModuleDestroy() {
    clearInterval(this.timer);
  }
  async sweep(now = new Date()) {
    const cutoff = graceCutoff(now, graceDays());
    await this.db.shopSubscription.updateMany({
      where: { status: 'ACTIVE', period_end: { lte: now, gt: cutoff } },
      data: { status: 'GRACE' },
    });
    await this.db.shopSubscription.updateMany({
      where: { status: { in: ['ACTIVE', 'GRACE'] }, period_end: { lte: cutoff } },
      data: { status: 'EXPIRED' },
    });
    await this.db.paymentIntent.updateMany({
      where: { status: 'PENDING', expires_at: { lte: now } },
      data: { status: 'EXPIRED' },
    });
  }
}
