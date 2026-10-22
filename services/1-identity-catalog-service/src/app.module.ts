import { Module } from '@nestjs/common';
import { AuthModule } from './modules/auth/auth.module';
import { UsersModule } from './modules/users/users.module';
import { BranchesModule } from './modules/branches/branches.module';
import { FieldsModule } from './modules/fields/fields.module';
import { ReviewsModule } from './modules/reviews/reviews.module';
import { MatchmakingModule } from './modules/matchmaking/matchmaking.module';

@Module({
  imports: [
    AuthModule,
    UsersModule,
    BranchesModule,
    FieldsModule,
    ReviewsModule,
    MatchmakingModule,
  ],
})
export class AppModule {}
