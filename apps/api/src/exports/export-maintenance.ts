import { Injectable, Inject, OnModuleInit, OnModuleDestroy } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { ExportJobStatus, ExportResource, ExportFormat } from '@shipde/contracts';
import { formatStructuredLog } from '@shipde/config';
import { PrismaService } from '../prisma/prisma.service';

const EXPORTED_RESOURCES: string[] = [ExportResource.USERS, ExportResource.WAREHOUSES];
@Injectable()
export class ExportMaintenance implements OnModuleInit, OnModuleDestroy {
  private maintenanceTimer: NodeJS.Timeout | null = null;
  constructor(@Inject(PrismaService) private readonly prisma: PrismaService) {}
  async onModuleInit(): Promise<void> {
    try {
      await this.runSystemMaintenance();
    } catch (err: any) {
      console.warn(
        formatStructuredLog({
          level: 'warn',
          service: 'api',
          message: `Exports startup maintenance skipped or failed: ${err.message}`,
        })
      );
    }

    this.maintenanceTimer = setInterval(() => void this.runScheduledMaintenance(), 60000);
    if (this.maintenanceTimer.unref) {
      this.maintenanceTimer.unref();
    }
  }

  private async runScheduledMaintenance(): Promise<void> {
    try {
      await this.runSystemMaintenance();
    } catch (err: any) {
      console.warn(
        formatStructuredLog({
          level: 'warn',
          service: 'api',
          message: `Exports background maintenance error: ${err.message}`,
        })
      );
    }
  }

  async onModuleDestroy(): Promise<void> {
    if (this.maintenanceTimer) {
      clearInterval(this.maintenanceTimer);
      this.maintenanceTimer = null;
    }
  }
  async runSystemMaintenance(): Promise<void> {
    if (!this.prisma?.merchant?.findMany) return;
    const merchants = await this.prisma.merchant.findMany({
      select: { id: true },
    });
    const STALE_JOB_TIMEOUT_MS = 5 * 60 * 1000;
    const cutoff = new Date(Date.now() - STALE_JOB_TIMEOUT_MS);
    for (const m of merchants) {
      await this.recoverStaleJobs(m.id, cutoff);
      await this.purgeExpiredExports(m.id);
    }
  }
  async recoverStaleJobs(merchantId: string, cutoff: Date = new Date()): Promise<number> {
    const now = new Date();
    const result = await this.prisma.exportJob.updateMany({
      where: {
        merchant_id: merchantId,
        resource: { in: EXPORTED_RESOURCES },
        format: ExportFormat.CSV,
        status: { in: [ExportJobStatus.PENDING, ExportJobStatus.PROCESSING] },
        created_at: { lt: cutoff },
        OR: [
          { status: ExportJobStatus.PENDING },
          {
            filters: {
              path: ['__worker_lease', 'expires_at'],
              equals: Prisma.AnyNull,
            },
          },
          {
            filters: {
              path: ['__worker_lease', 'expires_at'],
              // ISO-8601 UTC strings of one format compare in time order
              lte: now.toISOString(),
            },
          },
        ],
      },
      data: {
        status: ExportJobStatus.FAILED,
        error_code: 'PROCESSING_TIMEOUT',
        error_message:
          'Tác vụ xuất dữ liệu bị gián đoạn do hệ thống khởi động lại, vui lòng thử lại',
        completed_at: now,
      },
    });
    return result.count;
  }

  /**
   * Purges expired export jobs and their files per the retention TTL baseline (Finding 11, Finding 13).
   * Scoped strictly by merchantId.
   */
  async purgeExpiredExports(merchantId: string): Promise<number> {
    const now = new Date();
    const result = await this.prisma.exportJob.deleteMany({
      where: {
        merchant_id: merchantId,
        resource: { in: EXPORTED_RESOURCES },
        format: ExportFormat.CSV,
        expires_at: { lt: now },
      },
    });
    return result.count;
  }
}
