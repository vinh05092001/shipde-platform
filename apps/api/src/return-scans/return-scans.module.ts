import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { ReturnScansController } from './return-scans.controller';
import { ReturnScansService } from './return-scans.service';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [ReturnScansController],
  providers: [ReturnScansService],
})
export class ReturnScansModule {}
