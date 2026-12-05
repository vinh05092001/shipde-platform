import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { AddressesController } from './addresses.controller';
import { AddressReferenceStore } from './reference-store';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [AddressesController],
  providers: [AddressReferenceStore],
})
export class AddressesModule {}
