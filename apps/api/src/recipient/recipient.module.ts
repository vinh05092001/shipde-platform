import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { RecipientLinkController, RecipientTrackingController } from './recipient-link.controller';
import { RecipientLinkService } from './recipient-link.service';

@Module({
  imports: [AuthModule, PrismaModule, RbacModule, SessionModule],
  controllers: [RecipientLinkController, RecipientTrackingController],
  providers: [RecipientLinkService],
})
export class RecipientModule {}
