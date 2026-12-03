import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { AddressesController } from './addresses.controller';
import { AddressReferenceStore } from './reference-store';

@Module({
  imports: [RbacModule, SessionModule],
  controllers: [AddressesController],
  providers: [PrismaService, AddressReferenceStore],
})
export class AddressesModule {}
