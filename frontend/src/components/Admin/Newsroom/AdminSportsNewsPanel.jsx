import React, { useState, useEffect, useCallback, useMemo } from 'react';
import {
  User,
  RefreshCw,
  CheckCircle2,
  XCircle,
  X,
} from 'lucide-react';
import apiClient from '../../../services/apiClient';
import {
  VIETNAM_TZ,
  AI_GENERATION_TIMEOUT_MS,
  DEFAULT_NEWSROOM_SETTINGS,
  NEWSROOM_LIGHT_MODE_CSS,
  getAdminAuthHeaders,
  extractApiError,
  parseScheduleHours,
  formatDurationMs,
  parseBatchResultBanner,
  normalizeSettings,
  normalizeArticle,
  normalizeTopic,
  normalizeInternalEvent,
  normalizePublishLog,
  normalizeBackdrop,
} from './newsroomShared';
import NewsroomComposerTab from './NewsroomComposerTab';
import NewsroomArticlesTab from './NewsroomArticlesTab';
import NewsroomEditorModal from './NewsroomEditorModal';
import NewsroomAutopilotSettingsTab from './NewsroomAutopilotSettingsTab';

export default function AdminSportsNewsPanel({ onToast } = {}) {
  const [activeTab, setActiveTab] = useState('composer');
  const [articleStatusFilter, setArticleStatusFilter] = useState('ALL');
  const [settings, setSettings] = useState(DEFAULT_NEWSROOM_SETTINGS);
  const [savedSnapshot, setSavedSnapshot] = useState(DEFAULT_NEWSROOM_SETTINGS);
  const [scheduler, setScheduler] = useState({
    running: false,
    next_run_at: null,
    timezone: VIETNAM_TZ,
  });
  const [stats, setStats] = useState({});
  const [articles, setArticles] = useState([]);
  const [topics, setTopics] = useState([]);
  const [backdrops, setBackdrops] = useState([]);
  const [publishLogs, setPublishLogs] = useState([]);
  const [internalEvents, setInternalEvents] = useState([]);
  const [weeklyDigest, setWeeklyDigest] = useState(null);
  const [ollamaModels, setOllamaModels] = useState([]);
  const [ollamaOnline, setOllamaOnline] = useState(null);
  const [defaultModel, setDefaultModel] = useState('sporty-editorial-writer:latest');
  const [loading, setLoading] = useState(true);
  const [loadingEvents, setLoadingEvents] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);
  const [runningBatch, setRunningBatch] = useState(false);
  const [batchBanner, setBatchBanner] = useState(null);
  const [busyArticleId, setBusyArticleId] = useState(null);
  const [editingArticle, setEditingArticle] = useState(null);
  const [editorArticle, setEditorArticle] = useState(null);
  const [thumbVersionMap, setThumbVersionMap] = useState({});
  const [prefillTopic, setPrefillTopic] = useState(null);

  const notify = useCallback(
    (type, msg) => {
      if (typeof onToast === 'function') onToast(type, msg);
    },
    [onToast]
  );

  const fetchNewsroomData = useCallback(
    async ({ silent = false, preserveSettings = false } = {}) => {
      if (!silent) setLoading(true);
      const headers = getAdminAuthHeaders();
      try {
        const [ovRes, artRes, topRes, bdRes, logRes] = await Promise.all([
          apiClient.get('/api/admin/news/overview', { headers, timeout: 20000 }),
          apiClient.get('/api/admin/news/articles', { headers, params: { limit: 100 }, timeout: 20000 }),
          apiClient.get('/api/admin/news/topics', { headers, timeout: 15000 }).catch(() => ({ data: {} })),
          apiClient.get('/api/admin/news/backdrops', { headers, timeout: 15000 }).catch(() => ({ data: {} })),
          apiClient
            .get('/api/admin/news/publish-logs', { headers, params: { limit: 25 }, timeout: 15000 })
            .catch(() => ({ data: {} })),
        ]);
        const ov = ovRes.data || {};
        const nextCfg = normalizeSettings(ov.settings);
        setSavedSnapshot(nextCfg);
        if (!preserveSettings) setSettings(nextCfg);
        const sch = ov.scheduler || {};
        setScheduler({
          running: Boolean(sch.running ?? sch.is_running ?? false),
          next_run_at: sch.next_scheduled_run_at ?? sch.next_run_at ?? null,
          timezone: String(sch.timezone ?? VIETNAM_TZ),
        });
        if (ov.stats) setStats(ov.stats);
        setArticles((artRes.data?.items || artRes.data?.articles || []).map(normalizeArticle));
        if (Array.isArray(topRes.data?.topics)) setTopics(topRes.data.topics.map(normalizeTopic));
        if (Array.isArray(bdRes.data?.backdrops)) {
          setBackdrops(bdRes.data.backdrops.map((b, i) => normalizeBackdrop(b, i)));
        }
        setPublishLogs(
          (logRes.data?.publish_logs || ov.publish_logs || []).map((l, i) => normalizePublishLog(l, i))
        );
      } catch (err) {
        if (!silent) {
          notify('error', extractApiError(err, 'Không thể tải dữ liệu Tòa soạn SPORTY.'));
        }
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [notify]
  );

  const fetchContextSources = useCallback(async ({ silent = false } = {}) => {
    if (!silent) setLoadingEvents(true);
    const headers = getAdminAuthHeaders();
    try {
      let res;
      try {
        res = await apiClient.get('/api/admin/news/context-sources', { headers, timeout: 20000 });
      } catch {
        res = await apiClient.get('/api/admin/news/internal-events', { headers, timeout: 20000 });
      }
      const d = res.data || {};
      setInternalEvents(
        Array.isArray(d.events) ? d.events.map((ev, i) => normalizeInternalEvent(ev, i)) : []
      );
      setWeeklyDigest(d.weekly_digest ? normalizeInternalEvent(d.weekly_digest, 999) : null);
      if (Array.isArray(d.topics) && d.topics.length > 0) {
        setTopics(d.topics.map(normalizeTopic));
      }
      const models = (Array.isArray(d.ollama_models) ? d.ollama_models : [])
        .map((m) =>
          typeof m === 'string'
            ? { name: m, size_gb: null }
            : { name: String(m?.name || '').trim(), size_gb: m?.size_gb ?? null }
        )
        .filter((m) => m.name);
      setOllamaModels(models);
      if (d.default_model) setDefaultModel(String(d.default_model));
      setOllamaOnline(typeof d.ollama_online === 'boolean' ? d.ollama_online : models.length > 0);
    } catch {
      setOllamaOnline(false);
    } finally {
      if (!silent) setLoadingEvents(false);
    }
  }, []);

  useEffect(() => {
    void fetchNewsroomData();
    void fetchContextSources();
  }, [fetchNewsroomData, fetchContextSources]);

  const modelOptions = useMemo(() => {
    const map = new Map();
    for (const m of ollamaModels) if (m.name) map.set(m.name, m);
    ['sporty-editorial-writer:latest', defaultModel, settings.article_model].forEach((n) => {
      const c = String(n || '').trim();
      if (c && !map.has(c)) map.set(c, { name: c, size_gb: null });
    });
    return Array.from(map.values());
  }, [ollamaModels, defaultModel, settings.article_model]);

  const hasUnsavedChanges = useMemo(
    () =>
      settings.auto_publish_enabled !== savedSnapshot.auto_publish_enabled ||
      Number(settings.min_auto_publish_score) !== Number(savedSnapshot.min_auto_publish_score) ||
      parseScheduleHours(settings.publish_hours_csv).join(',') !==
        parseScheduleHours(savedSnapshot.publish_hours_csv).join(',') ||
      Number(settings.publish_minute) !== Number(savedSnapshot.publish_minute) ||
      Number(settings.articles_per_run) !== Number(savedSnapshot.articles_per_run) ||
      Number(settings.max_active_articles) !== Number(savedSnapshot.max_active_articles) ||
      String(settings.article_model) !== String(savedSnapshot.article_model) ||
      Boolean(settings.balance_five_sports) !== Boolean(savedSnapshot.balance_five_sports),
    [settings, savedSnapshot]
  );

  const kpis = useMemo(
    () => ({
      published: articles.length
        ? articles.filter((a) => a.status === 'PUBLISHED').length
        : Number(stats.published_count ?? 0),
      needsReview: articles.length
        ? articles.filter((a) => a.status === 'NEEDS_REVIEW').length
        : Number(stats.needs_review_count ?? 0),
      totalViews: articles.length
        ? articles.reduce((s, a) => s + (Number(a.view_count) || 0), 0)
        : Number(stats.total_views ?? 0),
    }),
    [articles, stats]
  );

  const handleSaveSettings = useCallback(async () => {
    const hours = parseScheduleHours(settings.publish_hours_csv);
    if (!hours.length) {
      return notify('error', 'Vui lòng chọn ít nhất 1 khung giờ thấp điểm (0–23).');
    }
    setSavingSettings(true);
    try {
      const payload = {
        auto_publish_enabled: Boolean(settings.auto_publish_enabled),
        min_auto_publish_score: Math.min(
          95,
          Math.max(75, Math.round(Number(settings.min_auto_publish_score) || 85))
        ),
        publish_hours_csv: hours.join(','),
        publish_minute: Math.min(59, Math.max(0, Math.floor(Number(settings.publish_minute) || 0))),
        articles_per_run: Math.min(3, Math.max(1, Math.floor(Number(settings.articles_per_run) || 1))),
        max_active_articles: Math.min(
          200,
          Math.max(10, Math.floor(Number(settings.max_active_articles) || 40))
        ),
        article_model: String(settings.article_model || 'sporty-editorial-writer:latest').trim(),
        balance_five_sports: Boolean(settings.balance_five_sports),
      };
      const res = await apiClient.put('/api/admin/news/settings', payload, {
        headers: getAdminAuthHeaders(),
        timeout: 15000,
      });
      const updated = normalizeSettings(res.data?.settings ?? payload);
      setSettings(updated);
      setSavedSnapshot(updated);
      if (res.data?.scheduler) {
        setScheduler({
          running: Boolean(res.data.scheduler.running ?? false),
          next_run_at:
            res.data.scheduler.next_scheduled_run_at ?? res.data.scheduler.next_run_at ?? null,
          timezone: String(res.data.scheduler.timezone ?? VIETNAM_TZ),
        });
      }
      notify('success', '✅ Đã lưu cấu hình Tòa soạn & cập nhật lịch APScheduler tức thì!');
      void fetchNewsroomData({ silent: true });
    } catch (err) {
      notify('error', extractApiError(err, 'Không thể lưu cấu hình Tòa soạn SPORTY.'));
    } finally {
      setSavingSettings(false);
    }
  }, [settings, notify, fetchNewsroomData]);

  const handlePublishBatch = useCallback(async () => {
    setRunningBatch(true);
    try {
      const body = { count: savedSnapshot.articles_per_run || 1 };
      const res = await apiClient.post('/api/admin/news/publish-batch', body, {
        headers: getAdminAuthHeaders(),
        timeout: AI_GENERATION_TIMEOUT_MS,
      });
      const banner = parseBatchResultBanner(res.data);
      setBatchBanner(banner);
      notify(banner.status === 'FAILED' ? 'error' : 'success', banner.errorMsg || banner.headline);
      await fetchNewsroomData({ silent: true, preserveSettings: hasUnsavedChanges });
    } catch (err) {
      const msg = extractApiError(err, 'Không thể kích hoạt phiên AI Viết & Tự Đăng Ngay.');
      setBatchBanner({ status: 'FAILED', headline: 'Phiên sáng tác AI thất bại', errorMsg: msg });
      notify('error', msg);
    } finally {
      setRunningBatch(false);
    }
  }, [savedSnapshot.articles_per_run, notify, fetchNewsroomData, hasUnsavedChanges]);

  const runArticleAction = useCallback(
    async (art, reqFn, msg) => {
      setBusyArticleId(art.id);
      try {
        const out = await reqFn();
        if (out === 'DELETED') {
          setArticles((p) => p.filter((a) => a.id !== art.id));
          if (editingArticle?.id === art.id) setEditingArticle(null);
        } else if (out?.id) {
          const norm = normalizeArticle(out);
          setArticles((p) => p.map((a) => (a.id === norm.id ? norm : a)));
        }
        notify('success', msg);
      } catch (err) {
        notify('error', extractApiError(err, 'Thao tác bài viết thất bại.'));
      } finally {
        setBusyArticleId(null);
      }
    },
    [notify, editingArticle?.id]
  );

  const handlePublish = useCallback(
    (a) =>
      runArticleAction(
        a,
        async () =>
          (
            await apiClient.post(
              `/api/admin/news/articles/${a.id}/publish`,
              {},
              { headers: getAdminAuthHeaders(), timeout: 15000 }
            )
          ).data?.article || { ...a, status: 'PUBLISHED' },
        `✅ Đã duyệt đăng "${a.title.slice(0, 50)}"!`
      ),
    [runArticleAction]
  );

  const handleUnpublish = useCallback(
    (a) =>
      runArticleAction(
        a,
        async () =>
          (
            await apiClient.post(
              `/api/admin/news/articles/${a.id}/unpublish`,
              { target_status: 'HIDDEN' },
              { headers: getAdminAuthHeaders(), timeout: 15000 }
            )
          ).data?.article || { ...a, status: 'HIDDEN' },
        `🙈 Đã gỡ nóng "${a.title.slice(0, 50)}".`
      ),
    [runArticleAction]
  );

  const handlePin = useCallback(
    (a) =>
      runArticleAction(
        a,
        async () =>
          (
            await apiClient.post(
              `/api/admin/news/articles/${a.id}/pin`,
              { is_pinned: !a.is_pinned },
              { headers: getAdminAuthHeaders(), timeout: 15000 }
            )
          ).data?.article || { ...a, is_pinned: !a.is_pinned },
        !a.is_pinned ? `📌 Đã ghim "${a.title.slice(0, 50)}"!` : `Đã bỏ ghim "${a.title.slice(0, 50)}".`
      ),
    [runArticleAction]
  );

  const handleDelete = useCallback(
    (a) =>
      runArticleAction(
        a,
        async () => {
          await apiClient.delete(`/api/admin/news/articles/${a.id}`, {
            headers: getAdminAuthHeaders(),
            timeout: 15000,
          });
          return 'DELETED';
        },
        `🗑️ Đã xóa "${a.title.slice(0, 50)}".`
      ),
    [runArticleAction]
  );

  const handleEditArticleInWorkspace = useCallback((article) => {
    if (!article) return;
    setEditingArticle(article);
    setActiveTab('composer');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }, []);

  const handleCoverUpdated = useCallback((id, url, tpl, ver) => {
    setThumbVersionMap((p) => ({ ...p, [id]: ver }));
    setArticles((p) =>
      p.map((a) =>
        a.id === id ? { ...a, thumbnail_url: url, cover_template: tpl || a.cover_template } : a
      )
    );
  }, []);

  return (
    <div className="admin-sports-news-panel rounded-2xl bg-[#070c14] border border-slate-800/80 p-4 sm:p-6 text-slate-100">
      <style>{NEWSROOM_LIGHT_MODE_CSS}</style>

      {/* ===================================================================== */}
      {/* ZEN MINIMALIST HEADER + BREADCRUMB + 3 UNDERLINE TABS                 */}
      {/* ===================================================================== */}
      <header className="space-y-2">
        <div className="flex flex-wrap items-start justify-between gap-3">
          {/* Compact Breadcrumb & Editorial Status Line */}
          <div className="flex items-start gap-3 min-w-0">
            <div className="w-8 h-8 rounded-full bg-slate-800/90 border border-slate-700 flex items-center justify-center text-slate-300 shrink-0 mt-0.5">
              <User size={15} />
            </div>

            <div className="min-w-0 space-y-1">
              <div className="text-xs text-slate-400 asn-muted flex items-center gap-1.5 flex-wrap">
                <span>Tòa soạn SPORTY</span>
                <span className="text-slate-600">›</span>
                <span className="text-slate-100 font-semibold">Soạn Thảo &amp; Sáng Tác AI</span>
              </div>

              <div className="text-xs text-slate-400 asn-muted flex items-center gap-2 flex-wrap">
                <span>Quản trị viên • Ban Biên Tập</span>

                <button
                  type="button"
                  onClick={() => {
                    setActiveTab('articles');
                    setArticleStatusFilter('PUBLISHED');
                  }}
                  className="bg-emerald-500/15 hover:bg-emerald-500/20 text-emerald-300 asn-emerald border border-emerald-500/25 px-2 py-0.5 rounded-full text-[11px] font-medium transition cursor-pointer"
                >
                  {kpis.published} Đang hiển thị
                </button>

                <button
                  type="button"
                  onClick={() => {
                    setActiveTab('articles');
                    setArticleStatusFilter('ALL');
                  }}
                  className="bg-slate-800 hover:bg-slate-700/80 text-slate-300 border border-slate-700 px-2 py-0.5 rounded-full text-[11px] font-medium transition cursor-pointer"
                >
                  {kpis.totalViews.toLocaleString('vi-VN')} Lượt đọc
                </button>

                {kpis.needsReview > 0 && (
                  <button
                    type="button"
                    onClick={() => {
                      setActiveTab('articles');
                      setArticleStatusFilter('NEEDS_REVIEW');
                    }}
                    className="bg-amber-500/15 hover:bg-amber-500/25 text-amber-300 asn-amber border border-amber-500/25 px-2 py-0.5 rounded-full text-[11px] font-medium transition cursor-pointer"
                  >
                    {kpis.needsReview} Cần duyệt
                  </button>
                )}
              </div>
            </div>
          </div>

          <button
            type="button"
            disabled={loading || runningBatch}
            onClick={() => {
              void fetchNewsroomData();
              void fetchContextSources({ silent: true });
            }}
            title="Làm mới dữ liệu tòa soạn"
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#0c1320] hover:bg-slate-800 border border-slate-800 text-xs font-medium text-slate-300 transition cursor-pointer disabled:opacity-50 shrink-0"
          >
            <RefreshCw size={13} className={loading ? 'animate-spin text-emerald-400' : 'text-slate-400'} />
            <span>Làm mới</span>
          </button>
        </div>

        {/* Main Title */}
        <h1 className="text-xl sm:text-2xl font-extrabold text-white sporty-vi-heading mt-2 mb-3 flex items-center gap-2">
          <span aria-hidden="true">📰</span>
          <span>Tòa soạn SPORTY • Soạn thảo &amp; Trợ lý AI</span>
        </h1>

        {batchBanner && (
          <div
            className={`rounded-xl border p-3 flex items-start justify-between gap-2 text-xs mb-3 ${
              batchBanner.status === 'FAILED'
                ? 'bg-red-950/45 border-red-500/30'
                : 'bg-emerald-950/35 border-emerald-500/25'
            }`}
          >
            <div className="flex items-start gap-2">
              {batchBanner.status === 'FAILED' ? (
                <XCircle size={15} className="text-red-400 shrink-0 mt-0.5" />
              ) : (
                <CheckCircle2 size={15} className="text-emerald-400 shrink-0 mt-0.5" />
              )}
              <div className="space-y-1">
                <div
                  className={`font-semibold ${
                    batchBanner.status === 'FAILED' ? 'text-red-200 asn-rose' : 'text-emerald-200 asn-emerald'
                  }`}
                >
                  {batchBanner.headline}
                </div>
                {batchBanner.errorMsg && (
                  <p className="text-[11px] text-red-300 asn-rose m-0">{batchBanner.errorMsg}</p>
                )}
                {batchBanner.status !== 'FAILED' && (
                  <div className="flex flex-wrap gap-1.5 text-[11px] text-slate-300">
                    <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 asn-emerald">
                      +{batchBanner.autoPub} tự đăng
                    </span>
                    <span className="px-2 py-0.5 rounded bg-amber-500/15 text-amber-300 asn-amber">
                      {batchBanner.needsRev} cần duyệt
                    </span>
                    <span className="px-2 py-0.5 rounded bg-slate-800 text-slate-400 asn-muted">
                      {formatDurationMs(batchBanner.durationMs)}
                    </span>
                  </div>
                )}
              </div>
            </div>
            <button
              type="button"
              onClick={() => setBatchBanner(null)}
              aria-label="Đóng"
              className="p-1 text-slate-400 hover:text-slate-100 rounded cursor-pointer bg-transparent border-0"
            >
              <X size={14} />
            </button>
          </div>
        )}

        {/* Thin 3-Tab Underline Navigation */}
        <nav
          aria-label="Thanh chuyển mục Tòa soạn SPORTY"
          className="border-b border-slate-800/90 flex items-center gap-6 text-sm overflow-x-auto"
        >
          <button
            type="button"
            onClick={() => setActiveTab('composer')}
            className={`inline-flex items-center gap-1.5 pb-2.5 border-b-2 transition whitespace-nowrap cursor-pointer bg-transparent ${
              activeTab === 'composer'
                ? 'text-white font-semibold border-emerald-400'
                : 'text-slate-400 asn-muted hover:text-slate-200 border-transparent font-medium'
            }`}
          >
            <span>✍️ Soạn thảo</span>
            {editingArticle && (
              <span className="px-1.5 py-0.5 rounded bg-slate-800 border border-slate-700 text-[10px] font-mono text-slate-300">
                #{editingArticle.id}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('articles')}
            className={`inline-flex items-center gap-1.5 pb-2.5 border-b-2 transition whitespace-nowrap cursor-pointer bg-transparent ${
              activeTab === 'articles'
                ? 'text-white font-semibold border-emerald-400'
                : 'text-slate-400 asn-muted hover:text-slate-200 border-transparent font-medium'
            }`}
          >
            <span>📚 Bài viết ({articles.length})</span>
          </button>

          <button
            type="button"
            onClick={() => setActiveTab('autopilot')}
            className={`inline-flex items-center gap-1.5 pb-2.5 border-b-2 transition whitespace-nowrap cursor-pointer bg-transparent ${
              activeTab === 'autopilot'
                ? 'text-white font-semibold border-emerald-400'
                : 'text-slate-400 asn-muted hover:text-slate-200 border-transparent font-medium'
            }`}
          >
            <span>⚙️ Cài đặt</span>
            {hasUnsavedChanges && <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />}
          </button>
        </nav>
      </header>

      {/* ===================================================================== */}
      {/* ACTIVE TAB CONTENT                                                    */}
      {/* ===================================================================== */}
      {activeTab === 'composer' && (
        <NewsroomComposerTab
          internalEvents={internalEvents}
          weeklyDigest={weeklyDigest}
          topics={topics}
          loadingEvents={loadingEvents}
          onRefreshEvents={() => void fetchContextSources()}
          defaultModel={savedSnapshot.article_model || defaultModel}
          ollamaOnline={ollamaOnline}
          editingArticle={editingArticle}
          onCancelEditing={() => setEditingArticle(null)}
          prefillDraft={prefillTopic}
          onClearPrefill={() => setPrefillTopic(null)}
          onArticleCreated={async () => {
            await fetchNewsroomData({ silent: true, preserveSettings: hasUnsavedChanges });
          }}
          onCoverUpdated={handleCoverUpdated}
          notify={notify}
        />
      )}

      {activeTab === 'articles' && (
        <div className="mt-5">
          <NewsroomArticlesTab
            articles={articles}
            loading={loading}
            statusFilter={articleStatusFilter}
            onStatusFilterChange={setArticleStatusFilter}
            busyArticleId={busyArticleId}
            thumbVersionMap={thumbVersionMap}
            onApprovePublish={handlePublish}
            onUnpublish={handleUnpublish}
            onTogglePin={handlePin}
            onEditInWorkspace={handleEditArticleInWorkspace}
            onOpenEditor={setEditorArticle}
            onDeleteArticle={handleDelete}
            onRunBatchNow={handlePublishBatch}
            runningBatch={runningBatch}
          />
        </div>
      )}

      {activeTab === 'autopilot' && (
        <div className="mt-5">
          <NewsroomAutopilotSettingsTab
            settings={settings}
            onSettingsChange={setSettings}
            hasUnsavedChanges={hasUnsavedChanges}
            savingSettings={savingSettings}
            onSaveSettings={handleSaveSettings}
            scheduler={scheduler}
            modelOptions={modelOptions}
            ollamaOnline={ollamaOnline}
            topics={topics}
            onTopicsChange={setTopics}
            onComposeFromTopic={(t) => {
              setPrefillTopic(t);
              setActiveTab('composer');
            }}
            backdrops={backdrops}
            onBackdropsChange={setBackdrops}
            publishLogs={publishLogs}
            notify={notify}
          />
        </div>
      )}

      {/* Quick Cover & Detailed Modal Editor (available from Tab 2) */}
      <NewsroomEditorModal
        article={editorArticle}
        thumbVersion={editorArticle ? thumbVersionMap[editorArticle.id] || 0 : 0}
        onClose={() => setEditorArticle(null)}
        onSaved={(u) =>
          setArticles((p) =>
            p.some((a) => a.id === u.id) ? p.map((a) => (a.id === u.id ? u : a)) : [u, ...p]
          )
        }
        onCoverUpdated={handleCoverUpdated}
        notify={notify}
      />
    </div>
  );
}
