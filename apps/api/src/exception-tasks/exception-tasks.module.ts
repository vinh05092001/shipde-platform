import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { ExceptionTasksController } from './exception-tasks.controller';
import { ExceptionTasksService } from './exception-tasks.service';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [ExceptionTasksController],
  providers: [ExceptionTasksService],
})
export class ExceptionTasksModule {}
