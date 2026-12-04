import { Module } from '@nestjs/common';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { SourceOrderImportsController } from './source-order-imports.controller';

/** FEAT-IMP-03 source-order file import (A1: stateless profile). */
@Module({
  imports: [RbacModule, SessionModule],
  controllers: [SourceOrderImportsController],
})
export class SourceOrderImportsModule {}
