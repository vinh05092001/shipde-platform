import { Module } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { RecommendationWeightsController } from './recommendation-weights.controller';
import { RecommendationWeightsService } from './recommendation-weights.service';

@Module({
  imports: [RbacModule, SessionModule],
  controllers: [RecommendationWeightsController],
  providers: [PrismaService, RecommendationWeightsService],
})
export class RecommendationWeightsModule {}
