import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { CodDrillDownController } from './cod-drill-down.controller';
import { CodDrillDownService } from './cod-drill-down.service';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [CodDrillDownController],
  providers: [CodDrillDownService],
})
export class CodDrillDownModule {}
