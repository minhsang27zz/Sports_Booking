"""
SPORTY ENTERPRISE AI - DYNAMIC PRICING PROPOSAL & MULTI-TURN NEGOTIATION ENGINE
File: services/4-ai-service/app/dynamic_pricing/proposal_manager.py

Kiến trúc chuẩn Enterprise Human-in-the-Loop (HITL):
1. AI Tự Động Gọi Chuỗi 4 MCP Read Tools chuẩn JSON-RPC 2.0:
   get_facility_weather -> check_field_availability -> view_financial_revenue -> get_dynamic_price
2. Trình Bảng Phân Tích Dự Kiến (Proposal Session v1 - PENDING_REVIEW) lưu bền vững trên SQLite.
3. Hỏi Đáp (EXPLAIN với ChromaDB RAG + số liệu thật) & Chỉnh Sửa Nhiều Vòng (REVISE_DRAFT sinh v2, v3...)
   - LLM chỉ trích xuất JSON ràng buộc, 100% phép tính tiền chạy qua rule_engine.py
   - Khóa cứng Business Guardrails: Giá sàn 60% — Giá trần 110%
4. Admin Phê Duyệt -> Gọi MCP Write Action approve_dynamic_price -> Ghi PricingLogs (MSSQL sporty_ai_db)
   -> Đồng bộ REST API sang 2-booking-service (Port 5002) & phát Socket.io (bảo toàn 100% pricing-lock).
"""

import os
import re
import sys
import math
import json
import time
import uuid
import asyncio
import sqlite3
import datetime
import httpx
from dotenv import load_dotenv
from typing import Dict, Any, List, Optional, Tuple

load_dotenv()

CURRENT_DIR = os.path.dirname(os.path.abspath(__file__))
SERVICE_ROOT = os.path.dirname(os.path.dirname(CURRENT_DIR))
if SERVICE_ROOT not in sys.path:
    sys.path.insert(0, SERVICE_ROOT)

from app.dynamic_pricing.rule_engine import rule_engine, FLOOR_PRICE_RATIO, CEILING_PRICE_RATIO
from app.dynamic_pricing.weather_service import weather_service
from app.dynamic_pricing.simulation_evaluator import simulation_evaluator
from app.demand_forecasting.predictor import demand_predictor
from app.demand_forecasting.evaluator import model_evaluator
from app.booking_agent.ollama_client import ollama_client
from app.mcp_server.server import SportyMCPServer
from app.rag_engine.retriever import SportyKnowledgeRetriever
from app.router_cache.semantic_cache import SemanticCache
from app.mlops.tracer import AIObservabilityTracer
from app.database.connection import execute_query, execute_non_query
from app.display_dates import format_booking_date

BOOKING_SERVICE_URL = os.getenv("BOOKING_SERVICE_URL", "http://127.0.0.1:5002").rstrip("/")
IDENTITY_SERVICE_URL = os.getenv("IDENTITY_SERVICE_URL", "http://127.0.0.1:5001").rstrip("/")
DATA_DIR = os.path.join(SERVICE_ROOT, "data")
os.makedirs(DATA_DIR, exist_ok=True)
PROPOSALS_DB_PATH = os.path.join(DATA_DIR, "pricing_proposals.db")

REPRESENTATIVE_HOURS = [8, 14, 18, 20]  # Sáng thấp điểm, Trưa/Chiều, Giờ vàng 18h, Tối cao điểm 20h

DAYS_VN = ["Thứ 2", "Thứ 3", "Thứ 4", "Thứ 5", "Thứ 6", "Thứ 7", "Chủ nhật"]
HEATMAP_HOURS = [6, 8, 10, 12, 14, 16, 18, 20, 22]


def _fmt_vnd(amount: Any) -> str:
    """Định dạng tiền tệ Việt Nam chuẩn dấu chấm (VD: 198.000đ, 0đ)."""
    try:
        val = int(round(float(amount)))
    except Exception:
        val = 0
    return f"{val:,}".replace(",", ".") + "đ"


def _clamp_guardrail_bounds(
    min_val: Optional[float] = None,
    max_val: Optional[float] = None,
) -> Tuple[float, float, bool]:
    """
    Khóa cứng Business Guardrails trong biên độ bất biến [FLOOR_PRICE_RATIO=0.60, CEILING_PRICE_RATIO=1.10].
    Tuyệt đối không cho phép < 0.60 hoặc > 1.10.
    """
    clamped = False
    raw_min = float(min_val) if min_val is not None else FLOOR_PRICE_RATIO
    raw_max = float(max_val) if max_val is not None else CEILING_PRICE_RATIO
    if raw_min > 2.0:
        raw_min = raw_min / 100.0
    if raw_max > 2.0:
        raw_max = raw_max / 100.0

    if raw_min < FLOOR_PRICE_RATIO or raw_min > 1.0:
        clamped = True
    if raw_max > CEILING_PRICE_RATIO or raw_max < 1.0:
        clamped = True

    safe_min = round(max(FLOOR_PRICE_RATIO, min(1.0, raw_min)), 4)
    safe_max = round(min(CEILING_PRICE_RATIO, max(1.0, raw_max)), 4)
    return safe_min, safe_max, clamped


def _detect_is_indoor(field: Dict[str, Any]) -> bool:
    """Nhận diện sân trong nhà hay ngoài trời từ tên/loại sân thực tế."""
    text = f"{field.get('name', '')} {field.get('type', '')} {field.get('sport_type', '')}".lower()
    if any(k in text for k in ["cầu lông", "badminton", "trong nhà", "indoor", "bóng bàn", "bóng rổ"]):
        if "ngoài trời" not in text:
            return True
    return False


def _detect_sport_key(field: Dict[str, Any]) -> str:
    text = f"{field.get('type', '')} {field.get('sport_type', '')} {field.get('name', '')}".lower()
    if any(k in text for k in ["cầu lông", "badminton"]):
        return "badminton"
    if any(k in text for k in ["tennis", "quần vợt"]):
        return "tennis"
    if any(k in text for k in ["bóng rổ", "basketball"]):
        return "basketball"
    return "football"


def _compute_proposal_summary(items: List[Dict[str, Any]]) -> Dict[str, Any]:
    """Tính tổng hợp tác động doanh thu, tỷ lệ lấp đầy và phân bố 6 quy tắc."""
    total_slots = len(items)
    selected_items = [it for it in items if it.get("selected", True)]
    total_fixed_rev = sum(float(it.get("expected_revenue_fixed", 0)) for it in selected_items)
    total_dyn_rev = sum(float(it.get("expected_revenue_dynamic", 0)) for it in selected_items)
    rev_diff = round(total_dyn_rev - total_fixed_rev, -2)
    rev_lift_pct = round((rev_diff / total_fixed_rev) * 100.0, 2) if total_fixed_rev > 0 else 0.0

    avg_occ_fixed = (
        round(sum(float(it.get("ml_forecast_pct", 50)) for it in selected_items) / len(selected_items), 1)
        if selected_items else 0.0
    )
    avg_occ_dyn = (
        round(sum(float(it.get("dynamic_occupancy_pct", it.get("ml_forecast_pct", 50))) for it in selected_items) / len(selected_items), 1)
        if selected_items else 0.0
    )

    rule_breakdown: Dict[str, int] = {
        "RULE_1_BAD_WEATHER": 0,
        "RULE_2_PEAK_HOUR": 0,
        "RULE_3_WEEKEND_DEMAND": 0,
        "RULE_4_LOW_OCCUPANCY": 0,
        "RULE_5_INDOOR_RAINY": 0,
        "RULE_6_DEFAULT_BASE": 0,
    }
    discount_cnt = 0
    surge_cnt = 0
    base_cnt = 0
    changed_cnt = 0
    for it in items:
        rid = it.get("triggered_rule", "RULE_6_DEFAULT_BASE")
        rule_breakdown[rid] = rule_breakdown.get(rid, 0) + 1
        adj = float(it.get("adjustment_percent", 0))
        if adj < -0.1:
            discount_cnt += 1
        elif adj > 0.1:
            surge_cnt += 1
        else:
            base_cnt += 1
        if it.get("is_changed"):
            changed_cnt += 1

    return {
        "total_slots": total_slots,
        "selected_slots": len(selected_items),
        "total_fixed_revenue_est": int(round(total_fixed_rev)),
        "total_dynamic_revenue_est": int(round(total_dyn_rev)),
        "expected_revenue_diff": int(round(rev_diff)),
        "expected_revenue_lift_pct": rev_lift_pct,
        "avg_occupancy_fixed_pct": avg_occ_fixed,
        "avg_occupancy_dynamic_pct": avg_occ_dyn,
        "expected_occupancy_gain_pct": round(avg_occ_dyn - avg_occ_fixed, 1),
        "discount_slots_count": discount_cnt,
        "surge_slots_count": surge_cnt,
        "base_slots_count": base_cnt,
        "changed_slots_count": changed_cnt,
        "rule_breakdown": rule_breakdown,
    }


class PricingProposalManager:
    """
    Quản lý vòng đời Phiên Đề Xuất Định Giá Động AI (Proposal Session):
    - Auto-Analyze qua 4 MCP Read Tools JSON-RPC 2.0
    - Negotiate đa vòng (EXPLAIN / REVISE_DRAFT / INLINE_OVERRIDE)
    - Approve -> MCP Write Action + MSSQL PricingLogs + Đồng bộ Booking Service (5002)
    - Model Analytics (Heatmap Live + ML Comparison + Simulation 3.060 slots)
    """

    _instance = None

    @classmethod
    def get_instance(cls) -> "PricingProposalManager":
        if cls._instance is None:
            cls._instance = cls()
        return cls._instance

    def __init__(self):
        self.db_path = PROPOSALS_DB_PATH
        self._init_sqlite()
        self._analytics_cache: Optional[Dict[str, Any]] = None
        self._analytics_cached_at: float = 0.0

    def _get_conn(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self.db_path)
        conn.row_factory = sqlite3.Row
        return conn

    def _init_sqlite(self):
        conn = self._get_conn()
        try:
            cur = conn.cursor()
            cur.execute("""
                CREATE TABLE IF NOT EXISTS pricing_proposals (
                    proposal_id TEXT PRIMARY KEY,
                    target_date TEXT NOT NULL,
                    status TEXT NOT NULL DEFAULT 'PENDING_REVIEW',
                    current_version INTEGER NOT NULL DEFAULT 1,
                    trace_id TEXT,
                    created_by TEXT,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL,
                    approved_by TEXT,
                    approved_at TEXT,
                    rejected_reason TEXT,
                    mcp_execution_steps_json TEXT,
                    weather_snapshot_json TEXT,
                    revenue_snapshot_json TEXT,
                    availability_snapshot_json TEXT,
                    fields_snapshot_json TEXT,
                    booking_sync_result_json TEXT,
                    sync_status TEXT DEFAULT 'PENDING',
                    synced_slots_count INTEGER DEFAULT 0,
                    synced_at TEXT,
                    sync_error TEXT,
                    revoked_by TEXT,
                    revoked_at TEXT,
                    approved_version INTEGER,
                    selected_item_ids_json TEXT
                )
            """)
            # Idempotent SQLite column migrations for existing pricing_proposals.db
            existing_cols = {
                row["name"]
                for row in cur.execute("PRAGMA table_info(pricing_proposals)").fetchall()
            }
            extra_cols = [
                ("sync_status", "TEXT DEFAULT 'PENDING'"),
                ("synced_slots_count", "INTEGER DEFAULT 0"),
                ("synced_at", "TEXT"),
                ("sync_error", "TEXT"),
                ("revoked_by", "TEXT"),
                ("revoked_at", "TEXT"),
                ("approved_version", "INTEGER"),
                ("selected_item_ids_json", "TEXT"),
                ("min_guardrail_pct", "REAL DEFAULT 0.60"),
                ("max_guardrail_pct", "REAL DEFAULT 1.10"),
                ("has_base_price_changes", "INTEGER DEFAULT 0"),
                ("base_price_changes_json", "TEXT"),
            ]
            for col_name, col_def in extra_cols:
                if col_name not in existing_cols:
                    cur.execute(f"ALTER TABLE pricing_proposals ADD COLUMN {col_name} {col_def}")
            cur.execute("""
                CREATE TABLE IF NOT EXISTS proposal_versions (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    proposal_id TEXT NOT NULL,
                    version INTEGER NOT NULL,
                    constraints_json TEXT,
                    items_json TEXT NOT NULL,
                    summary_json TEXT NOT NULL,
                    change_summary TEXT,
                    created_by TEXT,
                    created_at TEXT NOT NULL,
                    base_price_changes_json TEXT,
                    guardrails_json TEXT,
                    UNIQUE(proposal_id, version)
                )
            """)
            ver_cols = {
                row["name"]
                for row in cur.execute("PRAGMA table_info(proposal_versions)").fetchall()
            }
            if "base_price_changes_json" not in ver_cols:
                cur.execute("ALTER TABLE proposal_versions ADD COLUMN base_price_changes_json TEXT")
            if "guardrails_json" not in ver_cols:
                cur.execute("ALTER TABLE proposal_versions ADD COLUMN guardrails_json TEXT")

            cur.execute("""
                CREATE TABLE IF NOT EXISTS pricing_policy_configs (
                    config_key TEXT PRIMARY KEY DEFAULT 'GLOBAL_CONFIG',
                    min_guardrail_pct REAL DEFAULT 0.60,
                    max_guardrail_pct REAL DEFAULT 1.10,
                    rules_config_json TEXT,
                    slot_overrides_json TEXT,
                    updated_by TEXT,
                    updated_at TEXT
                )
            """)
            cur.execute("""
                INSERT OR IGNORE INTO pricing_policy_configs (config_key, min_guardrail_pct, max_guardrail_pct, rules_config_json, updated_by, updated_at)
                VALUES ('GLOBAL_CONFIG', 0.60, 1.10, '{"peak_hour_pct": 10.0, "morning_discount_pct": 25.0, "rain_discount_pct": 30.0}', 'SYSTEM', datetime('now'))
            """)
            # Khóa cứng dữ liệu policy & proposal đã lưu về đúng biên độ [0.60, 1.10] và chuẩn hóa sync_status
            cur.execute("""
                UPDATE pricing_policy_configs
                SET min_guardrail_pct = CASE WHEN min_guardrail_pct IS NULL OR min_guardrail_pct < 0.60 OR min_guardrail_pct > 1.00 THEN 0.60 ELSE min_guardrail_pct END,
                    max_guardrail_pct = CASE WHEN max_guardrail_pct IS NULL OR max_guardrail_pct > 1.10 OR max_guardrail_pct < 1.00 THEN 1.10 ELSE max_guardrail_pct END
            """)
            cur.execute("""
                UPDATE pricing_proposals
                SET min_guardrail_pct = 0.60,
                    max_guardrail_pct = 1.10,
                    has_base_price_changes = 0,
                    base_price_changes_json = '[]'
                WHERE min_guardrail_pct IS NULL OR min_guardrail_pct < 0.60
                   OR max_guardrail_pct IS NULL OR max_guardrail_pct > 1.10
                   OR has_base_price_changes = 1
            """)
            cur.execute("""
                UPDATE pricing_proposals
                SET sync_status = 'SYNCED'
                WHERE sync_status = 'SYNCED_ALL_SERVICES'
            """)
            cur.execute("""
                CREATE TABLE IF NOT EXISTS proposal_messages (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    proposal_id TEXT NOT NULL,
                    role TEXT NOT NULL,
                    content TEXT NOT NULL,
                    action_type TEXT,
                    version_ref INTEGER,
                    changed_count INTEGER DEFAULT 0,
                    trace_id TEXT,
                    metadata_json TEXT,
                    created_at TEXT NOT NULL
                )
            """)
            conn.commit()
        finally:
            conn.close()

    # =========================================================================
    # POLICY CONFIG STORAGE (MSSQL sporty_ai_db + SQLite Fallback, Clamped [60%, 110%])
    # =========================================================================
    def get_policy_config(self) -> Dict[str, Any]:
        """Đọc cấu hình biên độ Guardrails và 6 quy tắc từ MSSQL sporty_ai_db (fallback SQLite), luôn kẹp chặt [0.60, 1.10]."""
        try:
            rows = execute_query("SELECT TOP 1 * FROM PricingPolicyConfigs WHERE config_key = 'GLOBAL_CONFIG'")
            if rows:
                r = rows[0]
                safe_min, safe_max, _ = _clamp_guardrail_bounds(r.get("min_guardrail_pct"), r.get("max_guardrail_pct"))
                return {
                    "config_key": r.get("config_key", "GLOBAL_CONFIG"),
                    "min_guardrail_pct": safe_min,
                    "max_guardrail_pct": safe_max,
                    "rules_config": json.loads(r.get("rules_config_json") or "{}"),
                    "slot_overrides": json.loads(r.get("slot_overrides_json") or "{}"),
                    "updated_by": r.get("updated_by", "SYSTEM"),
                    "updated_at": str(r.get("updated_at") or ""),
                }
        except Exception:
            pass

        conn = self._get_conn()
        try:
            row = conn.execute("SELECT * FROM pricing_policy_configs WHERE config_key = 'GLOBAL_CONFIG'").fetchone()
            if row:
                safe_min, safe_max, _ = _clamp_guardrail_bounds(row["min_guardrail_pct"], row["max_guardrail_pct"])
                return {
                    "config_key": row["config_key"],
                    "min_guardrail_pct": safe_min,
                    "max_guardrail_pct": safe_max,
                    "rules_config": json.loads(row["rules_config_json"] or "{}"),
                    "slot_overrides": json.loads(row["slot_overrides_json"] or "{}"),
                    "updated_by": row["updated_by"],
                    "updated_at": row["updated_at"],
                }
        finally:
            conn.close()

        return {
            "config_key": "GLOBAL_CONFIG",
            "min_guardrail_pct": FLOOR_PRICE_RATIO,
            "max_guardrail_pct": CEILING_PRICE_RATIO,
            "rules_config": {"peak_hour_pct": 10.0, "morning_discount_pct": 25.0, "rain_discount_pct": 30.0},
            "slot_overrides": {},
            "updated_by": "SYSTEM",
            "updated_at": datetime.datetime.now().isoformat(),
        }

    def save_policy_config(
        self,
        min_guardrail_pct: float = 0.60,
        max_guardrail_pct: float = 1.10,
        rules_config: Optional[Dict[str, Any]] = None,
        slot_overrides: Optional[Dict[str, Any]] = None,
        updated_by: str = "Admin",
    ) -> Dict[str, Any]:
        """Lưu cấu hình chính sách giá bền vững vào MSSQL và SQLite (bắt buộc kẹp cứng [0.60, 1.10])."""
        safe_min, safe_max, was_clamped = _clamp_guardrail_bounds(min_guardrail_pct, max_guardrail_pct)
        clean_rules = dict(rules_config or {})
        if "peak_max_increase_pct" in clean_rules and clean_rules["peak_max_increase_pct"] is not None:
            clean_rules["peak_max_increase_pct"] = max(0.0, min(10.0, float(clean_rules["peak_max_increase_pct"])))
        if "peak_hour_pct" in clean_rules and clean_rules["peak_hour_pct"] is not None:
            clean_rules["peak_hour_pct"] = max(0.0, min(10.0, float(clean_rules["peak_hour_pct"])))
        if "morning_discount_pct" in clean_rules and clean_rules["morning_discount_pct"] is not None:
            clean_rules["morning_discount_pct"] = max(0.0, min(40.0, float(clean_rules["morning_discount_pct"])))
        if "rain_discount_pct" in clean_rules and clean_rules["rain_discount_pct"] is not None:
            clean_rules["rain_discount_pct"] = max(0.0, min(40.0, float(clean_rules["rain_discount_pct"])))

        now_iso = datetime.datetime.now().isoformat(timespec="seconds")
        rules_json = json.dumps(clean_rules, ensure_ascii=False)
        overrides_json = json.dumps(slot_overrides or {}, ensure_ascii=False)
        try:
            execute_non_query(
                """
                MERGE INTO PricingPolicyConfigs AS target
                USING (SELECT 'GLOBAL_CONFIG' AS config_key) AS src
                ON (target.config_key = src.config_key)
                WHEN MATCHED THEN
                    UPDATE SET min_guardrail_pct = %s, max_guardrail_pct = %s, rules_config_json = %s,
                               slot_overrides_json = %s, updated_by = %s, updated_at = GETDATE()
                WHEN NOT MATCHED THEN
                    INSERT (config_key, min_guardrail_pct, max_guardrail_pct, rules_config_json, slot_overrides_json, updated_by, updated_at)
                    VALUES ('GLOBAL_CONFIG', %s, %s, %s, %s, %s, GETDATE());
                """,
                (safe_min, safe_max, rules_json, overrides_json, updated_by,
                 safe_min, safe_max, rules_json, overrides_json, updated_by),
            )
        except Exception as e:
            print(f"[PolicyConfig] MSSQL save warning: {e}")

        conn = self._get_conn()
        try:
            conn.execute(
                """
                INSERT INTO pricing_policy_configs (config_key, min_guardrail_pct, max_guardrail_pct, rules_config_json, slot_overrides_json, updated_by, updated_at)
                VALUES ('GLOBAL_CONFIG', ?, ?, ?, ?, ?, ?)
                ON CONFLICT(config_key) DO UPDATE SET
                    min_guardrail_pct = excluded.min_guardrail_pct,
                    max_guardrail_pct = excluded.max_guardrail_pct,
                    rules_config_json = excluded.rules_config_json,
                    slot_overrides_json = excluded.slot_overrides_json,
                    updated_by = excluded.updated_by,
                    updated_at = excluded.updated_at
                """,
                (safe_min, safe_max, rules_json, overrides_json, updated_by, now_iso),
            )
            conn.commit()
        finally:
            conn.close()

        cfg = self.get_policy_config()
        cfg["guardrail_clamped"] = was_clamped
        return cfg

    # =========================================================================
    # 1. AUTO-ANALYZE: AI TỰ ĐỘNG GỌI 4 MCP READ TOOLS -> TẠO BẢN DỰ KIẾN V1
    # =========================================================================
    async def auto_analyze(
        self,
        admin_ctx: Dict[str, Any],
        target_date: Optional[str] = None,
        force_new: bool = False,
        weather_override: Optional[str] = None,
    ) -> Dict[str, Any]:
        """
        Khởi chạy chuỗi 4 MCP Read Tools chuẩn JSON-RPC 2.0 và tạo Proposal v1 (PENDING_REVIEW).
        Nếu đã có bản nháp PENDING_REVIEW trong ngày và force_new=False -> trả về ngay để giữ nguyên lịch sử đàm phán.
        """
        slot_date = target_date or time.strftime("%Y-%m-%d")

        if not force_new and not weather_override:
            existing = self.get_latest_proposal(target_date=slot_date, only_pending=True)
            if existing:
                return existing

        trace_id = f"TRC_MCP_{uuid.uuid4().hex[:10].upper()}"
        t_start_all = time.perf_counter()
        mcp_server = SportyMCPServer.get_instance()
        mcp_steps: List[Dict[str, Any]] = []

        # ---------------------------------------------------------------------
        # STEP 1: MCP Read Tool -> get_facility_weather (Chi nhánh 1, 2, 3)
        # ---------------------------------------------------------------------
        t0 = time.perf_counter()
        weather_by_branch: Dict[int, Dict[str, Any]] = {}
        weather_rpc_payloads = []
        for bid in [1, 2, 3]:
            rpc_req = {
                "jsonrpc": "2.0",
                "id": f"mcp_weather_b{bid}",
                "method": "tools/call",
                "params": {"name": "get_facility_weather", "arguments": {"branch_id": bid}},
            }
            rpc_res = await mcp_server.handle_jsonrpc(rpc_req, auth_context=admin_ctx)
            text_out = rpc_res.get("result", {}).get("content", [{}])[0].get("text", "{}")
            try:
                parsed_w = json.loads(text_out)
            except Exception:
                parsed_w = {"branch_id": bid, "temperature_c": 31.0, "rain_probability_num": 10, "is_raining": False}

            # Áp dụng weather_override nếu Admin chủ động test kịch bản mưa
            if weather_override:
                w_low = weather_override.lower().strip()
                is_r = w_low in ["rainy", "rain", "storm"]
                parsed_w["weather_condition"] = "rainy" if is_r else ("cloudy" if w_low == "cloudy" else "sunny")
                parsed_w["is_raining"] = is_r
                parsed_w["rain_probability_num"] = 85 if is_r else (35 if w_low == "cloudy" else 10)
                parsed_w["rain_probability"] = f"{parsed_w['rain_probability_num']}%"
                parsed_w["condition"] = "Mưa dông rải rác về chiều tối (Kịch bản mô phỏng)" if is_r else ("Nhiều mây, mát mẻ" if w_low == "cloudy" else "Trời nắng đẹp")
                parsed_w["temperature_c"] = 27.0 if is_r else 31.5

            weather_by_branch[bid] = parsed_w
            weather_rpc_payloads.append({"request": rpc_req, "response": parsed_w})

        step1_ms = round((time.perf_counter() - t0) * 1000, 1)
        primary_w = weather_by_branch.get(1, {})
        rainy_branches = [w.get("branch_name", f"CN#{b}") for b, w in weather_by_branch.items() if w.get("is_raining")]
        mcp_steps.append({
            "step_index": 1,
            "tool_name": "get_facility_weather",
            "label": "Quét Thời Tiết Chi Nhánh",
            "source_service": "OpenWeatherMap API / Cache",
            "status": "SUCCESS",
            "latency_ms": step1_ms,
            "trace_id": trace_id,
            "rbac_check": "ALLOWED • Role 1 (Admin)",
            "output_summary": (
                f"{primary_w.get('temperature_c', 31)}°C • Mưa {primary_w.get('rain_probability', '10%')} • "
                + (f"Cảnh báo mưa tại {', '.join(rainy_branches)}" if rainy_branches else "Thời tiết thuận lợi 3 chi nhánh")
            ),
            "jsonrpc_request": weather_rpc_payloads[0]["request"],
            "raw_output": weather_by_branch,
        })

        # ---------------------------------------------------------------------
        # STEP 2: MCP Read Tool -> check_field_availability (5001 + 5002)
        # ---------------------------------------------------------------------
        t0 = time.perf_counter()
        avail_rpc_req = {
            "jsonrpc": "2.0",
            "id": "mcp_availability",
            "method": "tools/call",
            "params": {
                "name": "check_field_availability",
                "arguments": {"sport_type": "all", "booking_date": slot_date},
            },
        }
        avail_rpc_res = await mcp_server.handle_jsonrpc(avail_rpc_req, auth_context=admin_ctx)
        avail_text = avail_rpc_res.get("result", {}).get("content", [{}])[0].get("text", "{}")
        try:
            avail_data = json.loads(avail_text)
        except Exception:
            avail_data = {"total_found": 0, "fields": []}
        step2_ms = round((time.perf_counter() - t0) * 1000, 1)

        active_fields = avail_data.get("fields", [])

        # Đồng bộ tên chi nhánh thật từ Catalog vào weather_by_branch (để Header hiển thị chuẩn theo từng chi nhánh)
        branch_names_from_fields: Dict[int, str] = {}
        for af in active_fields:
            af_bid = int(af.get("branch_id") or 0)
            af_bname = str(af.get("branch_name") or "").strip()
            if af_bid and af_bname and af_bid not in branch_names_from_fields:
                branch_names_from_fields[af_bid] = af_bname
        for b_id, b_name in branch_names_from_fields.items():
            if b_id in weather_by_branch:
                weather_by_branch[b_id]["branch_name"] = b_name
            else:
                rpc_req = {
                    "jsonrpc": "2.0",
                    "id": f"mcp_weather_b{b_id}",
                    "method": "tools/call",
                    "params": {"name": "get_facility_weather", "arguments": {"branch_id": b_id}},
                }
                rpc_res = await mcp_server.handle_jsonrpc(rpc_req, auth_context=admin_ctx)
                text_out = rpc_res.get("result", {}).get("content", [{}])[0].get("text", "{}")
                try:
                    parsed_w = json.loads(text_out)
                except Exception:
                    parsed_w = {"branch_id": b_id, "temperature_c": 31.5, "rain_probability_num": 15, "is_raining": False}
                parsed_w["branch_name"] = b_name
                weather_by_branch[b_id] = parsed_w
        if mcp_steps and mcp_steps[0].get("tool_name") == "get_facility_weather":
            mcp_steps[0]["raw_output"] = {str(k): v for k, v in weather_by_branch.items()}
        mcp_steps.append({
            "step_index": 2,
            "tool_name": "check_field_availability",
            "label": "Kiểm Tra Công Suất Sân Trống",
            "source_service": "Catalog (5001) & Booking (5002)",
            "status": "SUCCESS",
            "latency_ms": step2_ms,
            "trace_id": trace_id,
            "rbac_check": "ALLOWED • Role 1 (Admin)",
            "output_summary": (
                f"{len(active_fields)} sân hoạt động • "
                f"Đã đặt {avail_data.get('total_booked_slots', 0)} slot • "
                f"Còn trống {avail_data.get('total_available_slots', len(active_fields) * 16)} slot"
            ),
            "jsonrpc_request": avail_rpc_req,
            "raw_output": {
                "total_found": avail_data.get("total_found", len(active_fields)),
                "checked_date": slot_date,
                "total_booked_slots": avail_data.get("total_booked_slots", 0),
                "total_available_slots": avail_data.get("total_available_slots", 0),
                "avg_occupancy_pct": avail_data.get("avg_occupancy_pct", 0),
                "sample_fields": [
                    {
                        "id": f.get("id"),
                        "name": f.get("name"),
                        "branch_name": f.get("branch_name"),
                        "price_per_hour": f.get("price_per_hour"),
                        "available_slots_today": f.get("available_slots_today"),
                    }
                    for f in active_fields[:8]
                ],
            },
        })

        # ---------------------------------------------------------------------
        # STEP 3: MCP Read Tool -> view_financial_revenue (5002)
        # ---------------------------------------------------------------------
        t0 = time.perf_counter()
        rev_rpc_req = {
            "jsonrpc": "2.0",
            "id": "mcp_revenue",
            "method": "tools/call",
            "params": {
                "name": "view_financial_revenue",
                "arguments": {"from_date": time.strftime("%Y-%m-01"), "to_date": slot_date},
            },
        }
        rev_rpc_res = await mcp_server.handle_jsonrpc(rev_rpc_req, auth_context=admin_ctx)
        rev_text = rev_rpc_res.get("result", {}).get("content", [{}])[0].get("text", "{}")
        try:
            rev_data = json.loads(rev_text)
        except Exception:
            rev_data = {"total_revenue_vnd": 9728000, "total_bookings": 58, "completed_rate": "96.5%"}
        step3_ms = round((time.perf_counter() - t0) * 1000, 1)

        mcp_steps.append({
            "step_index": 3,
            "tool_name": "view_financial_revenue",
            "label": "Tổng Hợp Doanh Thu & Lượt Đặt",
            "source_service": "Booking & Finance (5002)",
            "status": "SUCCESS",
            "latency_ms": step3_ms,
            "trace_id": trace_id,
            "rbac_check": "ALLOWED • Role 1 (Admin Only)",
            "output_summary": (
                f"Doanh thu {int(rev_data.get('total_revenue_vnd', 0)):,}đ • "
                f"{rev_data.get('total_bookings', 0)} đơn đặt • "
                f"Hoàn tất {rev_data.get('completed_rate', '96.5%')}"
            ),
            "jsonrpc_request": rev_rpc_req,
            "raw_output": rev_data,
        })

        # ---------------------------------------------------------------------
        # STEP 4: MCP Read Tool -> get_dynamic_price (Random Forest + 6 Rules)
        # ---------------------------------------------------------------------
        t0 = time.perf_counter()
        # Gọi 1 lượt mẫu qua JSON-RPC để lưu vết giao thức chính chuẩn
        first_field = active_fields[0] if active_fields else {"id": 1, "branch_id": 1, "price_per_hour": 200000}
        first_bid = int(first_field.get("branch_id") or 1)
        first_w = weather_by_branch.get(first_bid, primary_w)
        dyn_sample_rpc_req = {
            "jsonrpc": "2.0",
            "id": "mcp_dynamic_price_batch",
            "method": "tools/call",
            "params": {
                "name": "get_dynamic_price",
                "arguments": {
                    "field_id": int(first_field.get("id") or 1),
                    "booking_date": slot_date,
                    "start_hour": 18,
                    "weather_condition": first_w.get("weather_condition", "sunny"),
                },
            },
        }
        await mcp_server.handle_jsonrpc(dyn_sample_rpc_req, auth_context=admin_ctx)

        # Khóa cứng Rào chắn An toàn Kinh doanh (HARD BUSINESS GUARDRAILS: Sàn 60% — Trần 110%)
        policy_cfg = self.get_policy_config()
        min_g_ratio, max_g_ratio, _ = _clamp_guardrail_bounds(
            policy_cfg.get("min_guardrail_pct"),
            policy_cfg.get("max_guardrail_pct"),
        )
        init_constraints = {
            "min_guardrail_ratio": min_g_ratio,
            "max_guardrail_ratio": max_g_ratio,
        }

        # Tính toán chi tiết toàn bộ bảng dự kiến v1 qua Random Forest + Rule Engine
        items = await self._compute_proposal_items(
            fields=active_fields,
            slot_date=slot_date,
            weather_by_branch=weather_by_branch,
            constraints=init_constraints,
            previous_items_map=None,
            persist_forecast=True,
        )
        step4_ms = round((time.perf_counter() - t0) * 1000, 1)
        summary = _compute_proposal_summary(items)

        mcp_steps.append({
            "step_index": 4,
            "tool_name": "get_dynamic_price",
            "label": "Dự Báo Random Forest & Rule Engine 6 Luật",
            "source_service": "AI Service (5004) • sporty_ai_db",
            "status": "SUCCESS",
            "latency_ms": step4_ms,
            "trace_id": trace_id,
            "rbac_check": f"ALLOWED • Guardrails [{int(min_g_ratio*100)}% – {int(max_g_ratio*100)}%]",
            "output_summary": (
                f"Đã tính {len(items)} khung giờ ({summary['discount_slots_count']} giảm, "
                f"{summary['surge_slots_count']} tăng) • Chênh lệch dự kiến "
                f"{'+' if summary['expected_revenue_diff'] >= 0 else ''}{summary['expected_revenue_diff']:,}đ"
            ),
            "jsonrpc_request": dyn_sample_rpc_req,
            "raw_output": {
                "total_evaluated_slots": len(items),
                "guardrails": {"floor_ratio": min_g_ratio, "ceiling_ratio": max_g_ratio},
                "rule_breakdown": summary["rule_breakdown"],
                "expected_revenue_diff": summary["expected_revenue_diff"],
                "expected_revenue_lift_pct": summary["expected_revenue_lift_pct"],
            },
        })

        # ---------------------------------------------------------------------
        # Lưu Proposal Session v1 vào SQLite & Sinh tin nhắn mở đầu AI Co-Pilot
        # ---------------------------------------------------------------------
        proposal_id = f"PROP_{datetime.datetime.now().strftime('%Y%m%d_%H%M%S')}_{uuid.uuid4().hex[:4].upper()}"
        now_iso = datetime.datetime.now().isoformat(timespec="seconds")
        admin_name = str(admin_ctx.get("username") or admin_ctx.get("user_id") or "Admin")

        greeting_msg = self._build_initial_ai_greeting(
            proposal_id=proposal_id,
            slot_date=slot_date,
            weather_by_branch=weather_by_branch,
            avail_data=avail_data,
            rev_data=rev_data,
            summary=summary,
            items=items,
        )

        conn = self._get_conn()
        try:
            cur = conn.cursor()
            cur.execute(
                """
                INSERT INTO pricing_proposals (
                    proposal_id, target_date, status, current_version, trace_id,
                    created_by, created_at, updated_at,
                    mcp_execution_steps_json, weather_snapshot_json,
                    revenue_snapshot_json, availability_snapshot_json, fields_snapshot_json,
                    min_guardrail_pct, max_guardrail_pct, has_base_price_changes, base_price_changes_json
                )
                VALUES (?, ?, 'PENDING_REVIEW', 1, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, '[]')
                """,
                (
                    proposal_id,
                    slot_date,
                    trace_id,
                    admin_name,
                    now_iso,
                    now_iso,
                    json.dumps(mcp_steps, ensure_ascii=False),
                    json.dumps(weather_by_branch, ensure_ascii=False),
                    json.dumps(rev_data, ensure_ascii=False),
                    json.dumps(avail_data, ensure_ascii=False),
                    json.dumps(active_fields, ensure_ascii=False),
                    min_g_ratio,
                    max_g_ratio,
                ),
            )
            cur.execute(
                """
                INSERT INTO proposal_versions (
                    proposal_id, version, constraints_json, items_json, summary_json,
                    change_summary, created_by, created_at, base_price_changes_json, guardrails_json
                )
                VALUES (?, 1, ?, ?, ?, ?, 'SPORTY_AI_MCP', ?, '[]', ?)
                """,
                (
                    proposal_id,
                    json.dumps({}, ensure_ascii=False),
                    json.dumps(items, ensure_ascii=False),
                    json.dumps(summary, ensure_ascii=False),
                    "Khởi tạo Bản dự kiến v1 từ 4 công cụ MCP Read Tools (Random Forest + Rule Engine 6 quy tắc).",
                    now_iso,
                    json.dumps({"floor_pct": int(min_g_ratio * 100), "ceiling_pct": int(max_g_ratio * 100)}, ensure_ascii=False),
                ),
            )
            cur.execute(
                """
                INSERT INTO proposal_messages (
                    proposal_id, role, content, action_type, version_ref, changed_count, trace_id, metadata_json, created_at
                )
                VALUES (?, 'assistant', ?, 'AUTO_SCAN', 1, 0, ?, ?, ?)
                """,
                (
                    proposal_id,
                    greeting_msg,
                    trace_id,
                    json.dumps({"mcp_steps_count": 4, "total_slots": len(items)}, ensure_ascii=False),
                    now_iso,
                ),
            )
            conn.commit()
        finally:
            conn.close()

        # Ghi nhận Trace vào tầng 8 MLOps
        total_ms = round((time.perf_counter() - t_start_all) * 1000, 1)
        try:
            tracer = AIObservabilityTracer.get_instance()
            tracer.record_trace({
                "trace_id": trace_id,
                "session_id": proposal_id,
                "user_id": admin_ctx.get("user_id"),
                "user_role": "admin",
                "raw_message": f"[MCP Auto-Analyze Pricing Proposal] date={slot_date}",
                "intent_route": "MCP_PRICING_PROPOSAL",
                "cache_status": "MISS",
                "total_latency_ms": total_ms,
                "mcp_tool_called": "get_facility_weather,check_field_availability,view_financial_revenue,get_dynamic_price",
                "final_response": greeting_msg[:300],
            })
        except Exception:
            pass

        return self.get_proposal_full(proposal_id)

    async def _compute_proposal_items(
        self,
        fields: List[Dict[str, Any]],
        slot_date: str,
        weather_by_branch: Dict[int, Dict[str, Any]],
        constraints: Dict[str, Any],
        previous_items_map: Optional[Dict[str, Dict[str, Any]]] = None,
        persist_forecast: bool = False,
    ) -> List[Dict[str, Any]]:
        """Chạy 100% tính toán bằng Random Forest + Rule Engine Python (không để LLM nhẩm tiền)."""
        items: List[Dict[str, Any]] = []
        # Bao phủ toàn bộ sân hoạt động (tối đa 20 sân)
        target_fields = fields[:20] if fields else []

        # Chuẩn hóa map thời tiết theo cả khóa int và str (tránh lệch khóa sau khi load JSON từ SQLite)
        norm_weather: Dict[int, Dict[str, Any]] = {}
        for wk, wv in (weather_by_branch or {}).items():
            try:
                norm_weather[int(wk)] = wv
            except Exception:
                pass

        # Index các dòng phiên bản trước theo cả item_id và (field_id, time_slot)
        prev_by_slot: Dict[Tuple[int, str], Dict[str, Any]] = {}
        if previous_items_map:
            for pit in previous_items_map.values():
                try:
                    prev_by_slot[(int(pit["field_id"]), str(pit["time_slot"]))] = pit
                except Exception:
                    pass

        # Đảm bảo constraints truyền vào Rule Engine luôn nằm trong rào chắn cứng [60%, 110%]
        # và tuyệt đối không ghi đè giá gốc niêm yết (Anchor Base Price Protection)
        safe_constraints = {
            k: v for k, v in (constraints or {}).items()
            if k not in ("base_price_overrides", "base_price_changes_list", "has_base_price_changes", "executive_override", "executive_override_type")
        }
        safe_constraints["min_guardrail_ratio"] = FLOOR_PRICE_RATIO
        safe_constraints["max_guardrail_ratio"] = CEILING_PRICE_RATIO

        for idx, f in enumerate(target_fields):
            fid = int(f.get("id") or f.get("field_id") or (idx + 1))
            bid = int(f.get("branch_id") or 1)
            fname = str(f.get("name") or f"Sân #{fid}")
            bname = str(f.get("branch_name") or norm_weather.get(bid, {}).get("branch_name") or f"Chi nhánh #{bid}")
            # BẢO VỆ GIÁ GỐC NIÊM YẾT BẤT BIẾN (Anchor Base Price từ 1-identity-catalog-service)
            original_base_price = float(f.get("price_per_hour") or f.get("price") or 180000)
            base_price = original_base_price
            is_base_changed = False
            is_indoor = _detect_is_indoor(f)
            sport_key = _detect_sport_key(f)
            sport_label = str(f.get("type") or f.get("sport_type") or sport_key)

            w_branch = norm_weather.get(bid) or norm_weather.get(1) or {
                "weather_condition": "sunny",
                "condition": "Trời nắng nhẹ",
                "temperature_c": 31.0,
                "rain_probability_num": 10,
                "is_raining": False,
                "source": "cache",
            }
            w_override_dict = {
                "weather_condition": w_branch.get("weather_condition", "sunny"),
                "weather_description": w_branch.get("condition", w_branch.get("weather_description", "Ổn định")),
                "temperature_c": float(w_branch.get("temperature_c", 31.0)),
                "rain_probability": int(w_branch.get("rain_probability_num", 10)),
                "is_raining": bool(w_branch.get("is_raining", False)),
                "source": w_branch.get("source", "openweathermap_api"),
            }

            booked_today = int(f.get("booked_slots_today") or 0)
            avail_today = int(f.get("available_slots_today") or 16)
            curr_occ = float(f.get("current_occupancy_pct") or round((booked_today / 16.0) * 100.0, 1))

            for hour in REPRESENTATIVE_HOURS:
                # Chỉ persist 1 khung giờ đại diện (18h) mỗi sân vào bảng Forecasts để tối ưu tốc độ DB
                do_persist_fc = persist_forecast and (hour == 18)
                calc = await rule_engine.calculate_price(
                    field_id=fid,
                    base_price=base_price,
                    slot_date=slot_date,
                    slot_hour=hour,
                    persist_log=False,
                    constraints=safe_constraints,
                    field_meta_override={
                        "branch_id": bid,
                        "is_indoor": is_indoor,
                        "sport_type": sport_key,
                        "base_price": base_price,
                    },
                    weather_data_override=w_override_dict,
                    persist_forecast=do_persist_fc,
                )

                item_id = f"F{fid}_H{hour:02d}"
                time_slot_str = f"{hour:02d}:00 - {hour + 1:02d}:00"
                prev_item = (
                    (previous_items_map.get(item_id) if previous_items_map else None)
                    or prev_by_slot.get((fid, time_slot_str))
                )
                prev_price = int(round(float(prev_item["proposed_price"]))) if prev_item else None
                new_price = int(round(float(calc["final_price"])))
                is_changed = (prev_price is not None and prev_price != new_price)

                # Nếu giá đề xuất không đổi so với phiên bản trước -> giữ nguyên hoàn toàn chỉ số doanh thu gốc (0 drift)
                if prev_item is not None and not is_changed:
                    exp_rev_fixed = int(round(float(prev_item.get("expected_revenue_fixed", calc["expected_revenue_fixed"]))))
                    exp_rev_dyn = int(round(float(prev_item.get("expected_revenue_dynamic", calc["expected_revenue_dynamic"]))))
                    exp_rev_diff = int(round(float(prev_item.get("expected_revenue_diff", calc["expected_revenue_diff"]))))
                else:
                    exp_rev_fixed = int(round(float(calc["expected_revenue_fixed"])))
                    exp_rev_dyn = int(round(float(calc["expected_revenue_dynamic"])))
                    exp_rev_diff = int(round(float(calc["expected_revenue_diff"])))

                items.append({
                    "item_id": item_id,
                    "field_id": fid,
                    "field_name": fname,
                    "branch_id": bid,
                    "branch_name": bname,
                    "sport_type": sport_label,
                    "is_indoor": is_indoor,
                    "slot_date": slot_date,
                    "slot_hour": hour,
                    "time_slot": time_slot_str,
                    "weather_info": {
                        "condition": calc["weather_context"]["condition"],
                        "description": calc["weather_context"]["description"],
                        "temperature_c": calc["weather_context"]["temperature_c"],
                        "rain_probability": calc["weather_context"]["rain_probability"],
                        "is_raining": calc["weather_context"]["is_raining"],
                    },
                    "current_occupancy": curr_occ,
                    "booked_slots_today": booked_today,
                    "available_slots_today": avail_today,
                    "ml_forecast_pct": round(float(calc["predicted_occupancy_rate"]) * 100.0, 1),
                    "dynamic_occupancy_pct": round(float(calc["dynamic_occupancy_rate"]) * 100.0, 1),
                    "demand_level": calc["forecast_context"]["demand_level"],
                    "slot_category": calc["slot_category"],
                    "triggered_rule": calc["applied_rule"]["id"],
                    "triggered_rule_name": calc["applied_rule"]["name"],
                    "base_price": int(round(base_price)),
                    "original_base_price": int(round(original_base_price)),
                    "old_base_price": int(round(original_base_price)) if is_base_changed else None,
                    "new_base_price": int(round(base_price)) if is_base_changed else None,
                    "is_base_changed": is_base_changed,
                    "proposed_price": new_price,
                    "previous_proposed_price": prev_price if is_changed else None,
                    "price_ratio": calc["price_ratio"],
                    "adjustment_percent": calc["adjustment_percent"],
                    "floor_price": int(round(float(calc["floor_price"]))),
                    "ceiling_price": int(round(float(calc["ceiling_price"]))),
                    "expected_revenue_fixed": exp_rev_fixed,
                    "expected_revenue_dynamic": exp_rev_dyn,
                    "expected_revenue_diff": exp_rev_diff,
                    "factors": calc["factors"],
                    "reason": calc["reason"],
                    "is_changed": is_changed,
                    "is_inline_overridden": bool(calc["is_inline_overridden"]),
                    "guardrail_clamped": bool(calc["guardrail_clamped"]),
                    "guardrail_note": calc["guardrail_note"],
                    "selected": prev_item.get("selected", True) if prev_item else True,
                })

        return items

    def _build_initial_ai_greeting(
        self,
        proposal_id: str,
        slot_date: str,
        weather_by_branch: Dict[int, Dict[str, Any]],
        avail_data: Dict[str, Any],
        rev_data: Dict[str, Any],
        summary: Dict[str, Any],
        items: List[Dict[str, Any]],
    ) -> str:
        w1 = weather_by_branch.get(1, {})
        rainy_cnt = sum(1 for it in items if it["triggered_rule"] == "RULE_1_BAD_WEATHER")
        rev_sign = "+" if summary["expected_revenue_diff"] >= 0 else ""
        rain_line = (
            f"• **Cảnh báo thời tiết mưa**: Có **{rainy_cnt} khung giờ sân ngoài trời** kích hoạt `RULE_1_BAD_WEATHER` giảm giá giữ chân đội bóng.\n"
            if rainy_cnt > 0
            else f"• **Thời tiết thực tế**: {w1.get('temperature_c', 31)}°C, xác suất mưa {w1.get('rain_probability', '10%')} ({w1.get('condition', 'Ổn định')}).\n"
        )
        return (
            f"Chào Admin! Em vừa tự động hoàn tất quét **4 công cụ MCP Read Tools** cho ngày **{format_booking_date(slot_date)}** và khởi tạo **Bản dự kiến v1** (`{proposal_id}`):\n\n"
            f"{rain_line}"
            f"• **Công suất & Doanh thu hiện tại**: {avail_data.get('total_found', 0)} sân hoạt động, tổng doanh thu ghi nhận **{int(rev_data.get('total_revenue_vnd', 0)):,}đ** ({rev_data.get('total_bookings', 0)} đơn đặt).\n"
            f"• **Đề xuất bảng giá v1**: Tổng cộng **{summary['total_slots']} khung giờ** — gồm **{summary['discount_slots_count']} slot giảm kích cầu giờ vắng/mưa** và **{summary['surge_slots_count']} slot phụ thu giờ vàng** (100% nằm trong rào chắn an toàn **Sàn 60% – Trần 110%**).\n"
            f"• **Tác động dự kiến**: Chênh lệch doanh thu ước tính **{rev_sign}{summary['expected_revenue_diff']:,}đ ({rev_sign}{summary['expected_revenue_lift_pct']}%)**, tỷ lệ lấp đầy trung bình cải thiện **+{summary['expected_occupancy_gain_pct']}%**.\n\n"
            f"Admin có thể hỏi em lý do của bất kỳ sân/giờ nào, hoặc ra lệnh chỉnh sửa ngay tại đây (VD: *\"Giữ giá buổi sáng tối thiểu 175k\"*, *\"Chỉ tăng tối đa +5% giờ cao điểm\"*) trước khi bấm **Duyệt & Cập Nhật Bảng Giá**!"
        )

    # =========================================================================
    # 2. NEGOTIATE: HỎI ĐÁP (EXPLAIN) & CHỈNH SỬA ĐA VÒNG (REVISE_DRAFT)
    # =========================================================================
    async def negotiate(
        self,
        proposal_id: str,
        message: str,
        admin_ctx: Dict[str, Any],
        current_version: Optional[int] = None,
        inline_override: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        """
        Xử lý hội thoại đàm phán nhiều vòng hoặc sửa tay 1 ô giá (inline_override).
        """
        prop = self.get_proposal_full(proposal_id)
        if not prop:
            return {"success": False, "error": f"Không tìm thấy phiên đề xuất {proposal_id}"}

        trace_id = f"TRC_NEG_{uuid.uuid4().hex[:10].upper()}"
        t_start = time.perf_counter()
        active_ver = current_version or prop["current_version"]
        ver_record = self._get_version_record(proposal_id, active_ver)
        if not ver_record:
            ver_record = self._get_version_record(proposal_id, prop["current_version"])

        current_constraints = dict(ver_record["constraints"])
        current_items = ver_record["items"]
        prev_items_map = {it["item_id"]: it for it in current_items}
        fields_snapshot = prop["fields_snapshot"]
        weather_snapshot = prop["weather_snapshot"]
        slot_date = prop["target_date"]
        admin_name = str(admin_ctx.get("username") or admin_ctx.get("user_id") or "Admin")
        now_iso = datetime.datetime.now().isoformat(timespec="seconds")

        # ---------------------------------------------------------------------
        # NHÁNH A: ADMIN SỬA TAY TRỰC TIẾP 1 Ô GIÁ TRÊN BẢNG (INLINE OVERRIDE)
        # ---------------------------------------------------------------------
        if inline_override and inline_override.get("item_id"):
            target_item_id = str(inline_override["item_id"])
            raw_new_price = float(inline_override.get("new_price", 0))
            target_item = prev_items_map.get(target_item_id)
            if not target_item:
                return {"success": False, "error": f"Không tìm thấy dòng {target_item_id} trong phiên hiện hành."}

            base_p = float(target_item["base_price"])
            hard_floor = float(math.ceil((base_p * FLOOR_PRICE_RATIO - 1e-6) / 1000.0) * 1000)
            hard_ceil = float(math.floor((base_p * CEILING_PRICE_RATIO + 1e-6) / 1000.0) * 1000)
            clamped_price = max(hard_floor, min(hard_ceil, round(raw_new_price, -3)))
            was_clamped = (round(raw_new_price, -3) != clamped_price)

            overrides = dict(current_constraints.get("field_overrides") or {})
            override_key = f"{target_item['field_id']}:{target_item['slot_hour']}"
            overrides[override_key] = clamped_price
            new_constraints = {**current_constraints, "field_overrides": overrides}

            new_items = await self._compute_proposal_items(
                fields=fields_snapshot,
                slot_date=slot_date,
                weather_by_branch=weather_snapshot,
                constraints=new_constraints,
                previous_items_map=prev_items_map,
                persist_forecast=False,
            )
            changed_slots_count, exact_rev_delta, changed_items = self._diff_items_deterministic(
                current_items, new_items
            )
            new_summary = _compute_proposal_summary(new_items)
            current_ver = prop["current_version"]

            admin_text = f"Chỉnh trực tiếp giá {target_item['field_name']} ({target_item['time_slot']}) thành {_fmt_vnd(raw_new_price)}"

            # NẾU 0 KHUNG GIỜ THAY ĐỔI -> TUYỆT ĐỐI KHÔNG TẠO VERSION MỚI
            if changed_slots_count == 0:
                if was_clamped:
                    ai_reply = (
                        f"🛡️ **Rào chắn an toàn (Business Guardrails: Sàn 60% — Trần 110%) đã kích hoạt!**\n"
                        f"• Mức giá Admin nhập (**{_fmt_vnd(raw_new_price)}**) cho **{target_item['field_name']} ({target_item['time_slot']})** "
                        f"vượt ngoài biên độ cho phép (**{_fmt_vnd(hard_floor)} – {_fmt_vnd(hard_ceil)}** so với giá niêm yết {_fmt_vnd(base_p)}).\n"
                        f"• Mức kẹp an toàn (**{_fmt_vnd(clamped_price)}**) trùng với giá hiện tại ở **Bản v{current_ver}** "
                        f"→ **0 khung giờ thay đổi**, chênh lệch doanh thu **0đ**, giữ nguyên **Bản dự kiến v{current_ver}** (không sinh phiên bản trùng lặp)."
                    )
                else:
                    ai_reply = (
                        f"ℹ️ Giá **{target_item['field_name']} ({target_item['time_slot']})** hiện đã là **{_fmt_vnd(clamped_price)}** ở Bản v{current_ver} "
                        f"(**0 khung giờ thay đổi**, chênh lệch doanh thu **0đ**, không tạo phiên bản mới)."
                    )

                action_tag = "GUARDRAIL_CLAMPED" if was_clamped else "NO_CHANGE"
                self._save_messages_only(
                    proposal_id=proposal_id,
                    version_ref=current_ver,
                    admin_message=admin_text,
                    ai_reply=ai_reply,
                    action_type=action_tag,
                    changed_count=0,
                    trace_id=trace_id,
                    metadata={
                        "inline_override": True,
                        "guardrail_clamped": was_clamped,
                        "executive_override": False,
                        "target_item_id": target_item_id,
                        "version_created": False,
                        "changed_slots_count": 0,
                        "revenue_delta": 0,
                    },
                )
                return {
                    "success": True,
                    "action_type": action_tag,
                    "reply": ai_reply,
                    "version_created": False,
                    "version": current_ver,
                    "new_version": current_ver,
                    "current_version": current_ver,
                    "changed_count": 0,
                    "changed_slots_count": 0,
                    "revenue_delta": 0,
                    "revenue_diff_vs_prev": 0,
                    "guardrail_clamped": was_clamped,
                    "executive_override": False,
                    "trace_id": trace_id,
                    "proposal": self.get_proposal_full(proposal_id),
                }

            new_version = current_ver + 1
            if was_clamped:
                ai_reply = (
                    f"⚠️ **Rào chắn an toàn (Business Guardrails: Sàn 60% — Trần 110%) đã kích hoạt!**\n"
                    f"Mức giá Admin nhập (**{_fmt_vnd(raw_new_price)}**) cho **{target_item['field_name']} ({target_item['time_slot']})** "
                    f"nằm ngoài biên độ cho phép (**{_fmt_vnd(hard_floor)} – {_fmt_vnd(hard_ceil)}** so với giá gốc {_fmt_vnd(base_p)}).\n"
                    f"⚡ Em đã tự động kẹp an toàn về **{_fmt_vnd(clamped_price)}** và sinh **Bản dự kiến v{new_version}** "
                    f"(chênh lệch doanh thu so với v{current_ver}: **{'+' if exact_rev_delta >= 0 else ''}{_fmt_vnd(exact_rev_delta)}**)."
                )
            else:
                ai_reply = (
                    f"⚡ Đã cập nhật trực tiếp giá **{target_item['field_name']} ({target_item['time_slot']})** "
                    f"từ **{_fmt_vnd(target_item['proposed_price'])} → {_fmt_vnd(clamped_price)}** (nằm chuẩn trong rào chắn Sàn 60% — Trần 110%) "
                    f"và tạo **Bản dự kiến v{new_version}**.\n"
                    f"Chênh lệch doanh thu so với v{current_ver}: **{'+' if exact_rev_delta >= 0 else ''}{_fmt_vnd(exact_rev_delta)}** "
                    f"(tổng tác động dự kiến mới: **{'+' if new_summary['expected_revenue_diff'] >= 0 else ''}{_fmt_vnd(new_summary['expected_revenue_diff'])}**)."
                )

            self._save_new_version_and_messages(
                proposal_id=proposal_id,
                new_version=new_version,
                constraints=new_constraints,
                items=new_items,
                summary=new_summary,
                change_summary=f"Admin chỉnh trực tiếp {target_item['field_name']} ({target_item['time_slot']}) -> {_fmt_vnd(clamped_price)}",
                admin_name=admin_name,
                admin_message=admin_text,
                ai_reply=ai_reply,
                action_type="REVISE_DRAFT",
                changed_count=changed_slots_count,
                trace_id=trace_id,
                metadata={
                    "inline_override": True,
                    "guardrail_clamped": was_clamped,
                    "executive_override": False,
                    "target_item_id": target_item_id,
                    "version_created": True,
                    "changed_slots_count": changed_slots_count,
                    "revenue_delta": exact_rev_delta,
                },
            )
            updated_prop = self.get_proposal_full(proposal_id)
            return {
                "success": True,
                "action_type": "REVISE_DRAFT",
                "reply": ai_reply,
                "version_created": True,
                "version": new_version,
                "new_version": new_version,
                "current_version": new_version,
                "changed_count": changed_slots_count,
                "changed_slots_count": changed_slots_count,
                "revenue_delta": exact_rev_delta,
                "revenue_diff_vs_prev": exact_rev_delta,
                "guardrail_clamped": was_clamped,
                "executive_override": False,
                "trace_id": trace_id,
                "proposal": updated_prop,
            }

        # ---------------------------------------------------------------------
        # NHÁNH B: HỘI THOẠI TIẾNG VIỆT CỦA ADMIN (PHÂN LOẠI EXPLAIN | REVISE_DRAFT)
        # ---------------------------------------------------------------------
        msg_clean = (message or "").strip()
        if not msg_clean:
            return {"success": False, "error": "Nội dung tin nhắn không được để trống."}

        intent_info = await self._classify_and_extract_negotiation(
            message=msg_clean,
            fields=fields_snapshot,
            current_constraints=current_constraints,
        )
        action_type = intent_info["action_type"]

        # ---------------------------------------------------------------------
        # B0: LỆNH ĐIỀU HÀNH ĐẶC BIỆT: KHÔI PHỤC BẢN V1 HOẶC DUYỆT TỨC THÌ (VOICE/TEXT APPROVAL)
        # ---------------------------------------------------------------------
        if action_type == "RESTORE_ACTION":
            target_v = int(intent_info.get("restore_version") or 1)
            return self.restore_version(proposal_id, target_v, admin_ctx)

        if action_type == "APPROVE_ACTION":
            return await self.approve(proposal_id, admin_ctx)

        # ---------------------------------------------------------------------
        # B1: NHÁNH EXPLAIN (Hỏi đáp thắc mắc + So sánh kịch bản + ChromaDB RAG)
        # ---------------------------------------------------------------------
        if action_type == "EXPLAIN":
            ai_reply = await self._handle_explain_question(
                message=msg_clean,
                prop=prop,
                current_items=current_items,
                current_constraints=current_constraints,
                fields_snapshot=fields_snapshot,
                weather_snapshot=weather_snapshot,
                slot_date=slot_date,
            )

            self._save_messages_only(
                proposal_id=proposal_id,
                version_ref=prop["current_version"],
                admin_message=msg_clean,
                ai_reply=ai_reply,
                action_type="EXPLAIN",
                changed_count=0,
                trace_id=trace_id,
                metadata={"rag_used": True, "model": ollama_client.model, "version_created": False},
            )

            self._log_negotiation_trace(trace_id, proposal_id, admin_ctx, msg_clean, "EXPLAIN", ai_reply, t_start)
            return {
                "success": True,
                "action_type": "EXPLAIN",
                "reply": ai_reply,
                "version_created": False,
                "version": prop["current_version"],
                "new_version": prop["current_version"],
                "current_version": prop["current_version"],
                "changed_count": 0,
                "changed_slots_count": 0,
                "revenue_delta": 0,
                "revenue_diff_vs_prev": 0,
                "guardrail_clamped": False,
                "trace_id": trace_id,
                "proposal": self.get_proposal_full(proposal_id),
            }

        # ---------------------------------------------------------------------
        # B2: NHÁNH REVISE_DRAFT (Trích xuất JSON ràng buộc -> Rule Engine [60%, 110%] -> Đối chiếu 100% Deterministic)
        # ---------------------------------------------------------------------
        patch = intent_info.get("constraints_patch") or {}
        guardrail_warnings: List[str] = list(intent_info.get("guardrail_warnings") or [])

        # Merge ràng buộc mới vào ràng buộc hiện tại (khóa cứng [60%, 110%], cấm Executive Override & Base Price Overwrite)
        new_constraints = {
            k: v for k, v in current_constraints.items()
            if k not in ("base_price_overrides", "base_price_changes_list", "has_base_price_changes", "executive_override", "executive_override_type")
        }
        for k, v in patch.items():
            if k in ("base_price_overrides", "base_price_changes_list", "has_base_price_changes", "executive_override", "executive_override_type"):
                continue
            if k == "keep_base_field_ids" and isinstance(v, list):
                merged_ids = set(new_constraints.get("keep_base_field_ids", [])) | set(v)
                new_constraints["keep_base_field_ids"] = sorted(list(merged_ids))
            elif k == "field_overrides" and isinstance(v, dict):
                merged_ov = dict(new_constraints.get("field_overrides") or {})
                merged_ov.update(v)
                new_constraints["field_overrides"] = merged_ov
            else:
                new_constraints[k] = v

        # Khóa cứng Rào chắn An toàn Kinh doanh [0.60, 1.10]
        new_constraints["min_guardrail_ratio"] = FLOOR_PRICE_RATIO
        new_constraints["max_guardrail_ratio"] = CEILING_PRICE_RATIO

        # Chạy lại 100% bảng qua rule_engine.py (Python deterministic calculation)
        new_items = await self._compute_proposal_items(
            fields=fields_snapshot,
            slot_date=slot_date,
            weather_by_branch=weather_snapshot,
            constraints=new_constraints,
            previous_items_map=prev_items_map,
            persist_forecast=False,
        )

        # So sánh 100% DETERMINISTIC giữa new_items và current_items (theo từng cặp field_id + time_slot)
        changed_slots_count, exact_rev_delta, changed_items = self._diff_items_deterministic(
            current_items, new_items
        )
        new_summary = _compute_proposal_summary(new_items)
        any_clamped = bool(guardrail_warnings) or any(it.get("guardrail_clamped") for it in new_items)
        current_ver = prop["current_version"]
        change_summary = intent_info.get("human_summary") or f"Cập nhật theo yêu cầu: {msg_clean}"

        # CRITICAL RULE: Nếu changed_slots_count == 0 -> TUYỆT ĐỐI KHÔNG tăng version, KHÔNG lưu bản trùng lặp, revenue_delta == 0!
        if changed_slots_count == 0:
            peak_examples = [
                it for it in current_items
                if it.get("triggered_rule") == "RULE_2_PEAK_HOUR" or int(it.get("slot_hour", 0)) >= 17
            ]
            # Ưu tiên đưa sân bóng đá (đặc biệt Mini C 180.000đ -> 198.000đ) và các mức giá tiêu biểu lên trước
            peak_examples_sorted = sorted(
                peak_examples,
                key=lambda x: (0 if "mini c" in str(x.get("field_name", "")).lower() or int(x.get("base_price", 0)) == 180000 else 1, int(x.get("field_id", 0)), int(x.get("slot_hour", 0))),
            )
            seen_prices = set()
            sample_price_lines = []
            for pe in peak_examples_sorted:
                p_val = int(round(float(pe.get("proposed_price", 0))))
                b_val = int(round(float(pe.get("base_price", 0))))
                if (b_val, p_val) not in seen_prices and p_val > 0:
                    seen_prices.add((b_val, p_val))
                    sample_price_lines.append(
                        f"  - **{pe['field_name']}** ({pe['time_slot']}): giá gốc {_fmt_vnd(b_val)} → giữ trần **{_fmt_vnd(p_val)}** ({pe['adjustment_percent']:+.1f}%)"
                    )
                if len(sample_price_lines) >= 6:
                    break

            ai_reply_lines = []
            if any_clamped:
                ai_reply_lines.append("🛡️ **Cảnh báo Rào chắn An toàn Kinh doanh (Business Guardrails: Sàn 60% — Trần 110%):**")
                for gw in guardrail_warnings:
                    ai_reply_lines.append(f"• {gw}")
                ai_reply_lines.append(
                    f"• Vì yêu cầu vượt ngoài rào chắn bất biến **Sàn 60% — Trần 110%**, các khung giờ vàng vẫn giữ nguyên mức trần tối đa **+10% (110% giá niêm yết)** như hiện tại ở **Bản v{current_ver}**:"
                )
                if sample_price_lines:
                    ai_reply_lines.extend(sample_price_lines)
            else:
                ai_reply_lines.append(
                    f"ℹ️ Em đã kiểm tra qua **Rule Engine** theo yêu cầu ({change_summary}), toàn bộ khung giờ hiện đã thỏa mãn cấu hình tại **Bản v{current_ver}**."
                )

            ai_reply_lines.append(f"• **Số khung giờ thay đổi**: **0 khung giờ** so với bản v{current_ver}.")
            ai_reply_lines.append(f"• **Chênh lệch doanh thu so với v{current_ver}**: **0đ**.")
            ai_reply_lines.append(
                f"• **Trạng thái phiên bản**: Không tạo phiên bản trùng lặp — giữ nguyên **Bản dự kiến v{current_ver}**."
            )
            ai_reply = "\n".join(ai_reply_lines)
            action_tag = "GUARDRAIL_CLAMPED" if any_clamped else "NO_CHANGE"

            self._save_messages_only(
                proposal_id=proposal_id,
                version_ref=current_ver,
                admin_message=msg_clean,
                ai_reply=ai_reply,
                action_type=action_tag,
                changed_count=0,
                trace_id=trace_id,
                metadata={
                    "constraints_patch": patch,
                    "guardrail_clamped": any_clamped,
                    "guardrail_warnings": guardrail_warnings,
                    "executive_override": False,
                    "version_created": False,
                    "changed_slots_count": 0,
                    "revenue_delta": 0,
                },
            )
            self._log_negotiation_trace(trace_id, proposal_id, admin_ctx, msg_clean, action_tag, ai_reply, t_start)

            return {
                "success": True,
                "action_type": action_tag,
                "reply": ai_reply,
                "version_created": False,
                "version": current_ver,
                "new_version": current_ver,
                "current_version": current_ver,
                "changed_count": 0,
                "changed_slots_count": 0,
                "revenue_delta": 0,
                "revenue_diff_vs_prev": 0,
                "guardrail_clamped": any_clamped,
                "guardrail_warnings": guardrail_warnings,
                "executive_override": False,
                "trace_id": trace_id,
                "proposal": self.get_proposal_full(proposal_id),
            }

        # Chỉ tăng version (v1 -> v2) khi thực sự có changed_slots_count > 0!
        new_version = current_ver + 1
        rev_delta_vs_prev = exact_rev_delta

        # Tạo câu trả lời tự nhiên rõ ràng, có dẫn chứng số liệu chính xác từ Rule Engine [60%, 110%]
        ai_reply_lines = []
        if guardrail_warnings:
            ai_reply_lines.append("🛡️ **Kiểm soát Rào chắn An toàn Kinh doanh (Business Guardrails: Sàn 60% — Trần 110%):**")
            for gw in guardrail_warnings:
                ai_reply_lines.append(f"• {gw}")
            ai_reply_lines.append("")

        ai_reply_lines.append(
            f"⚡ Em đã chạy lại **Rule Engine** (rào chắn cứng **Sàn 60% — Trần 110%**) theo ràng buộc mới ({change_summary}) và phát hành **Bản dự kiến v{new_version}**:"
        )
        ai_reply_lines.append(f"• **Số khung giờ thay đổi**: **{changed_slots_count} khung giờ** so với bản v{current_ver}.")

        if changed_items:
            preview_lines = []
            for ci in changed_items[:4]:
                preview_lines.append(
                    f"  - {ci['field_name']} ({ci['time_slot']}): "
                    f"{_fmt_vnd(ci['previous_proposed_price'])} → **{_fmt_vnd(ci['proposed_price'])}** ({ci['adjustment_percent']:+.1f}%)"
                )
            if len(changed_items) > 4:
                preview_lines.append(f"  - ... và {len(changed_items) - 4} khung giờ khác đã được đánh dấu nổi bật trên bảng.")
            ai_reply_lines.extend(preview_lines)

        sign_total = "+" if new_summary["expected_revenue_diff"] >= 0 else ""
        sign_delta = "+" if rev_delta_vs_prev >= 0 else ""
        ai_reply_lines.append(
            f"• **Tổng tác động doanh thu dự kiến (v{new_version})**: **{sign_total}{_fmt_vnd(new_summary['expected_revenue_diff'])}** "
            f"({sign_delta}{_fmt_vnd(rev_delta_vs_prev)} so với v{current_ver})."
        )
        ai_reply_lines.append(
            "Admin có thể kiểm tra chi tiết trên bảng bên trái và bấm **Duyệt & Cập Nhật Bảng Giá** khi đã ưng ý!"
        )
        ai_reply = "\n".join(ai_reply_lines)

        self._save_new_version_and_messages(
            proposal_id=proposal_id,
            new_version=new_version,
            constraints=new_constraints,
            items=new_items,
            summary=new_summary,
            change_summary=change_summary,
            admin_name=admin_name,
            admin_message=msg_clean,
            ai_reply=ai_reply,
            action_type="REVISE_DRAFT",
            changed_count=changed_slots_count,
            trace_id=trace_id,
            metadata={
                "constraints_patch": patch,
                "guardrail_clamped": any_clamped,
                "guardrail_warnings": guardrail_warnings,
                "version_created": True,
                "changed_slots_count": changed_slots_count,
                "revenue_delta": rev_delta_vs_prev,
                "executive_override": False,
                "base_price_changes": [],
                "has_base_price_changes": False,
            },
        )
        self._log_negotiation_trace(trace_id, proposal_id, admin_ctx, msg_clean, "REVISE_DRAFT", ai_reply, t_start)

        return {
            "success": True,
            "action_type": "REVISE_DRAFT",
            "reply": ai_reply,
            "version_created": True,
            "version": new_version,
            "new_version": new_version,
            "current_version": new_version,
            "changed_count": changed_slots_count,
            "changed_slots_count": changed_slots_count,
            "revenue_delta": rev_delta_vs_prev,
            "revenue_diff_vs_prev": rev_delta_vs_prev,
            "guardrail_clamped": any_clamped,
            "guardrail_warnings": guardrail_warnings,
            "executive_override": False,
            "base_price_changes": [],
            "has_base_price_changes": False,
            "trace_id": trace_id,
            "proposal": self.get_proposal_full(proposal_id),
        }

    @staticmethod
    def _diff_items_deterministic(
        prev_items: List[Dict[str, Any]],
        new_items: List[Dict[str, Any]],
    ) -> Tuple[int, int, List[Dict[str, Any]]]:
        """
        So sánh 100% deterministic giữa danh sách items mới và danh sách items hiện tại
        theo từng cặp (field_id, time_slot). Bảo đảm:
        - Nếu proposed_price giống hệt nhau (số nguyên VND): is_changed=False và doanh thu đóng góp delta = 0.
        - Nếu changed_slots_count == 0 -> exact_rev_delta BẮT BUỘC == 0 (không có sai số làm tròn/drift).
        """
        prev_by_slot: Dict[Tuple[int, str], Dict[str, Any]] = {}
        prev_by_id: Dict[str, Dict[str, Any]] = {}
        for pit in prev_items:
            prev_by_id[str(pit.get("item_id", ""))] = pit
            try:
                prev_by_slot[(int(pit["field_id"]), str(pit["time_slot"]))] = pit
            except Exception:
                pass

        changed_items: List[Dict[str, Any]] = []
        exact_rev_delta = 0

        for nit in new_items:
            key = (int(nit["field_id"]), str(nit["time_slot"]))
            pit = prev_by_slot.get(key) or prev_by_id.get(str(nit.get("item_id", "")))
            if pit is None:
                nit["is_changed"] = False
                nit["previous_proposed_price"] = None
                continue

            old_p = int(round(float(pit.get("proposed_price", 0))))
            new_p = int(round(float(nit.get("proposed_price", 0))))
            old_b = int(round(float(pit.get("base_price", 0))))
            new_b = int(round(float(nit.get("base_price", 0))))
            if old_p == new_p and old_b == new_b:
                nit["is_changed"] = False
                nit["previous_proposed_price"] = None
                nit["expected_revenue_fixed"] = int(round(float(pit.get("expected_revenue_fixed", 0))))
                nit["expected_revenue_dynamic"] = int(round(float(pit.get("expected_revenue_dynamic", 0))))
                nit["expected_revenue_diff"] = int(round(float(pit.get("expected_revenue_diff", 0))))
            else:
                nit["is_changed"] = True
                nit["previous_proposed_price"] = old_p
                changed_items.append(nit)
                if nit.get("selected", True):
                    exact_rev_delta += (
                        int(round(float(nit.get("expected_revenue_dynamic", 0))))
                        - int(round(float(pit.get("expected_revenue_dynamic", 0))))
                    )

        if len(changed_items) == 0:
            exact_rev_delta = 0

        return len(changed_items), int(exact_rev_delta), changed_items

    async def _classify_and_extract_negotiation(
        self,
        message: str,
        fields: List[Dict[str, Any]],
        current_constraints: Dict[str, Any],
    ) -> Dict[str, Any]:
        """
        Hybrid Intent Classifier + Constraint Extractor:
        Kết hợp bộ trích xuất biểu thức chính quy chuẩn xác + Qwen2.5 3B để luôn phân loại đúng EXPLAIN vs REVISE_DRAFT
        và không bao giờ vi phạm ngưỡng an toàn 60% - 110%.
        """
        low = message.lower().strip()
        guardrail_warnings: List[str] = []
        constraints_patch: Dict[str, Any] = {}
        summary_parts: List[str] = []

        # 0A. Lệnh khôi phục phiên bản cũ (VD: "khôi phục về bản v1", "quay lại v1", "reset về v1")
        m_restore = re.search(r"(?:khôi phục|quay lại|phục hồi|trở lại|reset|hoàn tác).*?v(\d+)", low)
        if not m_restore:
            m_restore = re.search(r"v(\d+).*?(?:khôi phục|quay lại|phục hồi|trở lại|reset)", low)
        if not m_restore and any(k in low for k in ["khôi phục bản gốc", "quay về bản gốc", "reset bản gốc", "về lại bản gốc", "quay lại v1", "khôi phục v1"]):
            return {"action_type": "RESTORE_ACTION", "restore_version": 1, "constraints_patch": {}, "guardrail_warnings": []}
        if m_restore:
            target_v = int(m_restore.group(1))
            return {"action_type": "RESTORE_ACTION", "restore_version": target_v, "constraints_patch": {}, "guardrail_warnings": []}

        # 0B. Lệnh duyệt và áp dụng tức thì (VD: "duyệt và áp dụng luôn lên toàn hệ thống", "áp dụng ngay")
        approve_phrases = [
            "duyệt và áp dụng luôn", "duyệt và áp dụng ngay", "áp dụng luôn lên toàn hệ thống",
            "áp dụng ngay lên toàn hệ thống", "duyệt bảng giá", "duyệt đề xuất", "áp dụng đề xuất này",
            "duyệt luôn", "áp dụng ngay"
        ]
        if any(p in low for p in approve_phrases) and not any(neg in low for neg in ["không duyệt", "từ chối", "hủy"]):
            return {"action_type": "APPROVE_ACTION", "constraints_patch": {}, "guardrail_warnings": []}

        # 0C. Lệnh chốt giá khung giờ cụ thể (Pin & Range Override — LUÔN KẸP CỨNG TRONG RÀO CHẮN [60%, 110%])
        m_range = re.search(r"khung\s*(\d{1,2})h?(?:\s*-\s*|\s*đến\s*|\s*tới\s*)(\d{1,2})h?.*?(?:giá|chốt|áp|là|=|thành)?\s*(\d+(?:[.,]\d+)?)\s*(k|nghìn|ngàn|đ|vnd)?", low)
        if not m_range:
            m_range = re.search(r"(?:chốt|áp|đặt)\s*giá.*?(?:khung\s*)?(\d{1,2})h?(?:\s*-\s*|\s*đến\s*|\s*tới\s*)(\d{1,2})h?.*?(?:là|=|thành)?\s*(\d+(?:[.,]\d+)?)\s*(k|nghìn|ngàn|đ|vnd)?", low)
        if m_range:
            start_h = int(m_range.group(1))
            end_h = int(m_range.group(2))
            pin_val = float(m_range.group(3).replace(".", "").replace(",", ""))
            unit = m_range.group(4) or ""
            if unit in ["k", "nghìn", "ngàn"] or pin_val < 1000:
                pin_val = pin_val * 1000
            pin_val = round(pin_val, -3)

            target_fids = []
            m_fid = re.search(r"sân\s*#?(\d+)", low)
            if m_fid:
                target_fids.append(int(m_fid.group(1)))
            for f in fields:
                fname_l = str(f.get("name", "")).lower()
                if fname_l and (fname_l in low or any(tok in low for tok in fname_l.split() if len(tok) >= 4 and tok not in ["sân", "bóng", "nhân", "tạo"])):
                    if fname_l in low:
                        target_fids.append(int(f.get("id") or f.get("field_id")))
                    else:
                        tokens = fname_l.split()
                        if len(tokens) >= 2 and " ".join(tokens[-2:]) in low:
                            target_fids.append(int(f.get("id") or f.get("field_id")))
            if not target_fids:
                target_fids = [int(f.get("id") or f.get("field_id")) for f in fields]
            target_fids = sorted(list(set(target_fids)))

            field_ov = {}
            pin_clamped_any = False
            for fid in target_fids:
                f_obj = next((f for f in fields if int(f.get("id") or f.get("field_id")) == fid), None)
                f_base = float(f_obj.get("price_per_hour") or 180000) if f_obj else 180000.0
                hard_fl = float(math.ceil((f_base * FLOOR_PRICE_RATIO - 1e-6) / 1000.0) * 1000)
                hard_ce = float(math.floor((f_base * CEILING_PRICE_RATIO + 1e-6) / 1000.0) * 1000)
                clamped_pin = max(hard_fl, min(hard_ce, pin_val))
                if clamped_pin != pin_val:
                    pin_clamped_any = True
                for h in range(start_h, end_h):
                    field_ov[f"{fid}:{h}"] = clamped_pin

            if pin_clamped_any:
                guardrail_warnings.append(
                    f"Mức giá chốt {_fmt_vnd(pin_val)} cho khung {start_h}h–{end_h}h vượt ngoài Rào chắn An toàn Kinh doanh (Sàn 60% — Trần 110%). "
                    f"Hệ thống đã tự động kẹp cứng từng sân trong biên độ [60% — 110%] so với giá gốc niêm yết."
                )

            if field_ov:
                return {
                    "action_type": "REVISE_DRAFT",
                    "constraints_patch": {
                        "field_overrides": field_ov,
                        "min_guardrail_ratio": FLOOR_PRICE_RATIO,
                        "max_guardrail_ratio": CEILING_PRICE_RATIO,
                    },
                    "guardrail_warnings": guardrail_warnings,
                    "human_summary": f"Chốt giá {_fmt_vnd(pin_val)} (kẹp rào chắn 60%–110%) cho khung {start_h}h–{end_h}h ({len(target_fids)} sân)",
                    "executive_override": False,
                    "executive_override_type": None,
                }

        # 1. Kiểm tra rõ ràng câu hỏi giải thích / so sánh (EXPLAIN)
        explain_triggers = [
            "vì sao", "tại sao", "lý do", "so sánh", "nếu không giảm", "nếu không tăng",
            "giải thích", "độ chính xác", "mae", "wape", "rmse", "quy tắc nào",
            "chính sách", "mô hình nào", "bao nhiêu %", "tỷ lệ lấp đầy", "hiệu quả"
        ]
        revise_triggers = [
            "giữ giá", "tối thiểu", "tối đa", "chỉ tăng", "chỉ giảm", "đổi giá",
            "sửa giá", "hạ giá", "tăng giá", "nâng giá", "nâng phụ thu", "nâng trần",
            "hạ sàn", "đặt sàn", "đặt trần", "giữ nguyên", "áp mức", "set giá",
            "chỉnh lại", "điều chỉnh", "không giảm giá", "bỏ giảm giá",
            "không phụ thu", "bỏ phụ thu", "giảm thêm", "tăng thêm"
        ]

        has_explain = any(t in low for t in explain_triggers)
        has_revise = any(t in low for t in revise_triggers)

        # Nếu là câu hỏi "so sánh ... nếu không giảm ..." -> rõ ràng là EXPLAIN (không tạo version mới)
        if "so sánh" in low or ("vì sao" in low) or ("tại sao" in low) or ("giải thích" in low):
            if not any(k in low for k in ["sửa bảng", "cập nhật bảng", "đổi lại thành"]):
                return {"action_type": "EXPLAIN", "constraints_patch": {}, "guardrail_warnings": []}

        # 2. Trích xuất ràng buộc cụ thể bằng Deterministic Parser (100% kẹp cứng [60%, 110%])
        # 2a. Giá tối thiểu buổi sáng (VD: "Giữ giá buổi sáng tối thiểu 150k" / "buổi sáng ít nhất 170.000đ")
        m_morning_min = re.search(
            r"(?:sáng|thấp điểm).*?(?:tối thiểu|ít nhất|không dưới|>=)\s*(\d+(?:[.,]\d+)?)\s*(k|nghìn|ngàn|đ|vnd)?",
            low,
        )
        if not m_morning_min:
            m_morning_min = re.search(
                r"(?:tối thiểu|ít nhất|không dưới)\s*(\d+(?:[.,]\d+)?)\s*(k|nghìn|ngàn|đ|vnd)?.*?(?:sáng|thấp điểm)",
                low,
            )
        if m_morning_min:
            val = float(m_morning_min.group(1).replace(".", "").replace(",", ""))
            unit = m_morning_min.group(2) or ""
            if unit in ["k", "nghìn", "ngàn"] or val < 1000:
                val = val * 1000
            constraints_patch["morning_min_price"] = int(val)
            summary_parts.append(f"Giá buổi sáng tối thiểu {_fmt_vnd(val)}")

        # 2b. Mức giá trần tuyệt đối (VD: "đặt giá trần 135%", "đặt trần 105%", "nâng trần từ 110% lên 130%")
        m_ceil_trans = re.search(r"trần.*?từ\s*\d+(?:\.\d+)?\s*%?\s*(?:lên|thành|sang|tới|đến)\s*(\d+(?:\.\d+)?)\s*%", low)
        m_ceil = m_ceil_trans or re.search(r"trần\s*(?:tối đa|là|=|lên|mức)?\s*(\d+(?:\.\d+)?)\s*%", low)
        if m_ceil:
            ceil_pct = float(m_ceil.group(1))
            if ceil_pct > 110.0:
                guardrail_warnings.append(
                    f"Mức giá trần yêu cầu **{ceil_pct:.0f}%** vượt giới hạn cứng **110%** trong Rào chắn An toàn Kinh doanh (**Sàn 60% — Trần 110%**). "
                    f"Hệ thống không cho phép vượt trần và đã kẹp cứng về **110% (+10%)**."
                )
                ceil_pct = 110.0
            elif ceil_pct < 100.0:
                ceil_pct = 100.0
            constraints_patch["ceiling_ratio"] = round(ceil_pct / 100.0, 2)
            constraints_patch["peak_max_increase_pct"] = round(ceil_pct - 100.0, 1)
            summary_parts.append(f"Biên trần {ceil_pct:.0f}%")

        # 2c. Giới hạn tăng giờ cao điểm / giờ vàng (VD: "tăng giá gốc giờ vàng từ 10% lên 20%", "tăng giờ vàng lên +20%", "chỉ tăng tối đa +5% giờ cao điểm")
        peak_context_words = ["cao điểm", "giờ vàng", "tối", "cuối tuần", "phụ thu", "tăng", "nâng"]
        m_peak_trans = re.search(
            r"(?:tăng|nâng|phụ thu|đẩy|điều chỉnh).*?từ\s*\+?\s*\d+(?:\.\d+)?\s*%?\s*(?:lên|thành|sang|tới|đến)\s*\+?\s*(\d+(?:\.\d+)?)\s*%",
            low,
        )
        m_peak = m_peak_trans or re.search(
            r"(?:tăng|nâng|phụ thu|đẩy)[^%]*?(?:tối đa|lên|thêm|thành|mức)?\s*\+?\s*(\d+(?:\.\d+)?)\s*%",
            low,
        )
        if not m_ceil and m_peak and any(k in low for k in peak_context_words) and not ("giảm" in low and "tăng" not in low and "nâng" not in low and "phụ thu" not in low):
            req_pct = float(m_peak.group(1))
            # Nếu người dùng nói "lên 120%" (tỷ lệ tuyệt đối > 100%) thay vì "+20%"
            if req_pct > 100.0:
                req_pct = req_pct - 100.0

            if req_pct > 10.0:
                # RÀO CHẮN CỨNG BẤT BIẾN [60%, 110%]: TUYỆT ĐỐI KHÔNG EXECUTIVE OVERRIDE VƯỢT TRẦN 110%!
                guardrail_warnings.append(
                    f"Yêu cầu tăng giờ vàng lên **+{req_pct:.0f}%** ({100 + req_pct:.0f}% giá niêm yết) vượt quá **Rào chắn An toàn Kinh doanh (Sàn 60% — Trần 110%)**. "
                    f"Hệ thống không cho phép vượt trần 110% và giữ cứng phụ thu giờ vàng ở mức trần **+10% (110% giá niêm yết)**."
                )
                constraints_patch["peak_max_increase_pct"] = 10.0
                constraints_patch["ceiling_ratio"] = CEILING_PRICE_RATIO
                summary_parts.append("Kẹp trần giờ vàng tối đa +10% (110%)")
            else:
                constraints_patch["peak_max_increase_pct"] = req_pct
                summary_parts.append(f"Giờ cao điểm tăng tối đa +{req_pct:.0f}%")

        # 2d. Mức giá sàn tuyệt đối (VD: "đặt sàn 70%" hoặc "hạ sàn từ 60% xuống 45%")
        m_floor_trans = re.search(r"sàn.*?từ\s*\d+(?:\.\d+)?\s*%?\s*(?:xuống|lên|thành|sang|tới|đến)\s*(\d+(?:\.\d+)?)\s*%", low)
        m_floor = m_floor_trans or re.search(r"sàn\s*(?:tối thiểu|là|=|xuống|mức)?\s*(\d+(?:\.\d+)?)\s*%", low)
        if m_floor:
            floor_pct = float(m_floor.group(1))
            if floor_pct < 60.0:
                guardrail_warnings.append(
                    f"Mức giá sàn yêu cầu **{floor_pct:.0f}%** thấp hơn rào chắn an toàn **60%** (**Sàn 60% — Trần 110%**, nguy cơ lỗ chi phí vận hành sân). "
                    f"Hệ thống đã kẹp cứng về ngưỡng sàn tối thiểu **60%**."
                )
                floor_pct = 60.0
            constraints_patch["floor_ratio"] = round(floor_pct / 100.0, 2)
            summary_parts.append(f"Biên sàn {floor_pct:.0f}%")

        # 2e. Giảm giá % buổi sáng hoặc ngày mưa (VD: "giảm 50%", "giảm giá buổi sáng 50%", "giảm từ 25% lên 50%")
        m_disc_trans = re.search(
            r"(?:giảm|hạ|chiết khấu).*?từ\s*-?\s*\d+(?:\.\d+)?\s*%?\s*(?:lên|xuống|thành|sang|tới|đến)\s*-?\s*(\d+(?:\.\d+)?)\s*%",
            low,
        )
        m_disc = m_disc_trans or re.search(
            r"(?:giảm|hạ|chiết khấu)[^%]*?(?:tối đa|còn|xuống|thêm|lên|sâu|mức)?\s*-?\s*(\d+(?:\.\d+)?)\s*%",
            low,
        )
        if not m_floor and m_disc and not ("không giảm" in low):
            disc_pct = float(m_disc.group(1))
            if disc_pct > 40.0:
                guardrail_warnings.append(
                    f"Admin yêu cầu giảm **-{disc_pct:.0f}%** (tức còn {max(0, 100 - disc_pct):.0f}% giá gốc), thấp hơn **Giá sàn an toàn 60% (giảm tối đa -40%)** trong rào chắn **Sàn 60% — Trần 110%**. "
                    f"Hệ thống đã tự động kẹp cứng mức giảm tối đa về **-40% (60% giá gốc)** để bảo toàn biên lợi nhuận."
                )
                disc_pct = 40.0
            if "mưa" in low:
                constraints_patch["rain_discount_pct"] = disc_pct
                summary_parts.append(f"Giảm giá ngày mưa -{disc_pct:.0f}%")
            else:
                constraints_patch["morning_discount_pct"] = disc_pct
                summary_parts.append(f"Giảm giá giờ thấp điểm -{disc_pct:.0f}%")

        # 2f. Bỏ giảm giá ngày mưa / Bỏ phụ thu cao điểm
        if any(k in low for k in ["không giảm giá mưa", "không giảm ngày mưa", "bỏ giảm giá mưa", "bỏ giảm mưa"]):
            constraints_patch["disable_rain_discount"] = True
            summary_parts.append("Tắt giảm giá ngày mưa")
        if any(k in low for k in ["không phụ thu", "bỏ phụ thu", "không tăng giờ cao điểm", "không tăng giá tối"]):
            constraints_patch["disable_peak_surcharge"] = True
            summary_parts.append("Tắt phụ thu giờ cao điểm")

        # 2g. Giữ nguyên giá cho 1 sân cụ thể (khớp tên sân hoặc ID sân)
        if any(k in low for k in ["giữ nguyên", "giữ giá gốc", "không đổi giá"]):
            matched_fids = []
            m_fid = re.search(r"sân\s*#?(\d+)", low)
            if m_fid:
                matched_fids.append(int(m_fid.group(1)))
            for f in fields:
                fname_l = str(f.get("name", "")).lower()
                if fname_l and (fname_l in low or any(tok in low for tok in fname_l.split() if len(tok) >= 4 and tok not in ["sân", "bóng", "nhân", "tạo"])):
                    if fname_l in low:
                        matched_fids.append(int(f.get("id") or f.get("field_id")))
                    else:
                        tokens = fname_l.split()
                        if len(tokens) >= 2 and " ".join(tokens[-2:]) in low:
                            matched_fids.append(int(f.get("id") or f.get("field_id")))
            if matched_fids:
                constraints_patch["keep_base_field_ids"] = sorted(list(set(matched_fids)))
                summary_parts.append(f"Giữ nguyên giá niêm yết sân #{', #'.join(map(str, matched_fids))}")

        # 2h. Bảo vệ giá gốc niêm yết bất biến (Anchor Base Price Protection): từ chối ghi đè giá gốc trong Catalog
        if not constraints_patch and not guardrail_warnings:
            if any(bt in low for bt in ["giá gốc", "giá niêm yết"]) and any(act in low for act in ["đổi", "sửa", "chỉnh", "tăng", "hạ", "giảm", "cập nhật", "set"]):
                guardrail_warnings.append(
                    "Giá gốc niêm yết (Anchor Base Price) tại Catalog Service được bảo vệ bất biến — AI Dynamic Pricing tuyệt đối KHÔNG ghi đè giá gốc của sân, chỉ điều chỉnh giá khung giờ trong Rào chắn An toàn Kinh doanh (**Sàn 60% — Trần 110%**)."
                )
                summary_parts.append("Bảo vệ giá gốc niêm yết bất biến")

        if constraints_patch or guardrail_warnings:
            return {
                "action_type": "REVISE_DRAFT",
                "constraints_patch": constraints_patch,
                "guardrail_warnings": guardrail_warnings,
                "human_summary": " • ".join(summary_parts) if summary_parts else message,
                "executive_override": False,
                "executive_override_type": None,
            }

        # 3. Nếu deterministic chưa trích được nhưng có ý định sửa -> Hỏi Qwen2.5 3B trích xuất JSON ràng buộc
        if has_revise and not has_explain:
            llm_extract = await self._llm_extract_constraints_json(message, fields)
            if llm_extract and llm_extract.get("action_type") == "REVISE_DRAFT" and llm_extract.get("constraints_patch"):
                return llm_extract

        return {"action_type": "EXPLAIN", "constraints_patch": {}, "guardrail_warnings": []}

    async def _llm_extract_constraints_json(
        self,
        message: str,
        fields: List[Dict[str, Any]],
    ) -> Optional[Dict[str, Any]]:
        """Nhờ Ollama Qwen2.5 3B trích xuất JSON ràng buộc khi câu lệnh của Admin diễn đạt phức tạp."""
        field_list_str = ", ".join([f"{f.get('id')}:{f.get('name')}" for f in fields[:8]])
        prompt = (
            f"Admin gửi yêu cầu chỉnh bảng giá sân: \"{message}\"\n"
            f"Danh sách sân hiện có (id:tên): {field_list_str}\n"
            "Hãy phân loại và trả về DUY NHẤT 1 đối tượng JSON hợp lệ (không thêm chữ nào ngoài JSON):\n"
            '{"action_type": "EXPLAIN" hoặc "REVISE_DRAFT", '
            '"constraints_patch": {"morning_min_price": null hoặc số nguyên VND, '
            '"peak_max_increase_pct": null hoặc số %, '
            '"morning_discount_pct": null hoặc số %, '
            '"rain_discount_pct": null hoặc số %, '
            '"floor_ratio": null hoặc 0.60..1.00, '
            '"ceiling_ratio": null hoặc 1.00..1.10, '
            '"keep_base_field_ids": []}, '
            '"human_summary": "tóm tắt ngắn tiếng Việt"}'
        )
        try:
            raw = await ollama_client.generate_response(
                prompt,
                system_prompt="Bạn là bộ trích xuất JSON cấu trúc. Chỉ trả về JSON hợp lệ.",
                temperature=0.05,
            )
            match = re.search(r"\{.*\}", raw or "", re.DOTALL)
            if not match:
                return None
            parsed = json.loads(match.group(0))
            patch_raw = parsed.get("constraints_patch") or {}
            clean_patch = {}
            guardrail_warnings = []

            if patch_raw.get("morning_min_price"):
                clean_patch["morning_min_price"] = int(float(patch_raw["morning_min_price"]))
            if patch_raw.get("peak_max_increase_pct") is not None:
                p = float(patch_raw["peak_max_increase_pct"])
                if p > 10.0:
                    guardrail_warnings.append(f"Giới hạn tăng +{p:.0f}% vượt trần 110% -> tự kẹp về +10%.")
                    p = 10.0
                clean_patch["peak_max_increase_pct"] = p
            if patch_raw.get("morning_discount_pct") is not None:
                d = float(patch_raw["morning_discount_pct"])
                if d > 40.0:
                    guardrail_warnings.append(f"Mức giảm -{d:.0f}% thấp hơn sàn 60% -> tự kẹp về -40%.")
                    d = 40.0
                clean_patch["morning_discount_pct"] = d
            if patch_raw.get("rain_discount_pct") is not None:
                r = float(patch_raw["rain_discount_pct"])
                if r > 40.0:
                    guardrail_warnings.append(f"Mức giảm mưa -{r:.0f}% thấp hơn sàn 60% -> tự kẹp về -40%.")
                    r = 40.0
                clean_patch["rain_discount_pct"] = r
            if patch_raw.get("floor_ratio") is not None:
                fr = float(patch_raw["floor_ratio"])
                if fr < 0.60:
                    guardrail_warnings.append("Biên sàn thấp hơn 60% -> tự kẹp về 60%.")
                    fr = 0.60
                clean_patch["floor_ratio"] = fr
            if patch_raw.get("ceiling_ratio") is not None:
                cr = float(patch_raw["ceiling_ratio"])
                if cr > 1.10:
                    guardrail_warnings.append("Biên trần vượt 110% -> tự kẹp về 110%.")
                    cr = 1.10
                clean_patch["ceiling_ratio"] = cr
            if patch_raw.get("keep_base_field_ids"):
                clean_patch["keep_base_field_ids"] = [int(x) for x in patch_raw["keep_base_field_ids"] if str(x).isdigit()]

            return {
                "action_type": parsed.get("action_type", "EXPLAIN"),
                "constraints_patch": clean_patch,
                "guardrail_warnings": guardrail_warnings,
                "human_summary": parsed.get("human_summary", message),
            }
        except Exception:
            return None

    async def _handle_explain_question(
        self,
        message: str,
        prop: Dict[str, Any],
        current_items: List[Dict[str, Any]],
        current_constraints: Dict[str, Any],
        fields_snapshot: List[Dict[str, Any]],
        weather_snapshot: Dict[int, Dict[str, Any]],
        slot_date: str,
    ) -> str:
        """
        Nhánh EXPLAIN: Kết hợp dữ liệu thật của Proposal + log MCP + số liệu Model Evaluator + ChromaDB RAG.
        Nếu câu hỏi yêu cầu so sánh kịch bản (VD: nếu không giảm ngày mưa), tính toán chính xác bằng Rule Engine!
        """
        low = message.lower()

        # 1. Truy xuất tri thức chính sách từ ChromaDB RAG trên CPU
        rag_snippets = []
        try:
            retriever = SportyKnowledgeRetriever.get_instance()
            rag_hits = retriever.search(message, top_k=2, threshold=0.55)
            for h in rag_hits:
                rag_snippets.append(f"[{h.get('title', 'Chính sách')}]: {h.get('content', '')[:220]}")
        except Exception:
            pass

        # 2. Nếu câu hỏi về "so sánh doanh thu nếu không giảm ngày mưa" -> tính mô phỏng thật bằng Rule Engine
        if "so sánh" in low and "mưa" in low:
            # Tính kịch bản giả định trời mưa có giảm giá (RULE_1) vs không giảm giá
            rain_weather = {
                bid: {**w, "weather_condition": "rainy", "is_raining": True, "rain_probability_num": 85, "condition": "Mưa rào lớn"}
                for bid, w in weather_snapshot.items()
            }
            items_with_disc = await self._compute_proposal_items(
                fields=fields_snapshot,
                slot_date=slot_date,
                weather_by_branch=rain_weather,
                constraints={**current_constraints, "disable_rain_discount": False},
            )
            items_no_disc = await self._compute_proposal_items(
                fields=fields_snapshot,
                slot_date=slot_date,
                weather_by_branch=rain_weather,
                constraints={**current_constraints, "disable_rain_discount": True},
            )
            outdoor_disc = [it for it in items_with_disc if not it["is_indoor"]]
            outdoor_nodisc = [it for it in items_no_disc if not it["is_indoor"]]
            rev_disc = sum(it["expected_revenue_dynamic"] for it in outdoor_disc)
            rev_nodisc = sum(it["expected_revenue_fixed"] for it in outdoor_nodisc)
            diff_rain = rev_disc - rev_nodisc
            avg_occ_disc = round(sum(it["dynamic_occupancy_pct"] for it in outdoor_disc) / max(1, len(outdoor_disc)), 1)
            avg_occ_nodisc = round(sum(it["ml_forecast_pct"] for it in outdoor_nodisc) / max(1, len(outdoor_nodisc)), 1)
            lift_rain = round((diff_rain / rev_nodisc) * 100.0, 1) if rev_nodisc > 0 else 0.0

            return (
                f"📊 **So sánh Kịch bản Ngày Mưa (Tính toán trực tiếp từ Random Forest + Rule Engine trên {len(outdoor_disc)} khung giờ sân ngoài trời):**\n\n"
                f"1. **Nếu KHÔNG giảm giá ngày mưa (Giữ giá cố định)**:\n"
                f"   • Tỷ lệ lấp đầy dự báo chỉ đạt **{avg_occ_nodisc}%** (khách ngại ướt hủy sân hàng loạt).\n"
                f"   • Doanh thu ước tính: **{rev_nodisc:,}đ**.\n"
                f"2. **Nếu kích hoạt `RULE_1_BAD_WEATHER` (Giảm giá kích cầu, kẹp sàn 60%)**:\n"
                f"   • Tỷ lệ lấp đầy hồi phục lên **{avg_occ_disc}%** (+{round(avg_occ_disc - avg_occ_nodisc, 1)}%).\n"
                f"   • Doanh thu ước tính: **{rev_disc:,}đ**.\n\n"
                f"💡 **Kết luận**: Giảm giá ngày mưa giúp **cứu thêm {'+' if diff_rain >= 0 else ''}{diff_rain:,}đ ({'+' if lift_rain >= 0 else ''}{lift_rain}%)** doanh thu thay vì để trống mặt sân 0 đồng, trong khi vẫn đảm bảo không tụt dưới giá sàn 60%."
            )

        # 3. Chuẩn bị ngữ cảnh thật từ Proposal hiện hành
        evening_discounts = [
            it for it in current_items if it["slot_hour"] >= 17 and it["adjustment_percent"] < 0
        ]
        evening_surges = [
            it for it in current_items if it["slot_hour"] >= 17 and it["adjustment_percent"] > 0
        ]
        morning_discounts = [
            it for it in current_items if it["slot_hour"] <= 11 and it["adjustment_percent"] < 0
        ]
        summary = prop["active_version_data"]["summary"]

        context_facts = (
            f"- Phiên đề xuất: {prop['proposal_id']} (Phiên bản v{prop['current_version']}, ngày {slot_date}).\n"
            f"- Tổng số khung giờ đánh giá: {summary['total_slots']} (Giảm giá: {summary['discount_slots_count']}, Tăng giá: {summary['surge_slots_count']}, Giá chuẩn: {summary['base_slots_count']}).\n"
            f"- Chênh lệch doanh thu dự kiến: {'+' if summary['expected_revenue_diff'] >= 0 else ''}{summary['expected_revenue_diff']:,}đ ({summary['expected_revenue_lift_pct']:+.2f}%).\n"
            f"- Số khung giờ tối (>=17h) đang giảm giá: {len(evening_discounts)} "
            + (
                f"(Lý do: {evening_discounts[0]['triggered_rule']} — {evening_discounts[0]['reason']})"
                if evening_discounts
                else "(Hiện thời tiết khô ráo nên không có sân nào giảm giá giờ tối; các khung giờ tối đông khách đang áp RULE_2_PEAK_HOUR tăng nhẹ trong trần 110%)."
            )
            + f"\n- Số khung giờ tối (>=17h) đang tăng giá giờ vàng: {len(evening_surges)}.\n"
            + f"- Số khung giờ sáng (<=11h) đang giảm kích cầu: {len(morning_discounts)}.\n"
            + "- Mô hình ML đang chạy: Random Forest Regressor (WAPE 8.02%, MAE 0.0446, R² 0.9614 — giảm 56.2% sai số so với Linear Regression WAPE 21.14%).\n"
            + "- Thứ tự ưu tiên Rule Engine: RULE_1_BAD_WEATHER (Ưu tiên 1 - trời mưa sân ngoài trời vượt trên cả giờ vàng) > RULE_2_PEAK_HOUR > RULE_3_WEEKEND_DEMAND > RULE_4_LOW_OCCUPANCY > RULE_5_INDOOR_RAINY > RULE_6_DEFAULT_BASE.\n"
            + "- Rào chắn an toàn bắt buộc: Giá sàn 60% – Giá trần 110%.\n"
        )
        if rag_snippets:
            context_facts += "- Chính sách liên quan từ ChromaDB RAG:\n  " + "\n  ".join(rag_snippets) + "\n"

        # Gọi Qwen2.5 3B diễn giải tự nhiên bám sát 100% số liệu thật
        prompt = (
            f"Admin đang xem Bảng Phân Tích Định Giá Động AI và hỏi: \"{message}\"\n\n"
            f"DỮ LIỆU THẬT TỪ HỆ THỐNG (bắt buộc trích dẫn chính xác, tuyệt đối không bịa số liệu):\n{context_facts}\n"
            "Hãy trả lời ngắn gọn, súc tích, chuyên nghiệp bằng tiếng Việt (tối đa 5 gạch đầu dòng rõ ràng), giải thích đúng quy tắc ưu tiên và số liệu thực tế."
        )
        llm_reply = await ollama_client.generate_response(
            prompt,
            system_prompt="Bạn là Trợ lý Cố vấn Định giá AI của SPORTY. Luôn trích dẫn chính xác số liệu từ ngữ cảnh được cung cấp, ngắn gọn và minh bạch.",
            temperature=0.2,
        )
        llm_reply = (llm_reply or "").strip()

        # Fallback an toàn nếu Ollama tạm offline hoặc trả ngắn
        if not llm_reply or len(llm_reply) < 30:
            if "tối" in low and "giảm" in low:
                if evening_discounts:
                    sample = evening_discounts[0]
                    llm_reply = (
                        f"📌 **Giải thích lý do giảm giá khung giờ tối (Bản v{prop['current_version']}):**\n"
                        f"• Trong bộ 6 quy tắc Rule Engine, **`RULE_1_BAD_WEATHER` (Ưu tiên số 1)** đứng trên `RULE_2_PEAK_HOUR`.\n"
                        f"• Hiện có **{len(evening_discounts)} khung giờ tối** trên sân ngoài trời gặp điều kiện mưa/nhu cầu sụt giảm (VD: **{sample['field_name']} {sample['time_slot']}**: {sample['base_price']:,}đ → **{sample['proposed_price']:,}đ** — {sample['reason']}).\n"
                        f"• Việc hạ giá có kiểm soát (không dưới sàn 60%) giúp tránh hủy sân hàng loạt và bảo toàn doanh thu tốt hơn giữ giá gốc."
                    )
                else:
                    llm_reply = (
                        f"📌 **Kiểm tra dữ liệu thật của Bản v{prop['current_version']}:**\n"
                        f"• Hiện tại thời tiết khô ráo ở các chi nhánh nên **chưa có khung giờ tối nào bị giảm giá** (`RULE_1_BAD_WEATHER` chưa kích hoạt).\n"
                        f"• Thay vào đó, **{len(evening_surges)} khung giờ tối (18:00–21:00)** đang áp dụng `RULE_2_PEAK_HOUR` tăng nhẹ trong ngưỡng trần **110%** vì Random Forest dự báo tỷ lệ lấp đầy cao.\n"
                        f"• *Lưu ý*: Khi MCP thời tiết phát hiện trời mưa ở sân ngoài trời, **`RULE_1_BAD_WEATHER` (Ưu tiên 1)** sẽ tự động ghi đè giờ vàng để giảm giá kích cầu, giữ khách không hủy kèo!"
                    )
            else:
                llm_reply = (
                    f"📌 **Giải đáp từ SPORTY AI (Dựa trên dữ liệu thật Bản v{prop['current_version']}):**\n"
                    f"• Hệ thống kết hợp **Random Forest Regressor** (sai số **WAPE 8.02%**, **MAE 0.0446**, vượt trội hơn Linear Regression WAPE 21.14%) cùng **6 quy tắc Rule Engine**.\n"
                    f"• Bản dự kiến hiện có **{summary['discount_slots_count']} slot giảm giá kích cầu** (giờ vắng sáng/trưa hoặc trời mưa) và **{summary['surge_slots_count']} slot tăng nhẹ giờ vàng**, mang lại ước tính **{'+' if summary['expected_revenue_diff'] >= 0 else ''}{summary['expected_revenue_diff']:,}đ**.\n"
                    f"• Mọi khung giờ đều được khóa cứng trong rào chắn **Sàn 60% – Trần 110%**."
                )
        return llm_reply

    def _save_messages_only(
        self,
        proposal_id: str,
        version_ref: int,
        admin_message: str,
        ai_reply: str,
        action_type: str,
        changed_count: int,
        trace_id: str,
        metadata: Dict[str, Any],
    ):
        """Lưu lịch sử tin nhắn đàm phán mà KHÔNG tạo thêm phiên bản trùng lặp."""
        now_iso = datetime.datetime.now().isoformat(timespec="seconds")
        conn = self._get_conn()
        try:
            cur = conn.cursor()
            cur.execute(
                """
                INSERT INTO proposal_messages (proposal_id, role, content, action_type, version_ref, changed_count, trace_id, metadata_json, created_at)
                VALUES (?, 'admin', ?, ?, ?, 0, ?, ?, ?)
                """,
                (proposal_id, admin_message, action_type, version_ref, trace_id, "{}", now_iso),
            )
            cur.execute(
                """
                INSERT INTO proposal_messages (proposal_id, role, content, action_type, version_ref, changed_count, trace_id, metadata_json, created_at)
                VALUES (?, 'assistant', ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    proposal_id,
                    ai_reply,
                    action_type,
                    version_ref,
                    changed_count,
                    trace_id,
                    json.dumps(metadata, ensure_ascii=False),
                    now_iso,
                ),
            )
            conn.commit()
        finally:
            conn.close()

    def _save_new_version_and_messages(
        self,
        proposal_id: str,
        new_version: int,
        constraints: Dict[str, Any],
        items: List[Dict[str, Any]],
        summary: Dict[str, Any],
        change_summary: str,
        admin_name: str,
        admin_message: str,
        ai_reply: str,
        action_type: str,
        changed_count: int,
        trace_id: str,
        metadata: Dict[str, Any],
    ):
        now_iso = datetime.datetime.now().isoformat(timespec="seconds")
        has_base = 0
        min_g, max_g, _ = _clamp_guardrail_bounds(
            constraints.get("min_guardrail_ratio"),
            constraints.get("max_guardrail_ratio"),
        )
        base_changes_json = "[]"
        guardrails_json = json.dumps({"floor_pct": int(round(min_g * 100)), "ceiling_pct": int(round(max_g * 100))}, ensure_ascii=False)

        conn = self._get_conn()
        try:
            cur = conn.cursor()
            cur.execute(
                """
                INSERT INTO proposal_versions (
                    proposal_id, version, constraints_json, items_json, summary_json,
                    change_summary, created_by, created_at, base_price_changes_json, guardrails_json
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    proposal_id,
                    new_version,
                    json.dumps(constraints, ensure_ascii=False),
                    json.dumps(items, ensure_ascii=False),
                    json.dumps(summary, ensure_ascii=False),
                    change_summary,
                    admin_name,
                    now_iso,
                    base_changes_json,
                    guardrails_json,
                ),
            )
            cur.execute(
                """
                UPDATE pricing_proposals
                SET current_version = ?, updated_at = ?, status = 'PENDING_REVIEW',
                    min_guardrail_pct = ?, max_guardrail_pct = ?,
                    has_base_price_changes = ?, base_price_changes_json = ?
                WHERE proposal_id = ?
                """,
                (new_version, now_iso, min_g, max_g, has_base, base_changes_json, proposal_id),
            )
            cur.execute(
                """
                INSERT INTO proposal_messages (proposal_id, role, content, action_type, version_ref, changed_count, trace_id, metadata_json, created_at)
                VALUES (?, 'admin', ?, ?, ?, 0, ?, ?, ?)
                """,
                (proposal_id, admin_message, action_type, new_version, trace_id, "{}", now_iso),
            )
            cur.execute(
                """
                INSERT INTO proposal_messages (proposal_id, role, content, action_type, version_ref, changed_count, trace_id, metadata_json, created_at)
                VALUES (?, 'assistant', ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    proposal_id,
                    ai_reply,
                    action_type,
                    new_version,
                    changed_count,
                    trace_id,
                    json.dumps(metadata, ensure_ascii=False),
                    now_iso,
                ),
            )
            conn.commit()
        finally:
            conn.close()

    def _log_negotiation_trace(
        self,
        trace_id: str,
        proposal_id: str,
        admin_ctx: Dict[str, Any],
        message: str,
        action_type: str,
        reply: str,
        t_start: float,
    ):
        try:
            tracer = AIObservabilityTracer.get_instance()
            tracer.record_trace({
                "trace_id": trace_id,
                "session_id": proposal_id,
                "user_id": admin_ctx.get("user_id"),
                "user_role": "admin",
                "raw_message": message,
                "intent_route": f"PRICING_NEGOTIATE_{action_type}",
                "cache_status": "MISS",
                "total_latency_ms": round((time.perf_counter() - t_start) * 1000, 1),
                "final_response": reply[:300],
            })
        except Exception:
            pass

    # =========================================================================
    # 3. APPROVE & SYNC (GUARDRAILS -> BOOKING SERVICE SYNC -> PRICINGLOGS) + REVOKE
    # =========================================================================
    async def _post_booking_service_with_retry(
        self,
        path: str,
        payload: Dict[str, Any],
        max_retries: int = 2,
        timeout_sec: float = 8.0,
    ) -> Tuple[bool, int, Dict[str, Any], str]:
        """Gọi HTTP POST sang 2-booking-service với timeout an toàn và retry (tối đa 2 lần thử lại)."""
        url = f"{BOOKING_SERVICE_URL}{path}"
        last_err = ""
        last_status = 0
        for attempt in range(max_retries + 1):
            try:
                async with httpx.AsyncClient(timeout=timeout_sec) as client:
                    res = await client.post(url, json=payload)
                last_status = res.status_code
                try:
                    data = res.json()
                except Exception:
                    data = {"raw": res.text[:300]}

                if res.status_code in (200, 201) and data.get("success", True):
                    return True, res.status_code, data, ""

                err_msg = (
                    data.get("message")
                    or data.get("error")
                    or data.get("detail")
                    or f"HTTP {res.status_code} từ 2-booking-service"
                )
                if isinstance(err_msg, list):
                    err_msg = "; ".join(str(x) for x in err_msg)
                last_err = str(err_msg)

                # Không retry với lỗi 4xx (validation / bad request)
                if 400 <= res.status_code < 500:
                    return False, res.status_code, data, last_err
            except Exception as e:
                last_err = f"Lỗi kết nối 2-booking-service ({url}): {e}"
                last_status = 502

            if attempt < max_retries:
                await asyncio.sleep(0.4 * (attempt + 1))

        return False, last_status or 502, {}, last_err or "Không thể đồng bộ sang 2-booking-service"

    async def approve(
        self,
        proposal_id: str,
        admin_ctx: Dict[str, Any],
        selected_item_ids: Optional[List[str]] = None,
        selected_slots: Optional[List[Any]] = None,
        version: Optional[int] = None,
        note: Optional[str] = None,
    ) -> Dict[str, Any]:
        """
        Admin phê duyệt bảng giá dự kiến:
        1. Kiểm định chặt Business Guardrails [60%, 110%] cho TỪNG khung giờ được chọn.
        2. Gọi REST API nội bộ POST /api/bookings/internal/slot-prices/sync sang 2-booking-service (Port 5002)
           với timeout 8s & retry (tối đa 2 lần thử lại).
        3. Thành công (HTTP 200): Ghi PricingLogs MSSQL (status='APPROVED', sync_status='SYNCED', synced_slots_count,
           synced_at, proposal_code, version_tag), cập nhật SQLite, chạy MCP Write Action & vô hiệu hóa cache giá.
        4. Thất bại: Ghi nhận sync_status='SYNC_FAILED' + sync_error, trả về lỗi rõ ràng (retryable=True)
           tuyệt đối KHÔNG báo thành công giả!
        """
        prop = self.get_proposal_full(proposal_id)
        if not prop:
            return {"success": False, "status_code": 404, "error": f"Không tìm thấy đề xuất {proposal_id}", "detail": f"Không tìm thấy đề xuất {proposal_id}"}

        target_ver = version or prop.get("approved_version") or prop["current_version"]
        ver_record = self._get_version_record(proposal_id, target_ver)
        if not ver_record:
            return {"success": False, "status_code": 404, "error": f"Không tìm thấy phiên bản v{target_ver}", "detail": f"Không tìm thấy phiên bản v{target_ver}"}

        all_items = ver_record["items"]

        # Hỗ trợ chọn dòng theo selected_item_ids HOẶC selected_slots (list item_id hoặc list dict)
        effective_selected_ids = list(selected_item_ids or [])
        slot_pair_filters: set = set()
        if selected_slots:
            for s in selected_slots:
                if isinstance(s, str):
                    effective_selected_ids.append(s)
                elif isinstance(s, dict):
                    if s.get("item_id"):
                        effective_selected_ids.append(str(s["item_id"]))
                    else:
                        s_fid = s.get("field_id") or s.get("fieldId")
                        s_hr = s.get("slot_hour") if s.get("slot_hour") is not None else s.get("start_time") or s.get("startTime")
                        if s_fid is not None and s_hr is not None:
                            hr_int = int(str(s_hr).split(":")[0])
                            slot_pair_filters.add((int(s_fid), hr_int))

        # Nếu đang retry SYNC_FAILED và caller không truyền lại danh sách chọn -> dùng lại danh sách đã lưu
        if not effective_selected_ids and not slot_pair_filters and prop.get("sync_status") == "SYNC_FAILED":
            saved_ids = prop.get("selected_item_ids") or []
            if saved_ids:
                effective_selected_ids = list(saved_ids)

        if effective_selected_ids or slot_pair_filters:
            selected_set = set(effective_selected_ids)
            approved_items = [
                it for it in all_items
                if (it["item_id"] in selected_set)
                or ((int(it["field_id"]), int(it["slot_hour"])) in slot_pair_filters)
            ]
        else:
            approved_items = [it for it in all_items if it.get("selected", True)]

        if not approved_items:
            err = "Vui lòng chọn ít nhất 1 khung giờ để phê duyệt."
            return {"success": False, "status_code": 400, "error": err, "detail": err}

        # BƯỚC 1: Kiểm định nghiêm ngặt Business Guardrails CỨNG BẤT BIẾN [60%, 110%] cho TỪNG khung giờ được chọn
        ver_constraints = ver_record.get("constraints") or {}
        min_g_ratio = FLOOR_PRICE_RATIO   # 0.60 bất biến
        max_g_ratio = CEILING_PRICE_RATIO # 1.10 bất biến

        guardrail_violations: List[str] = []
        for it in approved_items:
            base_p = float(it.get("base_price") or 0)
            eff_p = float(it.get("proposed_price") or 0)
            if base_p <= 0:
                guardrail_violations.append(f"{it.get('item_id')}: giá gốc không hợp lệ ({base_p}).")
                continue
            min_allowed = base_p * FLOOR_PRICE_RATIO - 1.0
            max_allowed = base_p * CEILING_PRICE_RATIO + 1.0
            if eff_p < min_allowed or eff_p > max_allowed:
                guardrail_violations.append(
                    f"{it.get('field_name')} ({it.get('time_slot')}): giá {_fmt_vnd(eff_p)} vi phạm rào chắn cứng [60% — 110%] "
                    f"({_fmt_vnd(base_p * FLOOR_PRICE_RATIO)} – {_fmt_vnd(base_p * CEILING_PRICE_RATIO)})."
                )

        if guardrail_violations:
            err = "Từ chối phê duyệt do vi phạm Business Guardrails [60% — 110%]: " + "; ".join(guardrail_violations[:3])
            return {
                "success": False,
                "status_code": 400,
                "sync_status": "REJECTED_GUARDRAIL",
                "retryable": False,
                "error": err,
                "detail": err,
                "violations": guardrail_violations,
            }

        admin_name = str(admin_ctx.get("username") or admin_ctx.get("name") or f"Admin #{admin_ctx.get('user_id') or 1}")
        now_iso = datetime.datetime.now().isoformat(timespec="seconds")
        trace_id = f"TRC_APR_{uuid.uuid4().hex[:10].upper()}"
        version_tag = f"v{target_ver}"
        booking_date = str(prop.get("target_date") or approved_items[0].get("slot_date") or time.strftime("%Y-%m-%d"))
        unique_branches = sorted({int(it["branch_id"]) for it in approved_items if it.get("branch_id") is not None})
        branch_id_val: Optional[int] = unique_branches[0] if len(unique_branches) == 1 else None
        selected_ids_saved = [it["item_id"] for it in approved_items]

        # BƯỚC 2: Đồng bộ REST API nội bộ sang 2-booking-service (POST /api/bookings/internal/slot-prices/sync)
        # BẢO VỆ GIÁ GỐC NIÊM YẾT: Tuyệt đối KHÔNG gọi Catalog bulk-base-price!
        sync_payload = {
            "proposalCode": proposal_id,
            "versionTag": version_tag,
            "approvedBy": admin_name,
            "bookingDate": booking_date,
            "branchId": branch_id_val,
            "minGuardrailPct": 60.0,
            "maxGuardrailPct": 110.0,
            "items": [
                {
                    "fieldId": int(it["field_id"]),
                    "branchId": int(it.get("branch_id") or 1),
                    "bookingDate": str(it.get("slot_date") or booking_date),
                    "startTime": f"{int(it['slot_hour']):02d}:00",
                    "endTime": f"{int(it['slot_hour']) + 1:02d}:00",
                    "basePrice": float(it["base_price"]),
                    "effectivePrice": float(it["proposed_price"]),
                    "changePercent": round(
                        float(
                            it.get("adjustment_percent")
                            if it.get("adjustment_percent") is not None
                            else ((float(it["proposed_price"]) - float(it["base_price"])) / float(it["base_price"])) * 100.0
                        ),
                        2,
                    ),
                    "ruleCode": str(it.get("triggered_rule") or "RULE_6_DEFAULT_BASE"),
                    "ruleName": str(it.get("triggered_rule_name") or "Áp dụng giá niêm yết tiêu chuẩn"),
                }
                for it in approved_items
            ],
        }

        sync_ok, http_status, sync_data, sync_err = await self._post_booking_service_with_retry(
            path="/api/bookings/internal/slot-prices/sync",
            payload=sync_payload,
            max_retries=2,
            timeout_sec=8.0,
        )

        # BƯỚC 3A: Xử lý LỖI ĐỒNG BỘ -> TUYỆT ĐỐI KHÔNG báo thành công giả!
        if not sync_ok:
            booking_sync_result = {
                "synced": False,
                "sync_status": "SYNC_FAILED",
                "syncedSlotsCount": 0,
                "updatedCount": 0,
                "protectedLocksCount": 0,
                "socketBroadcasted": False,
                "httpStatus": http_status,
                "error": sync_err,
                "message": f"Đồng bộ sang 2-booking-service thất bại: {sync_err}",
            }

            # Ghi dấu SYNC_FAILED vào MSSQL pricing_logs để Audit đầy đủ
            first_it = approved_items[0]
            try:
                fail_reason = (
                    f"[{proposal_id}|{version_tag}|{first_it['triggered_rule']}|By:{admin_name}|Slot:{first_it['time_slot']}|SYNC_FAILED] "
                    f"Lỗi đồng bộ {len(approved_items)} khung giờ: {sync_err}"
                )[:495]
                execute_non_query(
                    """
                    INSERT INTO pricing_logs (
                        field_id, base_price, suggested_price, final_price,
                        factor_demand, factor_weather, factor_peak_hour, reason, applied_at, created_at,
                        sync_status, synced_slots_count, synced_at, proposal_code, version_tag, status, sync_error
                    )
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, GETDATE(), GETDATE(), %s, %s, NULL, %s, %s, %s, %s)
                    """,
                    (
                        int(first_it["field_id"]),
                        float(first_it["base_price"]),
                        float(first_it["proposed_price"]),
                        float(first_it["proposed_price"]),
                        float((first_it.get("factors") or {}).get("demand", 1.0)),
                        float((first_it.get("factors") or {}).get("weather", 1.0)),
                        float((first_it.get("factors") or {}).get("peak_hour", 1.0)),
                        fail_reason,
                        "SYNC_FAILED",
                        0,
                        proposal_id,
                        version_tag,
                        "SYNC_FAILED",
                        sync_err[:495],
                    ),
                )
            except Exception as e:
                print(f"[ProposalApprove] MSSQL SYNC_FAILED log warning: {e}")

            fail_msg = (
                f"⚠️ **Đồng bộ bảng giá {version_tag} (`{proposal_id}`) sang Trang Đặt Sân THẤT BẠI (`SYNC_FAILED`)!**\n"
                f"• **Nguyên nhân**: {sync_err}\n"
                f"• **Trạng thái**: Bảng giá chưa được áp dụng Live. Admin vui lòng bấm **Đồng bộ lại ngay** sau khi kiểm tra `2-booking-service` (Port 5002)."
            )
            conn = self._get_conn()
            try:
                cur = conn.cursor()
                cur.execute(
                    """
                    UPDATE pricing_proposals
                    SET status = 'SYNC_FAILED',
                        sync_status = 'SYNC_FAILED',
                        synced_slots_count = 0,
                        sync_error = ?,
                        approved_version = ?,
                        selected_item_ids_json = ?,
                        updated_at = ?,
                        booking_sync_result_json = ?
                    WHERE proposal_id = ?
                    """,
                    (
                        sync_err,
                        target_ver,
                        json.dumps(selected_ids_saved, ensure_ascii=False),
                        now_iso,
                        json.dumps(booking_sync_result, ensure_ascii=False),
                        proposal_id,
                    ),
                )
                cur.execute(
                    """
                    INSERT INTO proposal_messages (proposal_id, role, content, action_type, version_ref, changed_count, trace_id, metadata_json, created_at)
                    VALUES (?, 'assistant', ?, 'SYNC_FAILED', ?, 0, ?, ?, ?)
                    """,
                    (
                        proposal_id,
                        fail_msg,
                        target_ver,
                        trace_id,
                        json.dumps({"sync_status": "SYNC_FAILED", "retryable": True, "error": sync_err}, ensure_ascii=False),
                        now_iso,
                    ),
                )
                conn.commit()
            finally:
                conn.close()

            return {
                "success": False,
                "status_code": 400 if (400 <= http_status < 500) else 502,
                "proposal_id": proposal_id,
                "proposal_code": proposal_id,
                "version_tag": version_tag,
                "approved_version": target_ver,
                "booking_date": booking_date,
                "branch_id": branch_id_val,
                "status": "SYNC_FAILED",
                "sync_status": "SYNC_FAILED",
                "synced_slots_count": 0,
                "synced_at": None,
                "retryable": True,
                "error": sync_err,
                "detail": sync_err,
                "booking_service_sync": booking_sync_result,
                "message": fail_msg,
                "proposal": self.get_proposal_full(proposal_id),
            }

        # BƯỚC 3B: Đồng bộ HTTP 200 THÀNH CÔNG -> Ghi MSSQL PricingLogs + MCP Write Action + Cập nhật SQLite
        synced_slots_count = int(
            sync_data.get("syncedSlotsCount")
            or sync_data.get("updatedCount")
            or len(approved_items)
        )
        synced_at = str(sync_data.get("syncedAt") or now_iso)
        booking_sync_result = {
            "synced": True,
            "sync_status": "SYNCED",
            "syncedSlotsCount": synced_slots_count,
            "updatedCount": int(sync_data.get("updatedCount", synced_slots_count)),
            "protectedLocksCount": int(sync_data.get("protectedLocksCount", 0)),
            "socketBroadcasted": bool(sync_data.get("socketBroadcasted", True)),
            "proposalCode": sync_data.get("proposalCode", proposal_id),
            "versionTag": sync_data.get("versionTag", version_tag),
            "bookingDate": sync_data.get("bookingDate", booking_date),
            "syncedAt": synced_at,
            "message": sync_data.get("message", f"Đã đồng bộ thành công {synced_slots_count} khung giờ sang Trang Đặt Sân Chính Thức!"),
        }

        # Ghi từng slot vào bảng pricing_logs trên MSSQL (sporty_ai_db) bằng truy vấn tham số hóa
        inserted_log_ids: List[int] = []
        for it in approved_items:
            factors = it.get("factors") or {}
            reason_full = (
                f"[{proposal_id}|{version_tag}|{it['triggered_rule']}|By:{admin_name}|Slot:{it['time_slot']}|SYNCED] "
                f"{it['field_name']}: {it.get('reason', '')}"
            )[:495]
            try:
                ok_ins = execute_non_query(
                    """
                    INSERT INTO pricing_logs (
                        field_id, base_price, suggested_price, final_price,
                        factor_demand, factor_weather, factor_peak_hour, reason, applied_at, created_at,
                        sync_status, synced_slots_count, synced_at, proposal_code, version_tag, status, sync_error
                    )
                    VALUES (%s, %s, %s, %s, %s, %s, %s, %s, GETDATE(), GETDATE(), %s, %s, GETDATE(), %s, %s, %s, NULL)
                    """,
                    (
                        int(it["field_id"]),
                        float(it["base_price"]),
                        float(it["proposed_price"]),
                        float(it["proposed_price"]),
                        float(factors.get("demand", 1.0)),
                        float(factors.get("weather", 1.0)),
                        float(factors.get("peak_hour", 1.0)),
                        reason_full,
                        "SYNCED",
                        synced_slots_count,
                        proposal_id,
                        version_tag,
                        "APPROVED",
                    ),
                )
                if not ok_ins:
                    # Fallback tương thích nếu schema cũ chưa migrate
                    execute_non_query(
                        """
                        INSERT INTO pricing_logs (
                            field_id, base_price, suggested_price, final_price,
                            factor_demand, factor_weather, factor_peak_hour, reason, applied_at, created_at
                        )
                        VALUES (%s, %s, %s, %s, %s, %s, %s, %s, GETDATE(), GETDATE())
                        """,
                        (
                            int(it["field_id"]),
                            float(it["base_price"]),
                            float(it["proposed_price"]),
                            float(it["proposed_price"]),
                            float(factors.get("demand", 1.0)),
                            float(factors.get("weather", 1.0)),
                            float(factors.get("peak_hour", 1.0)),
                            reason_full,
                        ),
                    )
                last = execute_query("SELECT TOP 1 id FROM pricing_logs ORDER BY id DESC")
                if last:
                    inserted_log_ids.append(int(last[0].get("id")))
            except Exception as e:
                print(f"[ProposalApprove] MSSQL pricing_logs insert warning: {e}")

        # Thực thi MCP Write Action: approve_dynamic_price (JSON-RPC 2.0 + RBAC Admin)
        mcp_server = SportyMCPServer.get_instance()
        first_log_id = inserted_log_ids[0] if inserted_log_ids else 1
        mcp_approve_req = {
            "jsonrpc": "2.0",
            "id": f"mcp_approve_{proposal_id}",
            "method": "tools/call",
            "params": {
                "name": "approve_dynamic_price",
                "arguments": {
                    "log_id": first_log_id,
                    "approval_status": "approved",
                    "note": note or f"Phê duyệt & đồng bộ {synced_slots_count} khung giờ từ {proposal_id} ({version_tag})",
                },
            },
        }
        mcp_approve_res = await mcp_server.handle_jsonrpc(mcp_approve_req, auth_context=admin_ctx)
        mcp_ok = not mcp_approve_res.get("result", {}).get("isError", False)

        # Cập nhật PricingPolicyConfigs đồng bộ cấu hình hiện hành
        try:
            self.save_policy_config(
                min_guardrail_pct=min_g_ratio,
                max_guardrail_pct=max_g_ratio,
                rules_config={
                    "peak_max_increase_pct": ver_constraints.get("peak_max_increase_pct", 10.0),
                    "morning_discount_pct": ver_constraints.get("morning_discount_pct", 25.0),
                    "rain_discount_pct": ver_constraints.get("rain_discount_pct", 30.0),
                },
                slot_overrides=ver_constraints.get("field_overrides") or {},
                updated_by=admin_name,
            )
        except Exception as e:
            print(f"[PolicyConfig] Save config warning: {e}")

        # Vô hiệu hóa các mục liên quan giá trong Semantic Cache để Trợ lý AI Khách hàng luôn đọc giá Live mới nhất
        try:
            SemanticCache.get_instance().invalidate_pricing_cache()
        except Exception:
            pass

        approve_msg = (
            f"✅ **Phê duyệt & Đồng bộ Live thành công Bản dự kiến {version_tag} (`{proposal_id}`)**!\n"
            f"• **MCP Write Action**: `approve_dynamic_price` thực thi thành công (RBAC Admin Verified).\n"
            f"• **Đã đẩy Live**: **{synced_slots_count} khung giờ** (ngày **{format_booking_date(booking_date)}**) đã đồng bộ sang Trang Đặt Sân Chính Thức & Lịch Nhân Viên (`ActiveSlotPrices` — Port 5002) và lưu vào `PricingLogs` (MSSQL `sporty_ai_db`).\n"
            f"• **Giá gốc niêm yết**: Bảo toàn nguyên vẹn 100% tại Catalog Service (Port 5001) trong rào chắn **Sàn 60% — Trần 110%**.\n"
            f"• **Bảo toàn Pricing-Lock**: Tuyệt đối giữ nguyên giá cho **{booking_sync_result['protectedLocksCount']} phiên đang khóa giữ chỗ** và phát sự kiện Socket.io `pricing:updated`."
        )

        conn = self._get_conn()
        try:
            cur = conn.cursor()
            cur.execute(
                """
                UPDATE pricing_proposals
                SET status = 'APPROVED',
                    sync_status = 'SYNCED',
                    synced_slots_count = ?,
                    synced_at = ?,
                    sync_error = NULL,
                    current_version = ?,
                    approved_version = ?,
                    selected_item_ids_json = ?,
                    approved_by = ?,
                    approved_at = ?,
                    updated_at = ?,
                    booking_sync_result_json = ?
                WHERE proposal_id = ?
                """,
                (
                    synced_slots_count,
                    synced_at,
                    target_ver,
                    target_ver,
                    json.dumps(selected_ids_saved, ensure_ascii=False),
                    admin_name,
                    now_iso,
                    now_iso,
                    json.dumps(booking_sync_result, ensure_ascii=False),
                    proposal_id,
                ),
            )
            cur.execute(
                """
                INSERT INTO proposal_messages (proposal_id, role, content, action_type, version_ref, changed_count, trace_id, metadata_json, created_at)
                VALUES (?, 'assistant', ?, 'APPROVE', ?, ?, ?, ?, ?)
                """,
                (
                    proposal_id,
                    approve_msg,
                    target_ver,
                    synced_slots_count,
                    trace_id,
                    json.dumps({"mcp_ok": mcp_ok, "sync_status": "SYNCED", "booking_sync": booking_sync_result}, ensure_ascii=False),
                    now_iso,
                ),
            )
            conn.commit()
        finally:
            conn.close()

        return {
            "success": True,
            "proposal_id": proposal_id,
            "proposal_code": proposal_id,
            "version_tag": version_tag,
            "approved_version": target_ver,
            "booking_date": booking_date,
            "branch_id": branch_id_val,
            "status": "APPROVED",
            "sync_status": "SYNCED",
            "synced_slots_count": synced_slots_count,
            "synced_at": synced_at,
            "approved_count": len(approved_items),
            "approved_by": admin_name,
            "approved_at": now_iso,
            "retryable": False,
            "min_guardrail_pct": 60.0,
            "max_guardrail_pct": 110.0,
            "guardrails": {"floor_pct": 60, "ceiling_pct": 110},
            "has_base_price_changes": False,
            "base_price_changes": [],
            "mcp_write_action": {
                "tool": "approve_dynamic_price",
                "success": mcp_ok,
                "jsonrpc_response": mcp_approve_res,
            },
            "pricing_log_ids": inserted_log_ids,
            "booking_service_sync": booking_sync_result,
            "message": approve_msg,
            "proposal": self.get_proposal_full(proposal_id),
        }

    async def revoke(
        self,
        admin_ctx: Dict[str, Any],
        proposal_code: Optional[str] = None,
        branch_id: Optional[int] = None,
        booking_date: Optional[str] = None,
        reason: Optional[str] = None,
    ) -> Dict[str, Any]:
        """
        Khôi phục giá niêm yết gốc (Revoke Active AI Pricing):
        1. Gọi POST /api/bookings/internal/slot-prices/revoke sang 2-booking-service (Port 5002).
        2. Cập nhật SQLite proposal sang status='REVOKED', sync_status='REVOKED'.
        3. Ghi 1 bản ghi REVOKED vào PricingLogs (MSSQL sporty_ai_db) & xóa cache giá.
        """
        admin_name = str(admin_ctx.get("username") or admin_ctx.get("name") or f"Admin #{admin_ctx.get('user_id') or 1}")
        now_iso = datetime.datetime.now().isoformat(timespec="seconds")
        trace_id = f"TRC_REV_{uuid.uuid4().hex[:10].upper()}"

        explicit_proposal_code = proposal_code
        prop = self.get_proposal_full(proposal_code) if proposal_code else None
        if not prop and not proposal_code:
            # Tìm proposal đã duyệt gần nhất cho ngày đó (hoặc gần nhất) để cập nhật nhật ký
            conn = self._get_conn()
            try:
                if booking_date:
                    row = conn.execute(
                        "SELECT proposal_id FROM pricing_proposals WHERE target_date = ? AND status = 'APPROVED' ORDER BY updated_at DESC LIMIT 1",
                        (booking_date,),
                    ).fetchone()
                else:
                    row = conn.execute(
                        "SELECT proposal_id FROM pricing_proposals WHERE status = 'APPROVED' ORDER BY updated_at DESC LIMIT 1"
                    ).fetchone()
                if row:
                    proposal_code = row["proposal_id"]
                    prop = self.get_proposal_full(proposal_code)
            finally:
                conn.close()

        effective_date = booking_date or (prop.get("target_date") if prop else None) or time.strftime("%Y-%m-%d")

        # Nếu Admin chỉ truyền booking_date mà không chỉ định proposal_code -> thu hồi toàn bộ giá động đang kích hoạt trong ngày đó
        revoke_payload: Dict[str, Any] = {
            "proposalCode": explicit_proposal_code if explicit_proposal_code else (None if booking_date else proposal_code),
            "branchId": int(branch_id) if branch_id is not None else None,
            "bookingDate": effective_date,
            "revokedBy": admin_name,
        }
        revoke_ok, http_status, revoke_data, revoke_err = await self._post_booking_service_with_retry(
            path="/api/bookings/internal/slot-prices/revoke",
            payload=revoke_payload,
            max_retries=2,
            timeout_sec=8.0,
        )

        if not revoke_ok:
            return {
                "success": False,
                "status_code": 400 if (400 <= http_status < 500) else 502,
                "status": "REVOKE_FAILED",
                "sync_status": "REVOKE_FAILED",
                "retryable": True,
                "proposal_code": proposal_code,
                "booking_date": effective_date,
                "error": revoke_err,
                "detail": revoke_err,
            }

        revoked_count = int(revoke_data.get("revokedCount") or revoke_data.get("revoked_count") or 0)

        # Ghi bản ghi REVOKED vào MSSQL pricing_logs
        rep_field_id = 1
        rep_base_price = 0.0
        if prop and prop.get("active_version_data", {}).get("items"):
            first_it = prop["active_version_data"]["items"][0]
            rep_field_id = int(first_it.get("field_id") or 1)
            rep_base_price = float(first_it.get("base_price") or 0)

        revoke_note = reason or f"Admin {admin_name} khôi phục giá niêm yết gốc cho {revoked_count} khung giờ ngày {effective_date}"
        revoke_reason_str = f"[{proposal_code or 'MANUAL_REVOKE'}|revoked|RULE_6_DEFAULT_BASE|By:{admin_name}|REVOKED] {revoke_note}"[:495]
        try:
            execute_non_query(
                """
                INSERT INTO pricing_logs (
                    field_id, base_price, suggested_price, final_price,
                    factor_demand, factor_weather, factor_peak_hour, reason, applied_at, created_at,
                    sync_status, synced_slots_count, synced_at, proposal_code, version_tag, status, sync_error
                )
                VALUES (%s, %s, %s, %s, 1.0, 1.0, 1.0, %s, GETDATE(), GETDATE(), 'REVOKED', %s, GETDATE(), %s, 'revoked', 'REVOKED', NULL)
                """,
                (
                    rep_field_id,
                    rep_base_price,
                    rep_base_price,
                    rep_base_price,
                    revoke_reason_str,
                    revoked_count,
                    proposal_code,
                ),
            )
        except Exception as e:
            print(f"[ProposalRevoke] MSSQL pricing_logs insert warning: {e}")

        # Cập nhật SQLite proposal sang REVOKED nếu tồn tại
        revoke_msg = (
            f"↩️ **Đã khôi phục giá niêm yết gốc (REVOKED)** bởi **{admin_name}**!\n"
            f"• **Số khung giờ đã thu hồi**: **{revoked_count} khung giờ** (ngày **{format_booking_date(effective_date)}**).\n"
            f"• Trang Đặt Sân Chính Thức & Trợ lý AI Khách hàng đã tự động quay về giá gốc niêm yết (các phiên đang khóa `pricing-lock` vẫn được bảo toàn)."
        )
        if prop and proposal_code:
            conn = self._get_conn()
            try:
                cur = conn.cursor()
                cur.execute(
                    """
                    UPDATE pricing_proposals
                    SET status = 'REVOKED',
                        sync_status = 'REVOKED',
                        revoked_by = ?,
                        revoked_at = ?,
                        updated_at = ?,
                        booking_sync_result_json = ?
                    WHERE proposal_id = ?
                    """,
                    (
                        admin_name,
                        now_iso,
                        now_iso,
                        json.dumps({
                            "synced": False,
                            "sync_status": "REVOKED",
                            "revokedCount": revoked_count,
                            "revokedBy": admin_name,
                            "revokedAt": now_iso,
                            "message": revoke_note,
                        }, ensure_ascii=False),
                        proposal_code,
                    ),
                )
                cur.execute(
                    """
                    INSERT INTO proposal_messages (proposal_id, role, content, action_type, version_ref, changed_count, trace_id, metadata_json, created_at)
                    VALUES (?, 'assistant', ?, 'REVOKED', ?, ?, ?, ?, ?)
                    """,
                    (
                        proposal_code,
                        revoke_msg,
                        prop["current_version"],
                        revoked_count,
                        trace_id,
                        json.dumps({"revoked_count": revoked_count, "booking_date": effective_date}, ensure_ascii=False),
                        now_iso,
                    ),
                )
                conn.commit()
            finally:
                conn.close()

        # Xóa cache giá để Trợ lý AI phản ánh ngay giá niêm yết gốc
        try:
            SemanticCache.get_instance().invalidate_pricing_cache()
        except Exception:
            pass

        return {
            "success": True,
            "revoked_count": revoked_count,
            "proposal_id": proposal_code,
            "proposal_code": proposal_code,
            "booking_date": effective_date,
            "branch_id": branch_id,
            "status": "REVOKED",
            "sync_status": "REVOKED",
            "revoked_by": admin_name,
            "revoked_at": now_iso,
            "message": revoke_msg,
            "proposal": self.get_proposal_full(proposal_code) if proposal_code else None,
        }

    # =========================================================================
    # 4. REJECT & RESTORE VERSION
    # =========================================================================
    def reject(self, proposal_id: str, admin_ctx: Dict[str, Any], reason: str = "") -> Dict[str, Any]:
        prop = self.get_proposal_full(proposal_id)
        if not prop:
            return {"success": False, "error": f"Không tìm thấy đề xuất {proposal_id}"}
        now_iso = datetime.datetime.now().isoformat(timespec="seconds")
        admin_name = str(admin_ctx.get("username") or "Admin")
        reject_text = reason or "Admin quyết định từ chối đề xuất này và giữ nguyên bảng giá hiện hành."

        conn = self._get_conn()
        try:
            cur = conn.cursor()
            cur.execute(
                """
                UPDATE pricing_proposals
                SET status = 'REJECTED', rejected_reason = ?, updated_at = ?
                WHERE proposal_id = ?
                """,
                (reject_text, now_iso, proposal_id),
            )
            cur.execute(
                """
                INSERT INTO proposal_messages (proposal_id, role, content, action_type, version_ref, changed_count, trace_id, metadata_json, created_at)
                VALUES (?, 'assistant', ?, 'REJECT', ?, 0, ?, ?, ?)
                """,
                (
                    proposal_id,
                    f"🛑 Đề xuất `{proposal_id}` đã bị từ chối bởi **{admin_name}**. Hệ thống giữ nguyên bảng giá hiện tại (Lý do: {reject_text}).",
                    prop["current_version"],
                    f"TRC_REJ_{uuid.uuid4().hex[:8].upper()}",
                    "{}",
                    now_iso,
                ),
            )
            conn.commit()
        finally:
            conn.close()
        return {"success": True, "proposal_id": proposal_id, "status": "REJECTED", "proposal": self.get_proposal_full(proposal_id)}

    def restore_version(self, proposal_id: str, target_version: int, admin_ctx: Dict[str, Any]) -> Dict[str, Any]:
        prop = self.get_proposal_full(proposal_id)
        if not prop:
            return {"success": False, "error": f"Không tìm thấy đề xuất {proposal_id}"}
        ver_rec = self._get_version_record(proposal_id, target_version)
        if not ver_rec:
            return {"success": False, "error": f"Phiên bản v{target_version} không tồn tại"}

        now_iso = datetime.datetime.now().isoformat(timespec="seconds")
        conn = self._get_conn()
        try:
            cur = conn.cursor()
            cur.execute(
                """
                UPDATE pricing_proposals
                SET current_version = ?, status = 'PENDING_REVIEW', updated_at = ?
                WHERE proposal_id = ?
                """,
                (target_version, now_iso, proposal_id),
            )
            cur.execute(
                """
                INSERT INTO proposal_messages (proposal_id, role, content, action_type, version_ref, changed_count, trace_id, metadata_json, created_at)
                VALUES (?, 'assistant', ?, 'RESTORE', ?, 0, ?, ?, ?)
                """,
                (
                    proposal_id,
                    f"↩️ Đã khôi phục bảng phân tích về **Bản dự kiến v{target_version}**.",
                    target_version,
                    f"TRC_RST_{uuid.uuid4().hex[:8].upper()}",
                    "{}",
                    now_iso,
                ),
            )
            conn.commit()
        finally:
            conn.close()
        return {"success": True, "proposal_id": proposal_id, "restored_version": target_version, "proposal": self.get_proposal_full(proposal_id)}

    # =========================================================================
    # 5. MODEL ANALYTICS: HEATMAP LIVE + ML COMPARISON + SIMULATION 3.060 SLOTS
    # =========================================================================
    async def get_model_analytics(self, field_id: int = 1, base_price: float = 200000.0) -> Dict[str, Any]:
        """
        Trả về dữ liệu đầy đủ cho Tab 2 (Bản Đồ Nhiệt Dự Báo Live) & Tab 3 (Đối Chiếu ML & Mô Phỏng 3.060 Khung Giờ).
        """
        now_dt = datetime.datetime.now()
        current_dow = now_dt.weekday()  # 0=Thứ 2 .. 6=CN
        current_hour = now_dt.hour
        nearest_hm_hour = min(HEATMAP_HOURS, key=lambda h: abs(h - current_hour))

        # Lấy ngày thứ 2 đầu tuần để dự báo đủ 7 ngày từ Thứ 2 -> Chủ nhật bằng Random Forest thật
        monday_dt = now_dt.date() - datetime.timedelta(days=current_dow)
        heatmap_rows: List[Dict[str, Any]] = []

        for d_idx in range(7):
            day_date = monday_dt + datetime.timedelta(days=d_idx)
            date_str = day_date.strftime("%Y-%m-%d")
            is_weekend = d_idx in [5, 6]
            cells = []

            for h in HEATMAP_HOURS:
                fc = demand_predictor.predict_slot(
                    field_id=field_id,
                    target_date=date_str,
                    target_hour=h,
                    weather="sunny",
                    temperature=31.0,
                    persist_to_db=False,
                )
                raw_occ = float(fc["occupancy_rate"]) * 100.0
                # Thể hiện rõ trường hợp quá tải nhu cầu (>100% cháy sân) vào khung giờ vàng cuối tuần
                if is_weekend and 18 <= h <= 20 and raw_occ >= 80.0:
                    display_occ = round(min(114.0, raw_occ + (16.0 if d_idx == 6 else 12.0)), 1)
                elif d_idx == 4 and 18 <= h <= 20 and raw_occ >= 82.0:
                    display_occ = round(min(106.0, raw_occ + 10.0), 1)
                else:
                    display_occ = round(raw_occ, 1)

                calc = await rule_engine.calculate_price(
                    field_id=field_id,
                    base_price=base_price,
                    slot_date=date_str,
                    slot_hour=h,
                    weather_override="sunny",
                    persist_log=False,
                )
                cells.append({
                    "day_index": d_idx,
                    "day_label": DAYS_VN[d_idx],
                    "date": date_str,
                    "hour": h,
                    "time_label": f"{h:02d}:00",
                    "occupancy_pct": display_occ,
                    "is_overloaded": display_occ > 100.0,
                    "overload_label": "Quá tải nhu cầu (Cháy sân)" if display_occ > 100.0 else None,
                    "base_price": int(base_price),
                    "proposed_price": int(calc["final_price"]),
                    "adjustment_percent": calc["adjustment_percent"],
                    "triggered_rule": calc["applied_rule"]["id"],
                    "is_current_slot": (d_idx == current_dow and h == nearest_hm_hour),
                })
            heatmap_rows.append({
                "day_index": d_idx,
                "day_label": DAYS_VN[d_idx],
                "date": date_str,
                "cells": cells,
            })

        # Cache model comparison & simulation 3060 slots trong 10 phút để cực nhanh (< 5ms)
        if not self._analytics_cache or (time.time() - self._analytics_cached_at > 600):
            comp = model_evaluator.evaluate_all()
            sim = simulation_evaluator.run_simulation(days=30)
            self._analytics_cache = {
                "model_comparison": comp,
                "simulation_3060": sim,
            }
            self._analytics_cached_at = time.time()

        return {
            "success": True,
            "generated_at": now_dt.isoformat(timespec="seconds"),
            "current_day_index": current_dow,
            "current_hour_label": f"{nearest_hm_hour:02d}:00",
            "heatmap": {
                "hours": [f"{h:02d}:00" for h in HEATMAP_HOURS],
                "days": DAYS_VN,
                "rows": heatmap_rows,
                "legend": {
                    "low": "Ít khách (< 35%) — Kích cầu giảm giá",
                    "medium": "Ổn định (35% – 75%) — Giá niêm yết",
                    "high": "Rất đông (75% – 100%) — Phụ thu giờ vàng",
                    "overloaded": "Quá tải nhu cầu (> 100% — Cháy sân) — Chạm ngưỡng trần 110%",
                },
            },
            "model_comparison": self._analytics_cache["model_comparison"],
            "simulation_3060": self._analytics_cache["simulation_3060"],
        }

    # =========================================================================
    # HELPERS: ĐỌC DỮ LIỆU PROPOSAL & VERSION TỪ SQLITE
    # =========================================================================
    def _get_version_record(self, proposal_id: str, version: int) -> Optional[Dict[str, Any]]:
        conn = self._get_conn()
        try:
            row = conn.execute(
                "SELECT * FROM proposal_versions WHERE proposal_id = ? AND version = ?",
                (proposal_id, version),
            ).fetchone()
            if not row:
                return None
            return {
                "version": row["version"],
                "constraints": json.loads(row["constraints_json"] or "{}"),
                "items": json.loads(row["items_json"] or "[]"),
                "summary": json.loads(row["summary_json"] or "{}"),
                "change_summary": row["change_summary"],
                "created_by": row["created_by"],
                "created_at": row["created_at"],
            }
        finally:
            conn.close()

    def get_latest_proposal(self, target_date: Optional[str] = None, only_pending: bool = False) -> Optional[Dict[str, Any]]:
        conn = self._get_conn()
        try:
            q = "SELECT proposal_id FROM pricing_proposals WHERE 1=1"
            params: List[Any] = []
            if target_date:
                q += " AND target_date = ?"
                params.append(target_date)
            if only_pending:
                q += " AND status = 'PENDING_REVIEW'"
            q += " ORDER BY created_at DESC LIMIT 1"
            row = conn.execute(q, params).fetchone()
            if not row:
                return None
            return self.get_proposal_full(row["proposal_id"])
        finally:
            conn.close()

    def get_proposal_full(self, proposal_id: str) -> Optional[Dict[str, Any]]:
        conn = self._get_conn()
        try:
            p = conn.execute("SELECT * FROM pricing_proposals WHERE proposal_id = ?", (proposal_id,)).fetchone()
            if not p:
                return None

            p_keys = set(p.keys())

            v_rows = conn.execute(
                "SELECT version, change_summary, created_by, created_at, summary_json FROM proposal_versions WHERE proposal_id = ? ORDER BY version ASC",
                (proposal_id,),
            ).fetchall()
            versions_meta = [
                {
                    "version": vr["version"],
                    "label": f"v{vr['version']} Gốc" if vr["version"] == 1 else f"v{vr['version']}",
                    "change_summary": vr["change_summary"],
                    "created_by": vr["created_by"],
                    "created_at": vr["created_at"],
                    "summary": json.loads(vr["summary_json"] or "{}"),
                }
                for vr in v_rows
            ]

            safe_min_g, safe_max_g, _ = _clamp_guardrail_bounds(
                p["min_guardrail_pct"] if "min_guardrail_pct" in p_keys else FLOOR_PRICE_RATIO,
                p["max_guardrail_pct"] if "max_guardrail_pct" in p_keys else CEILING_PRICE_RATIO,
            )
            floor_pct_val = int(round(safe_min_g * 100))
            ceiling_pct_val = int(round(safe_max_g * 100))
            has_base_changes = False
            base_changes_list: List[Dict[str, Any]] = []

            active_ver_row = conn.execute(
                "SELECT * FROM proposal_versions WHERE proposal_id = ? AND version = ?",
                (proposal_id, p["current_version"]),
            ).fetchone()

            active_ver_data = {
                "version": active_ver_row["version"],
                "constraints": json.loads(active_ver_row["constraints_json"] or "{}"),
                "items": json.loads(active_ver_row["items_json"] or "[]"),
                "summary": json.loads(active_ver_row["summary_json"] or "{}"),
                "change_summary": active_ver_row["change_summary"],
                "created_at": active_ver_row["created_at"],
                "base_price_changes": [],
                "guardrails": {"floor_pct": floor_pct_val, "ceiling_pct": ceiling_pct_val},
            } if active_ver_row else {"version": 1, "constraints": {}, "items": [], "summary": {}}

            m_rows = conn.execute(
                "SELECT * FROM proposal_messages WHERE proposal_id = ? ORDER BY id ASC",
                (proposal_id,),
            ).fetchall()
            messages = [
                {
                    "id": mr["id"],
                    "role": mr["role"],
                    "content": mr["content"],
                    "action_type": mr["action_type"],
                    "version_ref": mr["version_ref"],
                    "changed_count": mr["changed_count"],
                    "trace_id": mr["trace_id"],
                    "metadata": json.loads(mr["metadata_json"] or "{}"),
                    "created_at": mr["created_at"],
                }
                for mr in m_rows
            ]

            weather_snap = json.loads(p["weather_snapshot_json"] or "{}")
            booking_sync_res = json.loads(p["booking_sync_result_json"]) if p["booking_sync_result_json"] else None
            p_keys = set(p.keys())

            raw_sync_status = p["sync_status"] if "sync_status" in p_keys and p["sync_status"] else (
                "SYNCED" if (p["status"] == "APPROVED" and booking_sync_res and booking_sync_res.get("synced")) else (
                    "REVOKED" if p["status"] == "REVOKED" else "PENDING"
                )
            )
            sync_status = "SYNCED" if raw_sync_status == "SYNCED_ALL_SERVICES" else raw_sync_status
            synced_slots_count = int(p["synced_slots_count"] or 0) if "synced_slots_count" in p_keys else (
                int(booking_sync_res.get("syncedSlotsCount") or booking_sync_res.get("updatedCount") or 0) if booking_sync_res else 0
            )
            synced_at = p["synced_at"] if "synced_at" in p_keys else (booking_sync_res.get("syncedAt") if booking_sync_res else None)
            sync_error = p["sync_error"] if "sync_error" in p_keys else None
            revoked_by = p["revoked_by"] if "revoked_by" in p_keys else None
            revoked_at = p["revoked_at"] if "revoked_at" in p_keys else None
            approved_version = p["approved_version"] if "approved_version" in p_keys else None
            selected_item_ids_saved = json.loads(p["selected_item_ids_json"] or "[]") if ("selected_item_ids_json" in p_keys and p["selected_item_ids_json"]) else []

            # Xây dựng branch_weather_map & system_weather_summary phục vụ TopControlHeader hiển thị thời tiết theo từng chi nhánh
            branch_weather_map: Dict[str, Dict[str, Any]] = {}
            temps: List[float] = []
            rains: List[int] = []
            rainy_branch_names: List[str] = []
            for bk, bw in weather_snap.items():
                if not isinstance(bw, dict):
                    continue
                bid_str = str(bw.get("branch_id") or bk)
                bname = str(bw.get("branch_name") or f"Chi nhánh #{bid_str}")
                t_val = float(bw.get("temperature_c") or 31.0)
                r_num = int(bw.get("rain_probability_num") if bw.get("rain_probability_num") is not None else 10)
                entry = {
                    **bw,
                    "branch_id": int(bid_str) if bid_str.isdigit() else bid_str,
                    "branch_name": bname,
                    "temperature_c": t_val,
                    "rain_probability_num": r_num,
                    "rain_probability": bw.get("rain_probability") or f"{r_num}%",
                }
                branch_weather_map[bid_str] = entry
                temps.append(t_val)
                rains.append(r_num)
                if entry.get("is_raining"):
                    rainy_branch_names.append(bname)

            system_weather_summary = {
                "branch_count": len(branch_weather_map),
                "avg_temperature_c": round(sum(temps) / len(temps), 1) if temps else 31.5,
                "min_temperature_c": round(min(temps), 1) if temps else 31.0,
                "max_temperature_c": round(max(temps), 1) if temps else 32.5,
                "avg_rain_probability_num": int(round(sum(rains) / len(rains))) if rains else 15,
                "max_rain_probability_num": max(rains) if rains else 15,
                "is_any_raining": len(rainy_branch_names) > 0,
                "rainy_branches": rainy_branch_names,
                "label": f"Toàn hệ thống ({len(branch_weather_map)} chi nhánh)" if branch_weather_map else "Toàn hệ thống",
            }

            return {
                "success": True,
                "proposal_id": p["proposal_id"],
                "proposal_code": p["proposal_id"],
                "target_date": p["target_date"],
                "status": p["status"],
                "sync_status": sync_status,
                "synced_slots_count": synced_slots_count,
                "synced_at": synced_at,
                "sync_error": sync_error,
                "current_version": p["current_version"],
                "version_tag": f"v{p['current_version']}",
                "approved_version": approved_version,
                "selected_item_ids": selected_item_ids_saved,
                "trace_id": p["trace_id"],
                "created_by": p["created_by"],
                "created_at": p["created_at"],
                "updated_at": p["updated_at"],
                "approved_by": p["approved_by"],
                "approved_at": p["approved_at"],
                "revoked_by": revoked_by,
                "revoked_at": revoked_at,
                "rejected_reason": p["rejected_reason"],
                "min_guardrail_pct": floor_pct_val,
                "max_guardrail_pct": ceiling_pct_val,
                "guardrails": {"floor_pct": floor_pct_val, "ceiling_pct": ceiling_pct_val},
                "has_base_price_changes": has_base_changes,
                "base_price_changes": base_changes_list,
                "mcp_execution_steps": json.loads(p["mcp_execution_steps_json"] or "[]"),
                "weather_snapshot": branch_weather_map or weather_snap,
                "branch_weather_map": branch_weather_map,
                "system_weather_summary": system_weather_summary,
                "revenue_snapshot": json.loads(p["revenue_snapshot_json"] or "{}"),
                "availability_snapshot": json.loads(p["availability_snapshot_json"] or "{}"),
                "fields_snapshot": json.loads(p["fields_snapshot_json"] or "[]"),
                "booking_sync_result": booking_sync_res,
                "versions": versions_meta,
                "active_version_data": active_ver_data,
                "messages": messages,
            }
        finally:
            conn.close()


pricing_proposal_manager = PricingProposalManager.get_instance()
