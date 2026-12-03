import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { ExceptionsController } from './exceptions.controller';
import { ExceptionsService } from './exceptions.service';

@Module({
  imports: [RbacModule, SessionModule],
  controllers: [ExceptionsController],
  providers: [PrismaService, ExceptionsService],
})
export class ExceptionsModule {}
