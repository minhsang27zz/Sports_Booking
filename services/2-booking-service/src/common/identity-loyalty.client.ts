import { Injectable, Logger } from '@nestjs/common';
import axios from 'axios';
import {
  getAiInternalSecret,
  getBookingInternalSecret,
  getIdentityInternalSecret,
} from './internal-auth';

export interface IdentityLoyaltyProfile {
  id: number;
  username: string | null;
  full_name: string | null;
  email: string | null;
  phone: string | null;
  avatar?: string | null;
  favorite_sports: string | null;
  favorite_sports_list: string[];
  preferred_branch_id: number | null;
  email_notifications_enabled: boolean;
  loyalty_points: number;
  loyalty_tier: 'BRONZE' | 'SILVER' | 'GOLD' | 'PRO' | string;
  referral_code: string | null;
  referred_by_code: string | null;
  elo_rating?: number | null;
  fair_play?: number | null;
}

export interface LoyaltyAwardResult {
  success: boolean;
  awarded: boolean;
  already_processed?: boolean;
  loyalty_points: number;
  loyalty_tier: string;
  previous_tier?: string;
  tier_upgraded: boolean;
}

export interface ConsentCheckResult {
  unsubscribed_emails: string[];
  unsubscribed_phones: string[];
  checked: boolean;
}

@Injectable()
export class IdentityLoyaltyClient {
  private readonly logger = new Logger(IdentityLoyaltyClient.name);
  private readonly identityUrl = (process.env.IDENTITY_SERVICE_URL || 'http://127.0.0.1:5001').replace(/\/+$/, '');
  private readonly aiUrl = (process.env.AI_SERVICE_URL || 'http://127.0.0.1:5004').replace(/\/+$/, '');

  // 30s TTL in-memory cache cho hot path (GET /api/promotions/active-banners < 25ms)
  private readonly profileCache = new Map<number, { data: IdentityLoyaltyProfile; expiresAt: number }>();
  private readonly PROFILE_CACHE_TTL_MS = 30_000;

  private normalizeProfile(raw: any): IdentityLoyaltyProfile | null {
    if (!raw || !Number.isFinite(Number(raw.id))) return null;
    const favStr = raw.favorite_sports ? String(raw.favorite_sports) : null;
    let favList: string[] = [];
    if (Array.isArray(raw.favorite_sports_list)) {
      favList = raw.favorite_sports_list.map((s: any) => String(s).trim()).filter(Boolean);
    } else if (favStr) {
      favList = favStr
        .split(/[,;|]+/)
        .map((s) => s.trim())
        .filter(Boolean);
    }
    const prefBranch =
      raw.preferred_branch_id !== undefined &&
      raw.preferred_branch_id !== null &&
      String(raw.preferred_branch_id).trim() !== '' &&
      Number.isFinite(Number(raw.preferred_branch_id))
        ? Number(raw.preferred_branch_id)
        : null;

    return {
      id: Number(raw.id),
      username: raw.username ? String(raw.username) : null,
      full_name: raw.full_name ? String(raw.full_name) : raw.name ? String(raw.name) : null,
      email: raw.email ? String(raw.email).trim() : null,
      phone: raw.phone ? String(raw.phone).trim() : null,
      avatar: raw.avatar || null,
      favorite_sports: favStr,
      favorite_sports_list: favList,
      preferred_branch_id: prefBranch,
      email_notifications_enabled:
        raw.email_notifications_enabled === undefined || raw.email_notifications_enabled === null
          ? true
          : Boolean(raw.email_notifications_enabled === true || Number(raw.email_notifications_enabled) === 1),
      loyalty_points: Number(raw.loyalty_points ?? 0),
      loyalty_tier: String(raw.loyalty_tier || 'BRONZE').trim().toUpperCase(),
      referral_code: raw.referral_code ? String(raw.referral_code).trim() : null,
      referred_by_code: raw.referred_by_code ? String(raw.referred_by_code).trim() : null,
      elo_rating: raw.elo_rating !== undefined && raw.elo_rating !== null ? Number(raw.elo_rating) : null,
      fair_play: raw.fair_play !== undefined && raw.fair_play !== null ? Number(raw.fair_play) : null,
    };
  }

  invalidateProfileCache(userId?: number): void {
    if (userId !== undefined) {
      this.profileCache.delete(Number(userId));
    } else {
      this.profileCache.clear();
    }
  }

  private async requestIdentity<T = any>(
    method: 'get' | 'post',
    path: string,
    body?: any,
    timeoutMs = 2500,
  ): Promise<T | null> {
    const primarySecret = getIdentityInternalSecret();
    const secondarySecret = getBookingInternalSecret();
    const secrets = primarySecret === secondarySecret ? [primarySecret] : [primarySecret, secondarySecret];

    for (let i = 0; i < secrets.length; i++) {
      try {
        const res = await axios.request({
          method,
          url: `${this.identityUrl}${path}`,
          data: body,
          timeout: timeoutMs,
          headers: { 'x-internal-secret': secrets[i] },
          validateStatus: (s) => s >= 200 && s < 500,
        });
        if (res.status === 403 && i + 1 < secrets.length) {
          continue;
        }
        if (res.status >= 200 && res.status < 300) {
          return res.data as T;
        }
        return null;
      } catch (err: any) {
        if (i === secrets.length - 1) {
          this.logger.warn(`[IdentityLoyaltyClient] ${method.toUpperCase()} ${path} lỗi nhẹ: ${err.message}`);
        }
      }
    }
    return null;
  }

  private async requestAi<T = any>(
    method: 'get' | 'post',
    path: string,
    body?: any,
    timeoutMs = 2500,
  ): Promise<T | null> {
    const primarySecret = getAiInternalSecret();
    const secondarySecret = getIdentityInternalSecret();
    const secrets = primarySecret === secondarySecret ? [primarySecret] : [primarySecret, secondarySecret];

    for (let i = 0; i < secrets.length; i++) {
      try {
        const res = await axios.request({
          method,
          url: `${this.aiUrl}${path}`,
          data: body,
          timeout: timeoutMs,
          headers: { 'x-internal-secret': secrets[i] },
          validateStatus: (s) => s >= 200 && s < 500,
        });
        if (res.status === 403 && i + 1 < secrets.length) {
          continue;
        }
        if (res.status >= 200 && res.status < 300) {
          return res.data as T;
        }
        return null;
      } catch (err: any) {
        if (i === secrets.length - 1) {
          this.logger.warn(`[IdentityLoyaltyClient -> AI] ${method.toUpperCase()} ${path} lỗi nhẹ: ${err.message}`);
        }
      }
    }
    return null;
  }

  /**
   * Lấy hồ sơ Loyalty + Personalization từ 1-identity-catalog-service (có 30s TTL cache, hỗ trợ bypassCache cho VIP check).
   */
  async getUserLoyaltyProfile(
    userId: number,
    options?: { bypassCache?: boolean; timeoutMs?: number },
  ): Promise<IdentityLoyaltyProfile | null> {
    const uid = Number(userId);
    if (!Number.isSafeInteger(uid) || uid <= 0) return null;

    const now = Date.now();
    if (!options?.bypassCache) {
      const cached = this.profileCache.get(uid);
      if (cached && cached.expiresAt > now) {
        return cached.data;
      }
    }

    const res = await this.requestIdentity<any>(
      'get',
      `/api/internal/users/${uid}/loyalty-profile`,
      undefined,
      options?.timeoutMs ?? 2000,
    );
    const raw = res?.data ?? res?.user ?? (res?.id ? res : null);
    const profile = this.normalizeProfile(raw);
    if (profile) {
      this.profileCache.set(uid, { data: profile, expiresAt: now + this.PROFILE_CACHE_TTL_MS });
    }
    return profile;
  }

  /**
   * Batch lấy danh sách user profiles từ 1-identity-catalog-service (lọc theo user_ids / sport / only_email_enabled).
   */
  async batchUserProfiles(params: {
    user_ids?: number[];
    sport?: string;
    only_email_enabled?: boolean;
    limit?: number;
  }): Promise<IdentityLoyaltyProfile[]> {
    const res = await this.requestIdentity<any>('post', '/api/internal/users/batch-profiles', params, 3500);
    const rows = Array.isArray(res?.users)
      ? res.users
      : Array.isArray(res?.data)
        ? res.data
        : Array.isArray(res)
          ? res
          : [];
    const profiles: IdentityLoyaltyProfile[] = [];
    for (const r of rows) {
      const p = this.normalizeProfile(r);
      if (p) {
        profiles.push(p);
        this.profileCache.set(p.id, { data: p, expiresAt: Date.now() + this.PROFILE_CACHE_TTL_MS });
      }
    }
    return profiles;
  }

  /**
   * Cộng điểm Loyalty idempotent sang 1-identity-catalog-service (POST /api/internal/loyalty/award).
   */
  async awardLoyaltyPoints(payload: {
    user_id: number;
    points_delta: number;
    reason_type: string;
    reference_id: string;
    description?: string;
  }): Promise<LoyaltyAwardResult | null> {
    if (!Number.isSafeInteger(Number(payload.user_id)) || Number(payload.user_id) <= 0) return null;
    if (!Number.isFinite(Number(payload.points_delta)) || Number(payload.points_delta) <= 0) return null;

    const res = await this.requestIdentity<any>('post', '/api/internal/loyalty/award', payload, 3000);
    if (!res) return null;

    this.invalidateProfileCache(Number(payload.user_id));
    return {
      success: Boolean(res.success !== false),
      awarded: Boolean(res.awarded),
      already_processed: Boolean(res.already_processed),
      loyalty_points: Number(res.loyalty_points ?? 0),
      loyalty_tier: String(res.loyalty_tier || 'BRONZE').toUpperCase(),
      previous_tier: res.previous_tier ? String(res.previous_tier).toUpperCase() : undefined,
      tier_upgraded: Boolean(res.tier_upgraded),
    };
  }

  /**
   * Lấy Public Top ELO & Top Fair-Play từ 1-identity-catalog-service (GET /api/users/leaderboard).
   */
  async getPublicIdentityLeaderboard(params?: { sport?: string; limit?: number }): Promise<{
    top_elo: any[];
    top_fair_play: any[];
  }> {
    try {
      const queryParams: Record<string, any> = {};
      if (params?.sport) queryParams.sport = params.sport;
      if (params?.limit) queryParams.limit = params.limit;
      const res = await axios.get(`${this.identityUrl}/api/users/leaderboard`, {
        params: queryParams,
        timeout: 2500,
      });
      return {
        top_elo: Array.isArray(res.data?.top_elo) ? res.data.top_elo : [],
        top_fair_play: Array.isArray(res.data?.top_fair_play) ? res.data.top_fair_play : [],
      };
    } catch (err: any) {
      this.logger.warn(`[IdentityLoyaltyClient] GET /api/users/leaderboard lỗi nhẹ: ${err.message}`);
      return { top_elo: [], top_fair_play: [] };
    }
  }

  /**
   * Kiểm tra danh sách email/phone đã hủy đăng ký nhận tin marketing từ 4-ai-service.
   */
  async checkAiMarketingConsent(params: {
    emails?: string[];
    phones?: string[];
  }): Promise<ConsentCheckResult> {
    const cleanEmails = (params.emails || []).map((e) => String(e || '').trim().toLowerCase()).filter(Boolean);
    const cleanPhones = (params.phones || []).map((p) => String(p || '').trim()).filter(Boolean);
    if (!cleanEmails.length && !cleanPhones.length) {
      return { unsubscribed_emails: [], unsubscribed_phones: [], checked: true };
    }

    const res = await this.requestAi<any>(
      'post',
      '/api/ai/internal/marketing/check-consent',
      { emails: cleanEmails, phones: cleanPhones },
      2500,
    );
    if (!res) {
      return { unsubscribed_emails: [], unsubscribed_phones: [], checked: false };
    }
    return {
      unsubscribed_emails: Array.isArray(res.unsubscribed_emails)
        ? res.unsubscribed_emails.map((e: any) => String(e).trim().toLowerCase())
        : [],
      unsubscribed_phones: Array.isArray(res.unsubscribed_phones)
        ? res.unsubscribed_phones.map((p: any) => String(p).trim())
        : [],
      checked: true,
    };
  }

  /**
   * Lấy danh sách leads đã đăng ký nhận nhắc mở đăng ký giải đấu từ 4-ai-service.
   */
  async getAiTournamentSubscribers(params: {
    tournament_id: number;
    slug?: string | null;
    sport_type?: string | null;
  }): Promise<Array<{ email?: string; phone?: string; full_name?: string; user_id?: number | null }>> {
    const qs = new URLSearchParams();
    qs.set('tournament_id', String(params.tournament_id));
    if (params.slug) qs.set('slug', String(params.slug));
    if (params.sport_type) qs.set('sport_type', String(params.sport_type));

    const res = await this.requestAi<any>(
      'get',
      `/api/ai/internal/marketing/tournament-subscribers?${qs.toString()}`,
      undefined,
      2500,
    );
    const rows = Array.isArray(res?.subscribers)
      ? res.subscribers
      : Array.isArray(res?.leads)
        ? res.leads
        : Array.isArray(res?.data)
          ? res.data
          : [];
    return rows;
  }
}
