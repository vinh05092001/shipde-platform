import { Module, forwardRef } from '@nestjs/common';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';
import { MeController } from './me.controller';
import { MeService } from './me.service';
import { PrismaModule } from '../prisma/prisma.module';
import { SessionModule } from '../session/session.module';
import { RbacModule } from '../rbac/rbac.module';
import { AuthModule } from '../auth/auth.module';

@Module({
  // AuthModule provides the OTP rate limiter and SMS adapter for phone re-verification.
  imports: [PrismaModule, SessionModule, RbacModule, forwardRef(() => AuthModule)],
  controllers: [UsersController, MeController],
  providers: [UsersService, MeService],
  exports: [UsersService, MeService],
})
export class UsersModule {}
