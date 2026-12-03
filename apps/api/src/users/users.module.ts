import { Module } from '@nestjs/common';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';
import { MeController } from './me.controller';
import { MeService } from './me.service';
import { PrismaModule } from '../prisma/prisma.module';
import { SessionModule } from '../session/session.module';
import { RbacModule } from '../rbac/rbac.module';

@Module({
  imports: [PrismaModule, SessionModule, RbacModule],
  controllers: [UsersController, MeController],
  providers: [UsersService, MeService],
  exports: [UsersService, MeService],
})
export class UsersModule {}
