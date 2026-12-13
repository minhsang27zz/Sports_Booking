import React, { useState, useEffect, useCallback, useMemo } from 'react';
import { formatDateOnly, vietnamDateKey } from '../../utils/dateTime';
import {
  Table2,
  Flame,
  BarChart3,
  CheckCircle2,
  RotateCcw,
  XCircle,
  AlertCircle,
  Sparkles,
  RefreshCw,
  X,
  Radio,
} from 'lucide-react';
import apiClient from '../../services/apiClient';
import TopControlHeader from './dynamic-pricing/TopControlHeader';
import McpPipelineStrip from './dynamic-pricing/McpPipelineStrip';
import ProposalTableTab from './dynamic-pricing/ProposalTableTab';
import ForecastHeatmapTab from './dynamic-pricing/ForecastHeatmapTab';
import ModelAnalyticsTab from './dynamic-pricing/ModelAnalyticsTab';
import PricingLogsTable from './dynamic-pricing/PricingLogsTable';
import NegotiationChatCopilot from './dynamic-pricing/NegotiationChatCopilot';
import ApprovalConfirmModal, { RevokeConfirmModal } from './dynamic-pricing/ApprovalConfirmModal';
import type {
  PricingProposal,
  ProposalItem,
  ModelAnalyticsData,
  PricingLogRecord,
  NegotiationMessage,
} from './dynamic-pricing/types';
import { formatVnd, normalizeSyncStatus } from './dynamic-pricing/types';

interface DynamicPricingApprovalPageProps {
  branches?: Array<{ id: number; name: string }>;
  fields?: Array<{ id: number; name: string }>;
  bookings?: Array<Record<string, unknown>>;
}

interface SyncBannerState {
  type: 'synced' | 'failed' | 'revoked';
  message: string;
  detail?: string;
}

const AUTO_SCAN_INTERVAL_SEC = 300; // 5 phút tự quét lại MCP nếu đang ở bản v1 chưa chỉnh sửa

function getAdminRequestHeaders(): Record<string, string> {
  const headers: Record<string, string> = {};
  try {
    const token = localStorage.getItem('token');
    if (token) {
      headers.Authorization = `Bearer ${token}`;
    }
    const userStr = localStorage.getItem('user');
    if (userStr) {
      const u = JSON.parse(userStr);
      if (!headers.Authorization && (u.token || u.accessToken)) {
        headers.Authorization = `Bearer ${u.token || u.accessToken}`;
      }
      if (u.role_id === 1 || String(u.role || '').toLowerCase() === 'admin') {
        headers['x-user-role'] = 'admin';
      }
      if (u.id) {
        headers['x-user-id'] = String(u.id);
      }
    }
  } catch {
    // Bỏ qua lỗi parse localStorage
  }
  return headers;
}

/**
 * Hợp nhất metadata từ phản hồi negotiate vào tin nhắn assistant mới nhất
 * để chắc chắn Guardrail badge & trạng thái version_created hiển thị chính xác.
 */
function enrichProposalMessagesFromNegotiate(
  updated: PricingProposal,
  resData: Record<string, unknown>
): PricingProposal {
  const messages = Array.isArray(updated.messages) ? [...updated.messages] : [];
  if (messages.length === 0) return updated;

  const lastIdx = messages.length - 1;
  const lastMsg = messages[lastIdx];
  if (lastMsg && lastMsg.role === 'assistant') {
    const changedSlots =
      resData.changed_slots_count !== undefined
        ? Number(resData.changed_slots_count)
        : resData.changed_count !== undefined
          ? Number(resData.changed_count)
          : lastMsg.changed_count;
    const versionCreated =
      resData.version_created !== undefined
        ? Boolean(resData.version_created)
        : resData.action_type === 'REVISE_DRAFT'
          ? changedSlots > 0
          : lastMsg.version_created;
    const guardrailClamped =
      resData.guardrail_clamped !== undefined
        ? Boolean(resData.guardrail_clamped)
        : Boolean(lastMsg.guardrail_clamped || lastMsg.metadata?.guardrail_clamped);
    const revDelta =
      resData.revenue_delta !== undefined
        ? Number(resData.revenue_delta)
        : resData.revenue_diff_vs_prev !== undefined
          ? Number(resData.revenue_diff_vs_prev)
          : lastMsg.revenue_delta;

    messages[lastIdx] = {
      ...lastMsg,
      changed_count: changedSlots,
      changed_slots_count: changedSlots,
      version_created: versionCreated,
      guardrail_clamped: guardrailClamped,
      revenue_delta: revDelta,
      metadata: {
        ...(lastMsg.metadata || {}),
        changed_slots_count: changedSlots,
        version_created: versionCreated,
        guardrail_clamped: guardrailClamped,
        revenue_delta: revDelta ?? 0,
      },
    };
  }
  return { ...updated, messages };
}

export default function DynamicPricingApprovalPage({
  branches = [],
  fields = [],
}: DynamicPricingApprovalPageProps) {
  const [proposal, setProposal] = useState<PricingProposal | null>(null);
  const [activeVersion, setActiveVersion] = useState<number>(1);
  const [activeTab, setActiveTab] = useState<'proposal' | 'heatmap' | 'analytics'>('proposal');

  // Shared state giữa TopControlHeader và ProposalTableTab
  const [targetDate, setTargetDate] = useState<string>(() => vietnamDateKey());
  const [selectedBranch, setSelectedBranch] = useState<string>('ALL');

  const [scanning, setScanning] = useState<boolean>(true);
  const [negotiating, setNegotiating] = useState<boolean>(false);
  const [approving, setApproving] = useState<boolean>(false);
  const [revoking, setRevoking] = useState<boolean>(false);
  const [weatherSimMode, setWeatherSimMode] = useState<'' | 'rainy' | 'sunny'>('');
  const [countdown, setCountdown] = useState<number>(AUTO_SCAN_INTERVAL_SEC);

  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [highlightChangedOnly, setHighlightChangedOnly] = useState<boolean>(false);

  const [analytics, setAnalytics] = useState<ModelAnalyticsData | null>(null);
  const [loadingAnalytics, setLoadingAnalytics] = useState<boolean>(false);
  const [pricingLogs, setPricingLogs] = useState<PricingLogRecord[]>([]);
  const [loadingLogs, setLoadingLogs] = useState<boolean>(false);
  const [activeLiveSlotsCount, setActiveLiveSlotsCount] = useState<number>(0);

  const [confirmModalOpen, setConfirmModalOpen] = useState<boolean>(false);
  const [revokeModalOpen, setRevokeModalOpen] = useState<boolean>(false);
  const [creatingVoucherFor, setCreatingVoucherFor] = useState<string | null>(null);
  const [feedbackMap, setFeedbackMap] = useState<Record<number, 'thumbs_up' | 'thumbs_down'>>({});

  const [syncBanner, setSyncBanner] = useState<SyncBannerState | null>(null);
  const [toast, setToast] = useState<{ type: 'success' | 'error' | 'info'; message: string } | null>(
    null
  );

  const showToast = useCallback((type: 'success' | 'error' | 'info', message: string) => {
    setToast({ type, message });
    window.setTimeout(() => {
      setToast((prev) => (prev?.message === message ? null : prev));
    }, 6000);
  }, []);

  const syncSelectedIdsFromProposal = useCallback((propData: PricingProposal) => {
    const items = propData?.active_version_data?.items || [];
    setSelectedIds(new Set(items.filter((it) => it.selected !== false).map((it) => it.item_id)));
  }, []);

  // Kiểm tra số lượng khung giờ động đang active Live trên 2-booking-service cho ngày đã chọn
  const fetchActiveLiveCount = useCallback(async (dateStr: string) => {
    try {
      const res = await apiClient.get('/api/bookings/slot-prices', {
        params: { date: dateStr },
        timeout: 6000,
      });
      const count = Number(res.data?.activeDynamicCount ?? 0);
      setActiveLiveSlotsCount(Number.isNaN(count) ? 0 : count);
    } catch {
      // Không chặn UI nếu endpoint slot-prices đang khởi động
      setActiveLiveSlotsCount(0);
    }
  }, []);

  // 1. Tải Nhật ký PricingLogs từ MSSQL sporty_ai_db (ưu tiên endpoint đã làm giàu, fallback alias cũ)
  const fetchPricingLogs = useCallback(async () => {
    setLoadingLogs(true);
    try {
      let res;
      try {
        res = await apiClient.get('/api/ai/pricing-proposals/logs?limit=32', {
          headers: getAdminRequestHeaders(),
        });
      } catch {
        res = await apiClient.get('/api/ai/pricing-logs?limit=32', {
          headers: getAdminRequestHeaders(),
        });
      }
      if (Array.isArray(res.data?.logs)) {
        setPricingLogs(res.data.logs);
      }
    } catch (err) {
      console.error('[DynamicPricing] Lỗi tải PricingLogs:', err);
    } finally {
      setLoadingLogs(false);
    }
  }, []);

  // 2. Tải dữ liệu Heatmap Live + Đối chiếu ML + Mô phỏng 3.060 khung giờ
  const fetchModelAnalytics = useCallback(async () => {
    setLoadingAnalytics(true);
    try {
      const res = await apiClient.get('/api/ai/pricing-proposals/model-analytics', {
        headers: getAdminRequestHeaders(),
      });
      if (res.data?.success) {
        setAnalytics(res.data);
      }
    } catch (err) {
      console.error('[DynamicPricing] Lỗi tải model-analytics:', err);
    } finally {
      setLoadingAnalytics(false);
    }
  }, []);

  // 3. AI Tự động chạy 4 MCP Read Tools -> Khởi tạo Bản dự kiến v1 theo targetDate
  const runAutoAnalyze = useCallback(
    async (
      forceNew = false,
      weatherOverride: '' | 'rainy' | 'sunny' = '',
      dateOverride?: string
    ) => {
      const dateToScan = dateOverride || targetDate;
      setScanning(true);
      try {
        const payload: Record<string, unknown> = {
          force_new: forceNew,
          target_date: dateToScan,
        };
        if (weatherOverride) {
          payload.weather_override = weatherOverride;
        }
        const res = await apiClient.post('/api/ai/pricing-proposals/auto-analyze', payload, {
          headers: getAdminRequestHeaders(),
          timeout: 25000,
        });
        if (res.data?.proposal_id) {
          const propData: PricingProposal = res.data;
          setProposal(propData);
          setActiveVersion(propData.current_version || 1);
          setHighlightChangedOnly(false);
          syncSelectedIdsFromProposal(propData);
          setCountdown(AUTO_SCAN_INTERVAL_SEC);

          // Nếu chi nhánh đang chọn không tồn tại trong bộ dữ liệu mới -> tự trả về ALL
          const availableBranches = new Set(
            (propData.active_version_data?.items || []).map((it) => it.branch_name).filter(Boolean)
          );
          setSelectedBranch((prev) =>
            prev !== 'ALL' && availableBranches.size > 0 && !availableBranches.has(prev)
              ? 'ALL'
              : prev
          );

          fetchActiveLiveCount(propData.target_date || dateToScan);

          if (forceNew) {
            setSyncBanner(null);
            showToast(
              'success',
              `Đã quét xong 4 MCP Read Tools cho ngày ${formatDateOnly(propData.target_date || dateToScan)} (${propData.proposal_id}).`
            );
          }
        }
      } catch (err: unknown) {
        const msg =
          (err as { response?: { data?: { detail?: string; message?: string } } })?.response?.data
            ?.detail ||
          (err as { response?: { data?: { message?: string } } })?.response?.data?.message ||
          'Không thể khởi chạy MCP Auto-Analyze. Vui lòng kiểm tra quyền Admin và dịch vụ 4-ai-service.';
        showToast('error', msg);
      } finally {
        setScanning(false);
      }
    },
    [targetDate, showToast, syncSelectedIdsFromProposal, fetchActiveLiveCount]
  );

  // Tự động kích hoạt ngay khi Admin mở trang
  useEffect(() => {
    const initialDate = vietnamDateKey();
    runAutoAnalyze(false, '', initialDate);
    fetchModelAnalytics();
    fetchPricingLogs();
    fetchActiveLiveCount(initialDate);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Đồng hồ đếm ngược chu kỳ quét tự động
  useEffect(() => {
    const timer = window.setInterval(() => {
      setCountdown((prev) => {
        if (prev <= 1) {
          if (
            !scanning &&
            (!proposal || (proposal.current_version === 1 && proposal.status === 'PENDING_REVIEW'))
          ) {
            runAutoAnalyze(false, weatherSimMode, targetDate);
          }
          return AUTO_SCAN_INTERVAL_SEC;
        }
        return prev - 1;
      });
    }, 1000);
    return () => window.clearInterval(timer);
  }, [scanning, proposal, weatherSimMode, targetDate, runAutoAnalyze]);

  // Đổi ngày áp dụng từ TopControlHeader
  const handleTargetDateChange = (newDate: string) => {
    setTargetDate(newDate);
    setSyncBanner(null);
    runAutoAnalyze(false, weatherSimMode, newDate);
  };

  // 4. Chọn xem một phiên bản v1, v2, v3...
  const handleSelectVersion = async (version: number) => {
    if (!proposal) return;
    try {
      const res = await apiClient.get(
        `/api/ai/pricing-proposals/${proposal.proposal_id}?version=${version}`,
        { headers: getAdminRequestHeaders() }
      );
      if (res.data?.proposal_id) {
        setProposal(res.data);
        setActiveVersion(version);
        syncSelectedIdsFromProposal(res.data);
      }
    } catch {
      showToast('error', `Không thể tải dữ liệu phiên bản v${version}.`);
    }
  };

  // 5. Gửi câu hỏi hoặc lệnh chỉnh sửa bảng dự kiến tới SPORTY AI Co-Pilot
  const handleSendNegotiation = async (message: string) => {
    if (!proposal) return;
    setNegotiating(true);
    try {
      const res = await apiClient.post(
        `/api/ai/pricing-proposals/${proposal.proposal_id}/negotiate`,
        {
          message,
          current_version: activeVersion,
        },
        {
          headers: getAdminRequestHeaders(),
          timeout: 35000,
        }
      );
      if (res.data?.success && res.data?.proposal) {
        const updated = enrichProposalMessagesFromNegotiate(
          res.data.proposal as PricingProposal,
          res.data as Record<string, unknown>
        );
        const changedSlots = Number(
          res.data.changed_slots_count ?? res.data.changed_count ?? 0
        );
        const versionCreated =
          res.data.version_created !== undefined
            ? Boolean(res.data.version_created)
            : res.data.action_type === 'REVISE_DRAFT' && changedSlots > 0;
        const guardrailClamped = Boolean(res.data.guardrail_clamped);
        const targetCurrentVer =
          !versionCreated && res.data.version !== undefined
            ? Number(res.data.version)
            : updated.current_version;
        const safeUpdated: PricingProposal =
          !versionCreated || changedSlots === 0
            ? {
                ...updated,
                current_version: targetCurrentVer,
                versions: (updated.versions || []).filter((v) => v.version <= targetCurrentVer),
              }
            : updated;

        setProposal(safeUpdated);
        setActiveVersion(safeUpdated.current_version);
        syncSelectedIdsFromProposal(safeUpdated);

        if (versionCreated && changedSlots > 0) {
          setActiveTab('proposal');
          const verNum = res.data.new_version ?? res.data.version ?? safeUpdated.current_version;
          showToast(
            guardrailClamped ? 'info' : 'success',
            guardrailClamped
              ? `Rào chắn 60%–110% đã kẹp an toàn và sinh Bản dự kiến v${verNum} (${changedSlots} khung giờ thay đổi).`
              : `AI đã sinh Bản dự kiến v${verNum} (${changedSlots} khung giờ thay đổi, tuân thủ Guardrails 60%–110%).`
          );
        } else if (guardrailClamped) {
          showToast(
            'info',
            `Kẹp rào chắn 60%–110%: 0 khung giờ thay đổi • Chênh lệch: 0đ (giữ nguyên Bản v${safeUpdated.current_version}).`
          );
        } else if (res.data.action_type === 'REVISE_DRAFT' && changedSlots === 0) {
          showToast(
            'info',
            `Không có khung giờ nào thay đổi so với Bản v${safeUpdated.current_version} (Chênh lệch: 0đ).`
          );
        }
      }
    } catch (err: unknown) {
      const msg =
        (err as { response?: { data?: { detail?: string } } })?.response?.data?.detail ||
        'Không thể xử lý yêu cầu đàm phán lúc này.';
      showToast('error', msg);
    } finally {
      setNegotiating(false);
    }
  };

  // 6. Sửa nhanh trực tiếp 1 ô giá trên bảng (inline override)
  const handleInlineOverride = async (itemId: string, newPrice: number) => {
    if (!proposal) return;
    setNegotiating(true);
    try {
      const res = await apiClient.post(
        `/api/ai/pricing-proposals/${proposal.proposal_id}/negotiate`,
        {
          current_version: activeVersion,
          inline_override: {
            item_id: itemId,
            new_price: newPrice,
          },
        },
        { headers: getAdminRequestHeaders(), timeout: 20000 }
      );
      if (res.data?.success && res.data?.proposal) {
        const updated = enrichProposalMessagesFromNegotiate(
          res.data.proposal as PricingProposal,
          res.data as Record<string, unknown>
        );
        const changedSlots = Number(
          res.data.changed_slots_count ?? res.data.changed_count ?? 0
        );
        const versionCreated =
          res.data.version_created !== undefined
            ? Boolean(res.data.version_created)
            : changedSlots > 0;
        const targetCurrentVer =
          !versionCreated && res.data.version !== undefined
            ? Number(res.data.version)
            : updated.current_version;
        const safeUpdated: PricingProposal =
          !versionCreated || changedSlots === 0
            ? {
                ...updated,
                current_version: targetCurrentVer,
                versions: (updated.versions || []).filter((v) => v.version <= targetCurrentVer),
              }
            : updated;

        setProposal(safeUpdated);
        setActiveVersion(safeUpdated.current_version);
        syncSelectedIdsFromProposal(safeUpdated);

        const verNum = res.data.new_version ?? res.data.version ?? safeUpdated.current_version;

        if (!versionCreated || changedSlots === 0) {
          showToast(
            'info',
            `Kẹp rào chắn 60%–110%: 0 khung giờ thay đổi • Chênh lệch: 0đ (giữ nguyên Bản v${safeUpdated.current_version}).`
          );
        } else {
          showToast(
            res.data.guardrail_clamped ? 'info' : 'success',
            res.data.guardrail_clamped
              ? `Giá vượt biên độ an toàn -> đã tự kẹp vào 60%–110% và lưu thành Bản v${verNum}.`
              : `Đã cập nhật trực tiếp ô giá sang Bản dự kiến v${verNum}.`
          );
        }
      }
    } catch {
      showToast('error', 'Không thể cập nhật ô giá trực tiếp.');
    } finally {
      setNegotiating(false);
    }
  };

  // 7. Khôi phục về bản v1
  const handleRestoreV1 = async () => {
    if (!proposal) return;
    try {
      const res = await apiClient.post(
        `/api/ai/pricing-proposals/${proposal.proposal_id}/restore/1`,
        {},
        { headers: getAdminRequestHeaders() }
      );
      if (res.data?.success && res.data?.proposal) {
        setProposal(res.data.proposal);
        setActiveVersion(1);
        setHighlightChangedOnly(false);
        syncSelectedIdsFromProposal(res.data.proposal);
        showToast('info', 'Đã khôi phục bảng phân tích về Bản dự kiến v1 Gốc.');
      }
    } catch {
      showToast('error', 'Không thể khôi phục phiên bản v1.');
    }
  };

  // 8. Từ chối đề xuất
  const handleRejectProposal = async () => {
    if (!proposal) return;
    try {
      const res = await apiClient.post(
        `/api/ai/pricing-proposals/${proposal.proposal_id}/reject`,
        { reason: 'Admin từ chối áp dụng đề xuất định giá hiện hành.' },
        { headers: getAdminRequestHeaders() }
      );
      if (res.data?.success && res.data?.proposal) {
        setProposal(res.data.proposal);
        showToast('info', 'Đã từ chối đề xuất. Hệ thống giữ nguyên bảng giá hiện hành.');
      }
    } catch {
      showToast('error', 'Không thể từ chối đề xuất.');
    }
  };

  // 9. Admin Phê Duyệt -> MCP Write Action + PricingLogs MSSQL + Sync 2-booking-service (xử lý SYNCED / SYNC_FAILED)
  const handleConfirmApprove = async () => {
    if (!proposal || selectedIds.size === 0) return;
    setApproving(true);
    try {
      const res = await apiClient.post(
        `/api/ai/pricing-proposals/${proposal.proposal_id}/approve`,
        {
          selected_item_ids: Array.from(selectedIds),
          version: activeVersion,
          note: `Admin phê duyệt ${selectedIds.size} khung giờ từ Bản dự kiến v${activeVersion}`,
        },
        { headers: getAdminRequestHeaders(), timeout: 25000 }
      );

      const data = res.data || {};
      const resolvedSync = normalizeSyncStatus(
        data.sync_status || data.booking_service_sync?.sync_status,
        data.status || data.proposal?.status,
        data.booking_service_sync || data.proposal?.booking_sync_result
      );

      if (data.success === false || resolvedSync === 'SYNC_FAILED') {
        if (data.proposal) {
          setProposal({ ...data.proposal, sync_status: 'SYNC_FAILED' });
        } else {
          setProposal((prev) => (prev ? { ...prev, sync_status: 'SYNC_FAILED' } : prev));
        }
        setConfirmModalOpen(false);
        const errMsg =
          data.error ||
          data.message ||
          data.booking_service_sync?.message ||
          'Không thể đồng bộ bảng giá sang 2-booking-service (Port 5002).';
        setSyncBanner({
          type: 'failed',
          message: 'Đồng bộ bảng giá Live thất bại (SYNC_FAILED)',
          detail: errMsg,
        });
        showToast('error', `Lỗi đồng bộ Booking Service: ${errMsg}`);
        fetchPricingLogs();
        return;
      }

      if (data.success && resolvedSync === 'SYNCED') {
        const syncedCount = Number(
          data.synced_slots_count ??
            data.booking_service_sync?.syncedSlotsCount ??
            data.booking_service_sync?.updatedCount ??
            data.approved_count ??
            selectedIds.size
        );

        const mergedProposal: PricingProposal = data.proposal
          ? {
              ...data.proposal,
              status: 'APPROVED',
              sync_status: 'SYNCED',
              synced_slots_count: syncedCount,
            }
          : {
              ...proposal,
              status: 'APPROVED',
              sync_status: 'SYNCED',
              synced_slots_count: syncedCount,
            };

        setProposal(mergedProposal);
        setConfirmModalOpen(false);
        const liveMsg = `Đã duyệt & đồng bộ Live thành công ${syncedCount} khung giờ sang Trang Đặt Sân Chính Thức & Lịch Nhân Viên!`;
        setSyncBanner({
          type: 'synced',
          message: liveMsg,
          detail: `Trạng thái: Đã duyệt & Đang áp dụng Live • Mã đề xuất ${mergedProposal.proposal_code || mergedProposal.proposal_id} (v${data.approved_version ?? activeVersion}) • Ngày áp dụng ${formatDateOnly(mergedProposal.target_date || targetDate)} • Bảo toàn 100% giá niêm yết gốc & pricing-lock.`,
        });
        showToast('success', liveMsg);
        fetchPricingLogs();
        fetchActiveLiveCount(mergedProposal.target_date || targetDate);
        return;
      }

      // Trường hợp backend phản hồi không rõ sync_status -> báo lỗi trung thực thay vì báo thành công giả
      setConfirmModalOpen(false);
      const fallbackErr =
        data.error ||
        data.booking_service_sync?.message ||
        'Chưa nhận được xác nhận đồng bộ SYNCED từ 2-booking-service.';
      setProposal((prev) => (prev ? { ...prev, sync_status: 'SYNC_FAILED' } : prev));
      setSyncBanner({
        type: 'failed',
        message: 'Chưa xác nhận được đồng bộ bảng giá Live (SYNC_FAILED)',
        detail: fallbackErr,
      });
      showToast('error', fallbackErr);
      fetchPricingLogs();
    } catch (err: unknown) {
      const errResp = (
        err as {
          response?: {
            data?: {
              detail?: string;
              error?: string;
              message?: string;
              sync_status?: string;
              proposal?: PricingProposal;
            };
          };
        }
      )?.response?.data;

      const msg =
        errResp?.error ||
        errResp?.detail ||
        errResp?.message ||
        'Phê duyệt hoặc đồng bộ sang Booking Service thất bại. Vui lòng thử lại.';

      const errStatus = (err as { response?: { status?: number } })?.response?.status;
      setConfirmModalOpen(false);
      if (errResp?.proposal) {
        setProposal({ ...errResp.proposal, sync_status: 'SYNC_FAILED' });
      } else if (errResp?.sync_status === 'SYNC_FAILED' || !errStatus || errStatus >= 500) {
        setProposal((prev) => (prev ? { ...prev, sync_status: 'SYNC_FAILED' } : prev));
      }
      setSyncBanner({
        type: 'failed',
        message: 'Đồng bộ bảng giá Live thất bại (SYNC_FAILED)',
        detail: msg,
      });
      showToast('error', msg);
      fetchPricingLogs();
    } finally {
      setApproving(false);
    }
  };

  // 10. Khôi phục giá niêm yết gốc (POST /api/ai/pricing/revoke)
  const selectedBranchId = useMemo<number | null>(() => {
    if (selectedBranch === 'ALL') return null;
    const items = proposal?.active_version_data?.items || [];
    const match = items.find((it) => it.branch_name === selectedBranch);
    if (match?.branch_id) return match.branch_id;
    const snapList = Object.values(
      proposal?.branch_weather_map || proposal?.weather_snapshot || {}
    );
    const snapMatch = snapList.find((w) => w.branch_name === selectedBranch);
    if (snapMatch?.branch_id) return snapMatch.branch_id;
    const propBranch = branches.find((b) => b.name === selectedBranch);
    return propBranch?.id ?? null;
  }, [selectedBranch, proposal, branches]);

  const handleConfirmRevoke = async () => {
    setRevoking(true);
    const bookingDate = targetDate || proposal?.target_date || vietnamDateKey();
    try {
      const res = await apiClient.post(
        '/api/ai/pricing/revoke',
        {
          proposal_code: proposal?.proposal_code || proposal?.proposal_id || null,
          proposal_id: proposal?.proposal_id || null,
          branch_id: selectedBranchId,
          booking_date: bookingDate,
        },
        { headers: getAdminRequestHeaders(), timeout: 20000 }
      );

      if (res.data?.success !== false) {
        const revokedCount = Number(
          res.data?.revoked_count ?? res.data?.revokedCount ?? 0
        );
        if (res.data?.proposal) {
          setProposal({
            ...res.data.proposal,
            status: 'REVOKED',
            sync_status: 'REVOKED',
          });
        } else {
          setProposal((prev) =>
            prev
              ? {
                  ...prev,
                  status: 'REVOKED',
                  sync_status: 'REVOKED',
                }
              : prev
          );
        }
        setRevokeModalOpen(false);
        const revokeMsg =
          revokedCount > 0
            ? `Đã khôi phục giá niêm yết gốc cho ${revokedCount} khung giờ ngày ${formatDateOnly(bookingDate)}! Trang Đặt Sân đã quay về giá gốc.`
            : `Đã khôi phục giá niêm yết gốc cho ngày ${formatDateOnly(bookingDate)}! Trang Đặt Sân đang áp dụng giá niêm yết.`;
        setSyncBanner({
          type: 'revoked',
          message: revokeMsg,
          detail:
            selectedBranch !== 'ALL'
              ? `Phạm vi khôi phục: ${selectedBranch} • Đã phát tín hiệu cập nhật Real-time.`
              : 'Phạm vi khôi phục: Toàn hệ thống • Đã phát tín hiệu cập nhật Real-time.',
        });
        showToast('info', revokeMsg);
        fetchPricingLogs();
        fetchActiveLiveCount(bookingDate);
      } else {
        showToast('error', res.data?.error || 'Không thể khôi phục giá niêm yết lúc này.');
      }
    } catch (err: unknown) {
      const msg =
        (err as { response?: { data?: { detail?: string; error?: string } } })?.response?.data
          ?.detail ||
        (err as { response?: { data?: { error?: string } } })?.response?.data?.error ||
        'Không thể khôi phục giá niêm yết. Vui lòng thử lại.';
      showToast('error', msg);
    } finally {
      setRevoking(false);
    }
  };

  // 11. Tạo nhanh Voucher Auto Marketing cho khung giờ vắng
  const handleCreateQuickVoucher = async (item: ProposalItem) => {
    setCreatingVoucherFor(item.item_id);
    try {
      const res = await apiClient.post(
        '/api/ai/marketing/generate',
        {
          branch_id: item.branch_id,
          branch_name: item.branch_name,
          target_date: item.slot_date,
          sport_type: item.sport_type,
          target_hours: item.time_slot,
          discount_percent: Math.min(35, Math.max(15, Math.abs(Math.round(item.adjustment_percent)) || 20)),
          tone: 'Sôi động thể thao',
        },
        { headers: getAdminRequestHeaders(), timeout: 25000 }
      );
      const code = res.data?.campaign?.voucher_code || res.data?.voucher_code || 'OFFPEAK_AI';
      showToast(
        'success',
        `Đã khởi tạo bản nháp Voucher Auto Marketing [${code}] cho ${item.field_name} (${item.time_slot})!`
      );
    } catch {
      showToast('error', 'Không thể tạo nhanh chiến dịch Voucher lúc này.');
    } finally {
      setCreatingVoucherFor(null);
    }
  };

  // 12. Gửi phản hồi 👍 / 👎 trên từng câu trả lời AI nối với POST /api/ai/feedback
  const handleSubmitFeedback = async (
    msg: NegotiationMessage,
    rating: 'thumbs_up' | 'thumbs_down'
  ) => {
    try {
      await apiClient.post(
        '/api/ai/feedback',
        {
          session_id: proposal?.proposal_id || 'pricing_copilot',
          trace_id: msg.trace_id || proposal?.trace_id,
          rating: rating === 'thumbs_up' ? 1 : -1,
          feedback_category: rating === 'thumbs_up' ? 'perfect' : 'other',
          user_comment:
            rating === 'thumbs_up'
              ? `Admin đánh giá tốt phản hồi AI (${msg.action_type} v${msg.version_ref})`
              : `Admin báo cáo phản hồi AI cần hiệu chỉnh (${msg.action_type} v${msg.version_ref})`,
        },
        { headers: getAdminRequestHeaders() }
      );
      setFeedbackMap((prev) => ({ ...prev, [msg.id]: rating }));
      showToast('success', 'Đã ghi nhận phản hồi vào vòng lặp Active Learning (Tầng 8).');
    } catch {
      showToast('error', 'Không thể gửi phản hồi lúc này.');
    }
  };

  // Dữ liệu hiển thị của phiên bản đang xem
  const currentItems: ProposalItem[] = proposal?.active_version_data?.items || [];

  const selectedItems = useMemo(
    () => currentItems.filter((it) => selectedIds.has(it.item_id)),
    [currentItems, selectedIds]
  );

  const selectedRevenueDiff = useMemo(
    () => selectedItems.reduce((sum, it) => sum + Number(it.expected_revenue_diff || 0), 0),
    [selectedItems]
  );

  const effectiveSyncStatus = normalizeSyncStatus(
    proposal?.sync_status,
    proposal?.status,
    proposal?.booking_sync_result
  );

  const canRevokeLive = Boolean(
    (proposal && (proposal.status === 'APPROVED' || effectiveSyncStatus === 'SYNCED')) ||
      activeLiveSlotsCount > 0
  );

  const toggleSelectItem = (itemId: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(itemId)) next.delete(itemId);
      else next.add(itemId);
      return next;
    });
  };

  const toggleSelectAllFiltered = (filteredIds: string[], selectAll: boolean) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (selectAll) {
        filteredIds.forEach((id) => next.add(id));
      } else {
        filteredIds.forEach((id) => next.delete(id));
      }
      return next;
    });
  };

  const handleCompareFromChat = (version: number) => {
    setActiveTab('proposal');
    setHighlightChangedOnly(true);
    if (version !== activeVersion) {
      handleSelectVersion(version);
    }
  };

  // Ngăn dùng biến không dùng cho TS strict
  void fields;

  return (
    <div className="min-h-screen w-full flex flex-col gap-3 pb-10 text-slate-200">
      {/* Toast thông báo nổi */}
      {toast && (
        <div
          className={`fixed bottom-5 right-5 z-50 max-w-md px-4 py-3 rounded-xl border backdrop-blur-xl shadow-2xl text-xs font-semibold flex items-center gap-2.5 ${
            toast.type === 'success'
              ? 'bg-emerald-950/95 border-emerald-500/50 text-emerald-200'
              : toast.type === 'error'
                ? 'bg-rose-950/95 border-rose-500/50 text-rose-200'
                : 'bg-cyan-950/95 border-cyan-500/50 text-cyan-200'
          }`}
        >
          {toast.type === 'error' ? (
            <AlertCircle size={16} className="text-rose-400 shrink-0" />
          ) : (
            <CheckCircle2 size={16} className="text-emerald-400 shrink-0" />
          )}
          <span>{toast.message}</span>
        </div>
      )}

      {/* 1. Thanh Trạng Thái Điều Hành Trên Cùng (Compact Header) */}
      <TopControlHeader
        proposal={proposal}
        activeVersion={activeVersion}
        countdownSeconds={countdown}
        scanning={scanning}
        targetDate={targetDate}
        onTargetDateChange={handleTargetDateChange}
        selectedBranch={selectedBranch}
        weatherSimMode={weatherSimMode}
        onWeatherSimChange={setWeatherSimMode}
        onRescanMcp={(override, dateStr) =>
          runAutoAnalyze(true, override ?? weatherSimMode, dateStr ?? targetDate)
        }
        onSelectVersion={handleSelectVersion}
      />

      {/* 2. Thanh Đường Ống Thực Thi MCP Thời Gian Thực (Collapsible — Mặc định thu gọn 1 dòng) */}
      <McpPipelineStrip
        steps={proposal?.mcp_execution_steps || []}
        traceId={proposal?.trace_id}
        scanning={scanning}
      />

      {/* Banner Trạng Thái Đồng Bộ Live (SYNCED / SYNC_FAILED với nút Đồng bộ lại ngay / REVOKED) */}
      {syncBanner && (
        <div
          className={`rounded-2xl px-4 py-3 border backdrop-blur-xl shadow-lg flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 text-xs ${
            syncBanner.type === 'synced'
              ? 'bg-emerald-950/70 border-emerald-400/50 text-emerald-100'
              : syncBanner.type === 'failed'
                ? 'bg-rose-950/75 border-rose-500/55 text-rose-100'
                : 'bg-amber-950/70 border-amber-400/50 text-amber-100'
          }`}
        >
          <div className="flex items-start gap-2.5 min-w-0">
            {syncBanner.type === 'synced' ? (
              <Radio size={16} className="text-emerald-400 shrink-0 mt-0.5" />
            ) : syncBanner.type === 'failed' ? (
              <AlertCircle size={16} className="text-rose-400 shrink-0 mt-0.5" />
            ) : (
              <RotateCcw size={16} className="text-amber-400 shrink-0 mt-0.5" />
            )}
            <div className="min-w-0">
              <div className="font-extrabold text-white">{syncBanner.message}</div>
              {syncBanner.detail && (
                <div className="text-[11px] opacity-85 mt-0.5">{syncBanner.detail}</div>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0 self-end sm:self-center">
            {syncBanner.type === 'failed' && (
              <button
                type="button"
                disabled={approving || selectedIds.size === 0}
                onClick={handleConfirmApprove}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-rose-500 hover:bg-rose-400 text-slate-950 font-extrabold text-xs shadow-md transition-all disabled:opacity-50 whitespace-nowrap"
              >
                <RefreshCw size={12} className={approving ? 'animate-spin' : ''} />
                <span>{approving ? 'Đang thử lại...' : 'Đồng bộ lại ngay'}</span>
              </button>
            )}

            {syncBanner.type === 'synced' && canRevokeLive && (
              <button
                type="button"
                disabled={revoking}
                onClick={() => setRevokeModalOpen(true)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-500/20 hover:bg-amber-500/30 border border-amber-400/50 text-amber-200 font-bold text-xs transition-all disabled:opacity-50 whitespace-nowrap"
              >
                <RotateCcw size={12} />
                <span>Khôi phục giá niêm yết</span>
              </button>
            )}

            <button
              type="button"
              onClick={() => setSyncBanner(null)}
              aria-label="Đóng thông báo"
              className="p-1 rounded-lg hover:bg-white/10 text-slate-300"
            >
              <X size={14} />
            </button>
          </div>
        </div>
      )}

      {/* 3. Lưới Chia Đôi 2 Cột (CHỈ chứa Khối 3 Tabs + Thanh Duyệt bên trái và Sticky Chat Co-Pilot bên phải) */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 items-start">
        {/* CỘT TRÁI (xl:col-span-8): Khối 3 Tabs Phân tích + Sticky Action Footer */}
        <div className="xl:col-span-8 min-w-0">
          {/* KHÔNG đặt overflow-hidden ở card này để sticky bottom-0 bám dính hoàn hảo theo viewport cuộn dọc */}
          <div className="min-w-0 bg-[#0d1424]/92 border border-white/10 rounded-2xl backdrop-blur-xl shadow-2xl">
            {/* Thanh 3 Tabs chuyển đổi mượt mà */}
            <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 border-b border-white/10 bg-[#090d16]/80 rounded-t-2xl">
              <div className="flex items-center gap-1.5 flex-wrap">
                <button
                  type="button"
                  onClick={() => setActiveTab('proposal')}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold border transition-all ${
                    activeTab === 'proposal'
                      ? 'bg-emerald-500/20 text-emerald-200 border-emerald-400/50 shadow-sm shadow-emerald-500/15'
                      : 'bg-slate-900/70 text-slate-400 border-white/10 hover:text-white'
                  }`}
                >
                  <Table2 size={14} />
                  <span>Bảng Phân Tích &amp; Giá Dự Kiến</span>
                  <span className="ml-0.5 px-1.5 py-0.2 rounded bg-white/10 text-[10px] font-mono">
                    {currentItems.length}
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => setActiveTab('heatmap')}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold border transition-all ${
                    activeTab === 'heatmap'
                      ? 'bg-cyan-500/20 text-cyan-200 border-cyan-400/50 shadow-sm shadow-cyan-500/15'
                      : 'bg-slate-900/70 text-slate-400 border-white/10 hover:text-white'
                  }`}
                >
                  <Flame size={14} />
                  <span>Heatmap Dự Báo Live</span>
                </button>

                <button
                  type="button"
                  onClick={() => setActiveTab('analytics')}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold border transition-all ${
                    activeTab === 'analytics'
                      ? 'bg-orange-500/20 text-orange-200 border-orange-400/50 shadow-sm shadow-orange-500/15'
                      : 'bg-slate-900/70 text-slate-400 border-white/10 hover:text-white'
                  }`}
                >
                  <BarChart3 size={14} />
                  <span>ML &amp; Mô Phỏng 3.060 Slots</span>
                </button>
              </div>

              {proposal?.active_version_data?.summary && (
                <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-500/10 border border-emerald-500/25 text-[11px] shrink-0">
                  <Sparkles size={12} className="text-emerald-400" />
                  <span className="text-slate-300">Ước tính v{activeVersion}:</span>
                  <span className="font-mono font-extrabold text-emerald-300">
                    {proposal.active_version_data.summary.expected_revenue_diff >= 0 ? '+' : ''}
                    {formatVnd(proposal.active_version_data.summary.expected_revenue_diff)}
                  </span>
                </div>
              )}
            </div>

            {/* Nội dung Tab đang chọn */}
            <div className="p-3.5 min-w-0">
              {activeTab === 'proposal' && (
                <>
                  {scanning && currentItems.length === 0 ? (
                    <div className="py-12 text-center text-xs text-cyan-300 space-y-2">
                      <div className="inline-block w-7 h-7 border-2 border-cyan-400 border-t-transparent rounded-full animate-spin" />
                      <div className="font-bold">
                        AI đang tự động gọi 4 MCP Read Tools và chạy Random Forest...
                      </div>
                      <div className="text-slate-400">
                        get_facility_weather → check_field_availability → view_financial_revenue → get_dynamic_price
                      </div>
                    </div>
                  ) : (
                    <ProposalTableTab
                      items={currentItems}
                      selectedIds={selectedIds}
                      activeVersion={activeVersion}
                      selectedBranch={selectedBranch}
                      onBranchChange={setSelectedBranch}
                      highlightChangedOnly={highlightChangedOnly}
                      onToggleHighlightChangedOnly={setHighlightChangedOnly}
                      onToggleSelect={toggleSelectItem}
                      onToggleSelectAll={toggleSelectAllFiltered}
                      onInlineOverride={handleInlineOverride}
                      onCreateQuickVoucher={handleCreateQuickVoucher}
                      creatingVoucherFor={creatingVoucherFor}
                      disabled={negotiating || approving || revoking}
                    />
                  )}
                </>
              )}

              {activeTab === 'heatmap' && (
                <ForecastHeatmapTab analytics={analytics} loading={loadingAnalytics} />
              )}

              {activeTab === 'analytics' && (
                <ModelAnalyticsTab analytics={analytics} loading={loadingAnalytics} />
              )}
            </div>

            {/* Thanh Chốt Hành Động bám dính đáy viewport (Sticky Action Footer) */}
            <div className="sticky bottom-0 z-20 bg-[#0b1120]/95 backdrop-blur-md border-t border-slate-700/80 py-3 px-4 rounded-b-2xl flex flex-col md:flex-row md:items-center justify-between gap-2.5 shadow-[0_-8px_24px_rgba(0,0,0,0.45)]">
              <div className="flex flex-wrap items-center gap-2.5 text-xs">
                <div>
                  <span className="text-slate-400">Đã chọn: </span>
                  <strong className="text-white font-mono">
                    {selectedIds.size}/{currentItems.length}
                  </strong>
                  <span className="text-slate-400"> khung giờ</span>
                </div>

                <span className="text-slate-700">|</span>

                <div>
                  <span className="text-slate-400">Chênh lệch DT: </span>
                  <strong
                    className={`font-mono font-extrabold ${
                      selectedRevenueDiff >= 0 ? 'text-emerald-400' : 'text-rose-400'
                    }`}
                  >
                    {selectedRevenueDiff >= 0 ? '+' : ''}
                    {formatVnd(selectedRevenueDiff)}
                  </strong>
                </div>

                {activeLiveSlotsCount > 0 && (
                  <>
                    <span className="text-slate-700">|</span>
                    <span className="inline-flex items-center gap-1 text-[11px] font-bold text-emerald-300">
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                      Live: {activeLiveSlotsCount} slot
                    </span>
                  </>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {canRevokeLive && (
                  <button
                    type="button"
                    disabled={revoking || approving}
                    onClick={() => setRevokeModalOpen(true)}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-500/15 hover:bg-amber-500/25 border border-amber-400/45 text-xs font-bold text-amber-200 transition-all disabled:opacity-40"
                  >
                    <RotateCcw size={13} className={revoking ? 'animate-spin' : ''} />
                    <span>Khôi phục giá niêm yết</span>
                  </button>
                )}

                <button
                  type="button"
                  disabled={!proposal || activeVersion === 1 || approving || revoking}
                  onClick={handleRestoreV1}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs font-semibold text-slate-300 transition-all disabled:opacity-35"
                >
                  <RotateCcw size={13} />
                  <span>Khôi phục v1</span>
                </button>

                <button
                  type="button"
                  disabled={!proposal || proposal.status === 'REJECTED' || approving || revoking}
                  onClick={handleRejectProposal}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-rose-500/10 hover:bg-rose-500/20 border border-rose-500/35 text-xs font-bold text-rose-300 transition-all disabled:opacity-35"
                >
                  <XCircle size={13} />
                  <span>Từ chối đề xuất</span>
                </button>

                <button
                  type="button"
                  disabled={!proposal || selectedIds.size === 0 || approving || revoking}
                  onClick={() => setConfirmModalOpen(true)}
                  className="flex items-center gap-1.5 px-4 py-1.5 rounded-xl bg-gradient-to-r from-emerald-500 to-cyan-500 hover:from-emerald-400 hover:to-cyan-400 text-slate-950 font-extrabold text-xs shadow-lg shadow-emerald-500/25 transition-all disabled:opacity-40"
                >
                  <CheckCircle2 size={14} />
                  <span>Duyệt &amp; Cập Nhật Bảng Giá (v{activeVersion})</span>
                </button>
              </div>
            </div>
          </div>
        </div>

        {/* CỘT PHẢI (xl:col-span-4): Khung Chat Co-Pilot bám dính dọc màn hình */}
        <div className="xl:col-span-4 min-w-0">
          <NegotiationChatCopilot
            proposalId={proposal?.proposal_id}
            currentVersion={proposal?.current_version || 1}
            messages={proposal?.messages || []}
            negotiating={negotiating}
            onSendMessage={handleSendNegotiation}
            onCompareVersion={handleCompareFromChat}
            onSubmitFeedback={handleSubmitFeedback}
            feedbackMap={feedbackMap}
          />
        </div>
      </div>

      {/* 4. Bảng Nhật Ký Bảng Giá Đã Duyệt (PricingLogs) Full-Width BÊN NGOÀI lưới 2 cột */}
      <div className="w-full mt-2">
        <PricingLogsTable logs={pricingLogs} loading={loadingLogs} />
      </div>

      {/* Hộp thoại xác nhận tóm tắt trước khi đẩy giá Live */}
      <ApprovalConfirmModal
        open={confirmModalOpen}
        proposalId={proposal?.proposal_code || proposal?.proposal_id || ''}
        targetDate={proposal?.target_date || targetDate}
        version={activeVersion}
        selectedItems={selectedItems}
        approving={approving}
        onCancel={() => setConfirmModalOpen(false)}
        onConfirm={handleConfirmApprove}
      />

      {/* Hộp thoại xác nhận khôi phục giá niêm yết gốc */}
      <RevokeConfirmModal
        open={revokeModalOpen}
        proposalCode={proposal?.proposal_code || proposal?.proposal_id || ''}
        bookingDate={targetDate || proposal?.target_date || vietnamDateKey()}
        branchLabel={selectedBranch === 'ALL' ? 'Toàn hệ thống (Tất cả chi nhánh)' : selectedBranch}
        revoking={revoking}
        onCancel={() => setRevokeModalOpen(false)}
        onConfirm={handleConfirmRevoke}
      />
    </div>
  );
}
