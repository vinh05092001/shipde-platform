import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { CarrierCapabilitiesModule } from '../carrier-capabilities/carrier-capabilities.module';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { RecipientActionController } from './recipient-action.controller';
import { RecipientActionService } from './recipient-action.service';
import { RecipientLinkController, RecipientTrackingController } from './recipient-link.controller';
import { RecipientLinkService } from './recipient-link.service';

@Module({
  imports: [AuthModule, CarrierCapabilitiesModule, RbacModule, SessionModule],
  controllers: [RecipientLinkController, RecipientTrackingController, RecipientActionController],
  providers: [PrismaService, RecipientLinkService, RecipientActionService],
})
export class RecipientModule {}
