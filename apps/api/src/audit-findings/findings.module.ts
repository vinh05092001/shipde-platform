import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { FindingsController } from './findings.controller';
import { FindingsService } from './findings.service';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [FindingsController],
  providers: [FindingsService],
})
export class FindingsModule {}
