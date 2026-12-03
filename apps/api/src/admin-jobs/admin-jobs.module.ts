import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { SessionModule } from '../session/session.module';
import { AdminJobsController } from './admin-jobs.controller';
import { AdminJobsService } from './admin-jobs.service';
import { OutboxCommandService } from './outbox-command.service';

/** Ship Dễ platform job/queue operations (FEAT-ADM-02). */
@Module({
  imports: [PrismaModule, SessionModule],
  controllers: [AdminJobsController],
  providers: [AdminJobsService, OutboxCommandService],
})
export class AdminJobsModule {}
