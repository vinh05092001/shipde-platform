import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { ReturnCustodyController } from './custody.controller';
import { ReturnCustodyService } from './custody.service';

@Module({
  imports: [RbacModule, SessionModule],
  controllers: [ReturnCustodyController],
  providers: [ReturnCustodyService, PrismaService],
})
export class ReturnCustodyModule {}
