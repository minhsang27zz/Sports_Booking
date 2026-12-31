import {
  WebSocketGateway,
  WebSocketServer,
  SubscribeMessage,
  OnGatewayConnection,
  OnGatewayDisconnect,
  MessageBody,
  ConnectedSocket,
} from '@nestjs/websockets';
import { Server, Socket } from 'socket.io';
import { Logger } from '@nestjs/common';
import { normalizeSportSlug, parseJwtClaimsOptional } from '../common/internal-auth';

export interface CampaignLifecycleEventPayload {
  promotionId?: number | null;
  campaignCode?: string | null;
  campaignTitle?: string | null;
  bannerHeadline?: string | null;
  voucherCode?: string | null;
  branchId?: number | null;
  campaignType?: string | null;
  campaign_type?: string | null;
  displayMode?: string | null;
  display_mode?: string | null;
  displayStatus?: 'UPCOMING_TEASER' | 'ACTIVE' | 'URGENT' | string | null;
  display_status?: 'UPCOMING_TEASER' | 'ACTIVE' | 'URGENT' | string | null;
  teaserStartAt?: string | null;
  teaser_start_at?: string | null;
  posterImageUrl?: string | null;
  poster_image_url?: string | null;
  bannerWideUrl?: string | null;
  banner_wide_url?: string | null;
  ctaLabel?: string | null;
  cta_label?: string | null;
  ctaUrl?: string | null;
  cta_url?: string | null;
  priority?: number | null;
  eventMetadata?: Record<string, any> | null;
  event_metadata?: Record<string, any> | null;
  abTestEnabled?: boolean;
  ab_test_enabled?: boolean;
  abVariants?: Record<string, any> | null;
  ab_variants?: Record<string, any> | null;
  abWinnerVariant?: string | null;
  ab_winner_variant?: string | null;
  targetPlacements?: string[];
  target_placements?: string[];
  discountPercent?: number | null;
  lifecycleStatus?: 'SCHEDULED' | 'ACTIVE' | 'EXPIRED' | 'REVOKED' | string;
  startAt?: string | null;
  endAt?: string | null;
  action?: 'sync' | 'activate' | 'teaser_activate' | 'expire' | 'revoke' | 'update' | string;
  revokedBy?: string | null;
  approvedBy?: string | null;
  timestamp?: string;
  [key: string]: any;
}

export interface MarketingMetricsEventPayload {
  promotionId?: number | null;
  campaignCode?: string | null;
  voucherCode?: string | null;
  usedCount?: number;
  revenueGenerated?: number;
  usageLimit?: number | null;
  lifecycleStatus?: string | null;
  bookingId?: number | null;
  bookingCode?: string | null;
  paidAmount?: number | null;
  timestamp?: string;
  [key: string]: any;
}

@WebSocketGateway({
  cors: {
    origin: '*',
    methods: ['GET', 'POST'],
    credentials: true,
  },
})
export class CourtStatusGateway implements OnGatewayConnection, OnGatewayDisconnect {
  @WebSocketServer()
  server: Server;

  private readonly logger = new Logger(CourtStatusGateway.name);

  handleConnection(client: Socket) {
    try {
      const authToken =
        (client.handshake?.auth as any)?.token ||
        (client.handshake?.headers?.authorization as string | undefined) ||
        (client.handshake?.query?.token as string | undefined) ||
        null;
      const claims = parseJwtClaimsOptional(authToken);
      if (claims?.userId) {
        client.data.userId = claims.userId;
        client.data.role = claims.role;
        client.data.isAdmin = claims.isAdmin;
        client.data.isStaff = claims.isStaff;
        const userRoom = `user:${claims.userId}`;
        client.join(userRoom);
        if (claims.isStaff || claims.isAdmin) {
          client.join('admin');
        }
        this.logger.log(
          `[Socket.io - CourtStatusGateway] Client ${client.id} authenticated -> joined ${userRoom}${claims.isStaff || claims.isAdmin ? ', admin' : ''}`,
        );
      } else {
        this.logger.log(`[Socket.io - CourtStatusGateway] Client connected (guest): ${client.id}`);
      }

      const rawSports =
        (client.handshake?.auth as any)?.favoriteSports ??
        (client.handshake?.auth as any)?.favorite_sports ??
        (client.handshake?.query?.favoriteSports as any) ??
        (client.handshake?.query?.sports as any);
      this.joinSportRooms(client, rawSports);
    } catch (err: any) {
      this.logger.warn(`[Socket.io - CourtStatusGateway] handleConnection warning: ${err.message}`);
    }
  }

  private joinSportRooms(client: Socket, rawSports: any): string[] {
    const joined: string[] = [];
    if (!rawSports) return joined;
    const list = Array.isArray(rawSports)
      ? rawSports
      : String(rawSports)
          .split(/[,;|]+/)
          .map((s) => s.trim())
          .filter(Boolean);
    for (const s of list) {
      const slug = normalizeSportSlug(String(s));
      if (slug && slug !== 'all') {
        const room = `sport:${slug}`;
        client.join(room);
        joined.push(room);
      }
    }
    return joined;
  }

  /**
   * Phase 4: Phát thông báo real-time tới đúng phòng user:{userId} (Notification Bell)
   */
  emitNotificationToUser(userId: number, notification: any, unreadCount: number) {
    if (!this.server || !Number.isSafeInteger(Number(userId)) || Number(userId) <= 0) return;
    const room = `user:${Number(userId)}`;
    const safeUnread = Math.max(0, Number(unreadCount || 0));
    const payload = {
      userId: Number(userId),
      user_id: Number(userId),
      notification,
      data: notification,
      unreadCount: safeUnread,
      unread_count: safeUnread,
      timestamp: new Date().toISOString(),
    };
    this.logger.log(
      `[Socket.io] Emitting 'notification:new' & 'notification:unread_count' (${safeUnread}) to room ${room}`,
    );
    this.server.to(room).emit('notification:new', payload);
    this.server.to(room).emit('notification:unread_count', {
      userId: Number(userId),
      user_id: Number(userId),
      unreadCount: safeUnread,
      unread_count: safeUnread,
      timestamp: payload.timestamp,
    });
  }

  emitUnreadCountToUser(userId: number, unreadCount: number) {
    if (!this.server || !Number.isSafeInteger(Number(userId)) || Number(userId) <= 0) return;
    const room = `user:${Number(userId)}`;
    const safeUnread = Math.max(0, Number(unreadCount || 0));
    this.server.to(room).emit('notification:unread_count', {
      userId: Number(userId),
      user_id: Number(userId),
      unreadCount: safeUnread,
      unread_count: safeUnread,
      timestamp: new Date().toISOString(),
    });
  }

  emitNotificationToSport(sportType: string, payload: any) {
    if (!this.server) return;
    const slug = normalizeSportSlug(sportType);
    if (!slug) return;
    this.server.to(`sport:${slug}`).emit('notification:sport_broadcast', {
      sport: slug,
      ...payload,
      timestamp: new Date().toISOString(),
    });
  }

  handleDisconnect(client: Socket) {
    this.logger.log(`[Socket.io - CourtStatusGateway] Client disconnected: ${client.id}`);
  }

  private emitUserAndAdmin(event: string, userId: number | null | undefined, userPayload: any, adminPayload?: any) {
    if (!this.server) return;
    if (Number.isSafeInteger(Number(userId)) && Number(userId) > 0) {
      this.server.to(`user:${Number(userId)}`).emit(event, userPayload);
    }
    this.server.to('admin').emit(event, adminPayload ?? userPayload);
  }

  /**
   * Phát sự kiện khi một khung giờ được giữ chỗ tạm thời (5-10 phút)
   * Lọc bỏ holdToken / lockToken khỏi broadcast công khai để không rò rỉ token giữ chỗ.
   */
  broadcastSlotHold(data: {
    fieldId: number;
    date: string;
    startTime: string;
    endTime: string;
    expiresAt: string;
    holdToken?: string;
    lockToken?: string;
  }) {
    if (this.server) {
      const { holdToken: _ht, lockToken: _lt, ...publicPayload } = data;
      this.logger.log(`[Socket.io] Emitting 'slot_held' for Field ${publicPayload.fieldId} on ${publicPayload.date} (${publicPayload.startTime}-${publicPayload.endTime})`);
      this.server.emit('slot_held', publicPayload);
    }
  }

  /**
   * Phát sự kiện khi một khung giờ được giải phóng (hủy giữ hoặc tự động hết hạn)
   */
  broadcastSlotReleased(data: {
    fieldId: number;
    date: string;
    startTime: string;
    endTime: string;
  }) {
    if (this.server) {
      this.logger.log(`[Socket.io] Emitting 'slot_released' for Field ${data.fieldId} on ${data.date} (${data.startTime}-${data.endTime})`);
      this.server.emit('slot_released', data);
    }
  }

  /**
   * Phát sự kiện khi một đơn đặt sân được xác nhận đặt thành công
   */
  broadcastBookingConfirmed(data: {
    bookingId: number;
    bookingCode: string;
    fieldId: number;
    date: string;
    startTime?: string;
    endTime?: string;
  }) {
    if (this.server) {
      this.logger.log(`[Socket.io] Emitting 'booking_confirmed' for Code ${data.bookingCode}`);
      this.server.emit('booking_confirmed', data);
    }
  }

  broadcastBookingCreated(data: {
    bookingId: number;
    bookingCode: string;
    userId?: number | null;
    fieldId: number;
    fieldName?: string | null;
    branchName?: string | null;
    customerName?: string | null;
    customerPhone?: string | null;
    date: string;
    startTime?: string;
    endTime?: string;
    timeSlots?: string | null;
    totalPrice?: number;
    bookingStatus?: string;
    status?: string;
    paymentStatus?: string;
  }) {
    const timestamp = new Date().toISOString();
    const userPayload = {
      bookingId: data.bookingId,
      bookingCode: data.bookingCode,
      userId: data.userId ?? null,
      fieldId: data.fieldId,
      fieldName: data.fieldName || `Sân #${data.fieldId}`,
      branchName: data.branchName || null,
      date: data.date,
      booking_date: data.date,
      startTime: data.startTime || null,
      endTime: data.endTime || null,
      timeSlots: data.timeSlots || null,
      totalPrice: Number(data.totalPrice ?? 0),
      bookingStatus: data.bookingStatus || 'Chờ thanh toán',
      status: data.status || 'pending',
      paymentStatus: data.paymentStatus || 'pending_payment',
      timestamp,
    };
    const adminPayload = {
      ...userPayload,
      customerName: data.customerName || null,
      customerPhone: data.customerPhone || null,
    };
    this.logger.log(`[Socket.io] Emitting 'booking:created' for #${data.bookingId} (${data.bookingCode})`);
    this.emitUserAndAdmin('booking:created', data.userId, userPayload, adminPayload);
  }

  broadcastBookingUpdated(data: {
    bookingId: number;
    bookingCode?: string | null;
    userId?: number | null;
    fieldId?: number | null;
    fieldName?: string | null;
    branchName?: string | null;
    date?: string | null;
    startTime?: string | null;
    endTime?: string | null;
    totalPrice?: number | null;
    bookingStatus?: string | null;
    status?: string | null;
    paymentStatus?: string | null;
    action?: string | null;
  }) {
    const payload = {
      ...data,
      timestamp: new Date().toISOString(),
    };
    this.logger.log(`[Socket.io] Emitting 'booking:updated' (${data.action || data.status || 'update'}) for #${data.bookingId}`);
    this.emitUserAndAdmin('booking:updated', data.userId, payload, payload);
  }

  broadcastBookingCancelled(data: {
    bookingId: number;
    bookingCode?: string | null;
    userId?: number | null;
    fieldId?: number | null;
    date?: string | null;
    startTime?: string | null;
    endTime?: string | null;
    deleted?: boolean;
  }) {
    const payload = {
      ...data,
      bookingStatus: 'Đã huỷ',
      status: 'cancelled',
      paymentStatus: 'cancelled',
      deleted: Boolean(data.deleted),
      timestamp: new Date().toISOString(),
    };
    this.logger.log(`[Socket.io] Emitting 'booking:cancelled' for #${data.bookingId}`);
    this.emitUserAndAdmin('booking:cancelled', data.userId, payload, payload);
  }

  broadcastPaymentConfirmed(data: {
    bookingId: number;
    bookingCode?: string | null;
    userId?: number | null;
    fieldId?: number | null;
    fieldName?: string | null;
    date?: string | null;
    startTime?: string | null;
    endTime?: string | null;
    paidAmount?: number | null;
    paymentMethod?: string | null;
  }) {
    const payload = {
      bookingId: data.bookingId,
      bookingCode: data.bookingCode || null,
      userId: data.userId ?? null,
      fieldId: data.fieldId ?? null,
      fieldName: data.fieldName || null,
      date: data.date || null,
      startTime: data.startTime || null,
      endTime: data.endTime || null,
      paidAmount: data.paidAmount !== undefined && data.paidAmount !== null ? Number(data.paidAmount) : null,
      paymentMethod: data.paymentMethod || 'QR_BANKING',
      paymentStatus: 'paid',
      bookingStatus: 'Đã duyệt',
      status: 'confirmed',
      timestamp: new Date().toISOString(),
    };
    this.logger.log(`[Socket.io] Emitting 'payment:confirmed' for #${data.bookingId} (${data.bookingCode || '-'})`);
    this.emitUserAndAdmin('payment:confirmed', data.userId, payload, payload);
  }

  broadcastCheckInCompleted(data: {
    bookingId: number;
    bookingCode?: string | null;
    checkInId: number;
    userId?: number | null;
    fieldId?: number | null;
    fieldName?: string | null;
    checkInTime?: string | null;
    perksDelivered?: boolean;
  }) {
    const payload = {
      bookingId: data.bookingId,
      bookingCode: data.bookingCode || null,
      checkInId: data.checkInId,
      userId: data.userId ?? null,
      fieldId: data.fieldId ?? null,
      fieldName: data.fieldName || null,
      status: 'checked_in',
      isUsed: true,
      checkInTime: data.checkInTime || new Date().toISOString(),
      perksDelivered: Boolean(data.perksDelivered),
      timestamp: new Date().toISOString(),
    };
    this.logger.log(`[Socket.io] Emitting 'checkin:completed' for #${data.bookingId}`);
    this.emitUserAndAdmin('checkin:completed', data.userId, payload, payload);
  }

  /**
   * Phát sự kiện chuẩn 'pricing:updated' (và alias 'dynamic_prices_updated')
   * khi Admin phê duyệt đồng bộ hoặc khôi phục bảng giá động AI -> Đồng bộ lưới đặt sân Real-time
   * Tuyệt đối không ảnh hưởng tới các phiên đang có booking_holds / pricing_locks
   */
  broadcastPricingUpdated(data: {
    branchId: number | null;
    fieldIds: number[];
    bookingDate: string | null;
    proposalCode: string | null;
    versionTag: string;
    updatedCount: number;
    action: 'sync' | 'revoke';
    timestamp: string;
    approvedBy?: string;
    items?: Array<{
      fieldId: number;
      slotDate: string;
      slotHour: string;
      appliedPrice: number;
      ruleId?: string;
    }>;
  }) {
    if (this.server) {
      const standardPayload = {
        branchId: data.branchId ?? null,
        fieldIds: data.fieldIds || [],
        bookingDate: data.bookingDate || null,
        proposalCode: data.proposalCode || null,
        versionTag: data.versionTag || 'v1',
        updatedCount: data.updatedCount || 0,
        action: data.action,
        timestamp: data.timestamp || new Date().toISOString(),
      };

      this.logger.log(
        `[Socket.io] Emitting 'pricing:updated' (${standardPayload.action}) for Proposal ${standardPayload.proposalCode} (${standardPayload.versionTag}, ${standardPayload.updatedCount} slots)`
      );
      this.server.emit('pricing:updated', standardPayload);

      // Giữ tương thích ngược sự kiện 'dynamic_prices_updated'
      const legacyPayload = {
        ...standardPayload,
        proposalId: standardPayload.proposalCode,
        proposalVersion: parseInt(String(standardPayload.versionTag).replace(/^v/i, ''), 10) || 1,
        approvedBy: data.approvedBy || 'Admin',
        items: data.items || [],
        syncedAt: standardPayload.timestamp,
      };
      this.server.emit('dynamic_prices_updated', legacyPayload);
    }
  }

  /**
   * Alias tương thích ngược cho broadcastDynamicPricesUpdated
   */
  broadcastDynamicPricesUpdated(data: {
    proposalId: string;
    proposalVersion: number;
    approvedBy: string;
    updatedCount: number;
    items: Array<{
      fieldId: number;
      slotDate: string;
      slotHour: string;
      appliedPrice: number;
      ruleId?: string;
    }>;
    syncedAt: string;
    branchId?: number | null;
    bookingDate?: string | null;
  }) {
    const uniqueFieldIds = Array.from(new Set((data.items || []).map((i) => i.fieldId)));
    this.broadcastPricingUpdated({
      branchId: data.branchId ?? null,
      fieldIds: uniqueFieldIds,
      bookingDate: data.bookingDate || data.items?.[0]?.slotDate || null,
      proposalCode: data.proposalId,
      versionTag: `v${data.proposalVersion || 1}`,
      updatedCount: data.updatedCount,
      action: 'sync',
      timestamp: data.syncedAt,
      approvedBy: data.approvedBy,
      items: data.items,
    });
  }

  /**
   * Phát sự kiện chuẩn 'marketing:updated' khi chiến dịch AI Auto-Marketing
   * phát hành, sinh mới hoặc cập nhật mã Voucher đồng bộ sang bảng Promotions -> Real-time Admin UI & Customer UI
   */
  broadcastMarketingUpdated(data: {
    campaignId: string;
    campaignName?: string;
    voucherCode: string;
    branchId?: number | null;
    branchName?: string;
    sportType?: string;
    discountPercent: number;
    action: 'publish' | 'generate' | 'update';
    syncStatus: string;
    timestamp: string;
  }) {
    if (this.server) {
      const payload = {
        campaignId: data.campaignId,
        campaignName: data.campaignName || '',
        voucherCode: data.voucherCode,
        branchId: data.branchId ?? null,
        branchName: data.branchName || '',
        sportType: data.sportType || '',
        discountPercent: Number(data.discountPercent || 0),
        action: data.action || 'publish',
        syncStatus: data.syncStatus || 'SYNCED',
        timestamp: data.timestamp || new Date().toISOString(),
      };

      this.logger.log(
        `[Socket.io] Emitting 'marketing:updated' (${payload.action}) for Campaign ${payload.campaignId} / Voucher ${payload.voucherCode} (-${payload.discountPercent}%, ${payload.syncStatus})`
      );
      this.server.emit('marketing:updated', payload);
    }
  }

  /**
   * Phase 2 / v2.0: Phát sự kiện 'marketing:campaign_activated' (và 'marketing:campaign_updated')
   * khi chiến dịch bước vào cửa sổ teaser_start_at (UPCOMING_TEASER) hoặc chuyển từ SCHEDULED -> ACTIVE
   */
  broadcastCampaignActivated(data: CampaignLifecycleEventPayload) {
    if (this.server) {
      const lifecycleStatus = data.lifecycleStatus || 'ACTIVE';
      const displayStatus =
        data.displayStatus ||
        data.display_status ||
        (lifecycleStatus === 'SCHEDULED' ? 'UPCOMING_TEASER' : 'ACTIVE');
      const payload = {
        ...data,
        promotionId: data.promotionId ?? null,
        campaignCode: data.campaignCode ?? null,
        voucherCode: data.voucherCode ?? null,
        branchId: data.branchId ?? null,
        lifecycleStatus,
        displayStatus,
        display_status: displayStatus,
        action: data.action || 'activate',
        timestamp: data.timestamp || new Date().toISOString(),
      };
      this.logger.log(
        `[Socket.io] Emitting 'marketing:campaign_activated' & 'marketing:campaign_updated' (${payload.lifecycleStatus}/${payload.displayStatus}) for Campaign ${payload.campaignCode || payload.voucherCode}`
      );
      this.server.emit('marketing:campaign_activated', payload);
      this.server.emit('marketing:campaign_updated', payload);
    }
  }

  /**
   * Phase 2: Phát sự kiện 'marketing:campaign_expired' (và 'marketing:campaign_updated')
   * khi chiến dịch hết hạn (ACTIVE -> EXPIRED) hoặc bị thu hồi (REVOKED)
   */
  broadcastCampaignExpired(data: CampaignLifecycleEventPayload) {
    if (this.server) {
      const payload = {
        ...data,
        promotionId: data.promotionId ?? null,
        campaignCode: data.campaignCode ?? null,
        voucherCode: data.voucherCode ?? null,
        branchId: data.branchId ?? null,
        lifecycleStatus: data.lifecycleStatus || 'EXPIRED',
        action: data.action || 'expire',
        timestamp: data.timestamp || new Date().toISOString(),
      };
      this.logger.log(
        `[Socket.io] Emitting 'marketing:campaign_expired' & 'marketing:campaign_updated' (${payload.lifecycleStatus}) for Campaign ${payload.campaignCode || payload.voucherCode}`
      );
      this.server.emit('marketing:campaign_expired', payload);
      this.server.emit('marketing:campaign_updated', payload);
    }
  }

  /**
   * Phase 2: Phát sự kiện 'marketing:campaign_updated' khi chiến dịch được đồng bộ, cập nhật hoặc thu hồi
   */
  broadcastCampaignUpdated(data: CampaignLifecycleEventPayload) {
    if (this.server) {
      const payload = {
        ...data,
        promotionId: data.promotionId ?? null,
        campaignCode: data.campaignCode ?? null,
        voucherCode: data.voucherCode ?? null,
        branchId: data.branchId ?? null,
        lifecycleStatus: data.lifecycleStatus || 'ACTIVE',
        action: data.action || 'sync',
        timestamp: data.timestamp || new Date().toISOString(),
      };
      this.logger.log(
        `[Socket.io] Emitting 'marketing:campaign_updated' (${payload.action}, ${payload.lifecycleStatus}) for Campaign ${payload.campaignCode || payload.voucherCode}`
      );
      this.server.emit('marketing:campaign_updated', payload);
    }
  }

  /**
   * Phase 2: Phát sự kiện 'marketing:metrics_updated' sau khi PaymentConfirmed cập nhật used_count & revenue_generated
   */
  broadcastMarketingMetricsUpdated(data: MarketingMetricsEventPayload) {
    if (this.server) {
      const payload = {
        ...data,
        promotionId: data.promotionId ?? null,
        campaignCode: data.campaignCode ?? null,
        voucherCode: data.voucherCode ?? null,
        usedCount: Number(data.usedCount ?? 0),
        revenueGenerated: Number(data.revenueGenerated ?? 0),
        usageLimit: data.usageLimit !== undefined ? data.usageLimit : null,
        bookingId: data.bookingId ?? null,
        bookingCode: data.bookingCode ?? null,
        paidAmount: data.paidAmount !== undefined && data.paidAmount !== null ? Number(data.paidAmount) : null,
        timestamp: data.timestamp || new Date().toISOString(),
      };
      this.logger.log(
        `[Socket.io] Emitting 'marketing:metrics_updated' for Campaign ${payload.campaignCode || payload.voucherCode} (used=${payload.usedCount}, revenue=${payload.revenueGenerated})`
      );
      this.server.emit('marketing:metrics_updated', payload);
    }
  }

  /**
   * Phase 2 (v2.0): Phát sự kiện 'tournament:slots_updated' khi số đội đăng ký / đang giữ chỗ / trạng thái giải đấu thay đổi
   */
  broadcastTournamentSlotsUpdated(data: {
    tournamentId: number;
    slug?: string | null;
    status?: string;
    confirmedCount: number;
    holdingCount: number;
    occupiedSlots: number;
    remainingSlots: number;
    maxParticipants: number;
    timestamp?: string;
    [key: string]: any;
  }) {
    if (this.server) {
      const payload = {
        ...data,
        tournamentId: Number(data.tournamentId),
        tournament_id: Number(data.tournamentId),
        slug: data.slug ?? null,
        status: data.status || 'REGISTRATION_OPEN',
        confirmedCount: Number(data.confirmedCount ?? 0),
        confirmed_count: Number(data.confirmedCount ?? 0),
        holdingCount: Number(data.holdingCount ?? 0),
        holding_count: Number(data.holdingCount ?? 0),
        occupiedSlots: Number(data.occupiedSlots ?? 0),
        occupied_slots: Number(data.occupiedSlots ?? 0),
        remainingSlots: Number(data.remainingSlots ?? 0),
        remaining_slots: Number(data.remainingSlots ?? 0),
        maxParticipants: Number(data.maxParticipants ?? 0),
        max_participants: Number(data.maxParticipants ?? 0),
        timestamp: data.timestamp || new Date().toISOString(),
      };
      this.logger.log(
        `[Socket.io] Emitting 'tournament:slots_updated' for Tournament #${payload.tournamentId} (${payload.slug || '-'}): confirmed=${payload.confirmedCount}, holding=${payload.holdingCount}, remaining=${payload.remainingSlots}/${payload.maxParticipants}`,
      );
      this.server.emit('tournament:slots_updated', payload);
    }
  }

  /**
   * Phase 2 (v2.0): Phát sự kiện 'tournament:registration_paid' khi SePay / RabbitMQ xác nhận thanh toán lệ phí đội
   * (kể cả CONFIRMED/PAID hoặc OVERBOOKED_CREDITED kèm mã tín dụng 105%)
   */
  broadcastTournamentRegistrationPaid(data: {
    tournamentId: number;
    slug?: string | null;
    registrationCode: string;
    status: string;
    paymentStatus: string;
    teamName?: string | null;
    entryFeeCharged?: number;
    issuedCreditCode?: string | null;
    creditAmount?: number | null;
    paymentTransactionId?: string | null;
    timestamp?: string;
    [key: string]: any;
  }) {
    if (this.server) {
      const payload = {
        ...data,
        tournamentId: Number(data.tournamentId),
        tournament_id: Number(data.tournamentId),
        slug: data.slug ?? null,
        registrationCode: data.registrationCode,
        registration_code: data.registrationCode,
        status: data.status,
        paymentStatus: data.paymentStatus,
        payment_status: data.paymentStatus,
        teamName: data.teamName ?? null,
        team_name: data.teamName ?? null,
        entryFeeCharged: Number(data.entryFeeCharged ?? 0),
        entry_fee_charged: Number(data.entryFeeCharged ?? 0),
        issuedCreditCode: data.issuedCreditCode ?? null,
        issued_credit_code: data.issuedCreditCode ?? null,
        creditAmount: data.creditAmount !== undefined && data.creditAmount !== null ? Number(data.creditAmount) : null,
        credit_amount: data.creditAmount !== undefined && data.creditAmount !== null ? Number(data.creditAmount) : null,
        paymentTransactionId: data.paymentTransactionId ?? null,
        payment_transaction_id: data.paymentTransactionId ?? null,
        timestamp: data.timestamp || new Date().toISOString(),
      };
      this.logger.log(
        `[Socket.io] Emitting 'tournament:registration_paid' for ${payload.registrationCode} (status=${payload.status}, payment=${payload.paymentStatus}, credit=${payload.issuedCreditCode || '-'})`,
      );
      this.server.emit('tournament:registration_paid', payload);
    }
  }

  /**
   * Cho phép client đăng ký nhận thông báo theo sân cụ thể (Room pattern)
   */
  @SubscribeMessage('join_field_room')
  handleJoinFieldRoom(@MessageBody() data: { fieldId: number }, @ConnectedSocket() client: Socket) {
    const room = `field_${data?.fieldId}`;
    if (data?.fieldId) {
      client.join(room);
      this.logger.log(`Client ${client.id} joined room ${room}`);
    }
    return { event: 'joined_field_room', room };
  }

  @SubscribeMessage('leave_field_room')
  handleLeaveFieldRoom(@MessageBody() data: { fieldId: number }, @ConnectedSocket() client: Socket) {
    const room = `field_${data?.fieldId}`;
    if (data?.fieldId) {
      client.leave(room);
    }
    return { event: 'left_field_room', room };
  }

  /**
   * Phase 4: Cho phép client đăng ký/cập nhật room user:{userId}, admin và sport:{sportSlug} sau khi đăng nhập hoặc đổi sở thích
   */
  @SubscribeMessage('notifications:subscribe')
  handleNotificationsSubscribe(
    @MessageBody()
    data: {
      token?: string;
      sports?: string[] | string;
      favoriteSports?: string[] | string;
      favorite_sports?: string[] | string;
    },
    @ConnectedSocket() client: Socket,
  ) {
    const joinedRooms: string[] = [];
    if (data?.token) {
      const claims = parseJwtClaimsOptional(data.token);
      if (claims?.userId) {
        client.data.userId = claims.userId;
        client.data.role = claims.role;
        client.data.isAdmin = claims.isAdmin;
        client.data.isStaff = claims.isStaff;
      }
    }
    if (client.data?.userId) {
      const userRoom = `user:${client.data.userId}`;
      client.join(userRoom);
      joinedRooms.push(userRoom);
    }
    if (client.data?.isStaff || client.data?.isAdmin) {
      client.join('admin');
      joinedRooms.push('admin');
    }
    const sportRooms = this.joinSportRooms(
      client,
      data?.sports ?? data?.favoriteSports ?? data?.favorite_sports,
    );
    joinedRooms.push(...sportRooms);
    return { event: 'notifications:subscribed', rooms: joinedRooms, userId: client.data?.userId ?? null };
  }
}

// Export alias để tương thích ngược 100% với các import cũ
export const BookingGateway = CourtStatusGateway;
