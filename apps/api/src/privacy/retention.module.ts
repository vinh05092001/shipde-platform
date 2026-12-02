import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { RetentionController } from './retention.controller';
import { RetentionService } from './retention.service';

@Module({
  imports: [RbacModule, SessionModule],
  controllers: [RetentionController],
  providers: [PrismaService, RetentionService],
})
export class RetentionModule {}
