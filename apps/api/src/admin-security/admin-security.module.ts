import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { SessionModule } from '../session/session.module';
import { AdminSecurityController } from './admin-security.controller';
import { AdminSecurityService } from './admin-security.service';

@Module({
  imports: [PrismaModule, SessionModule],
  controllers: [AdminSecurityController],
  providers: [AdminSecurityService],
})
export class AdminSecurityModule {}
