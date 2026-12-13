import { Global, Module } from '@nestjs/common';
import { IdentityLoyaltyClient } from './identity-loyalty.client';

@Global()
@Module({
  providers: [IdentityLoyaltyClient],
  exports: [IdentityLoyaltyClient],
})
export class CommonModule {}
