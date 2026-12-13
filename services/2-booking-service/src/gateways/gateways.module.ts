import { Global, Module } from '@nestjs/common';
import { CourtStatusGateway } from './court-status.gateway';

@Global()
@Module({
  providers: [CourtStatusGateway],
  exports: [CourtStatusGateway],
})
export class GatewaysModule {}
