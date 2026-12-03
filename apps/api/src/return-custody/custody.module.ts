import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { ReturnCustodyController } from './custody.controller';
import { ReturnCustodyService } from './custody.service';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [ReturnCustodyController],
  providers: [ReturnCustodyService],
})
export class ReturnCustodyModule {}
