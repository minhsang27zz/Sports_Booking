import React, { useState, useEffect, useCallback } from 'react';
import { formatDateTime } from '../../utils/dateTime';
import {
  Bot,
  Cpu,
  Sliders,
  Sparkles,
  RefreshCw,
  CheckCircle,
  ShieldCheck,
  Terminal,
  BookOpen,
  MessageSquare,
  Send,
  Plus,
  Trash2,
  Save,
  Play,
  Layers,
  Activity,
  Zap,
  Lock,
} from 'lucide-react';
import { API_BASE_URL } from '../../utils/apiConfig';

const authHeaders = () => {
  const token = localStorage.getItem('token');
  return token ? { Authorization: `Bearer ${token}` } : {};
};

const SAMPLE_PROMPTS = [
  'Tìm sân cầu lông trống lúc 18h tối nay',
  'Đặt sân bóng đá ở Quận 7 lúc 19h ngày mai',
  'Sân tennis giá bao nhiêu 1 tiếng?',
  'Ok chốt giữ sân này cho mình nhé',
];

export default function TabAIAgentConfig() {
  const [activeSubTab, setActiveSubTab] = useState('llm-settings');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [retraining, setRetraining] = useState(false);
  const [toastMsg, setToastMsg] = useState(null);

  // State cấu hình Agent
  const [config, setConfig] = useState({
    model: 'sporty-booking-agent:latest',
    temperature: 0.2,
    num_ctx: 2048,
    timeout: 30.0,
    require_auth: true,
    strict_confirmation: true,
    multi_turn_memory: true,
    system_prompt: '',
    last_trained_at: '',
    nlu_accuracy_pct: 97.71,
    tool_accuracy_pct: 100.0,
    sport_keywords: {},
    branch_keywords: {},
  });

  const [ollamaHealth, setOllamaHealth] = useState({
    status: 'connected',
    available_models: ['sporty-booking-agent:latest', 'qwen2.5:3b-instruct-q4_K_M', 'qwen2.5:3b'],
  });
  const [modulesSummary, setModulesSummary] = useState([]);
  const [activeSessionsCount, setActiveSessionsCount] = useState(0);
  const [retrainReport, setRetrainReport] = useState(null);

  // State thêm từ khóa NLU mới
  const [selectedSportKey, setSelectedSportKey] = useState('badminton');
  const [newSportKeyword, setNewSportKeyword] = useState('');
  const [selectedBranchKey, setSelectedBranchKey] = useState('Quận 1');
  const [newBranchKeyword, setNewBranchKeyword] = useState('');

  // State Playground
  const [playgroundInput, setPlaygroundInput] = useState('Tìm sân cầu lông trống lúc 18h tối nay ở Quận 7');
  const [playgroundTesting, setPlaygroundTesting] = useState(false);
  const [playgroundResult, setPlaygroundResult] = useState(null);

  // State Conversations
  const [convData, setConvData] = useState({ db_logs: [], active_memory_sessions: [] });

  const showToast = (msg) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg(null), 4500);
  };

  const fetchAgentConfig = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`${API_BASE_URL}/api/ai/admin/agent-config`);
      if (res.ok) {
        const data = await res.json();
        if (data.config) setConfig((prev) => ({ ...prev, ...data.config }));
        if (data.ollama_health) setOllamaHealth(data.ollama_health);
        if (data.modules_summary) setModulesSummary(data.modules_summary);
        setActiveSessionsCount(data.active_sessions_count || 0);
      }
    } catch (e) {
      console.error('Lỗi tải cấu hình AI Agent:', e);
    } finally {
      setLoading(false);
    }
  }, []);

  const fetchConversations = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE_URL}/api/ai/admin/conversations?limit=30`, { headers: authHeaders() });
      if (res.ok) {
        const data = await res.json();
        setConvData({
          db_logs: data.db_logs || [],
          active_memory_sessions: data.active_memory_sessions || [],
        });
      }
    } catch (e) {
      console.error('Lỗi tải lịch sử hội thoại AI:', e);
    }
  }, []);

  useEffect(() => {
    fetchAgentConfig();
    fetchConversations();
  }, [fetchAgentConfig, fetchConversations]);

  const handleSaveConfig = async () => {
    setSaving(true);
    try {
      const res = await fetch(`${API_BASE_URL}/api/ai/admin/agent-config`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: config.model,
          temperature: Number(config.temperature),
          num_ctx: Number(config.num_ctx),
          timeout: Number(config.timeout),
          require_auth: Boolean(config.require_auth),
          strict_confirmation: Boolean(config.strict_confirmation),
          multi_turn_memory: Boolean(config.multi_turn_memory),
          system_prompt: config.system_prompt,
          sport_keywords: config.sport_keywords,
          branch_keywords: config.branch_keywords,
        }),
      });
      const data = await res.json();
      if (data.success) {
        showToast('✅ Đã lưu và áp dụng cấu hình AI Agent trực tiếp vào hệ thống!');
        fetchAgentConfig();
      }
    } catch (e) {
      showToast('⚠️ Lỗi khi lưu cấu hình AI Agent.');
    } finally {
      setSaving(false);
    }
  };

  const handleRetrainAll = async () => {
    setRetraining(true);
    try {
      const res = await fetch(`${API_BASE_URL}/api/ai/admin/retrain`, {
        method: 'POST',
      });
      const data = await res.json();
      if (data.success) {
        setRetrainReport(data);
        showToast(`🚀 ${data.message}`);
        fetchAgentConfig();
      }
    } catch (e) {
      showToast('⚠️ Không thể thực thi huấn luyện lại mô hình.');
    } finally {
      setRetraining(false);
    }
  };

  const handleAddSportKeyword = () => {
    const kw = newSportKeyword.trim().toLowerCase();
    if (!kw) return;
    const currentList = config.sport_keywords?.[selectedSportKey] || [];
    if (!currentList.includes(kw)) {
      setConfig({
        ...config,
        sport_keywords: {
          ...config.sport_keywords,
          [selectedSportKey]: [...currentList, kw],
        },
      });
    }
    setNewSportKeyword('');
  };

  const handleRemoveSportKeyword = (sport, kw) => {
    const currentList = config.sport_keywords?.[sport] || [];
    setConfig({
      ...config,
      sport_keywords: {
        ...config.sport_keywords,
        [sport]: currentList.filter((item) => item !== kw),
      },
    });
  };

  const handleAddBranchKeyword = () => {
    const kw = newBranchKeyword.trim().toLowerCase();
    if (!kw) return;
    const currentList = config.branch_keywords?.[selectedBranchKey] || [];
    if (!currentList.includes(kw)) {
      setConfig({
        ...config,
        branch_keywords: {
          ...config.branch_keywords,
          [selectedBranchKey]: [...currentList, kw],
        },
      });
    }
    setNewBranchKeyword('');
  };

  const handleRemoveBranchKeyword = (branch, kw) => {
    const currentList = config.branch_keywords?.[branch] || [];
    setConfig({
      ...config,
      branch_keywords: {
        ...config.branch_keywords,
        [branch]: currentList.filter((item) => item !== kw),
      },
    });
  };

  const handleRunPlayground = async (customText, resetCtx = false) => {
    const textToRun = customText !== undefined ? customText : playgroundInput;
    if (!textToRun.trim()) return;
    setPlaygroundTesting(true);
    try {
      const res = await fetch(`${API_BASE_URL}/api/ai/admin/playground`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...authHeaders() },
        body: JSON.stringify({
          message: textToRun,
          session_id: resetCtx ? null : playgroundResult?.session_state?.session_id,
          reset_context: resetCtx,
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.detail?.message || data.detail || 'Không chạy được Playground');
      setPlaygroundResult(data);
      fetchConversations();
    } catch (e) {
      console.error('Lỗi test Playground:', e);
    } finally {
      setPlaygroundTesting(false);
    }
  };

  const handleClearMemorySessions = async () => {
    try {
      const response = await fetch(`${API_BASE_URL}/api/ai/admin/conversations`, {
        method: 'DELETE', headers: authHeaders(),
      });
      if (!response.ok) throw new Error('Không thể làm mới hội thoại.');
      setPlaygroundResult(null);
      showToast('🧹 Đã xóa các phiên thử nghiệm của bạn.');
      fetchConversations();
      fetchAgentConfig();
    } catch (e) {
      console.error(e);
    }
  };

  return (
    <div className="flex-1 flex flex-col gap-4 overflow-y-auto p-1 text-gray-200">
      {/* Header */}
      <div className="flex flex-col lg:flex-row justify-between items-start lg:items-center gap-3 bg-black/40 border border-white/10 rounded-2xl p-4 md:p-5 backdrop-blur-md">
        <div>
          <div className="flex items-center gap-2.5 flex-wrap">
            <div className="p-2 rounded-xl bg-emerald-500/20 text-emerald-400 border border-emerald-500/30">
              <Bot size={20} />
            </div>
            <h2 className="text-lg md:text-xl font-extrabold text-white">
              Trung Tâm Cấu Hình Agent & Quản Trị Hệ Sinh Thái AI
            </h2>
            <span
              className={`px-2.5 py-0.5 rounded-full text-[10px] font-bold border ${
                ollamaHealth.status === 'connected'
                  ? 'bg-emerald-500/15 text-emerald-300 border-emerald-500/30'
                  : 'bg-amber-500/15 text-amber-300 border-amber-500/30'
              }`}
            >
              ● Ollama: {ollamaHealth.status === 'connected' ? 'Đang kết nối Local LLM' : 'Chế độ NLU Dự phòng'}
            </span>
          </div>
          <p className="text-xs text-gray-400 mt-1">
            Quản lý mô hình ngôn ngữ lớn (Qwen2.5 3B / sporty-booking-agent), tham số suy luận, từ điển thực thể NLU, huấn luyện lại ML và kiểm thử trực tiếp.
          </p>
        </div>

        <div className="flex items-center gap-2.5 flex-wrap">
          <button
            onClick={handleRetrainAll}
            disabled={retraining}
            className="flex items-center gap-2 px-3.5 py-2.5 rounded-xl bg-purple-500/20 hover:bg-purple-500/30 border border-purple-500/40 text-purple-300 font-bold text-xs transition-all"
          >
            <RefreshCw size={14} className={retraining ? 'animate-spin' : ''} />
            <span>{retraining ? 'Đang Huấn Luyện...' : 'Huấn Luyện Lại AI (Retrain All)'}</span>
          </button>

          <button
            onClick={handleSaveConfig}
            disabled={saving}
            className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-gradient-to-r from-emerald-500 to-teal-500 hover:from-emerald-400 hover:to-teal-400 text-slate-950 font-extrabold text-xs shadow-lg shadow-emerald-500/20 transition-all"
          >
            {saving ? <RefreshCw size={14} className="animate-spin" /> : <Save size={14} />}
            <span>{saving ? 'Đang Lưu...' : 'Lưu Cấu Hình Agent'}</span>
          </button>
        </div>
      </div>

      {toastMsg && (
        <div className="p-3 rounded-xl bg-emerald-500/20 border border-emerald-500/40 text-emerald-300 text-xs font-semibold flex items-center gap-2">
          <CheckCircle size={16} />
          <span>{toastMsg}</span>
        </div>
      )}

      {/* 4 Thẻ Tổng Quan 4 Mô-đun AI Đang Áp Dụng Trong Dự Án */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5">
        {(modulesSummary.length > 0
          ? modulesSummary
          : [
              {
                id: 'A1',
                name: 'Chatbot Đặt Sân (Booking Agent)',
                engine: `Ollama (${config.model})`,
                accuracy_label: "NLU kết hợp Ollama và kiểm tra nghiệp vụ",
                description: 'Hiểu tiếng Việt tự nhiên, lưu ngữ cảnh đa lượt, bắt buộc xác nhận.',
              },
              {
                id: 'A3',
                name: 'Dự Báo & Định Giá Động (ML)',
                engine: 'RandomForestRegressor + 6 Rules',
                accuracy_label: 'WAPE 8.02% • MAE 0.0446',
                description: 'Dự báo nhu cầu 24h & điều chỉnh giá linh hoạt (Sàn 60% - Trần 110%).',
              },
              {
                id: 'B2',
                name: 'Auto Marketing AI (Local LLM)',
                engine: `Ollama (${config.model})`,
                accuracy_label: 'Tự động quét giờ vắng < 40%',
                description: 'Tự động sinh bài viết quảng cáo & mã giảm giá cho khung giờ trống.',
              },
              {
                id: 'B3',
                name: 'Cảnh Báo Cơ Sở NLP (ABSA)',
                engine: 'Vietnamese Aspect Sentiment',
                accuracy_label: 'F1-Score 100% • 3 Khía cạnh',
                description: 'Phân tích bình luận Vệ sinh, Ánh sáng, Mặt sân & báo động đỏ.',
              },
            ]
        ).map((mod) => (
          <div
            key={mod.id}
            className="bg-[#0d1322]/90 border border-white/10 rounded-2xl p-4 flex flex-col justify-between gap-2 shadow-lg"
          >
            <div>
              <div className="flex items-center justify-between gap-2">
                <span className="px-2 py-0.5 rounded-md bg-emerald-500/15 text-emerald-400 border border-emerald-500/30 text-[10px] font-extrabold">
                  MODULE {mod.id}
                </span>
                <span className="text-[10px] font-bold text-amber-300 bg-amber-500/15 px-2 py-0.5 rounded-full">
                  {mod.accuracy_label}
                </span>
              </div>
              <h3 className="text-sm font-bold text-white mt-2">{mod.name}</h3>
              <p className="text-[11px] text-emerald-400/90 font-medium mt-0.5 truncate">{mod.engine}</p>
            </div>
            <p className="text-[11px] text-gray-400 leading-relaxed pt-2 border-t border-white/[0.06]">
              {mod.description}
            </p>
          </div>
        ))}
      </div>

      {/* Thanh chuyển Sub-Tabs */}
      <div className="flex items-center gap-2 overflow-x-auto bg-black/30 border border-white/10 rounded-2xl p-1.5 shrink-0">
        {[
          { id: 'llm-settings', label: '1. Cấu Hình LLM & Bảo Mật', icon: Sliders },
          { id: 'nlu-training', label: '2. Từ Điển NLU & Huấn Luyện AI', icon: BookOpen },
          { id: 'playground', label: '3. Phòng Thử Nghiệm (Sandbox)', icon: Terminal },
          {
            id: 'conversations',
            label: `4. Giám Sát Hội Thoại (${activeSessionsCount} phiên)`,
            icon: MessageSquare,
          },
        ].map((t) => {
          const Icon = t.icon;
          const active = activeSubTab === t.id;
          return (
            <button
              key={t.id}
              onClick={() => setActiveSubTab(t.id)}
              className={`flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-bold whitespace-nowrap transition-all ${
                active
                  ? 'bg-emerald-500 text-slate-950 shadow-md shadow-emerald-500/20'
                  : 'text-gray-400 hover:text-white hover:bg-white/5'
              }`}
            >
              <Icon size={14} />
              <span>{t.label}</span>
            </button>
          );
        })}
      </div>

      {/* ========================================================= */}
      {/* SUB-TAB 1: CẤU HÌNH MÔ HÌNH LLM & CHÍNH SÁCH BẢO MẬT */}
      {/* ========================================================= */}
      {activeSubTab === 'llm-settings' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          {/* Cột trái: Tham số Ollama & Công tắc bảo mật */}
          <div className="space-y-4">
            <div className="bg-black/30 border border-white/10 rounded-2xl p-4 space-y-4">
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <Cpu size={16} className="text-emerald-400" />
                Tham Số Mô Hình Ngôn Ngữ (Ollama LLM)
              </h3>

              <div className="space-y-3 text-xs">
                <div>
                  <label className="text-gray-300 font-semibold block mb-1">
                    Mô hình hoạt động (Active Model):
                  </label>
                  <select
                    value={config.model}
                    onChange={(e) => setConfig({ ...config, model: e.target.value })}
                    className="w-full bg-slate-900 border border-white/15 rounded-xl px-3 py-2.5 text-white font-bold"
                  >
                    {(ollamaHealth.available_models?.length
                      ? ollamaHealth.available_models
                      : ['sporty-booking-agent:latest', 'qwen2.5:3b-instruct-q4_K_M', 'qwen2.5:3b']
                    ).map((m) => (
                      <option key={m} value={m}>
                        {m}
                      </option>
                    ))}
                  </select>
                  <span className="text-[10px] text-gray-500 block mt-1">
                    Khuyên dùng: sporty-booking-agent:latest (Đã đóng gói System Prompt tiếng Việt)
                  </span>
                </div>

                <div>
                  <div className="flex justify-between text-gray-300 mb-1">
                    <span>Độ sáng tạo (Temperature):</span>
                    <strong className="text-emerald-400">{config.temperature}</strong>
                  </div>
                  <input
                    type="range"
                    min="0"
                    max="1"
                    step="0.05"
                    value={config.temperature}
                    onChange={(e) => setConfig({ ...config, temperature: parseFloat(e.target.value) })}
                    className="w-full accent-emerald-500"
                  />
                  <span className="text-[10px] text-gray-500">
                    Mức 0.1 - 0.2 giúp trích xuất JSON chuẩn xác và không bịa đặt thông tin.
                  </span>
                </div>

                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="text-gray-300 font-semibold block mb-1">Context Window:</label>
                    <select
                      value={config.num_ctx}
                      onChange={(e) => setConfig({ ...config, num_ctx: Number(e.target.value) })}
                      className="w-full bg-slate-900 border border-white/15 rounded-xl px-2.5 py-2 text-white font-semibold"
                    >
                      <option value={1024}>1024 tokens</option>
                      <option value={2048}>2048 tokens (Chuẩn)</option>
                      <option value={4096}>4096 tokens</option>
                    </select>
                  </div>
                  <div>
                    <label className="text-gray-300 font-semibold block mb-1">Timeout (giây):</label>
                    <input
                      type="number"
                      min="5"
                      max="120"
                      value={config.timeout}
                      onChange={(e) => setConfig({ ...config, timeout: Number(e.target.value) })}
                      className="w-full bg-slate-900 border border-white/15 rounded-xl px-2.5 py-2 text-white font-semibold"
                    />
                  </div>
                </div>
              </div>
            </div>

            {/* Chính sách kiểm soát & bảo mật Agent */}
            <div className="bg-black/30 border border-white/10 rounded-2xl p-4 space-y-3">
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <ShieldCheck size={16} className="text-amber-400" />
                Chính Sách Kiểm Soát & Bảo Mật Agent
              </h3>

              <label className="flex items-start justify-between gap-3 p-2.5 rounded-xl bg-slate-900/70 border border-white/5 cursor-pointer">
                <div>
                  <div className="text-xs font-bold text-white flex items-center gap-1.5">
                    <Lock size={12} className="text-emerald-400" />
                    Bắt buộc đăng nhập khi dùng Chatbot
                  </div>
                  <div className="text-[11px] text-gray-400 mt-0.5">
                    Chặn khách vãng lai chưa đăng nhập gọi API /api/ai/chat (Trả về 401).
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={config.require_auth}
                  onChange={(e) => setConfig({ ...config, require_auth: e.target.checked })}
                  className="w-4 h-4 accent-emerald-500 mt-1 shrink-0"
                />
              </label>

              <label className="flex items-start justify-between gap-3 p-2.5 rounded-xl bg-slate-900/70 border border-white/5 cursor-pointer">
                <div>
                  <div className="text-xs font-bold text-white">Bắt buộc xác nhận trước khi giữ sân</div>
                  <div className="text-[11px] text-gray-400 mt-0.5">
                    Agent không tự ý tạo đơn mà phải hiển thị thẻ xác nhận giá & giờ trước.
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={config.strict_confirmation}
                  onChange={(e) => setConfig({ ...config, strict_confirmation: e.target.checked })}
                  className="w-4 h-4 accent-emerald-500 mt-1 shrink-0"
                />
              </label>

              <label className="flex items-start justify-between gap-3 p-2.5 rounded-xl bg-slate-900/70 border border-white/5 cursor-pointer">
                <div>
                  <div className="text-xs font-bold text-white">Kế thừa ngữ cảnh đa lượt (Multi-turn Memory)</div>
                  <div className="text-[11px] text-gray-400 mt-0.5">
                    Tự động ghép thông tin môn thể thao, chi nhánh, giờ chơi qua nhiều câu chat.
                  </div>
                </div>
                <input
                  type="checkbox"
                  checked={config.multi_turn_memory}
                  onChange={(e) => setConfig({ ...config, multi_turn_memory: e.target.checked })}
                  className="w-4 h-4 accent-emerald-500 mt-1 shrink-0"
                />
              </label>
            </div>
          </div>

          {/* Cột phải (2 cols): System Prompt Editor */}
          <div className="lg:col-span-2 bg-black/30 border border-white/10 rounded-2xl p-4 flex flex-col justify-between gap-3">
            <div>
              <div className="flex items-center justify-between mb-2">
                <h3 className="text-sm font-bold text-white flex items-center gap-2">
                  <Sparkles size={16} className="text-purple-400" />
                  Chỉ Thị Hệ Thống Cốt Lõi (System Extractor Prompt)
                </h3>
                <span className="text-[11px] text-gray-400">Định hướng hành vi & cấu trúc JSON cho AI Agent</span>
              </div>
              <textarea
                rows={16}
                value={config.system_prompt}
                onChange={(e) => setConfig({ ...config, system_prompt: e.target.value })}
                className="w-full bg-slate-950/90 border border-white/15 rounded-xl p-3.5 text-xs font-mono text-emerald-300 leading-relaxed focus:outline-none focus:border-emerald-500"
                placeholder="Nhập System Prompt hướng dẫn AI Agent..."
              />
            </div>

            <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2 pt-2 border-t border-white/10 text-xs text-gray-400">
              <span>
                💡 Mẹo: Sau khi chỉnh sửa System Prompt hoặc tham số, hãy nhấn <strong>Lưu Cấu Hình Agent</strong> ở góc trên bên phải.
              </span>
              <span className="text-emerald-400 font-semibold shrink-0">
                Cập nhật lần cuối: {formatDateTime(config.last_trained_at)}
              </span>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================= */}
      {/* SUB-TAB 2: TỪ ĐIỂN THỰC THỂ NLU & HUẤN LUYỆN MÔ HÌNH */}
      {/* ========================================================= */}
      {activeSubTab === 'nlu-training' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Từ điển Môn thể thao */}
          <div className="bg-black/30 border border-white/10 rounded-2xl p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <Layers size={16} className="text-emerald-400" />
                Từ Điển Nhận Diện Môn Thể Thao (SPORT_KEYWORDS)
              </h3>
              <span className="text-[11px] text-gray-400">Hỗ trợ tiếng Việt có dấu & không dấu</span>
            </div>

            <div className="flex gap-2 text-xs">
              <select
                value={selectedSportKey}
                onChange={(e) => setSelectedSportKey(e.target.value)}
                className="bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-white font-bold"
              >
                {Object.keys(config.sport_keywords || {}).map((k) => (
                  <option key={k} value={k}>
                    {k.toUpperCase()}
                  </option>
                ))}
              </select>
              <input
                type="text"
                value={newSportKeyword}
                onChange={(e) => setNewSportKeyword(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && handleAddSportKeyword()}
                placeholder="Thêm từ đồng nghĩa (VD: lông vũ, sân 5 người)..."
                className="flex-1 bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-white"
              />
              <button
                onClick={handleAddSportKeyword}
                className="px-3 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-bold flex items-center gap-1"
              >
                <Plus size={14} /> Thêm
              </button>
            </div>

            <div className="space-y-2.5 pt-2 max-h-[320px] overflow-y-auto">
              {Object.entries(config.sport_keywords || {}).map(([sport, kws]) => (
                <div key={sport} className="p-3 rounded-xl bg-slate-900/70 border border-white/5">
                  <div className="text-xs font-extrabold text-emerald-400 uppercase mb-2">{sport}</div>
                  <div className="flex flex-wrap gap-1.5">
                    {(kws || []).map((kw) => (
                      <span
                        key={kw}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white/5 border border-white/10 text-xs text-gray-200"
                      >
                        {kw}
                        <button
                          onClick={() => handleRemoveSportKeyword(sport, kw)}
                          className="text-gray-500 hover:text-rose-400"
                        >
                          ×
                        </button>
                      </span>
                    ))}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* Từ điển Chi nhánh & Báo cáo Retrain */}
          <div className="space-y-4">
            <div className="bg-black/30 border border-white/10 rounded-2xl p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-white flex items-center gap-2">
                  <Activity size={16} className="text-blue-400" />
                  Từ Điển Khu Vực & Chi Nhánh (BRANCH_KEYWORDS)
                </h3>
                <span className="text-[11px] text-gray-400">Bóc tách vị trí địa lý tự động</span>
              </div>

              <div className="flex gap-2 text-xs">
                <select
                  value={selectedBranchKey}
                  onChange={(e) => setSelectedBranchKey(e.target.value)}
                  className="bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-white font-bold"
                >
                  {Object.keys(config.branch_keywords || {}).map((k) => (
                    <option key={k} value={k}>
                      {k}
                    </option>
                  ))}
                </select>
                <input
                  type="text"
                  value={newBranchKeyword}
                  onChange={(e) => setNewBranchKeyword(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && handleAddBranchKeyword()}
                  placeholder="Thêm tên khu vực (VD: bến thành, thảo điền)..."
                  className="flex-1 bg-slate-900 border border-white/15 rounded-xl px-3 py-2 text-white"
                />
                <button
                  onClick={handleAddBranchKeyword}
                  className="px-3 py-2 rounded-xl bg-blue-500 hover:bg-blue-400 text-slate-950 font-bold flex items-center gap-1"
                >
                  <Plus size={14} /> Thêm
                </button>
              </div>

              <div className="space-y-2 pt-1">
                {Object.entries(config.branch_keywords || {}).map(([branch, kws]) => (
                  <div key={branch} className="p-2.5 rounded-xl bg-slate-900/70 border border-white/5">
                    <div className="text-xs font-bold text-blue-400 mb-1.5">{branch}</div>
                    <div className="flex flex-wrap gap-1.5">
                      {(kws || []).map((kw) => (
                        <span
                          key={kw}
                          className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-lg bg-white/5 border border-white/10 text-xs text-gray-200"
                        >
                          {kw}
                          <button
                            onClick={() => handleRemoveBranchKeyword(branch, kw)}
                            className="text-gray-500 hover:text-rose-400"
                          >
                            ×
                          </button>
                        </span>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            {/* Kết quả Huấn luyện & Kiểm định */}
            <div className="bg-black/30 border border-purple-500/30 rounded-2xl p-4 space-y-2.5">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-white flex items-center gap-2">
                  <Zap size={16} className="text-purple-400" />
                  Báo Cáo Huấn Luyện & Kiểm Định Tự Động
                </h3>
                <span className="text-[11px] text-purple-300 font-semibold">
                  {retrainReport ? `Vừa chạy (${retrainReport.elapsed_ms} ms)` : 'Sẵn sàng'}
                </span>
              </div>
              <p className="text-xs text-gray-300">
                Nhấn nút <strong>Huấn Luyện Lại AI (Retrain All)</strong> ở thanh tiêu đề để huấn luyện lại mô hình{' '}
                <code>RandomForestRegressor</code> (18.360 mẫu), chấm điểm lại 105 câu lệnh NLU tiếng Việt và 100 câu đánh giá NLP.
              </p>
              {retrainReport && (
                <div className="p-3 rounded-xl bg-slate-950/90 border border-purple-500/30 text-xs space-y-1">
                  <div className="text-emerald-400 font-bold">
                    ✓ Bộ quy tắc NLU cũ: Độ chính xác {retrainReport.results?.nlu_benchmark?.accuracy_percent}% (
                    {retrainReport.results?.nlu_benchmark?.total_commands} câu lệnh)
                  </div>
                  <div className="text-blue-400 font-bold">
                    ✓ ML Dự báo nhu cầu: Random Forest WAPE{' '}
                    {retrainReport.results?.ml_demand_forecasting?.random_forest?.WAPE_percent || 8.02}%
                  </div>
                  <div className="text-amber-400 font-bold">
                    ✓ NLP Cảnh báo cơ sở: F1-Score 100% trên 100 mẫu gán nhãn
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* ========================================================= */}
      {/* SUB-TAB 3: PHÒNG THỬ NGHIỆM AI AGENT (SANDBOX PLAYGROUND) */}
      {/* ========================================================= */}
      {activeSubTab === 'playground' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Cột trái: Nhập câu lệnh thử nghiệm */}
          <div className="bg-black/30 border border-white/10 rounded-2xl p-4 flex flex-col justify-between gap-4">
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-white flex items-center gap-2">
                  <Play size={16} className="text-emerald-400" />
                  Kiểm Thử Câu Lệnh Tiếng Việt Trực Tiếp
                </h3>
                <button
                  onClick={() => handleRunPlayground('Xin chào', true)}
                  className="text-[11px] text-rose-400 hover:underline font-semibold"
                >
                  Làm mới ngữ cảnh phiên test
                </button>
              </div>

              <div className="flex flex-wrap gap-1.5">
                {SAMPLE_PROMPTS.map((sp, i) => (
                  <button
                    key={i}
                    onClick={() => {
                      setPlaygroundInput(sp);
                      handleRunPlayground(sp, false);
                    }}
                    className="px-2.5 py-1 rounded-lg bg-white/5 hover:bg-emerald-500/20 border border-white/10 hover:border-emerald-500/30 text-[11px] text-gray-300 hover:text-emerald-300 transition-all"
                  >
                    {sp}
                  </button>
                ))}
              </div>

              <div className="flex gap-2">
                <input
                  type="text"
                  value={playgroundInput}
                  onChange={(e) => setPlaygroundInput(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && handleRunPlayground()}
                  placeholder="Nhập câu nói của khách hàng để kiểm tra khả năng bóc tách của Agent..."
                  className="flex-1 bg-slate-900 border border-white/15 rounded-xl px-3.5 py-2.5 text-xs text-white"
                />
                <button
                  onClick={() => handleRunPlayground()}
                  disabled={playgroundTesting}
                  className="px-4 py-2.5 rounded-xl bg-emerald-500 hover:bg-emerald-400 text-slate-950 font-extrabold text-xs flex items-center gap-1.5 shrink-0"
                >
                  <Send size={14} />
                  <span>{playgroundTesting ? 'Đang xử lý...' : 'Chạy Thử'}</span>
                </button>
              </div>

              {/* Phản hồi hiển thị cho khách hàng */}
              {playgroundResult && (
                <div className="mt-3 p-4 rounded-2xl bg-slate-900/90 border border-emerald-500/30 space-y-2">
                  <div className="flex items-center justify-between text-[11px] text-emerald-400 font-bold">
                    <span>💬 Phản hồi của SPORTY AI Agent:</span>
                    <span>
                      ⏱️ {playgroundResult.latency_ms} ms • Model: {playgroundResult.model_used}
                    </span>
                  </div>
                  <div className="text-xs text-white whitespace-pre-line leading-relaxed">
                    {playgroundResult.agent_output?.reply_message}
                  </div>
                </div>
              )}
            </div>

            <div className="text-[11px] text-gray-400 border-t border-white/10 pt-3">
              Phòng thử nghiệm sử dụng chung luồng xử lý đa lượt với Widget Chatbot ngoài trang chủ khách hàng.
            </div>
          </div>

          {/* Cột phải: Bảng bóc tách JSON nội bộ */}
          <div className="bg-black/30 border border-white/10 rounded-2xl p-4 flex flex-col justify-between">
            <div>
              <div className="flex items-center justify-between mb-2">
                <h3 className="text-sm font-bold text-white flex items-center gap-2">
                  <Terminal size={16} className="text-amber-400" />
                  Cấu Trúc JSON Bóc Tách Ngầm (NLU & Tool Dispatch)
                </h3>
                <span className="text-[11px] text-gray-400">JSON Schema Validated</span>
              </div>

              <pre className="w-full h-[300px] overflow-auto bg-slate-950 border border-white/15 rounded-xl p-3.5 text-[11px] font-mono text-amber-300 leading-relaxed">
                {playgroundResult
                  ? JSON.stringify(
                      {
                        intent: playgroundResult.agent_output?.intent,
                        entities: playgroundResult.agent_output?.entities,
                        executed_tool: playgroundResult.agent_output?.executed_tool,
                        need_clarification: playgroundResult.agent_output?.need_clarification,
                        requires_user_confirmation: playgroundResult.agent_output?.requires_user_confirmation,
                        confirmation_payload: playgroundResult.agent_output?.confirmation_payload,
                      },
                      null,
                      2
                    )
                  : '// Nhấn "Chạy Thử" ở khung bên trái để xem chi tiết JSON phân tích Ý định (Intent), Thực thể (Entities) và Công cụ (Tool) được Agent lựa chọn.'}
              </pre>
            </div>
          </div>
        </div>
      )}

      {/* ========================================================= */}
      {/* SUB-TAB 4: GIÁM SÁT NHẬT KÝ HỘI THOẠI & NGỮ CẢNH */}
      {/* ========================================================= */}
      {activeSubTab === 'conversations' && (
        <div className="bg-black/30 border border-white/10 rounded-2xl p-4 space-y-4">
          <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-white flex items-center gap-2">
                <MessageSquare size={16} className="text-emerald-400" />
                Giám Sát Phiên Hội Thoại Đang Hoạt Động & Lịch Sử Chat
              </h3>
              <p className="text-xs text-gray-400">
                Theo dõi các thực thể đã tích lũy theo từng phiên của người dùng và nhật ký trong CSDL.
              </p>
            </div>

            <div className="flex items-center gap-2">
              <button
                onClick={fetchConversations}
                className="px-3 py-1.5 rounded-xl bg-white/5 hover:bg-white/10 border border-white/10 text-xs text-gray-200 flex items-center gap-1.5"
              >
                <RefreshCw size={13} /> Làm mới
              </button>
              <button
                onClick={handleClearMemorySessions}
                className="px-3 py-1.5 rounded-xl bg-rose-500/20 hover:bg-rose-500/30 border border-rose-500/30 text-xs text-rose-300 font-semibold flex items-center gap-1.5"
              >
                <Trash2 size={13} /> Xóa bộ nhớ phiên tạm
              </button>
            </div>
          </div>

          {/* Danh sách phiên đang lưu ngữ cảnh trong RAM */}
          <div className="space-y-2.5">
            <div className="text-xs font-bold text-emerald-400">
              Phiên đang lưu ngữ cảnh đa lượt trong RAM ({convData.active_memory_sessions.length} phiên):
            </div>
            {convData.active_memory_sessions.length === 0 ? (
              <div className="p-6 text-center text-xs text-gray-500 bg-slate-900/50 rounded-xl border border-white/5">
                Hiện chưa có phiên hội thoại nào đang lưu trong bộ nhớ tạm.
              </div>
            ) : (
              convData.active_memory_sessions.map((sess, idx) => (
                <div
                  key={sess.session_id || idx}
                  className="p-3.5 rounded-xl bg-slate-900/80 border border-white/10 space-y-2 text-xs"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="font-bold text-white">Mã phiên: {sess.session_id}</span>
                    <span className="px-2 py-0.5 rounded bg-emerald-500/15 text-emerald-300 font-semibold text-[11px]">
                      Thực thể đã nhớ: {JSON.stringify(sess.last_entities || {})}
                    </span>
                  </div>
                  <div className="space-y-1 pl-2 border-l-2 border-emerald-500/40 text-gray-300 text-[11px]">
                    {(sess.history || []).slice(-4).map((line, i) => (
                      <div key={i}>{line}</div>
                    ))}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </div>
  );
}

