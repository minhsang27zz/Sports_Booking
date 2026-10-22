import { Module, NestModule, MiddlewareConsumer } from '@nestjs/common';
import { GatewayController } from './routes/gateway.controller';
import { DashboardAggregatorController } from './routes/dashboard-aggregator.controller';
import { RateLimiterMiddleware } from './middlewares/rate-limiter.middleware';
import { GatewayProxyMiddleware } from './routes/gateway.proxy';

@Module({
  controllers: [GatewayController, DashboardAggregatorController],
})
export class AppModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    // Áp dụng Rate Limiter cho toàn bộ các request
    consumer.apply(RateLimiterMiddleware).forRoutes('*');

    // Áp dụng Gateway Proxy Middleware cho các API endpoints
    consumer.apply(GatewayProxyMiddleware).forRoutes('*');
  }
}
