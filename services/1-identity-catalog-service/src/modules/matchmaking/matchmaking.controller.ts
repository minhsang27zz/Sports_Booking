import { Controller, Get, Post, Put, Body, Param, Query } from '@nestjs/common';
import { ApiTags, ApiOperation, ApiResponse } from '@nestjs/swagger';
import { MatchmakingService } from './matchmaking.service';

@ApiTags('Matchmaking')
@Controller('api/matchmaking')
export class MatchmakingController {
  constructor(private readonly matchmakingService: MatchmakingService) {}

  @Get()
  @ApiOperation({ summary: 'Lấy danh sách các bài đăng tìm đối thủ/ghép đội' })
  async getPosts(@Query('sport') sport?: string, @Query('match_type') matchType?: string) {
    const list = await this.matchmakingService.getPosts(sport, matchType);
    return { success: true, count: list.length, data: list };
  }

  @Post()
  @ApiOperation({ summary: 'Đăng tin tìm đối thủ thể thao & thiết lập chia tiền sân tự động' })
  async createPost(@Body() body: any) {
    return this.matchmakingService.createPost(body);
  }

  @Put(':id/join')
  @ApiOperation({ summary: 'Tham gia vào kèo giao lưu thể thao / Đại diện nhận kèo (PUT)' })
  async joinMatchPut(@Param('id') id: string, @Body() body: any) {
    return this.matchmakingService.joinMatch(parseInt(id, 10), body);
  }

  @Post(':id/join')
  @ApiOperation({ summary: 'Tham gia vào kèo giao lưu thể thao / Đại diện nhận kèo (POST)' })
  async joinMatchPost(@Param('id') id: string, @Body() body: any) {
    return this.matchmakingService.joinMatch(parseInt(id, 10), body);
  }

  @Get('recommendations/:userId')
  @ApiOperation({ summary: 'Gợi ý ghép đội thông minh theo ELO, khoảng cách Haversine và Fair-play (B1)' })
  async getRecommendations(@Param('userId') userId: string) {
    return this.matchmakingService.getRecommendationsForUser(parseInt(userId, 10));
  }

  @Get(':id/split-bill')
  @ApiOperation({ summary: 'Tra cứu bảng chi tiết chia tiền sân giữa các thành viên tham gia kèo (B1)' })
  async getSplitBill(@Param('id') id: string) {
    return this.matchmakingService.getSplitBill(parseInt(id, 10));
  }
}
