import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { BillingController } from './billing.controller';
import { BillingService } from './billing.service';

@Module({
  imports: [RbacModule, SessionModule],
  controllers: [BillingController],
  providers: [PrismaService, BillingService],
})
export class BillingModule {}
