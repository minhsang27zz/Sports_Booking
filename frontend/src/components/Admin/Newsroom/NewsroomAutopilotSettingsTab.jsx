import React, { useState, useMemo, useRef, useEffect, useCallback } from 'react';
import {
  Clock,
  Save,
  Loader2,
  Cpu,
  ShieldCheck,
  ListTodo,
  Plus,
  Play,
  Pause,
  Trash2,
  PenTool,
  Edit3,
  Check,
  X,
  Image as ImageIcon,
  Upload,
  History,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Sparkles,
  Bot,
  Search,
  Calendar,
  RefreshCw,
  Download,
  FileSpreadsheet,
} from 'lucide-react';
import apiClient from '../../../services/apiClient';
import { formatDateTime } from '../../../utils/dateTime';
import {
  VIETNAM_TZ,
  SPORTS,
  CORE_FIVE_SPORTS,
  EDITORIAL_CATEGORIES,
  TONE_OPTIONS,
  OFFPEAK_PRESETS,
  SPORT_META,
  FIXTURE_LEAGUE_SUGGESTIONS,
  FIXTURE_DATA_SOURCE_LABELS,
  NEWSROOM_STAGE4_API,
  getAdminAuthHeaders,
  extractApiError,
  stripVietnameseAccents,
  pad2,
  parseScheduleHours,
  formatScheduleSlots,
  formatRelativeTimeVN,
  formatDurationMs,
  toVietnamIsoOffset,
  resolveNewsThumbnailUrl,
  normalizeTopic,
  normalizeBackdrop,
  normalizeFixture,
  formatFixtureKickoff,
  buildSampleFixturesCsv,
  downloadTextFile,
  describeFixtureSyncError,
} from './newsroomShared';

function renderPublishTriggerBadge(trigger) {
  const t = String(trigger || 'MANUAL_BATCH').toUpperCase();
  if (t.includes('CRON') || t.includes('AUTOPILOT')) {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-500/15 border border-emerald-400/40 text-[10.5px] font-bold text-emerald-200 asn-emerald">
        <Bot size={10} />
        <span>🤖 Autopilot</span>
      </span>
    );
  }
  if (t.includes('SCHEDULED')) {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-cyan-500/15 border border-cyan-400/40 text-[10.5px] font-bold text-cyan-200 asn-cyan">
        <Clock size={10} />
        <span>⏰ Hẹn giờ</span>
      </span>
    );
  }
  if (t.includes('STARTUP') || t.includes('SEED')) {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-indigo-500/15 border border-indigo-400/40 text-[10.5px] font-bold text-indigo-200 asn-indigo">
        <Sparkles size={10} />
        <span>🚀 Khởi tạo</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-500/15 border border-amber-400/40 text-[10.5px] font-bold text-amber-200 asn-amber">
      <span>⚡ Thủ công</span>
    </span>
  );
}

function renderLogStatusBadge(status) {
  const s = String(status || 'SUCCESS').toUpperCase();
  if (s === 'SUCCESS' || s === 'OK' || s === 'COMPLETED') {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-emerald-500/15 border border-emerald-400/40 text-[10.5px] font-extrabold text-emerald-300 asn-emerald">
        <CheckCircle2 size={11} />
        <span>SUCCESS</span>
      </span>
    );
  }
  if (s === 'PARTIAL' || s.includes('SKIP') || s.includes('NO_NEW')) {
    return (
      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-amber-500/15 border border-amber-400/40 text-[10.5px] font-extrabold text-amber-300 asn-amber">
        <AlertTriangle size={11} />
        <span>{s}</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-rose-500/15 border border-rose-400/40 text-[10.5px] font-extrabold text-rose-300 asn-rose">
      <XCircle size={11} />
      <span>{s}</span>
    </span>
  );
}

export default function NewsroomAutopilotSettingsTab({
  settings,
  onSettingsChange,
  hasUnsavedChanges = false,
  savingSettings = false,
  onSaveSettings,
  modelOptions = [],
  ollamaOnline = null,
  topics = [],
  onTopicsChange,
  onComposeFromTopic,
  backdrops = [],
  onBackdropsChange,
  publishLogs = [],
  notify,
}) {
  // Topic Bank filters & CRUD states
  const [topicSportFilter, setTopicSportFilter] = useState('ALL');
  const [topicCategoryFilter, setTopicCategoryFilter] = useState('ALL');
  const [topicSearch, setTopicSearch] = useState('');
  const [addingTopic, setAddingTopic] = useState(false);
  const [busyTopicId, setBusyTopicId] = useState(null);
  const [editingTopicId, setEditingTopicId] = useState(null);
  const [editTopicDraft, setEditTopicDraft] = useState(null);
  const [newTopic, setNewTopic] = useState({
    sport_type: 'Bóng đá',
    category: 'Cẩm nang kỹ thuật',
    topic_title: '',
    editorial_angle: '',
    target_tone: 'magazine',
    priority: 50,
    cooldown_days: 30,
    verified_facts: '',
  });

  // Backdrops state
  const [backdropSport, setBackdropSport] = useState('Bóng đá');
  const [uploadingBackdrop, setUploadingBackdrop] = useState(false);
  const [deletingBackdropKey, setDeletingBackdropKey] = useState('');
  const backdropInputRef = useRef(null);

  // Stage 4: Local Fixtures Store state
  const [fixturesStatus, setFixturesStatus] = useState(null);
  const [fixturesList, setFixturesList] = useState([]);
  const [fixturesScope, setFixturesScope] = useState('upcoming');
  const [loadingFixtures, setLoadingFixtures] = useState(false);
  const [syncingFixtures, setSyncingFixtures] = useState(false);
  const [savingFixture, setSavingFixture] = useState(false);
  const [importingCsv, setImportingCsv] = useState(false);
  const [csvImportResult, setCsvImportResult] = useState(null);
  const [fixtureForm, setFixtureForm] = useState({
    sport_type: 'Bóng đá',
    competition: 'Premier League',
    home_team: '',
    away_team: '',
    kickoff_local: '',
    venue: '',
    status: 'UPCOMING',
    home_score: '',
    away_score: '',
  });
  const csvInputRef = useRef(null);

  const loadFixturesData = useCallback(async (scopeOverride = null) => {
    const activeScope = scopeOverride || fixturesScope;
    setLoadingFixtures(true);
    try {
      const [statusRes, listRes] = await Promise.all([
        apiClient.get(NEWSROOM_STAGE4_API.fixturesStatus, {
          headers: getAdminAuthHeaders(),
          timeout: 15000,
        }),
        apiClient.get(NEWSROOM_STAGE4_API.fixtures, {
          params: { scope: activeScope, limit: 20 },
          headers: getAdminAuthHeaders(),
          timeout: 15000,
        }),
      ]);
      const st = statusRes.data?.status && typeof statusRes.data.status === 'object'
        ? statusRes.data.status
        : statusRes.data || null;
      setFixturesStatus(st);
      const rawItems =
        listRes.data?.fixtures ||
        listRes.data?.items ||
        (Array.isArray(listRes.data) ? listRes.data : []);
      setFixturesList(
        (Array.isArray(rawItems) ? rawItems : [])
          .map((item, idx) => normalizeFixture(item, idx))
          .filter(Boolean)
          .slice(0, 20)
      );
    } catch {
      // Quietly keep existing local fixtures view if backend is temporarily unreachable
    } finally {
      setLoadingFixtures(false);
    }
  }, [fixturesScope]);

  useEffect(() => {
    void loadFixturesData(fixturesScope);
  }, [fixturesScope, loadFixturesData]);

  const handleSyncFixturesNow = async () => {
    setSyncingFixtures(true);
    try {
      const res = await apiClient.post(
        NEWSROOM_STAGE4_API.fixturesSync,
        {},
        { headers: getAdminAuthHeaders(), timeout: 60000 }
      );
      const syncErr = res.data?.error || res.data?.status?.last_error || '';
      await loadFixturesData(fixturesScope);
      if (syncErr) {
        notify?.('info', describeFixtureSyncError(syncErr));
      } else {
        const syncedTotal =
          (Number(res.data?.inserted) || 0) + (Number(res.data?.updated) || 0) ||
          res.data?.total_synced ||
          res.data?.fixtures_synced;
        notify?.(
          'success',
          syncedTotal !== undefined
            ? `🔄 Đã đồng bộ lịch thi đấu (${syncedTotal} trận cập nhật).`
            : '🔄 Đã hoàn tất đồng bộ dữ liệu lịch thi đấu.'
        );
      }
    } catch (err) {
      notify?.('error', extractApiError(err, 'Không thể đồng bộ lịch thi đấu lúc này.'));
      await loadFixturesData(fixturesScope);
    } finally {
      setSyncingFixtures(false);
    }
  };

  const handleAddManualFixture = async (e) => {
    e.preventDefault();
    const competition = fixtureForm.competition.trim();
    const homeTeam = fixtureForm.home_team.trim();
    const awayTeam = fixtureForm.away_team.trim();
    const kickoffVn = toVietnamIsoOffset(fixtureForm.kickoff_local);
    if (!competition || !homeTeam || !awayTeam || !kickoffVn) {
      notify?.('error', 'Vui lòng nhập đầy đủ Giải đấu, Đội nhà, Đội khách và Ngày giờ thi đấu.');
      return;
    }
    const hasHomeScore = fixtureForm.home_score !== '' && fixtureForm.home_score !== null;
    const hasAwayScore = fixtureForm.away_score !== '' && fixtureForm.away_score !== null;
    const resolvedStatus =
      hasHomeScore && hasAwayScore && fixtureForm.status === 'UPCOMING'
        ? 'FINISHED'
        : fixtureForm.status;

    setSavingFixture(true);
    try {
      await apiClient.post(
        NEWSROOM_STAGE4_API.fixtures,
        {
          sport_type: fixtureForm.sport_type || 'Bóng đá',
          competition,
          home_team: homeTeam,
          away_team: awayTeam,
          kickoff_vn: kickoffVn,
          venue: fixtureForm.venue.trim() || undefined,
          status: resolvedStatus,
          home_score: hasHomeScore ? Number(fixtureForm.home_score) : undefined,
          away_score: hasAwayScore ? Number(fixtureForm.away_score) : undefined,
        },
        { headers: getAdminAuthHeaders(), timeout: 15000 }
      );
      setFixtureForm((p) => ({
        ...p,
        home_team: '',
        away_team: '',
        kickoff_local: '',
        venue: '',
        status: 'UPCOMING',
        home_score: '',
        away_score: '',
      }));
      await loadFixturesData(fixturesScope);
      notify?.('success', `✅ Đã lưu trận ${homeTeam} vs ${awayTeam} vào kho lịch thi đấu!`);
    } catch (err) {
      notify?.('error', extractApiError(err, 'Không thể lưu trận đấu thủ công.'));
    } finally {
      setSavingFixture(false);
    }
  };

  const handleImportFixturesCsv = async (file) => {
    if (!file) return;
    setImportingCsv(true);
    setCsvImportResult(null);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await apiClient.post(NEWSROOM_STAGE4_API.fixturesImportCsv, fd, {
        headers: { ...getAdminAuthHeaders(), 'Content-Type': 'multipart/form-data' },
        timeout: 30000,
      });
      const data = res.data || {};
      const inserted = Number(data.inserted ?? 0) || 0;
      const updated = Number(data.updated ?? 0) || 0;
      const errors = Array.isArray(data.errors) ? data.errors : [];
      setCsvImportResult({ inserted, updated, errors });
      await loadFixturesData(fixturesScope);
      if (errors.length > 0 && inserted + updated === 0) {
        notify?.('error', `Import CSV bị từ chối (${errors.length} dòng lỗi). Xem chi tiết bên dưới.`);
      } else if (errors.length > 0) {
        notify?.(
          'info',
          `Đã nhập ${inserted} mới / ${updated} cập nhật, bỏ qua ${errors.length} dòng lỗi.`
        );
      } else {
        notify?.('success', `📥 Import CSV thành công: +${inserted} trận mới, ${updated} cập nhật!`);
      }
    } catch (err) {
      const respErrs = err?.response?.data?.errors;
      if (Array.isArray(respErrs) && respErrs.length > 0) {
        setCsvImportResult({ inserted: 0, updated: 0, errors: respErrs });
      }
      notify?.('error', extractApiError(err, 'Không thể import tệp CSV lịch thi đấu.'));
    } finally {
      setImportingCsv(false);
      if (csvInputRef.current) csvInputRef.current.value = '';
    }
  };

  const handleDownloadSampleCsv = () => {
    const ok = downloadTextFile('mau_lich_thi_dau_sporty.csv', buildSampleFixturesCsv());
    if (ok) notify?.('success', '📄 Đã tải tệp CSV mẫu lịch thi đấu.');
  };

  const selectedHours = useMemo(
    () => parseScheduleHours(settings.publish_hours_csv),
    [settings.publish_hours_csv]
  );

  const previewSlots = useMemo(
    () => formatScheduleSlots(settings.publish_hours_csv, settings.publish_minute),
    [settings.publish_hours_csv, settings.publish_minute]
  );

  const toggleHour = (hour) => {
    const current = parseScheduleHours(settings.publish_hours_csv);
    const exists = current.includes(hour);
    let next;
    if (exists) {
      if (current.length <= 1) return;
      next = current.filter((h) => h !== hour);
    } else {
      next = [...current, hour].sort((a, b) => a - b);
    }
    onSettingsChange?.({ ...settings, publish_hours_csv: next.join(',') });
  };

  const filteredTopics = useMemo(() => {
    const q = stripVietnameseAccents(topicSearch);
    return topics.filter((t) => {
      if (topicSportFilter !== 'ALL' && t.sport_type !== topicSportFilter) return false;
      if (topicCategoryFilter !== 'ALL' && t.category !== topicCategoryFilter) return false;
      if (q) {
        const hay = stripVietnameseAccents(
          `${t.topic_title} ${t.category} ${t.sport_type} ${t.verified_facts}`
        );
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [topics, topicSportFilter, topicCategoryFilter, topicSearch]);

  const newFactsLen = newTopic.verified_facts.trim().length;

  const handleAddTopic = async (e) => {
    e.preventDefault();
    const title = newTopic.topic_title.trim();
    const facts = newTopic.verified_facts.trim();
    if (title.length < 5) {
      notify?.('error', 'Tên chủ đề cần tối thiểu 5 ký tự.');
      return;
    }
    if (facts.length < 30) {
      notify?.('error', 'Vui lòng nhập verified_facts tối thiểu 30 ký tự để chống AI bịa đặt thông số.');
      return;
    }
    setAddingTopic(true);
    try {
      const res = await apiClient.post(
        '/api/admin/news/topics',
        {
          sport_type: newTopic.sport_type,
          category: newTopic.category,
          topic_title: title,
          editorial_angle: newTopic.editorial_angle.trim(),
          angle_notes: newTopic.editorial_angle.trim(),
          target_tone: newTopic.target_tone,
          priority: Math.min(100, Math.max(1, Number(newTopic.priority) || 50)),
          cooldown_days: Math.min(180, Math.max(1, Number(newTopic.cooldown_days) || 30)),
          verified_facts: facts,
          is_active: true,
        },
        { headers: getAdminAuthHeaders(), timeout: 15000 }
      );
      const created = normalizeTopic(res.data?.topic ?? res.data?.data ?? res.data);
      onTopicsChange?.((prev) => [created, ...prev.filter((t) => t.id !== created.id)]);
      setNewTopic((prev) => ({
        ...prev,
        topic_title: '',
        editorial_angle: '',
        verified_facts: '',
      }));
      notify?.('success', `✅ Đã thêm chủ đề "${title.slice(0, 45)}" vào Ngân hàng Chủ đề!`);
    } catch (err) {
      notify?.('error', extractApiError(err, 'Không thể thêm chủ đề vào Ngân hàng Chủ đề.'));
    } finally {
      setAddingTopic(false);
    }
  };

  const handleToggleTopicActive = async (topic) => {
    const nextActive = !topic.is_active;
    setBusyTopicId(topic.id);
    try {
      const res = await apiClient.put(
        `/api/admin/news/topics/${topic.id}`,
        { is_active: nextActive, status: nextActive ? 'PENDING' : 'PAUSED' },
        { headers: getAdminAuthHeaders(), timeout: 15000 }
      );
      const updated = res.data?.topic
        ? normalizeTopic(res.data.topic)
        : { ...topic, is_active: nextActive, status: nextActive ? 'PENDING' : 'PAUSED' };
      onTopicsChange?.((prev) => prev.map((t) => (t.id === topic.id ? updated : t)));
      notify?.('info', nextActive ? `Đã kích hoạt chủ đề "${topic.topic_title.slice(0, 40)}".` : `Đã tạm dừng chủ đề "${topic.topic_title.slice(0, 40)}".`);
    } catch (err) {
      notify?.('error', extractApiError(err, 'Không thể thay đổi trạng thái chủ đề.'));
    } finally {
      setBusyTopicId(null);
    }
  };

  const handleSaveTopicEdit = async (topicId) => {
    if (!editTopicDraft) return;
    const cleanFacts = editTopicDraft.verified_facts.trim();
    if (cleanFacts.length < 30) {
      notify?.('error', 'Dữ kiện verified_facts cần tối thiểu 30 ký tự để đảm bảo chống ảo giác.');
      return;
    }
    setBusyTopicId(topicId);
    try {
      const payload = {
        sport_type: editTopicDraft.sport_type,
        category: editTopicDraft.category,
        topic_title: editTopicDraft.topic_title.trim(),
        editorial_angle: editTopicDraft.editorial_angle.trim(),
        cooldown_days: Math.min(180, Math.max(1, Number(editTopicDraft.cooldown_days) || 30)),
        priority: Math.min(100, Math.max(1, Number(editTopicDraft.priority) || 50)),
        verified_facts: cleanFacts,
        is_active: Boolean(editTopicDraft.is_active),
      };
      const res = await apiClient.put(`/api/admin/news/topics/${topicId}`, payload, {
        headers: getAdminAuthHeaders(),
        timeout: 15000,
      });
      const updated = res.data?.topic
        ? normalizeTopic(res.data.topic)
        : normalizeTopic({ ...editTopicDraft, ...payload, id: topicId });
      onTopicsChange?.((prev) => prev.map((t) => (t.id === topicId ? updated : t)));
      setEditingTopicId(null);
      setEditTopicDraft(null);
      notify?.('success', '✅ Đã cập nhật chủ đề & verified_facts!');
    } catch (err) {
      notify?.('error', extractApiError(err, 'Không thể lưu chỉnh sửa chủ đề.'));
    } finally {
      setBusyTopicId(null);
    }
  };

  const handleDeleteTopic = async (topic) => {
    setBusyTopicId(topic.id);
    try {
      await apiClient.delete(`/api/admin/news/topics/${topic.id}`, {
        headers: getAdminAuthHeaders(),
        timeout: 15000,
      });
      onTopicsChange?.((prev) => prev.filter((t) => t.id !== topic.id));
      notify?.('success', `🗑️ Đã xóa chủ đề "${topic.topic_title.slice(0, 45)}".`);
    } catch (err) {
      notify?.('error', extractApiError(err, 'Không thể xóa chủ đề khỏi ngân hàng.'));
    } finally {
      setBusyTopicId(null);
    }
  };

  const handleUploadBackdrop = async (file) => {
    if (!file) return;
    setUploadingBackdrop(true);
    try {
      const fd = new FormData();
      fd.append('sport_type', backdropSport);
      fd.append('file', file);
      const res = await apiClient.post('/api/admin/news/backdrops/upload', fd, {
        headers: { ...getAdminAuthHeaders(), 'Content-Type': 'multipart/form-data' },
        timeout: 30000,
      });
      if (res.data?.backdrop) {
        const added = normalizeBackdrop(res.data.backdrop);
        onBackdropsChange?.((prev) => [
          added,
          ...prev.filter((b) => !(b.sport_key === added.sport_key && b.filename === added.filename)),
        ]);
      } else {
        const listRes = await apiClient.get('/api/admin/news/backdrops', {
          headers: getAdminAuthHeaders(),
          timeout: 15000,
        });
        const items = Array.isArray(listRes.data?.backdrops) ? listRes.data.backdrops : [];
        onBackdropsChange?.(items.map((b, i) => normalizeBackdrop(b, i)));
      }
      notify?.('success', `📸 Đã nạp ảnh nền sân tự chủ cho bộ môn ${backdropSport}!`);
    } catch (err) {
      notify?.('error', extractApiError(err, 'Không thể tải ảnh nền sân lên Kho ảnh tự chủ.'));
    } finally {
      setUploadingBackdrop(false);
      if (backdropInputRef.current) backdropInputRef.current.value = '';
    }
  };

  const handleDeleteBackdrop = async (bd) => {
    const delKey = `${bd.sport_key}/${bd.filename}`;
    setDeletingBackdropKey(delKey);
    try {
      await apiClient.delete(
        `/api/admin/news/backdrops/${encodeURIComponent(bd.sport_key)}/${encodeURIComponent(bd.filename)}`,
        { headers: getAdminAuthHeaders(), timeout: 15000 }
      );
      onBackdropsChange?.((prev) =>
        prev.filter((item) => !(item.sport_key === bd.sport_key && item.filename === bd.filename))
      );
      notify?.('success', `🗑️ Đã xóa ảnh nền "${bd.filename}".`);
    } catch (err) {
      notify?.('error', extractApiError(err, 'Không thể xóa ảnh nền này.'));
    } finally {
      setDeletingBackdropKey('');
    }
  };

  return (
    <div className="space-y-5">
      {/* SECTION 1: AUTOPILOT SETTINGS */}
      <section className="rounded-2xl bg-[#0b121e] border border-slate-800/80 p-5 sm:p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div>
            <h3 className="text-base font-extrabold text-[#f8fafc] sporty-vi-heading m-0 flex items-center gap-2">
              <Bot size={17} className="text-emerald-400 shrink-0" />
              <span>1. Cấu Hình Autopilot Ngoài Giờ Cao Điểm</span>
            </h3>
            <p className="text-xs text-[#94a3b8] asn-muted mt-1 mb-0">
              Lịch chạy {VIETNAM_TZ} né cao điểm đặt sân, ngưỡng điểm chất lượng 5 tầng &amp; lưu trữ cuộn tròn (Rolling Archive).
            </p>
          </div>

          <button
            type="button"
            disabled={savingSettings}
            onClick={() => onSaveSettings?.()}
            className={`inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl text-xs font-extrabold border transition-all cursor-pointer shrink-0 disabled:opacity-50 ${
              hasUnsavedChanges
                ? 'bg-emerald-500/20 hover:bg-emerald-500/30 border-emerald-400/70 text-emerald-200 asn-emerald shadow-[0_0_16px_rgba(16,185,129,0.25)]'
                : 'bg-slate-800/90 hover:bg-slate-700 border-slate-600/80 text-slate-100'
            }`}
          >
            {savingSettings ? <Loader2 size={13} className="animate-spin" /> : <Save size={13} />}
            <span>Lưu cấu hình Autopilot</span>
            {hasUnsavedChanges && <span className="w-2 h-2 rounded-full bg-amber-400 animate-pulse" />}
          </button>
        </div>

        <div className="grid grid-cols-1 xl:grid-cols-12 gap-4 pt-3 border-t border-slate-800/80">
          <div className="xl:col-span-6 space-y-3.5">
            {/* Master Toggle with Explicit Dual-Mode Clarity */}
            <div className="rounded-xl bg-[#090d16]/90 border border-slate-800 p-3.5 space-y-2.5">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-xs font-extrabold text-[#f8fafc]">Tự động sáng tác &amp; tự xuất bản (auto_publish_enabled)</span>
                    <span className={`px-2 py-0.5 rounded text-[10px] font-black border ${settings.auto_publish_enabled ? 'bg-emerald-500/20 border-emerald-400/45 text-emerald-300 asn-emerald' : 'bg-amber-500/20 border-amber-400/50 text-amber-200 asn-amber'}`}>
                      {settings.auto_publish_enabled ? '🟢 BẬT — AUTOPILOT TỰ ĐĂNG' : '🛡️ TẮT — KIỂM DUYỆT TAY TUYỆT ĐỐI'}
                    </span>
                  </div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.auto_publish_enabled}
                  onClick={() => onSettingsChange?.({ ...settings, auto_publish_enabled: !settings.auto_publish_enabled })}
                  className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors cursor-pointer ${settings.auto_publish_enabled ? 'bg-emerald-500 border-emerald-400' : 'bg-amber-500/30 border-amber-400/65'}`}
                >
                  <span className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${settings.auto_publish_enabled ? 'translate-x-5' : 'translate-x-1'}`} />
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-[10.5px] leading-relaxed">
                <div className={`rounded-lg p-2.5 border ${settings.auto_publish_enabled ? 'bg-emerald-500/12 border-emerald-400/50' : 'bg-slate-900/60 border-slate-800 opacity-65'}`}>
                  <div className="font-extrabold text-emerald-300 asn-emerald">🟢 Khi BẬT (Autopilot):</div>
                  <p className="text-[#94a3b8] asn-muted m-0 mt-0.5">
                    AI Local tự sáng tác &amp; tự đăng thẳng <strong className="text-emerald-200 asn-emerald">PUBLISHED</strong> khi vượt Cổng 5 tầng (≥ {settings.min_auto_publish_score}/100).
                  </p>
                </div>
                <div className={`rounded-lg p-2.5 border ${!settings.auto_publish_enabled ? 'bg-amber-500/12 border-amber-400/55' : 'bg-slate-900/60 border-slate-800 opacity-65'}`}>
                  <div className="font-extrabold text-amber-300 asn-amber">🛡️ Khi TẮT (Kiểm duyệt tay tuyệt đối):</div>
                  <p className="text-[#94a3b8] asn-muted m-0 mt-0.5">
                    Không tự đăng nền; mọi bài AI soạn ra đều dừng ở <strong className="text-amber-200 asn-amber">DRAFT / NEEDS_REVIEW</strong>, chỉ hiển thị ra website sau khi Admin bấm <strong>"Duyệt đăng"</strong>.
                  </p>
                </div>
              </div>
            </div>

            {/* Score Slider 75..95 */}
            <div className="rounded-xl bg-[#090d16]/90 border border-slate-800 p-3.5 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <label htmlFor="nr-min-score" className="text-xs font-extrabold text-[#f8fafc] inline-flex items-center gap-1.5">
                  <ShieldCheck size={14} className="text-emerald-400" />
                  <span>Ngưỡng điểm tự đăng (min_auto_publish_score)</span>
                </label>
                <span className="px-2.5 py-0.5 rounded-full bg-emerald-500/20 border border-emerald-400/50 font-mono text-xs font-black text-emerald-200 asn-emerald">
                  ≥ {settings.min_auto_publish_score}/100
                </span>
              </div>
              <input id="nr-min-score" type="range" min={75} max={95} step={1} value={settings.min_auto_publish_score} onChange={(e) => onSettingsChange?.({ ...settings, min_auto_publish_score: Number(e.target.value) })} className="w-full accent-emerald-400 cursor-pointer" />
              <div className="flex justify-between text-[10px] font-mono text-[#94a3b8] asn-muted">
                <span>75</span>
                <span className="text-emerald-300 asn-emerald font-bold">85 (Mặc định)</span>
                <span>95</span>
              </div>
            </div>

            {/* Model + Per Run + Max Active + Balance 5 Sports */}
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 rounded-xl bg-[#090d16]/90 border border-slate-800 p-3.5">
              <div className="sm:col-span-2">
                <div className="flex items-center justify-between mb-1">
                  <label htmlFor="nr-cfg-model" className="text-[11px] font-bold text-[#94a3b8] asn-muted inline-flex items-center gap-1">
                    <Cpu size={12} className="text-cyan-400" /> Model Ollama (article_model)
                  </label>
                  <span className={`text-[10px] font-extrabold ${ollamaOnline === true ? 'text-emerald-300 asn-emerald' : ollamaOnline === false ? 'text-rose-300 asn-rose' : 'text-slate-400 asn-muted'}`}>
                    {ollamaOnline === true ? '🟢 Ollama Online' : ollamaOnline === false ? '🔴 Offline' : '⏳ ...'}
                  </span>
                </div>
                <select id="nr-cfg-model" value={settings.article_model} onChange={(e) => onSettingsChange?.({ ...settings, article_model: e.target.value })} className="w-full rounded-lg bg-slate-900 border border-slate-700 px-3 py-2 text-xs font-mono text-[#f8fafc]">
                  {modelOptions.map((m) => <option key={m.name} value={m.name}>{m.name}{m.size_gb ? ` (${Number(m.size_gb).toFixed(1)} GB)` : ''}</option>)}
                </select>
              </div>

              <div>
                <label htmlFor="nr-per-run" className="block text-[11px] font-bold text-[#94a3b8] asn-muted mb-1">Số bài / đợt (1–3)</label>
                <input id="nr-per-run" type="number" min={1} max={3} value={settings.articles_per_run} onChange={(e) => onSettingsChange?.({ ...settings, articles_per_run: Math.min(3, Math.max(1, Number(e.target.value) || 1)) })} className="w-full rounded-lg bg-slate-900 border border-slate-700 px-3 py-1.5 text-xs font-mono font-bold text-[#f8fafc]" />
              </div>

              <div>
                <label htmlFor="nr-max-active" className="block text-[11px] font-bold text-[#94a3b8] asn-muted mb-1">Mốc Rolling Archive (mặc định 40)</label>
                <input id="nr-max-active" type="number" min={10} max={200} value={settings.max_active_articles} onChange={(e) => onSettingsChange?.({ ...settings, max_active_articles: Math.min(200, Math.max(10, Number(e.target.value) || 40)) })} className="w-full rounded-lg bg-slate-900 border border-slate-700 px-3 py-1.5 text-xs font-mono font-bold text-[#f8fafc]" />
              </div>

              <div className="sm:col-span-2 flex items-center justify-between gap-3 pt-2 border-t border-slate-800/80">
                <div>
                  <div className="text-xs font-extrabold text-[#f8fafc]">⚖️ Cân bằng 5 bộ môn (balance_five_sports)</div>
                  <div className="text-[10.5px] text-[#94a3b8] asn-muted">Tự ưu tiên môn có ít bài nhất trong 7 ngày gần đây</div>
                </div>
                <button
                  type="button"
                  role="switch"
                  aria-checked={settings.balance_five_sports}
                  onClick={() => onSettingsChange?.({ ...settings, balance_five_sports: !settings.balance_five_sports })}
                  className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full border transition-colors cursor-pointer ${settings.balance_five_sports ? 'bg-emerald-500 border-emerald-400' : 'bg-slate-800 border-slate-600'}`}
                >
                  <span className={`inline-block h-4 w-4 transform rounded-full bg-white shadow transition-transform ${settings.balance_five_sports ? 'translate-x-5' : 'translate-x-1'}`} />
                </button>
              </div>
            </div>
          </div>

          {/* Right: Off-Peak Hours Grid */}
          <div className="xl:col-span-6 rounded-xl bg-[#090d16]/90 border border-slate-800 p-3.5 flex flex-col justify-between gap-3">
            <div className="space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <span className="text-xs font-extrabold text-[#f8fafc] inline-flex items-center gap-1.5">
                  <Clock size={14} className="text-emerald-400" /> Khung giờ thấp điểm (publish_hours_csv)
                </span>
                <div className="flex flex-wrap gap-1">
                  {OFFPEAK_PRESETS.map((p) => (
                    <button key={p.label} type="button" onClick={() => onSettingsChange?.({ ...settings, publish_hours_csv: p.hours, publish_minute: p.minute })} className="px-2 py-1 rounded-md bg-slate-900 hover:bg-slate-800 border border-slate-700 text-[10px] font-bold text-slate-300 cursor-pointer">
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="grid grid-cols-6 sm:grid-cols-12 gap-1.5">
                {Array.from({ length: 24 }, (_, hour) => {
                  const active = selectedHours.includes(hour);
                  const isPeak = hour === 12 || hour === 18 || hour === 19;
                  return (
                    <button key={hour} type="button" onClick={() => toggleHour(hour)} className={`py-1.5 rounded-lg font-mono text-[11px] font-extrabold border cursor-pointer ${active ? 'bg-emerald-500/25 border-emerald-400/70 text-emerald-200 asn-emerald' : isPeak ? 'bg-rose-950/35 border-rose-500/30 text-rose-300/75' : 'bg-slate-900/75 border-slate-800 text-slate-400 hover:text-white'}`}>
                      {pad2(hour)}h
                    </button>
                  );
                })}
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label htmlFor="nr-hours-csv" className="block text-[10.5px] font-bold text-[#94a3b8] asn-muted mb-1">Giờ chạy (mặc định 5,10,15)</label>
                  <input id="nr-hours-csv" type="text" value={settings.publish_hours_csv} onChange={(e) => onSettingsChange?.({ ...settings, publish_hours_csv: e.target.value })} className="w-full rounded-lg bg-slate-900 border border-slate-700 px-2.5 py-1.5 text-xs font-mono text-[#f8fafc]" />
                </div>
                <div>
                  <label htmlFor="nr-pub-min" className="block text-[10.5px] font-bold text-[#94a3b8] asn-muted mb-1">Phút (mặc định 30)</label>
                  <input id="nr-pub-min" type="number" min={0} max={59} value={settings.publish_minute} onChange={(e) => onSettingsChange?.({ ...settings, publish_minute: Math.min(59, Math.max(0, Number(e.target.value) || 0)) })} className="w-full rounded-lg bg-slate-900 border border-slate-700 px-2.5 py-1.5 text-xs font-mono text-[#f8fafc]" />
                </div>
              </div>
            </div>

            <div className="pt-3 border-t border-slate-800/80 flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] text-[#94a3b8] asn-muted">Lịch chạy:</span>
              {previewSlots.map((slot) => (
                <span key={slot} className="px-2 py-0.5 rounded-md bg-cyan-500/15 border border-cyan-400/40 font-mono text-[11px] font-extrabold text-cyan-200 asn-cyan">{slot}</span>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* STAGE 4: LOCAL FIXTURES DATA STORE (SYNC + MANUAL + CSV + UPCOMING 20) */}
      <section className="rounded-2xl bg-[#0b121e] border border-slate-800/80 p-5 sm:p-6 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-extrabold text-[#f8fafc] sporty-vi-heading m-0 flex items-center gap-2">
              <Calendar size={17} className="text-emerald-400 shrink-0" />
              <span>📅 Dữ liệu lịch thi đấu</span>
            </h3>
            <p className="text-xs text-[#94a3b8] asn-muted mt-1 mb-0">
              Kho lịch đấu &amp; kết quả lưu trực tiếp trên DB local (tự đồng bộ mỗi 6 giờ khi có mạng, hỗ trợ nhập tay &amp; Import CSV cho chế độ Offline).
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={loadingFixtures}
              onClick={() => void loadFixturesData(fixturesScope)}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-800/90 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-semibold cursor-pointer disabled:opacity-50"
            >
              <RefreshCw size={13} className={loadingFixtures ? 'animate-spin text-sky-400' : ''} />
              <span>Làm mới</span>
            </button>
            <button
              type="button"
              disabled={syncingFixtures}
              onClick={() => void handleSyncFixturesNow()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/60 text-emerald-200 asn-emerald text-xs font-extrabold cursor-pointer disabled:opacity-50"
            >
              {syncingFixtures ? <Loader2 size={13} className="animate-spin" /> : <RefreshCw size={13} />}
              <span>{syncingFixtures ? 'Đang đồng bộ…' : '🔄 Đồng bộ ngay'}</span>
            </button>
          </div>
        </div>

        {/* Sync Status + Per-Competition Counts + Last Error Warning */}
        <div className="rounded-xl bg-[#090d16]/85 border border-slate-800 p-3.5 space-y-2.5">
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-[#94a3b8] asn-muted">Đồng bộ gần nhất:</span>
              {fixturesStatus?.last_sync_at ? (
                <span className="font-mono font-bold text-slate-100">
                  {formatDateTime(fixturesStatus.last_sync_at)}{' '}
                  <span className="text-[#94a3b8] asn-muted font-sans font-normal">
                    ({formatRelativeTimeVN(fixturesStatus.last_sync_at)})
                  </span>
                </span>
              ) : (
                <span className="text-amber-300 asn-amber font-semibold">Chưa đồng bộ</span>
              )}
              {fixturesStatus?.is_stale && (
                <span className="px-2 py-0.5 rounded-full bg-amber-500/15 border border-amber-400/40 text-[10.5px] font-bold text-amber-200 asn-amber">
                  ⚠️ Dữ liệu đã cũ (&gt; 24h)
                </span>
              )}
            </div>
            <span className="text-[11px] font-mono text-slate-400 asn-muted">
              {(fixturesStatus?.per_competition || []).reduce(
                (acc, c) => acc + (Number(c?.fixtures_count) || 0),
                0
              )}{' '}
              trận trong DB
            </span>
          </div>

          {fixturesStatus?.last_error && (
            <div className="rounded-lg bg-amber-950/40 border border-amber-500/35 px-3 py-2 text-xs text-amber-200 asn-amber flex items-start gap-2">
              <AlertTriangle size={14} className="text-amber-400 shrink-0 mt-0.5" />
              <span>{describeFixtureSyncError(fixturesStatus.last_error)}</span>
            </div>
          )}

          {Array.isArray(fixturesStatus?.per_competition) && fixturesStatus.per_competition.length > 0 && (
            <div className="flex flex-wrap gap-1.5 pt-0.5">
              {fixturesStatus.per_competition.map((comp) => (
                <span
                  key={comp.competition}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#0f1726] border border-slate-800 text-[11px] text-slate-200"
                >
                  <span className="font-semibold">{comp.competition}</span>
                  <span className="px-1.5 py-0.2 rounded bg-emerald-500/15 text-emerald-300 asn-emerald font-mono font-bold text-[10px]">
                    {comp.fixtures_count}
                  </span>
                </span>
              ))}
            </div>
          )}
        </div>

        {/* Manual Add Form + CSV Import Row */}
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
          <form
            onSubmit={handleAddManualFixture}
            className="xl:col-span-8 rounded-xl bg-[#090d16]/85 border border-slate-800 p-4 space-y-3"
          >
            <div className="text-xs font-extrabold text-emerald-300 asn-emerald flex items-center gap-1.5">
              <Plus size={13} />
              <span>Thêm trận đấu thủ công</span>
            </div>

            <datalist id="nr-fixture-leagues">
              {FIXTURE_LEAGUE_SUGGESTIONS.map((lg) => (
                <option key={lg} value={lg} />
              ))}
            </datalist>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
              <select
                aria-label="Bộ môn trận đấu"
                value={fixtureForm.sport_type}
                onChange={(e) => setFixtureForm((p) => ({ ...p, sport_type: e.target.value }))}
                className="rounded-lg bg-[#0b121e] border border-slate-700 px-2.5 py-1.5 text-xs text-[#f8fafc]"
              >
                {CORE_FIVE_SPORTS.map((sp) => (
                  <option key={sp} value={sp}>
                    {sp}
                  </option>
                ))}
              </select>
              <input
                type="text"
                list="nr-fixture-leagues"
                value={fixtureForm.competition}
                onChange={(e) => setFixtureForm((p) => ({ ...p, competition: e.target.value }))}
                placeholder="Giải đấu (VD: Premier League)"
                className="rounded-lg bg-[#0b121e] border border-slate-700 px-2.5 py-1.5 text-xs text-[#f8fafc] placeholder:text-slate-500"
              />
              <input
                type="text"
                value={fixtureForm.home_team}
                onChange={(e) => setFixtureForm((p) => ({ ...p, home_team: e.target.value }))}
                placeholder="Đội nhà (VD: Liverpool)"
                className="rounded-lg bg-[#0b121e] border border-slate-700 px-2.5 py-1.5 text-xs text-[#f8fafc] placeholder:text-slate-500"
              />
              <input
                type="text"
                value={fixtureForm.away_team}
                onChange={(e) => setFixtureForm((p) => ({ ...p, away_team: e.target.value }))}
                placeholder="Đội khách (VD: Chelsea)"
                className="rounded-lg bg-[#0b121e] border border-slate-700 px-2.5 py-1.5 text-xs text-[#f8fafc] placeholder:text-slate-500"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-2.5 items-center">
              <input
                type="datetime-local"
                aria-label="Giờ thi đấu (VN)"
                value={fixtureForm.kickoff_local}
                onChange={(e) => setFixtureForm((p) => ({ ...p, kickoff_local: e.target.value }))}
                className="lg:col-span-4 rounded-lg bg-[#0b121e] border border-slate-700 px-2.5 py-1.5 text-xs font-mono text-[#f8fafc]"
              />
              <input
                type="text"
                value={fixtureForm.venue}
                onChange={(e) => setFixtureForm((p) => ({ ...p, venue: e.target.value }))}
                placeholder="Sân thi đấu (tùy chọn)"
                className="lg:col-span-3 rounded-lg bg-[#0b121e] border border-slate-700 px-2.5 py-1.5 text-xs text-[#f8fafc] placeholder:text-slate-500"
              />
              <select
                aria-label="Trạng thái trận đấu"
                value={fixtureForm.status}
                onChange={(e) => setFixtureForm((p) => ({ ...p, status: e.target.value }))}
                className="lg:col-span-2 rounded-lg bg-[#0b121e] border border-slate-700 px-2 py-1.5 text-xs text-[#f8fafc]"
              >
                <option value="UPCOMING">Sắp diễn ra</option>
                <option value="FINISHED">Đã kết thúc</option>
                <option value="LIVE">Đang đá</option>
              </select>
              <div className="lg:col-span-3 flex items-center gap-1.5">
                <input
                  type="number"
                  min={0}
                  max={99}
                  value={fixtureForm.home_score}
                  onChange={(e) => setFixtureForm((p) => ({ ...p, home_score: e.target.value }))}
                  placeholder="Nhà"
                  aria-label="Tỉ số đội nhà"
                  className="w-14 rounded-lg bg-[#0b121e] border border-slate-700 px-2 py-1.5 text-xs font-mono text-center text-[#f8fafc] placeholder:text-slate-500"
                />
                <span className="text-slate-500 font-bold">-</span>
                <input
                  type="number"
                  min={0}
                  max={99}
                  value={fixtureForm.away_score}
                  onChange={(e) => setFixtureForm((p) => ({ ...p, away_score: e.target.value }))}
                  placeholder="Khách"
                  aria-label="Tỉ số đội khách"
                  className="w-14 rounded-lg bg-[#0b121e] border border-slate-700 px-2 py-1.5 text-xs font-mono text-center text-[#f8fafc] placeholder:text-slate-500"
                />
                <button
                  type="submit"
                  disabled={savingFixture}
                  className="ml-auto inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/60 text-emerald-200 asn-emerald text-xs font-extrabold cursor-pointer disabled:opacity-50 shrink-0"
                >
                  {savingFixture ? <Loader2 size={12} className="animate-spin" /> : <Plus size={12} />}
                  <span>Lưu trận</span>
                </button>
              </div>
            </div>
          </form>

          {/* CSV Import Box */}
          <div className="xl:col-span-4 rounded-xl bg-[#090d16]/85 border border-slate-800 p-4 flex flex-col justify-between gap-3">
            <div className="space-y-1.5">
              <div className="text-xs font-extrabold text-sky-300 asn-sky flex items-center gap-1.5">
                <FileSpreadsheet size={13} />
                <span>Import CSV hàng loạt</span>
              </div>
              <p className="text-[11px] text-[#94a3b8] asn-muted m-0 leading-relaxed">
                Cột bắt buộc: <code className="text-slate-300">competition, home_team, away_team, kickoff_vn</code> (tùy chọn: <code className="text-slate-300">home_score, away_score, venue</code>). Tự động chuẩn hóa tên đội và từ chối mọi dòng chứa liên kết web.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <input
                ref={csvInputRef}
                type="file"
                accept=".csv,text/csv"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) void handleImportFixturesCsv(f);
                }}
              />
              <button
                type="button"
                disabled={importingCsv}
                onClick={() => csvInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-sky-500/20 hover:bg-sky-500/30 border border-sky-400/60 text-sky-200 asn-sky text-xs font-extrabold cursor-pointer disabled:opacity-50"
              >
                {importingCsv ? <Loader2 size={13} className="animate-spin" /> : <Upload size={13} />}
                <span>{importingCsv ? 'Đang nhập CSV…' : '📥 Import CSV'}</span>
              </button>
              <button
                type="button"
                onClick={handleDownloadSampleCsv}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-800/90 hover:bg-slate-700 border border-slate-700 text-slate-200 text-xs font-semibold cursor-pointer"
              >
                <Download size={13} />
                <span>Tải file mẫu</span>
              </button>
            </div>

            {csvImportResult && (
              <div className="rounded-lg bg-[#0b121e] border border-slate-700/80 p-2.5 text-[11px] space-y-1">
                <div className="flex items-center gap-2 text-emerald-300 asn-emerald font-semibold">
                  <span>+{csvImportResult.inserted} mới</span>
                  <span>•</span>
                  <span>{csvImportResult.updated} cập nhật</span>
                  {csvImportResult.errors.length > 0 && (
                    <>
                      <span>•</span>
                      <span className="text-rose-300 asn-rose">{csvImportResult.errors.length} lỗi</span>
                    </>
                  )}
                </div>
                {csvImportResult.errors.length > 0 && (
                  <ul className="m-0 pl-4 space-y-0.5 text-rose-300 asn-rose max-h-20 overflow-y-auto [scrollbar-width:thin]">
                    {csvImportResult.errors.slice(0, 6).map((errItem, idx) => (
                      <li key={idx}>
                        Dòng {errItem.row}: {errItem.message}
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            )}
          </div>
        </div>

        {/* Upcoming 20 Fixtures Table */}
        <div className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="text-xs font-bold text-slate-200">
              Danh sách 20 trận {fixturesScope === 'upcoming' ? 'sắp tới' : 'gần nhất'} ({fixturesList.length})
            </span>
            <div className="inline-flex rounded-lg bg-[#090d16] border border-slate-800 p-0.5 text-[11px]">
              {[
                { id: 'upcoming', label: 'Sắp tới' },
                { id: 'all', label: 'Tất cả' },
              ].map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setFixturesScope(tab.id)}
                  className={`px-2.5 py-1 rounded-md font-semibold cursor-pointer border-0 transition ${
                    fixturesScope === tab.id
                      ? 'bg-emerald-500/20 text-emerald-300 asn-emerald'
                      : 'bg-transparent text-slate-400 asn-muted hover:text-slate-200'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>
          </div>

          <div className="overflow-x-auto rounded-xl border border-slate-800/90 bg-[#090d16]/85 [scrollbar-width:thin]">
            <table className="w-full text-left border-collapse min-w-[820px] text-xs">
              <thead className="bg-slate-900/95 border-b border-slate-800 text-[10.5px] uppercase tracking-wider text-[#94a3b8]">
                <tr>
                  <th className="py-2.5 px-3">Giải đấu</th>
                  <th className="py-2.5 px-3">Trận đấu</th>
                  <th className="py-2.5 px-3">Giờ đá (VN)</th>
                  <th className="py-2.5 px-3">Sân</th>
                  <th className="py-2.5 px-3">Trạng thái</th>
                  <th className="py-2.5 px-3">Nguồn</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {fixturesList.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-7 text-center text-[#94a3b8] asn-muted">
                      {loadingFixtures
                        ? 'Đang tải danh sách lịch thi đấu…'
                        : 'Chưa có trận đấu nào trong DB local. Bấm "Đồng bộ ngay", nhập tay hoặc Import CSV ở trên.'}
                    </td>
                  </tr>
                ) : (
                  fixturesList.map((fx) => {
                    const hasScore = fx.home_score !== null && fx.away_score !== null;
                    const statusBadge =
                      fx.status === 'FINISHED'
                        ? 'bg-emerald-500/15 border-emerald-400/40 text-emerald-200 asn-emerald'
                        : fx.status === 'LIVE'
                          ? 'bg-rose-500/15 border-rose-400/40 text-rose-200 asn-rose'
                          : 'bg-sky-500/15 border-sky-400/40 text-sky-200 asn-sky';
                    const statusText =
                      fx.status === 'FINISHED'
                        ? 'Đã kết thúc'
                        : fx.status === 'LIVE'
                          ? 'Đang diễn ra'
                          : 'Sắp tới';
                    return (
                      <tr key={fx.id} className="hover:bg-white/[0.03]">
                        <td className="py-2 px-3 font-semibold text-slate-200">{fx.competition}</td>
                        <td className="py-2 px-3 text-slate-100 font-medium">
                          <span>{fx.home_team}</span>
                          <span className="mx-2 font-mono font-extrabold text-emerald-300 asn-emerald">
                            {hasScore ? `${fx.home_score} - ${fx.away_score}` : 'vs'}
                          </span>
                          <span>{fx.away_team}</span>
                        </td>
                        <td className="py-2 px-3 font-mono text-[11px] text-slate-300">
                          {formatFixtureKickoff(fx.kickoff_vn)}
                        </td>
                        <td className="py-2 px-3 text-slate-400 asn-muted">{fx.venue || '—'}</td>
                        <td className="py-2 px-3">
                          <span className={`inline-block px-2 py-0.5 rounded-md border text-[10.5px] font-bold ${statusBadge}`}>
                            {statusText}
                          </span>
                        </td>
                        <td className="py-2 px-3 text-[11px] text-slate-400 asn-muted">
                          {FIXTURE_DATA_SOURCE_LABELS[fx.data_source] || fx.data_source || '—'}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </div>
      </section>

      {/* SECTION 2: 60+ TOPIC BANK CRUD */}
      <section className="rounded-2xl bg-[#0b121e] border border-slate-800/80 p-5 sm:p-6 space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-extrabold text-[#f8fafc] sporty-vi-heading m-0 flex items-center gap-2">
              <ListTodo size={17} className="text-indigo-400 shrink-0" />
              <span>2. Ngân Hàng Chủ Đề Chuyên Sâu ({topics.length} chủ đề)</span>
            </h3>
            <p className="text-xs text-[#94a3b8] asn-muted mt-1 mb-0">
              Bắt buộc có <strong className="font-mono text-cyan-300 asn-cyan">verified_facts ≥ 30 ký tự</strong> giúp AI neo thông số luật chơi chuẩn xác, theo dõi <strong className="font-mono text-emerald-300 asn-emerald">cooldown_days</strong> &amp; <strong className="font-mono text-indigo-300 asn-indigo">times_used</strong>.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select aria-label="Lọc theo bộ môn" value={topicSportFilter} onChange={(e) => setTopicSportFilter(e.target.value)} className="rounded-xl bg-[#090d16] border border-slate-700 px-2.5 py-1.5 text-xs font-bold text-[#f8fafc]">
              <option value="ALL">Tất cả môn ({topics.length})</option>
              {SPORTS.map((sp) => <option key={sp} value={sp}>{SPORT_META[sp]?.icon || '🏅'} {sp}</option>)}
            </select>
            <select aria-label="Lọc theo chuyên mục" value={topicCategoryFilter} onChange={(e) => setTopicCategoryFilter(e.target.value)} className="rounded-xl bg-[#090d16] border border-slate-700 px-2.5 py-1.5 text-xs font-bold text-[#f8fafc]">
              <option value="ALL">Tất cả 6 chuyên mục</option>
              {EDITORIAL_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
            <div className="relative min-w-[190px]">
              <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 text-slate-400" />
              <input type="text" value={topicSearch} onChange={(e) => setTopicSearch(e.target.value)} placeholder="Tìm chủ đề..." className="w-full rounded-xl bg-[#090d16] border border-slate-700 pl-8 pr-3 py-1.5 text-xs text-[#f8fafc] placeholder:text-slate-500" />
            </div>
          </div>
        </div>

        {/* Add Topic Form */}
        <form onSubmit={(e) => void handleAddTopic(e)} className="rounded-xl bg-[#090d16]/90 border border-slate-800 p-3.5 space-y-3">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-12 gap-2.5">
            <div className="lg:col-span-2">
              <label htmlFor="nt-sport" className="block text-[10.5px] font-bold text-[#94a3b8] asn-muted mb-1">Bộ môn</label>
              <select id="nt-sport" value={newTopic.sport_type} onChange={(e) => setNewTopic((p) => ({ ...p, sport_type: e.target.value }))} className="w-full rounded-lg bg-slate-900 border border-slate-700 px-2.5 py-1.5 text-xs text-[#f8fafc]">
                {SPORTS.map((sp) => <option key={sp} value={sp}>{sp}</option>)}
              </select>
            </div>
            <div className="lg:col-span-3">
              <label htmlFor="nt-cat" className="block text-[10.5px] font-bold text-[#94a3b8] asn-muted mb-1">Chuyên mục</label>
              <select id="nt-cat" value={newTopic.category} onChange={(e) => setNewTopic((p) => ({ ...p, category: e.target.value }))} className="w-full rounded-lg bg-slate-900 border border-slate-700 px-2.5 py-1.5 text-xs text-[#f8fafc]">
                {EDITORIAL_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
              </select>
            </div>
            <div className="lg:col-span-4">
              <label htmlFor="nt-title" className="block text-[10.5px] font-bold text-[#94a3b8] asn-muted mb-1">Tên chủ đề mới (*)</label>
              <input id="nt-title" type="text" value={newTopic.topic_title} onChange={(e) => setNewTopic((p) => ({ ...p, topic_title: e.target.value }))} placeholder="VD: Luật giao cầu chuẩn BWF trong Cầu lông đôi" className="w-full rounded-lg bg-slate-900 border border-slate-700 px-2.5 py-1.5 text-xs text-[#f8fafc] placeholder:text-slate-500" />
            </div>
            <div className="lg:col-span-1">
              <label htmlFor="nt-prio" className="block text-[10.5px] font-bold text-[#94a3b8] asn-muted mb-1">Ưu tiên</label>
              <input id="nt-prio" type="number" min={1} max={100} value={newTopic.priority} onChange={(e) => setNewTopic((p) => ({ ...p, priority: Number(e.target.value) || 50 }))} className="w-full rounded-lg bg-slate-900 border border-slate-700 px-2 py-1.5 text-xs font-mono text-center text-[#f8fafc]" />
            </div>
            <div className="lg:col-span-2">
              <label htmlFor="nt-cool" className="block text-[10.5px] font-bold text-[#94a3b8] asn-muted mb-1">Nghỉ lặp (ngày)</label>
              <input id="nt-cool" type="number" min={1} max={180} value={newTopic.cooldown_days} onChange={(e) => setNewTopic((p) => ({ ...p, cooldown_days: Number(e.target.value) || 30 }))} className="w-full rounded-lg bg-slate-900 border border-slate-700 px-2 py-1.5 text-xs font-mono text-center text-[#f8fafc]" />
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-2.5 items-end">
            <div className="lg:col-span-7">
              <div className="flex items-center justify-between mb-1">
                <label htmlFor="nt-facts" className="text-[10.5px] font-bold text-cyan-300 asn-cyan">
                  Dữ kiện chuẩn bắt buộc (verified_facts ≥ 30 ký tự) (*)
                </label>
                <span className={`font-mono text-[10px] font-bold ${newFactsLen >= 30 ? 'text-emerald-300 asn-emerald' : 'text-amber-300 asn-amber'}`}>
                  {newFactsLen}/30 ký tự
                </span>
              </div>
              <textarea id="nt-facts" rows={2} value={newTopic.verified_facts} onChange={(e) => setNewTopic((p) => ({ ...p, verified_facts: e.target.value }))} placeholder="- Lưới cầu lông cao 1,524m ở giữa sân và 1,55m ở hai cột biên&#10;- Toàn bộ quả cầu khi giao phải thấp hơn 1,15m theo luật BWF" className="w-full rounded-lg bg-slate-900 border border-slate-700 px-2.5 py-1.5 text-xs text-[#f8fafc] placeholder:text-slate-500" />
            </div>
            <div className="lg:col-span-3">
              <label htmlFor="nt-tone" className="block text-[10.5px] font-bold text-[#94a3b8] asn-muted mb-1">Giọng văn mục tiêu</label>
              <select id="nt-tone" value={newTopic.target_tone} onChange={(e) => setNewTopic((p) => ({ ...p, target_tone: e.target.value }))} className="w-full rounded-lg bg-slate-900 border border-slate-700 px-2.5 py-2 text-xs text-[#f8fafc]">
                {TONE_OPTIONS.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
              </select>
            </div>
            <div className="lg:col-span-2">
              <button type="submit" disabled={addingTopic || newTopic.topic_title.trim().length < 5 || newFactsLen < 30} className="w-full inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl bg-emerald-500/20 hover:bg-emerald-500/30 border border-emerald-400/60 text-emerald-200 asn-emerald text-xs font-extrabold cursor-pointer disabled:opacity-45">
                {addingTopic ? <Loader2 size={13} className="animate-spin" /> : <Plus size={13} />}
                <span>Thêm chủ đề</span>
              </button>
            </div>
          </div>
        </form>

        {/* Topics Table */}
        <div className="overflow-x-auto max-h-[400px] overflow-y-auto rounded-xl border border-slate-800/90 bg-[#090d16]/85 [scrollbar-width:thin]">
          <table className="w-full text-left border-collapse min-w-[960px] text-xs">
            <thead className="sticky top-0 z-10 bg-slate-900 border-b border-slate-800 text-[10.5px] uppercase tracking-wider text-[#94a3b8]">
              <tr>
                <th className="py-2.5 px-3 w-[160px]">Bộ môn &amp; Chuyên mục</th>
                <th className="py-2.5 px-3">Chủ đề &amp; Dữ kiện verified_facts</th>
                <th className="py-2.5 px-3 w-[110px] text-center">Nghỉ / Đã dùng</th>
                <th className="py-2.5 px-3 w-[115px]">Kích hoạt</th>
                <th className="py-2.5 px-3 w-[220px] text-right">Thao tác</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {filteredTopics.length === 0 ? (
                <tr><td colSpan={5} className="py-8 text-center text-[#94a3b8] asn-muted">Không có chủ đề phù hợp bộ lọc.</td></tr>
              ) : (
                filteredTopics.map((topic) => {
                  const spMeta = SPORT_META[topic.sport_type] || SPORT_META['Thể thao chung'];
                  const isBusy = busyTopicId === topic.id;
                  const isEditing = editingTopicId === topic.id && editTopicDraft;

                  if (isEditing) {
                    const editFactsLen = editTopicDraft.verified_facts.trim().length;
                    return (
                      <tr key={topic.id} className="bg-indigo-500/[0.08]">
                        <td colSpan={5} className="p-3 space-y-2">
                          <div className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                            <select value={editTopicDraft.sport_type} onChange={(e) => setEditTopicDraft((p) => ({ ...p, sport_type: e.target.value }))} className="sm:col-span-2 rounded-lg bg-slate-900 border border-slate-700 px-2 py-1.5 text-xs text-[#f8fafc]">
                              {SPORTS.map((sp) => <option key={sp} value={sp}>{sp}</option>)}
                            </select>
                            <select value={editTopicDraft.category} onChange={(e) => setEditTopicDraft((p) => ({ ...p, category: e.target.value }))} className="sm:col-span-3 rounded-lg bg-slate-900 border border-slate-700 px-2 py-1.5 text-xs text-[#f8fafc]">
                              {EDITORIAL_CATEGORIES.map((c) => <option key={c} value={c}>{c}</option>)}
                            </select>
                            <input type="text" value={editTopicDraft.topic_title} onChange={(e) => setEditTopicDraft((p) => ({ ...p, topic_title: e.target.value }))} className="sm:col-span-5 rounded-lg bg-slate-900 border border-slate-700 px-2.5 py-1.5 text-xs font-bold text-[#f8fafc]" />
                            <input type="number" min={1} max={180} value={editTopicDraft.cooldown_days} onChange={(e) => setEditTopicDraft((p) => ({ ...p, cooldown_days: Number(e.target.value) || 30 }))} title="cooldown_days" className="sm:col-span-2 rounded-lg bg-slate-900 border border-slate-700 px-2 py-1.5 text-xs font-mono text-center text-[#f8fafc]" />
                          </div>
                          <textarea rows={2} value={editTopicDraft.verified_facts} onChange={(e) => setEditTopicDraft((p) => ({ ...p, verified_facts: e.target.value }))} className="w-full rounded-lg bg-slate-900 border border-cyan-500/45 px-2.5 py-1.5 text-xs text-[#f8fafc]" />
                          <div className="flex items-center justify-between">
                            <span className={`font-mono text-[10.5px] font-bold ${editFactsLen >= 30 ? 'text-emerald-300 asn-emerald' : 'text-amber-300 asn-amber'}`}>verified_facts: {editFactsLen}/30 ký tự tối thiểu</span>
                            <div className="flex gap-2">
                              <button type="button" onClick={() => { setEditingTopicId(null); setEditTopicDraft(null); }} className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-800 text-slate-300 text-xs font-bold cursor-pointer"><X size={12} /> Hủy</button>
                              <button type="button" disabled={isBusy || editFactsLen < 30} onClick={() => void handleSaveTopicEdit(topic.id)} className="inline-flex items-center gap-1 px-3 py-1 rounded-lg bg-emerald-500/25 border border-emerald-400/60 text-emerald-200 asn-emerald text-xs font-extrabold cursor-pointer disabled:opacity-45"><Check size={12} /> Lưu</button>
                            </div>
                          </div>
                        </td>
                      </tr>
                    );
                  }

                  return (
                    <tr key={topic.id} className="hover:bg-white/[0.03]">
                      <td className="py-2.5 px-3 align-top">
                        <div className="flex flex-col items-start gap-1">
                          <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[10.5px] font-bold ${spMeta.badge}`}>
                            {spMeta.icon} {topic.sport_type}
                          </span>
                          <span className="text-[10px] font-semibold text-slate-300">{topic.category}</span>
                        </div>
                      </td>
                      <td className="py-2.5 px-3 align-top space-y-1">
                        <div className="font-bold text-[#f8fafc]">{topic.topic_title}</div>
                        {topic.verified_facts && <div className="text-[10.5px] text-cyan-200/90 asn-cyan line-clamp-2 whitespace-pre-line">✓ {topic.verified_facts}</div>}
                      </td>
                      <td className="py-2.5 px-3 align-top text-center font-mono">
                        <div className="text-emerald-300 asn-emerald font-bold">{topic.cooldown_days} ngày</div>
                        <div className="text-[10px] text-[#94a3b8] asn-muted">Đã dùng: {topic.times_used}×</div>
                      </td>
                      <td className="py-2.5 px-3 align-top">
                        <span className={`inline-flex px-2 py-0.5 rounded-full border text-[10.5px] font-extrabold ${topic.is_active ? 'bg-emerald-500/15 border-emerald-400/40 text-emerald-300 asn-emerald' : 'bg-slate-800 border-slate-600 text-slate-300 asn-muted'}`}>
                          {topic.is_active ? '🟢 Đang bật' : '⏸️ Tạm tắt'}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 align-top text-right">
                        <div className="inline-flex items-center justify-end gap-1">
                          <button type="button" disabled={isBusy} onClick={() => onComposeFromTopic?.(topic)} className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-emerald-500/15 hover:bg-emerald-500/25 border border-emerald-400/45 text-emerald-200 asn-emerald text-[10.5px] font-bold cursor-pointer">
                            <PenTool size={11} /> Viết
                          </button>
                          <button type="button" disabled={isBusy} onClick={() => { setEditingTopicId(topic.id); setEditTopicDraft({ ...topic }); }} title="Sửa chủ đề" className="p-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-indigo-300 asn-indigo cursor-pointer"><Edit3 size={11} /></button>
                          <button type="button" disabled={isBusy} onClick={() => void handleToggleTopicActive(topic)} title={topic.is_active ? 'Tạm dừng' : 'Bật lại'} className="p-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 border border-slate-700 text-cyan-300 asn-cyan cursor-pointer">
                            {topic.is_active ? <Pause size={11} /> : <Play size={11} />}
                          </button>
                          <button type="button" disabled={isBusy} onClick={() => void handleDeleteTopic(topic)} title="Xóa chủ đề" className="p-1.5 rounded-lg bg-rose-500/10 hover:bg-rose-500/25 border border-rose-500/35 text-rose-300 asn-rose cursor-pointer"><Trash2 size={11} /></button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </section>

      {/* SECTION 3: OWNED COURT BACKDROPS */}
      <section className="rounded-2xl bg-[#0b121e] border border-slate-800/80 p-5 sm:p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <div>
            <h3 className="text-base font-extrabold text-[#f8fafc] sporty-vi-heading m-0 flex items-center gap-2">
              <ImageIcon size={17} className="text-cyan-400 shrink-0" />
              <span>3. Kho Ảnh Nền Sân Tự Chủ ({backdrops.length} ảnh)</span>
            </h3>
            <p className="text-xs text-[#94a3b8] asn-muted mt-1 mb-0">
              Nạp ảnh chụp cụm sân sở hữu của SPORTY theo từng bộ môn — bộ Pillow WebP sẽ tự phối ghép làm nền bìa tạp chí sạch bản quyền 100%.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <select aria-label="Bộ môn ảnh nền" value={backdropSport} onChange={(e) => setBackdropSport(e.target.value)} className="rounded-xl bg-[#090d16] border border-slate-700 px-3 py-2 text-xs font-bold text-[#f8fafc]">
              {CORE_FIVE_SPORTS.map((sp) => <option key={sp} value={sp}>{SPORT_META[sp]?.icon || '🏅'} {sp}</option>)}
            </select>
            <input ref={backdropInputRef} type="file" accept="image/webp,image/png,image/jpeg" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) void handleUploadBackdrop(f); }} />
            <button type="button" disabled={uploadingBackdrop} onClick={() => backdropInputRef.current?.click()} className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-cyan-500/20 hover:bg-cyan-500/30 border border-cyan-400/60 text-cyan-200 asn-cyan text-xs font-extrabold cursor-pointer disabled:opacity-50">
              {uploadingBackdrop ? <Loader2 size={13} className="animate-spin" /> : <Upload size={13} />}
              <span>📤 Tải ảnh nền sân lên</span>
            </button>
          </div>
        </div>

        {backdrops.length === 0 ? (
          <div className="rounded-xl bg-[#090d16]/85 border border-dashed border-slate-700 p-6 text-center text-xs text-[#94a3b8] asn-muted">
            Chưa có ảnh nền sân tải riêng — hệ thống đang dùng đồ họa mặt sân vector 1200×630 WebP mặc định.
          </div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
            {backdrops.map((bd) => {
              const spMeta = SPORT_META[bd.sport_type] || SPORT_META['Thể thao chung'];
              const delKey = `${bd.sport_key}/${bd.filename}`;
              const isDel = deletingBackdropKey === delKey;
              return (
                <div key={delKey} className="rounded-xl overflow-hidden bg-[#090d16] border border-slate-800 flex flex-col">
                  <div className="aspect-video bg-slate-900 overflow-hidden">
                    <img src={resolveNewsThumbnailUrl(bd.url, bd.sport_type)} alt={bd.filename} loading="lazy" referrerPolicy="no-referrer" className="w-full h-full object-cover" />
                  </div>
                  <div className="p-2.5 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="text-[11px] font-semibold text-slate-100 truncate py-1">{spMeta.icon} {bd.sport_type}</div>
                      <div className="text-[10px] font-mono text-slate-400 asn-muted truncate">
                        {bd.width && bd.height ? `${bd.width}×${bd.height}` : bd.filename}{bd.size_kb ? ` • ${bd.size_kb}KB` : ''}
                      </div>
                    </div>
                    <button type="button" disabled={isDel} onClick={() => void handleDeleteBackdrop(bd)} title="Xóa ảnh nền" className="p-1.5 rounded-lg bg-rose-500/10 hover:bg-rose-500/25 border border-rose-500/35 text-rose-300 asn-rose cursor-pointer shrink-0">
                      {isDel ? <Loader2 size={11} className="animate-spin" /> : <Trash2 size={11} />}
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </section>

      {/* SECTION 4: PUBLISH LOGS TABLE */}
      <section className="rounded-2xl bg-[#0b121e] border border-slate-800/80 p-5 sm:p-6 space-y-3.5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h3 className="text-base font-extrabold text-[#f8fafc] sporty-vi-heading m-0 flex items-center gap-2">
              <History size={17} className="text-emerald-400 shrink-0" />
              <span>4. Nhật Ký Xuất Bản AI (Publish Logs)</span>
            </h3>
            <p className="text-xs text-[#94a3b8] asn-muted mt-1 mb-0">
              Minh bạch từng phiên xuất bản: số bài thử nghiệm, tự đăng, chờ rà soát, chặn trùng ngữ nghĩa, lưu trữ hết hạn, điểm QA TB &amp; đỉnh VRAM.
            </p>
          </div>
          <span className="text-xs font-mono font-bold text-[#94a3b8] asn-muted">{publishLogs.length} phiên gần nhất</span>
        </div>

        <div className="overflow-x-auto rounded-xl border border-slate-800/90 bg-[#090d16]/85 [scrollbar-width:thin]">
          <table className="w-full text-left border-collapse min-w-[1080px] text-xs">
            <thead className="bg-slate-900/95 border-b border-slate-800 text-[10.5px] uppercase tracking-wider text-[#94a3b8]">
              <tr>
                <th className="py-2.5 px-3">Mã phiên (run_code)</th>
                <th className="py-2.5 px-3">Nguồn chạy</th>
                <th className="py-2.5 px-3 text-right">Thử tạo</th>
                <th className="py-2.5 px-3 text-right">Tự đăng</th>
                <th className="py-2.5 px-3 text-right">Chờ rà soát</th>
                <th className="py-2.5 px-3 text-right">Chặn trùng</th>
                <th className="py-2.5 px-3 text-right">Hết hạn</th>
                <th className="py-2.5 px-3 text-right">QA TB</th>
                <th className="py-2.5 px-3 text-right">Đỉnh VRAM</th>
                <th className="py-2.5 px-3 text-right">Độ trễ</th>
                <th className="py-2.5 px-3">Trạng thái</th>
                <th className="py-2.5 px-3 text-right">Thời điểm</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {publishLogs.length === 0 ? (
                <tr><td colSpan={12} className="py-8 text-center text-[#94a3b8] asn-muted">Chưa có nhật ký xuất bản AI nào.</td></tr>
              ) : (
                publishLogs.map((log) => (
                  <tr key={log.id} className="hover:bg-white/[0.03]">
                    <td className="py-2.5 px-3 font-mono text-[11px] font-bold text-indigo-200 asn-indigo">{log.run_code}</td>
                    <td className="py-2.5 px-3">{renderPublishTriggerBadge(log.trigger_source)}</td>
                    <td className="py-2.5 px-3 text-right font-mono text-slate-200">{log.attempted_count}</td>
                    <td className="py-2.5 px-3 text-right font-mono font-extrabold text-emerald-300 asn-emerald">+{log.auto_published_count}</td>
                    <td className="py-2.5 px-3 text-right font-mono font-bold text-amber-300 asn-amber">{log.needs_review_count}</td>
                    <td className="py-2.5 px-3 text-right font-mono text-slate-300">{log.dedup_rejected_count}</td>
                    <td className="py-2.5 px-3 text-right font-mono text-cyan-300 asn-cyan">{log.expired_archived_count}</td>
                    <td className="py-2.5 px-3 text-right font-mono font-bold text-slate-100">{log.avg_quality_score !== null ? `${log.avg_quality_score}/100` : '—'}</td>
                    <td className="py-2.5 px-3 text-right font-mono text-[11px] text-cyan-200 asn-cyan">{log.peak_vram_mb > 0 ? `${log.peak_vram_mb} MB` : '—'}</td>
                    <td className="py-2.5 px-3 text-right font-mono text-[11px] text-slate-300">{formatDurationMs(log.duration_ms)}</td>
                    <td className="py-2.5 px-3">
                      {renderLogStatusBadge(log.status)}
                      {log.error_message && <div className="text-[10px] text-rose-300 asn-rose max-w-[150px] truncate" title={log.error_message}>{log.error_message}</div>}
                    </td>
                    <td className="py-2.5 px-3 text-right">
                      <div className="font-mono text-[11px] text-slate-200">{formatDateTime(log.created_at)}</div>
                      <div className="text-[10px] text-[#94a3b8] asn-muted">{formatRelativeTimeVN(log.created_at)}</div>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
