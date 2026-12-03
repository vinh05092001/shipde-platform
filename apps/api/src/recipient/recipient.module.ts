import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { RecipientLinkController, RecipientTrackingController } from './recipient-link.controller';
import { RecipientLinkService } from './recipient-link.service';

@Module({
  imports: [RbacModule, SessionModule],
  controllers: [RecipientLinkController, RecipientTrackingController],
  providers: [PrismaService, RecipientLinkService],
})
export class RecipientModule {}
