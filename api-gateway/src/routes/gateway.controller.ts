import { Controller, Get } from '@nestjs/common';
import { ApiTags, ApiOperation } from '@nestjs/swagger';

@ApiTags('System & Health')
@Controller()
export class GatewayController {
  @Get()
  @ApiOperation({ summary: 'Kiểm tra trạng thái máy chủ SPORTY API Gateway' })
  getRoot() {
    return {
      service: 'SPORTY API Gateway',
      status: 'online',
      version: '1.0.0',
      architecture: 'Microservices (SPORTY_Booking)',
      endpoints: {
        swagger: '/api/docs',
        identityService: process.env.IDENTITY_SERVICE_URL || 'http://localhost:5001',
        bookingService: process.env.BOOKING_SERVICE_URL || 'http://localhost:5002',
        paymentService: process.env.PAYMENT_SERVICE_URL || 'http://localhost:5003',
        aiService: process.env.AI_SERVICE_URL || 'http://localhost:5004',
      },
    };
  }

  @Get('api/test')
  @ApiOperation({ summary: 'Endpoint kiểm tra kết nối tương thích frontend' })
  testConnection() {
    return {
      message: 'Kết nối SPORTY API Gateway và Microservices thành công!',
      serverTime: new Date().toISOString(),
      architecture: 'SPORTY Microservices',
    };
  }
}
