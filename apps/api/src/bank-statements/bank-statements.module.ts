import { Module } from '@nestjs/common';
import { validateConfig } from '@shipde/config';
import { APP_CONFIG } from '../config.token';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { StorageService } from '../storage/storage.service';
import { BankStatementsController } from './bank-statements.controller';
import { BankStatementsService } from './bank-statements.service';

@Module({
  imports: [RbacModule, SessionModule],
  controllers: [BankStatementsController],
  providers: [
    PrismaService,
    StorageService,
    BankStatementsService,
    { provide: APP_CONFIG, useFactory: () => validateConfig() },
  ],
})
export class BankStatementsModule {}
