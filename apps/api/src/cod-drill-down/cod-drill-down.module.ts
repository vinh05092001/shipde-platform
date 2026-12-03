import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { CodDrillDownController } from './cod-drill-down.controller';
import { CodDrillDownService } from './cod-drill-down.service';

@Module({
  imports: [RbacModule, SessionModule],
  controllers: [CodDrillDownController],
  providers: [CodDrillDownService, PrismaService],
})
export class CodDrillDownModule {}
