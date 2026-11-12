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

  private normalizeSportType(sport?: string): string {
    if (!sport) return 'Bóng đá';
    const s = sport.toLowerCase().trim();
    if (s === 'football' || s === 'soccer' || s.includes('bóng đá')) return 'Bóng đá';
    if (s === 'badminton' || s.includes('cầu lông')) return 'Cầu lông';
    if (s === 'basketball' || s.includes('bóng rổ')) return 'Bóng rổ';
    if (s === 'tennis' || s.includes('tennis')) return 'Tennis';
    return sport;
  }

  private formatPlayTime(matchDate: any, matchTime: any): string {
    let timeStr = '19:00';
    if (matchTime) {
      if (matchTime instanceof Date) {
        timeStr = matchTime.toISOString().substring(11, 16);
      } else if (typeof matchTime === 'string') {
        const clean = matchTime.includes('T') ? matchTime.split('T')[1] : matchTime;
        timeStr = clean.substring(0, 5);
      }
    }
    const [hh, mm] = timeStr.split(':').map((n) => parseInt(n, 10) || 0);
    const endHh = (hh + 1) % 24;
    const endMm = (mm + 30) % 60;
    const finalEndHh = mm + 30 >= 60 ? (endHh + 1) % 24 : endHh;
    const rangeStr = `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')} - ${String(finalEndHh).padStart(2, '0')}:${String(endMm).padStart(2, '0')}`;

    if (matchDate) {
      const d = new Date(matchDate);
      if (!isNaN(d.getTime())) {
        const day = String(d.getDate()).padStart(2, '0');
        const month = String(d.getMonth() + 1).padStart(2, '0');
        const year = d.getFullYear();
        return `${rangeStr} • ${day}/${month}/${year}`;
      }
    }
    return rangeStr;
  }

  /**
   * Lấy danh sách các bài đăng ghép đội / tìm đối thủ
   */
  async getPosts(sportType?: string, matchType?: string) {
    let whereClause = "m.status IN ('open', 'matched')";
    const params: any = {};
    if (sportType && sportType !== 'All') {
      const normSport = this.normalizeSportType(sportType);
      whereClause += ' AND (m.sport_type = @sportType OR m.sport_type = @normSport)';
      params.sportType = { type: sql.NVarChar, value: sportType };
      params.normSport = { type: sql.NVarChar, value: normSport };
    }
    if (matchType && matchType !== 'all') {
      whereClause += ' AND ISNULL(m.match_type, \'team_vs_team\') = @matchType';
      params.matchType = { type: sql.NVarChar, value: matchType };
    }

    const rows = await executeQuery(`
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
      LEFT JOIN users u ON m.user_id = u.id
      LEFT JOIN branches b ON m.branch_id = b.id
      LEFT JOIN fields f ON m.field_id = f.id
      WHERE ${whereClause}
      ORDER BY CASE WHEN m.status = 'open' THEN 0 ELSE 1 END ASC, m.id DESC
    `, params);

    return rows.map((r: any) => {
      const normalizedSport = this.normalizeSportType(r.sport_type);
      const resolvedMatchType = r.match_type || (r.required_players <= 2 ? 'team_vs_team' : 'solo_recruit');
      const hostName = r.author_name || r.username || 'Chủ kèo SPORTY';
      const playTime = this.formatPlayTime(r.match_date, r.match_time);
      const reqPlayers = resolvedMatchType === 'team_vs_team' ? 2 : (r.required_players || 5);
      const curPlayers = resolvedMatchType === 'team_vs_team'
        ? (r.status === 'matched' || r.team_b_name ? 2 : 1)
        : (r.current_players || 1);

      return {
        ...r,
        sport_type: normalizedSport,
        match_type: resolvedMatchType,
        host_name: hostName,
        author_name: hostName,
        team_a_name: r.team_a_name || `FC ${hostName}`,
        team_b_name: r.team_b_name || null,
        opponent_name: r.opponent_name || null,
        cost_split_ratio: r.cost_split_ratio || (resolvedMatchType === 'team_vs_team' ? 'Chia đôi 50-50' : 'Chia đều đầu người'),
        needed_positions: r.needed_positions || (resolvedMatchType === 'solo_recruit' ? 'Đá lẻ tự do (Mọi vị trí)' : null),
        field_size: r.field_size || (normalizedSport === 'Bóng đá' ? 'Sân 7' : 'Sân Tiêu Chuẩn'),
        play_time: playTime,
        required_players: reqPlayers,
        max_players: reqPlayers,
        current_players: curPlayers,
        cost_per_person: r.split_price_per_player ? `${Number(r.split_price_per_player).toLocaleString('vi-VN')}đ` : 'Thỏa thuận',
        required_elo: r.target_elo || r.author_elo || 1200,
      };
    });
  }

  /**
   * Tạo bài đăng tìm đối thủ (Đội vs Đội) hoặc Tuyển người đi đá chung (Chơi đơn / Ghép lẻ)
   */
  async createPost(body: any) {
    const userId = parseInt(body.user_id || body.userId || 1, 10);
    const title = body.title;
    const sport_type = this.normalizeSportType(body.sport_type);
    const match_type = body.match_type === 'solo_recruit' ? 'solo_recruit' : 'team_vs_team';

    // Hỗ trợ cả match_date + match_time hoặc chuỗi play_time từ frontend
    const todayIso = new Date().toISOString().split('T')[0];
    const match_date = body.match_date || todayIso;
    let match_time = body.match_time || '19:00:00';
    if (!body.match_time && body.play_time) {
      const timeMatch = String(body.play_time).match(/(\d{1,2}:\d{2})/);
      if (timeMatch) {
        match_time = `${timeMatch[1].padStart(5, '0')}:00`;
      }
    } else if (match_time.length === 5) {
      match_time = `${match_time}:00`;
    }

    if (!title) {
      throw new BadRequestException('Vui lòng nhập tiêu đề bản tin ghép kèo');
    }

    const totalPrice = parseFloat(body.total_court_price || body.total_cost || 300000);
    // Nếu là Cáp Kèo Đối Thủ (Đội vs Đội): 1 sân chỉ có 2 đội (User A đại diện Đội A vs User B đại diện Đội B)
    const reqPlayers = match_type === 'team_vs_team'
      ? 2
      : Math.max(2, parseInt(body.required_players || body.max_players || 5, 10));
    const curPlayers = match_type === 'team_vs_team'
      ? 1
      : Math.max(1, parseInt(body.current_players || 1, 10));
    const splitPrice = Math.round(totalPrice / reqPlayers);

    const teamAName = body.team_a_name || (match_type === 'team_vs_team' ? 'FC Chủ Kèo' : 'Hội Ghép Lẻ SPORTY');
    const costSplitRatio = body.cost_split_ratio || (match_type === 'team_vs_team' ? 'Chia đôi 50-50' : `Chia đều ${splitPrice.toLocaleString('vi-VN')}đ/người`);
    const neededPositions = body.needed_positions || (match_type === 'solo_recruit' ? 'Đá lẻ tự do (Mọi vị trí)' : null);
    const fieldSize = body.field_size || (sport_type === 'Bóng đá' ? 'Sân 7' : 'Sân Tiêu Chuẩn');

    const insertResult = await executeQuery(`
      INSERT INTO matchmaking_posts (
        user_id, title, sport_type, branch_id, field_id, match_date, match_time,
        skill_level, required_players, current_players, status, contact_phone, description,
        total_court_price, split_price_per_player, target_elo, lat, lng,
        match_type, team_a_name, cost_split_ratio, needed_positions, field_size
      )
      OUTPUT INSERTED.id
      VALUES (
        @userId, @title, @sportType, @branchId, @fieldId, @matchDate, @matchTime,
        @skillLevel, @requiredPlayers, @currentPlayers, 'open', @contactPhone, @description,
        @totalCourtPrice, @splitPricePerPlayer, @targetElo, @lat, @lng,
        @matchType, @teamAName, @costSplitRatio, @neededPositions, @fieldSize
      )
    `, {
      userId: { type: sql.Int, value: userId },
      title: { type: sql.NVarChar, value: title },
      sportType: { type: sql.NVarChar, value: sport_type },
      branchId: { type: sql.Int, value: body.branch_id ? parseInt(body.branch_id, 10) : 1 },
      fieldId: { type: sql.Int, value: body.field_id ? parseInt(body.field_id, 10) : null },
      matchDate: { type: sql.Date, value: match_date },
      matchTime: { type: sql.NVarChar, value: match_time },
      skillLevel: { type: sql.NVarChar, value: body.skill_level || 'intermediate' },
      requiredPlayers: { type: sql.Int, value: reqPlayers },
      currentPlayers: { type: sql.Int, value: curPlayers },
      contactPhone: { type: sql.NVarChar, value: body.contact_phone || '0909123456' },
      description: { type: sql.NVarChar, value: body.description || null },
      totalCourtPrice: { type: sql.Decimal(10, 2), value: totalPrice },
      splitPricePerPlayer: { type: sql.Decimal(10, 2), value: splitPrice },
      targetElo: { type: sql.Int, value: body.target_elo || body.required_elo ? parseInt(body.target_elo || body.required_elo, 10) : 1200 },
      lat: { type: sql.Float, value: body.lat || null },
      lng: { type: sql.Float, value: body.lng || null },
      matchType: { type: sql.NVarChar, value: match_type },
      teamAName: { type: sql.NVarChar, value: teamAName },
      costSplitRatio: { type: sql.NVarChar, value: costSplitRatio },
      neededPositions: { type: sql.NVarChar, value: neededPositions },
      fieldSize: { type: sql.NVarChar, value: fieldSize },
    });

    const newPostId = insertResult[0]?.id;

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
      message: match_type === 'team_vs_team'
        ? '⚔️ Đã phát tín hiệu Cáp Kèo Đối Thủ! Chỉ cần 1 đại diện Đội B nhận kèo là chốt trận.'
        : '🤝 Đã đăng bài Tuyển Người Đi Đá Chung thành công!',
      postId: newPostId,
      matchType: match_type,
      splitCost: {
        totalCourtPrice: totalPrice,
        requiredPlayers: reqPlayers,
        splitPricePerPlayer: splitPrice,
      },
    };
  }

  /**
   * Tham gia vào kèo thi đấu:
   * - Chế độ 1 (team_vs_team): User B đại diện Đội B bấm Nhận Kèo -> ĐỦ 2 ĐỘI TRÊN 1 SÂN NGAY LẬP TỨC (status = 'matched')
   * - Chế độ 2 (solo_recruit): User chơi đơn đăng ký đi đá chung -> Tăng số người lẻ cho đến khi đủ
   */
  async joinMatch(postId: number, payload: any = {}) {
    const userId = typeof payload === 'number' ? payload : parseInt(payload?.userId || payload?.user_id || 2, 10);
    const teamBNameInput = typeof payload === 'object' ? (payload?.team_b_name || payload?.teamName) : null;
    const opponentNameInput = typeof payload === 'object' ? (payload?.opponent_name || payload?.username) : null;

    const posts = await executeQuery('SELECT * FROM matchmaking_posts WHERE id = @id', {
      id: { type: sql.Int, value: postId },
    });
    if (!posts.length) throw new NotFoundException('Không tìm thấy bài đăng ghép đội');

    const post = posts[0];
    const matchType = post.match_type || (post.required_players <= 2 ? 'team_vs_team' : 'solo_recruit');

    if (post.status === 'matched' || (matchType === 'team_vs_team' && post.team_b_name)) {
      throw new BadRequestException(
        matchType === 'team_vs_team'
          ? 'Kèo đối đầu này đã có Đội B nhận kèo (Đủ 2 đội trên sân)!'
          : 'Nhóm tuyển người đá chung này đã đủ số lượng thành viên!'
      );
    }

    if (matchType === 'solo_recruit' && post.current_players >= post.required_players) {
      throw new BadRequestException('Nhóm tuyển người đá chung này đã đủ số lượng thành viên!');
    }

    // Nếu là chế độ Đội vs Đội (1 sân 2 đội): User B đại diện nhận kèo -> Chốt kèo đủ 2 đội ngay lập tức!
    if (matchType === 'team_vs_team') {
      const resolvedOpponentName = opponentNameInput || 'Đại diện Đội Khách';
      const resolvedTeamB = teamBNameInput || `FC ${resolvedOpponentName}`;

      await executeQuery(`
        UPDATE matchmaking_posts SET
          current_players = 2,
          required_players = 2,
          status = 'matched',
          opponent_user_id = @userId,
          opponent_name = @opponentName,
          team_b_name = @teamBName,
          updated_at = GETDATE()
        WHERE id = @id
      `, {
        id: { type: sql.Int, value: postId },
        userId: { type: sql.Int, value: userId },
        opponentName: { type: sql.NVarChar, value: resolvedOpponentName },
        teamBName: { type: sql.NVarChar, value: resolvedTeamB },
      });

      await executeQuery(`
        INSERT INTO matchmaking_participants (post_id, user_id, payment_status, split_amount)
        VALUES (@postId, @userId, 'unpaid', @splitAmount)
      `, {
        postId: { type: sql.Int, value: postId },
        userId: { type: sql.Int, value: userId },
        splitAmount: { type: sql.Decimal(10, 2), value: post.split_price_per_player || 200000 },
      });

      return {
        success: true,
        matchType: 'team_vs_team',
        message: `⚡ CHỐT KÈO THÀNH CÔNG! ${post.team_a_name || 'Đội Chủ Kèo'} ⚔️ VS ⚔️ ${resolvedTeamB} (Đủ 2 đội thi đấu)!`,
        status: 'matched',
        teamA: post.team_a_name || 'Đội Chủ Kèo',
        teamB: resolvedTeamB,
        splitBill: {
          totalPrice: post.total_court_price,
          yourShare: post.split_price_per_player,
          costSplitRatio: post.cost_split_ratio || 'Chia đôi 50-50',
          paymentStatus: 'unpaid',
        },
      };
    }

    // Chế độ 2: solo_recruit (Tuyển người đi đá chung cho user chơi đơn)
    const newCurrent = (post.current_players || 1) + 1;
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

    await executeQuery(`
      INSERT INTO matchmaking_participants (post_id, user_id, payment_status, split_amount)
      VALUES (@postId, @userId, 'unpaid', @splitAmount)
    `, {
      postId: { type: sql.Int, value: postId },
      userId: { type: sql.Int, value: userId },
      splitAmount: { type: sql.Decimal(10, 2), value: post.split_price_per_player || 50000 },
    });

    const remaining = Math.max(0, post.required_players - newCurrent);
    return {
      success: true,
      matchType: 'solo_recruit',
      message: remaining === 0
        ? `🎉 Bạn đã đăng ký đi đá chung! Nhóm đã gom đủ ${newCurrent}/${post.required_players} anh em!`
        : `🤝 Đăng ký đi đá chung thành công! Hiện có ${newCurrent}/${post.required_players} bạn (Cần thêm ${remaining} người).`,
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
