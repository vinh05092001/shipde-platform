import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { ExpectedFeeController } from './expected-fee.controller';
import { ExpectedFeeService } from './expected-fee.service';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [ExpectedFeeController],
  providers: [ExpectedFeeService],
})
export class ExpectedFeeModule {}
