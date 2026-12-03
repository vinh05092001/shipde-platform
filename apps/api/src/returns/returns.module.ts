import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { ReturnsController } from './returns.controller';
import { ReturnsService } from './returns.service';

@Module({
  imports: [RbacModule, SessionModule],
  controllers: [ReturnsController],
  providers: [PrismaService, ReturnsService],
})
export class ReturnsModule {}
