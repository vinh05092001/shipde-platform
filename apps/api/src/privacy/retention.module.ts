import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { RetentionController } from './retention.controller';
import { RetentionService } from './retention.service';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [RetentionController],
  providers: [RetentionService],
})
export class RetentionModule {}
