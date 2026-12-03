import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { FindingsController } from './findings.controller';
import { FindingsService } from './findings.service';

@Module({
  imports: [RbacModule, SessionModule],
  controllers: [FindingsController],
  providers: [PrismaService, FindingsService],
})
export class FindingsModule {}
