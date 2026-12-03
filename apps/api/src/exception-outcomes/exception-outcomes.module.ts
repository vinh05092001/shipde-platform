import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { ExceptionOutcomesController } from './exception-outcomes.controller';
import { ExceptionOutcomesService } from './exception-outcomes.service';

@Module({
  imports: [RbacModule, SessionModule],
  controllers: [ExceptionOutcomesController],
  providers: [PrismaService, ExceptionOutcomesService],
})
export class ExceptionOutcomesModule {}
