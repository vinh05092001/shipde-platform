import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { SessionModule } from '../session/session.module';
import { AdminJobsController } from './admin-jobs.controller';
import { AdminJobsService } from './admin-jobs.service';
import { OutboxCommandService } from './outbox-command.service';

/** Ship Dễ platform job/queue operations (FEAT-ADM-02). */
@Module({
  imports: [SessionModule],
  controllers: [AdminJobsController],
  providers: [PrismaService, AdminJobsService, OutboxCommandService],
})
export class AdminJobsModule {}
