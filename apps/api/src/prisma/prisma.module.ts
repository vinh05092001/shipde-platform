import { Module } from '@nestjs/common';
import { PrismaService } from './prisma.service';

/**
 * The one place PrismaService is provided. Every feature module imports this
 * module instead of listing PrismaService in its own providers, so one booted
 * app shares a single PrismaClient (one connection pool) instead of opening a
 * pool per feature module. Not @Global: a feature module compiled on its own
 * in a test still gets PrismaService through its own import of this module.
 */
@Module({
  providers: [PrismaService],
  exports: [PrismaService],
})
export class PrismaModule {}
