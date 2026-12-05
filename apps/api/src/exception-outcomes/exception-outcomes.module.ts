import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { ExceptionOutcomesController } from './exception-outcomes.controller';
import { ExceptionOutcomesService } from './exception-outcomes.service';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [ExceptionOutcomesController],
  providers: [ExceptionOutcomesService],
})
export class ExceptionOutcomesModule {}
