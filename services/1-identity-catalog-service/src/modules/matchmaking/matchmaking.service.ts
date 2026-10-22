import { Injectable, BadRequestException, NotFoundException, Logger } from '@nestjs/common';
import { executeQuery, sql } from '../../database/ormconfig';

export interface MatchmakingRecommendation {
  post_id: number;
  title: string;
  sport_type: string;
  branch_name: string;
  field_name: string;
  match_date: string;
  match_time: string;
  required_players: number;
  current_players: number;
  total_court_price: number;
  split_price_per_player: number;
  compatibility_score: number;
  match_reasons: string[];
  distance_km: number;
  elo_diff: number;
}

@Injectable()
export class MatchmakingService {
  private readonly logger = new Logger(MatchmakingService.name);

  /**
   * Tính khoảng cách địa lý theo công thức Haversine (km)
   */
  private calculateHaversineDistance(lat1: number, lon1: number, lat2: number, lon2: number): number {
    if (!lat1 || !lon1 || !lat2 || !lon2) return 5.0; // Khoảng cách giả định mặc định nếu thiếu tọa độ
    const R = 6371; // Bán kính Trái Đất (km)
    const dLat = ((lat2 - lat1) * Math.PI) / 180;
    const dLon = ((lon2 - lon1) * Math.PI) / 180;
    const a =
      Math.sin(dLat / 2) * Math.sin(dLat / 2) +
      Math.cos((lat1 * Math.PI) / 180) * Math.cos((lat2 * Math.PI) / 180) * Math.sin(dLon / 2) * Math.sin(dLon / 2);
    const c = 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
    return parseFloat((R * c).toFixed(2));
  }

  /**
   * Thuật toán chấm điểm mức độ phù hợp ghép đội (Matchmaking Compatibility Score: 0 - 100đ)
   * 1. ELO Rating Matching (Max 35đ)
   * 2. Haversine Distance Score (Max 25đ)
   * 3. Skill & Sport Level Matching (Max 20đ)
   * 4. Age Difference Score (Max 10đ)
   * 5. Fair-play Reputation Score (Max 10đ)
   */
  private calculateCompatibilityScore(
    user: any,
    post: any,
    branchLat?: number,
    branchLng?: number
  ): { score: number; reasons: string[]; distanceKm: number; eloDiff: number } {
    const reasons: string[] = [];

    // 1. ELO Score (Tối đa 35đ)
    const userElo = user.elo_rating || 1200;
    const targetElo = post.target_elo || post.author_elo || 1200;
    const eloDiff = Math.abs(userElo - targetElo);
    const eloScore = Math.max(0, 35 - (eloDiff / 400) * 35);
    if (eloDiff <= 100) reasons.push(`Trình độ ELO cân bằng (Chênh lệch ${eloDiff} điểm)`);

    // 2. Khoảng cách địa lý Haversine (Tối đa 25đ)
    const targetLat = post.lat || branchLat || 10.7716;
    const targetLng = post.lng || branchLng || 106.7012;
    const userLat = user.lat || 10.775;
    const userLng = user.lng || 106.705;
    const distanceKm = this.calculateHaversineDistance(userLat, userLng, targetLat, targetLng);
    const distanceScore = Math.max(0, 25 - (Math.min(distanceKm, 20) / 20) * 25);
    if (distanceKm <= 5.0) reasons.push(`Vị trí rất gần (${distanceKm} km)`);

    // 3. Kỹ năng & Môn thể thao (Tối đa 20đ)
    let skillScore = 10;
    const userSkill = (user.skill_level || 'intermediate').toLowerCase();
    const postSkill = (post.skill_level || 'intermediate').toLowerCase();
    if (userSkill === postSkill) {
      skillScore = 20;
      reasons.push(`Đồng điệu về trình độ thi đấu (${postSkill})`);
    } else {
      skillScore = 12;
    }

    // 4. Chênh lệch độ tuổi (Tối đa 10đ)
    const userAge = user.age || 25;
    const postAge = post.author_age || 25;
    const ageDiff = Math.abs(userAge - postAge);
    const ageScore = Math.max(0, 10 - (Math.min(ageDiff, 15) / 15) * 10);
    if (ageDiff <= 5) reasons.push(`Độ tuổi tương đồng (Chênh lệch ${ageDiff} tuổi)`);

    // 5. Điểm Fair-play uy tín (Tối đa 10đ)
    const fairPlay = user.fair_play || user.fair_play_score || 100;
    const fairPlayScore = (Math.min(fairPlay, 100) / 100) * 10;
    if (fairPlay >= 95) reasons.push(`Điểm Fair-play uy tín cao (${fairPlay}/100)`);

    const totalScore = Math.min(100, Math.round(eloScore + distanceScore + skillScore + ageScore + fairPlayScore));

    return {
      score: totalScore,
      reasons,
      distanceKm,
      eloDiff,
    };
  }

  /**
   * Lấy danh sách các bài đăng ghép đội / tìm đối thủ
   */
  async getPosts(sportType?: string) {
    let whereClause = "m.status = 'open'";
    const params: any = {};
    if (sportType) {
      whereClause += ' AND m.sport_type = @sportType';
      params.sportType = { type: sql.NVarChar, value: sportType };
    }

    return executeQuery(`
      SELECT m.*, 
             u.username, 
             ISNULL(u.full_name, ISNULL(u.fullname, u.username)) as author_name, 
             u.avatar,
             u.elo_rating as author_elo,
             u.age as author_age,
             u.fair_play as author_fair_play,
             b.name as branch_name, 
             b.address as branch_address,
             b.lat as branch_lat,
             b.lng as branch_lng,
             f.name as field_name,
             f.price_per_hour
      FROM matchmaking_posts m
      JOIN users u ON m.user_id = u.id
      LEFT JOIN branches b ON m.branch_id = b.id
      LEFT JOIN fields f ON m.field_id = f.id
      WHERE ${whereClause}
      ORDER BY m.match_date ASC, m.match_time ASC
    `, params);
  }

  /**
   * Tạo bài đăng tìm đối thủ / ghép kèo kèm tự động chia tiền sân
   */
  async createPost(body: any) {
    const userId = body.user_id || body.userId;
    const {
      title,
      sport_type,
      branch_id,
      field_id,
      match_date,
      match_time,
      skill_level,
      required_players,
      total_court_price,
      target_elo,
      contact_phone,
      description,
      lat,
      lng,
    } = body;

    if (!userId || !title || !sport_type || !match_date || !match_time) {
      throw new BadRequestException('Vui lòng điền đủ tiêu đề, môn thể thao, ngày giờ thi đấu');
    }

    const reqPlayers = required_players ? parseInt(required_players, 10) : 2;
    const totalPrice = total_court_price ? parseFloat(total_court_price) : 200000;
    const splitPrice = parseFloat((totalPrice / reqPlayers).toFixed(0));

    const insertResult = await executeQuery(`
      INSERT INTO matchmaking_posts (
        user_id, title, sport_type, branch_id, field_id, match_date, match_time,
        skill_level, required_players, current_players, status, contact_phone, description,
        total_court_price, split_price_per_player, target_elo, lat, lng
      )
      OUTPUT INSERTED.id
      VALUES (
        @userId, @title, @sportType, @branchId, @fieldId, @matchDate, @matchTime,
        @skillLevel, @requiredPlayers, 1, 'open', @contactPhone, @description,
        @totalCourtPrice, @splitPricePerPlayer, @targetElo, @lat, @lng
      )
    `, {
      userId: { type: sql.Int, value: userId },
      title: { type: sql.NVarChar, value: title },
      sportType: { type: sql.NVarChar, value: sport_type },
      branchId: { type: sql.Int, value: branch_id ? parseInt(branch_id, 10) : null },
      fieldId: { type: sql.Int, value: field_id ? parseInt(field_id, 10) : null },
      matchDate: { type: sql.Date, value: match_date },
      matchTime: { type: sql.NVarChar, value: match_time.length === 5 ? `${match_time}:00` : match_time },
      skillLevel: { type: sql.NVarChar, value: skill_level || 'intermediate' },
      requiredPlayers: { type: sql.Int, value: reqPlayers },
      contactPhone: { type: sql.NVarChar, value: contact_phone || null },
      description: { type: sql.NVarChar, value: description || null },
      totalCourtPrice: { type: sql.Decimal(10, 2), value: totalPrice },
      splitPricePerPlayer: { type: sql.Decimal(10, 2), value: splitPrice },
      targetElo: { type: sql.Int, value: target_elo ? parseInt(target_elo, 10) : 1200 },
      lat: { type: sql.Float, value: lat || null },
      lng: { type: sql.Float, value: lng || null },
    });

    const newPostId = insertResult[0]?.id;

    // Tự động thêm tác giả tạo bài vào danh sách người tham gia
    if (newPostId) {
      await executeQuery(`
        INSERT INTO matchmaking_participants (post_id, user_id, payment_status, split_amount)
        VALUES (@postId, @userId, 'paid', @splitAmount)
      `, {
        postId: { type: sql.Int, value: newPostId },
        userId: { type: sql.Int, value: userId },
        splitAmount: { type: sql.Decimal(10, 2), value: splitPrice },
      });
    }

    return {
      success: true,
      message: 'Đăng tin tìm bạn chơi thể thao thành công!',
      postId: newPostId,
      splitCost: {
        totalCourtPrice: totalPrice,
        requiredPlayers: reqPlayers,
        splitPricePerPlayer: splitPrice,
      },
    };
  }

  /**
   * Tham gia vào kèo thi đấu & tự động tính toán chia tiền sân
   */
  async joinMatch(postId: number, userId: number = 1) {
    const posts = await executeQuery('SELECT * FROM matchmaking_posts WHERE id = @id', {
      id: { type: sql.Int, value: postId },
    });
    if (!posts.length) throw new NotFoundException('Không tìm thấy bài đăng ghép đội');

    const post = posts[0];
    if (post.status === 'matched' || post.current_players >= post.required_players) {
      throw new BadRequestException('Kèo giao lưu này đã đủ người tham gia!');
    }

    // Kiểm tra đã tham gia chưa
    const existing = await executeQuery(
      'SELECT id FROM matchmaking_participants WHERE post_id = @postId AND user_id = @userId',
      {
        postId: { type: sql.Int, value: postId },
        userId: { type: sql.Int, value: userId },
      }
    );
    if (existing.length > 0) {
      return {
        success: true,
        message: 'Bạn đã tham gia kèo này trước đó rồi!',
        splitAmount: post.split_price_per_player,
      };
    }

    const newCurrent = post.current_players + 1;
    const newStatus = newCurrent >= post.required_players ? 'matched' : 'open';

    await executeQuery(`
      UPDATE matchmaking_posts SET
        current_players = @newCurrent,
        status = @newStatus,
        updated_at = GETDATE()
      WHERE id = @id
    `, {
      id: { type: sql.Int, value: postId },
      newCurrent: { type: sql.Int, value: newCurrent },
      newStatus: { type: sql.NVarChar, value: newStatus },
    });

    // Thêm người chơi vào bảng matchmaking_participants
    await executeQuery(`
      INSERT INTO matchmaking_participants (post_id, user_id, payment_status, split_amount)
      VALUES (@postId, @userId, 'unpaid', @splitAmount)
    `, {
      postId: { type: sql.Int, value: postId },
      userId: { type: sql.Int, value: userId },
      splitAmount: { type: sql.Decimal(10, 2), value: post.split_price_per_player || 50000 },
    });

    return {
      success: true,
      message: 'Tham gia ghép trận thành công!',
      status: newStatus,
      currentPlayers: newCurrent,
      requiredPlayers: post.required_players,
      splitBill: {
        totalPrice: post.total_court_price,
        yourShare: post.split_price_per_player,
        paymentStatus: 'unpaid',
      },
    };
  }

  /**
   * Xem bảng phân bổ chia tiền sân (Split Bill) giữa các thành viên tham gia
   */
  async getSplitBill(postId: number) {
    const posts = await executeQuery(`
      SELECT m.*, b.name as branch_name, f.name as field_name 
      FROM matchmaking_posts m
      LEFT JOIN branches b ON m.branch_id = b.id
      LEFT JOIN fields f ON m.field_id = f.id
      WHERE m.id = @id
    `, { id: { type: sql.Int, value: postId } });

    if (!posts.length) throw new NotFoundException('Không tìm thấy trận giao lưu');
    const post = posts[0];

    const participants = await executeQuery(`
      SELECT p.*, u.username, ISNULL(u.full_name, ISNULL(u.fullname, u.username)) as player_name, u.phone, u.avatar
      FROM matchmaking_participants p
      JOIN users u ON p.user_id = u.id
      WHERE p.post_id = @postId
      ORDER BY p.joined_at ASC
    `, { postId: { type: sql.Int, value: postId } });

    const totalPaid = participants
      .filter((p: any) => p.payment_status === 'paid')
      .reduce((sum: number, p: any) => sum + Number(p.split_amount), 0);

    return {
      success: true,
      matchInfo: {
        postId: post.id,
        title: post.title,
        sportType: post.sport_type,
        branchName: post.branch_name,
        fieldName: post.field_name,
        matchDate: post.match_date,
        matchTime: post.match_time,
        totalCourtPrice: post.total_court_price,
        splitPricePerPlayer: post.split_price_per_player,
        requiredPlayers: post.required_players,
        currentPlayers: post.current_players,
        status: post.status,
      },
      splitSummary: {
        totalCourtPrice: post.total_court_price,
        totalPaid,
        remainingAmount: Math.max(0, post.total_court_price - totalPaid),
        isFullySettled: totalPaid >= post.total_court_price,
      },
      participants,
    };
  }

  /**
   * Gợi ý ghép đội thông minh cho người dùng theo Matchmaking Compatibility Score
   */
  async getRecommendationsForUser(userId: number): Promise<{ success: boolean; count: number; data: MatchmakingRecommendation[] }> {
    const users = await executeQuery('SELECT * FROM users WHERE id = @id', {
      id: { type: sql.Int, value: userId },
    });
    const user = users.length > 0 ? users[0] : { id: userId, elo_rating: 1200, age: 25, skill_level: 'intermediate', fair_play: 100 };

    const openPosts = await this.getPosts();

    const scoredPosts: MatchmakingRecommendation[] = openPosts.map((post: any) => {
      const { score, reasons, distanceKm, eloDiff } = this.calculateCompatibilityScore(
        user,
        post,
        post.branch_lat,
        post.branch_lng
      );

      return {
        post_id: post.id,
        title: post.title,
        sport_type: post.sport_type,
        branch_name: post.branch_name || 'Chi nhánh SPORTY',
        field_name: post.field_name || 'Sân tiêu chuẩn',
        match_date: post.match_date,
        match_time: post.match_time,
        required_players: post.required_players,
        current_players: post.current_players,
        total_court_price: post.total_court_price || 200000,
        split_price_per_player: post.split_price_per_player || 50000,
        compatibility_score: score,
        match_reasons: reasons,
        distance_km: distanceKm,
        elo_diff: eloDiff,
      };
    });

    // Sắp xếp theo điểm tương thích giảm dần
    scoredPosts.sort((a, b) => b.compatibility_score - a.compatibility_score);

    return {
      success: true,
      count: scoredPosts.length,
      data: scoredPosts,
    };
  }
}
