import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { RbacModule } from '../rbac/rbac.module';
import { SessionModule } from '../session/session.module';
import { RecommendationWeightsController } from './recommendation-weights.controller';
import { RecommendationWeightsService } from './recommendation-weights.service';

@Module({
  imports: [PrismaModule, RbacModule, SessionModule],
  controllers: [RecommendationWeightsController],
  providers: [RecommendationWeightsService],
})
export class RecommendationWeightsModule {}
