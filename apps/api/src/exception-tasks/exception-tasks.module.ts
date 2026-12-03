import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { ExceptionTasksController } from './exception-tasks.controller';
import { ExceptionTasksService } from './exception-tasks.service';

@Module({
  imports: [RbacModule, SessionModule],
  controllers: [ExceptionTasksController],
  providers: [PrismaService, ExceptionTasksService],
})
export class ExceptionTasksModule {}
