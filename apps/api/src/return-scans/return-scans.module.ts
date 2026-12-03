import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { ReturnScansController } from './return-scans.controller';
import { ReturnScansService } from './return-scans.service';

@Module({
  imports: [RbacModule, SessionModule],
  controllers: [ReturnScansController],
  providers: [PrismaService, ReturnScansService],
})
export class ReturnScansModule {}
