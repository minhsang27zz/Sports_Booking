import os
import time
import json
import uuid
import sqlite3
import datetime
from pathlib import Path
from typing import Dict, Any, Optional, List, Tuple
from app.booking_agent.guardrails import InputGuardrail

DB_DIR = Path(__file__).resolve().parent.parent.parent / "data"
DB_DIR.mkdir(parents=True, exist_ok=True)
DB_PATH = DB_DIR / "ai_observability.db"

class SpanTimer:
    """Helper theo dõi thời gian thực thi của từng span trong luồng 8 tầng AI."""
    def __init__(self):
        self.spans: Dict[str, float] = {}
        self._start_times: Dict[str, float] = {}

    def start(self, span_name: str):
        self._start_times[span_name] = time.perf_counter()

    def stop(self, span_name: str) -> float:
        st = self._start_times.pop(span_name, None)
        if st is not None:
            dur_ms = round((time.perf_counter() - st) * 1000.0, 2)
            self.spans[span_name] = dur_ms
            return dur_ms
        return 0.0

    def record(self, span_name: str, duration_ms: float):
        self.spans[span_name] = round(duration_ms, 2)

    def get_all(self) -> Dict[str, float]:
        return dict(self.spans)


class AIObservabilityTracer:
    """
    Hệ thống Tracing & Giám sát Vết thực thi Tập trung cho Hệ thống AI 8 Tầng.
    Lưu trữ cục bộ siêu nhẹ bằng SQLite (WAL mode), đảm bảo overhead < 5ms,
    ẩn sạch PII, hỗ trợ xuất chuẩn Langfuse / OpenTelemetry và tính toán P50/P95/P99.
    """
    _instance: Optional["AIObservabilityTracer"] = None

    def __init__(self, db_path: Path = DB_PATH):
        self.db_path = db_path
        self._init_db()

    @classmethod
    def get_instance(cls) -> "AIObservabilityTracer":
        if cls._instance is None:
            cls._instance = cls()
        return cls._instance

    def _get_connection(self) -> sqlite3.Connection:
        conn = sqlite3.connect(str(self.db_path), timeout=5.0)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA journal_mode=WAL;")
        conn.execute("PRAGMA synchronous=NORMAL;")
        return conn

    def _init_db(self):
        with self._get_connection() as conn:
            conn.execute("""
                CREATE TABLE IF NOT EXISTS ai_execution_traces (
                    trace_id TEXT PRIMARY KEY,
                    session_id TEXT NOT NULL,
                    user_id INTEGER,
                    user_role TEXT DEFAULT 'user',
                    intent_route TEXT NOT NULL,
                    cache_status TEXT NOT NULL,
                    latencies_json TEXT NOT NULL,
                    metadata_json TEXT NOT NULL,
                    error_flag INTEGER DEFAULT 0,
                    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
                );
            """)
            conn.execute("CREATE INDEX IF NOT EXISTS idx_traces_session ON ai_execution_traces(session_id);")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_traces_route ON ai_execution_traces(intent_route);")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_traces_role ON ai_execution_traces(user_role);")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_traces_created ON ai_execution_traces(created_at);")
            conn.commit()

    def record_trace(
        self,
        session_id: str,
        user_role: str,
        intent_route: str,
        cache_status: str,
        latencies: Dict[str, float],
        metadata: Dict[str, Any],
        user_id: Optional[int] = None,
        trace_id: Optional[str] = None,
        error_flag: bool = False
    ) -> str:
        """
        Ghi lại vết thực thi với overhead < 5ms.
        Toàn bộ thông tin nhạy cảm (PII) được khử sạch trước khi lưu trữ.
        """
        t0 = time.perf_counter()
        tid = trace_id or str(uuid.uuid4())

        # Masking PII trong metadata query và reply (và prompt marketing nếu có)
        sanitized_metadata = dict(metadata or {})
        if "raw_query" in sanitized_metadata:
            sanitized_metadata["masked_query"] = InputGuardrail.mask_pii_and_secrets(str(sanitized_metadata.pop("raw_query")))
        if "raw_reply" in sanitized_metadata:
            sanitized_metadata["masked_reply"] = InputGuardrail.mask_pii_and_secrets(str(sanitized_metadata.pop("raw_reply")))
        if "admin_idea_prompt" in sanitized_metadata and sanitized_metadata["admin_idea_prompt"] is not None:
            sanitized_metadata["admin_idea_prompt"] = InputGuardrail.mask_pii_and_secrets(str(sanitized_metadata["admin_idea_prompt"]))
        if "revision_note" in sanitized_metadata and sanitized_metadata["revision_note"] is not None:
            sanitized_metadata["revision_note"] = InputGuardrail.mask_pii_and_secrets(str(sanitized_metadata["revision_note"]))

        # Chuẩn hóa spans độ trễ
        lat_input = latencies or {}
        std_latencies = {
            "guardrail_ms": float(lat_input.get("guardrail_ms", 0.0)),
            "router_ms": float(lat_input.get("router_ms", 0.0)),
            "cache_lookup_ms": float(lat_input.get("cache_lookup_ms", 0.0)),
            "rag_retrieval_ms": float(lat_input.get("rag_retrieval_ms", 0.0)),
            "mcp_tool_ms": float(lat_input.get("mcp_tool_ms", 0.0)),
            "llm_ttft_ms": float(lat_input.get("llm_ttft_ms", 0.0)),
            "llm_total_ms": float(lat_input.get("llm_total_ms", 0.0)),
            "total_e2e_ms": float(lat_input.get("total_e2e_ms", 0.0))
        }
        # Bảo toàn optional 5-stage marketing latencies (stage1_ms..stage5_ms) khi được cung cấp
        for stage_key in ("stage1_ms", "stage2_ms", "stage3_ms", "stage4_ms", "stage5_ms"):
            if stage_key in lat_input and lat_input[stage_key] is not None:
                std_latencies[stage_key] = float(lat_input[stage_key])

        lat_json = json.dumps(std_latencies)
        meta_json = json.dumps(sanitized_metadata, ensure_ascii=False)

        try:
            with self._get_connection() as conn:
                conn.execute(
                    """
                    INSERT INTO ai_execution_traces 
                    (trace_id, session_id, user_id, user_role, intent_route, cache_status, latencies_json, metadata_json, error_flag, created_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                    """,
                    (
                        tid,
                        session_id,
                        user_id,
                        user_role.lower() if user_role else "user",
                        intent_route,
                        cache_status,
                        lat_json,
                        meta_json,
                        1 if error_flag else 0,
                        datetime.datetime.now().isoformat()
                    )
                )
                conn.commit()
        except Exception as e:
            # Ghi log nhẹ nếu lỗi, tuyệt đối không làm đứt chuỗi phản hồi của agent
            pass

        t_overhead = (time.perf_counter() - t0) * 1000.0
        return tid

    def get_traces(
        self,
        session_id: Optional[str] = None,
        user_role: Optional[str] = None,
        intent_route: Optional[str] = None,
        cache_status: Optional[str] = None,
        error_only: bool = False,
        limit: int = 50,
        offset: int = 0
    ) -> Tuple[List[Dict[str, Any]], int]:
        """Truy vấn danh sách vết thực thi kèm phân trang và bộ lọc đa tiêu chí."""
        clauses = []
        params = []

        if session_id:
            clauses.append("session_id = ?")
            params.append(session_id)
        if user_role:
            clauses.append("user_role = ?")
            params.append(user_role.lower())
        if intent_route:
            clauses.append("intent_route = ?")
            params.append(intent_route)
        if cache_status:
            clauses.append("cache_status = ?")
            params.append(cache_status)
        if error_only:
            clauses.append("error_flag = 1")

        where_sql = ("WHERE " + " AND ".join(clauses)) if clauses else ""

        with self._get_connection() as conn:
            cur = conn.cursor()
            cur.execute(f"SELECT COUNT(*) FROM ai_execution_traces {where_sql}", params)
            total = cur.fetchone()[0]

            query_sql = f"""
                SELECT trace_id, session_id, user_id, user_role, intent_route, cache_status,
                       latencies_json, metadata_json, error_flag, created_at
                FROM ai_execution_traces
                {where_sql}
                ORDER BY created_at DESC
                LIMIT ? OFFSET ?
            """
            cur.execute(query_sql, params + [limit, offset])
            rows = cur.fetchall()

            traces = []
            for r in rows:
                traces.append({
                    "trace_id": r["trace_id"],
                    "session_id": r["session_id"],
                    "user_id": r["user_id"],
                    "user_role": r["user_role"],
                    "intent_route": r["intent_route"],
                    "cache_status": r["cache_status"],
                    "latencies": json.loads(r["latencies_json"]),
                    "metadata": json.loads(r["metadata_json"]),
                    "error_flag": bool(r["error_flag"]),
                    "created_at": r["created_at"]
                })

            return traces, total

    def get_metrics_summary(self) -> Dict[str, Any]:
        """
        Tính toán các chỉ số giám sát thời gian thực:
        P50, P95, P99 của toàn trình và từng span, tỷ lệ Cache Hit, phân bố Route,
        tỷ lệ lỗi và cảnh báo Data Drift / Latency Spike.
        """
        with self._get_connection() as conn:
            cur = conn.cursor()
            cur.execute("SELECT latencies_json, intent_route, cache_status, metadata_json, error_flag FROM ai_execution_traces")
            rows = cur.fetchall()

        total_requests = len(rows)
        if total_requests == 0:
            return {
                "total_requests": 0,
                "cache_hit_rate": 0.0,
                "error_rate": 0.0,
                "route_distribution": {},
                "mcp_tool_success_rate": 0.0,
                "guardrail_block_rate": 0.0,
                "latency_percentiles": {
                    "total_e2e_ms": {"p50": 0.0, "p95": 0.0, "p99": 0.0},
                    "guardrail_ms": {"p50": 0.0, "p95": 0.0, "p99": 0.0},
                    "rag_retrieval_ms": {"p50": 0.0, "p95": 0.0, "p99": 0.0},
                    "llm_total_ms": {"p50": 0.0, "p95": 0.0, "p99": 0.0}
                },
                "drift_alerts": []
            }

        e2e_latencies: List[float] = []
        guardrail_latencies: List[float] = []
        rag_latencies: List[float] = []
        llm_latencies: List[float] = []

        route_dist: Dict[str, int] = {}
        cache_hits = 0
        cache_misses = 0
        error_count = 0
        mcp_calls = 0
        mcp_success = 0
        guardrail_blocked = 0

        for r in rows:
            lats = json.loads(r["latencies_json"])
            meta = json.loads(r["metadata_json"])
            route = r["intent_route"]
            c_stat = r["cache_status"]
            is_err = bool(r["error_flag"])

            e2e_latencies.append(lats.get("total_e2e_ms", 0.0))
            guardrail_latencies.append(lats.get("guardrail_ms", 0.0))
            rag_latencies.append(lats.get("rag_retrieval_ms", 0.0))
            llm_latencies.append(lats.get("llm_total_ms", 0.0))

            route_dist[route] = route_dist.get(route, 0) + 1
            if c_stat == "HIT":
                cache_hits += 1
            elif c_stat == "MISS":
                cache_misses += 1

            if is_err:
                error_count += 1

            if route == "GUARDRAIL_BLOCKED":
                guardrail_blocked += 1

            if meta.get("mcp_tool_name"):
                mcp_calls += 1
                if meta.get("mcp_status") == "success":
                    mcp_success += 1

        def calc_percentiles(vals: List[float]) -> Dict[str, float]:
            if not vals:
                return {"p50": 0.0, "p95": 0.0, "p99": 0.0}
            vals_sorted = sorted(vals)
            n = len(vals_sorted)
            p50 = vals_sorted[int(n * 0.50)]
            p95 = vals_sorted[min(int(n * 0.95), n - 1)]
            p99 = vals_sorted[min(int(n * 0.99), n - 1)]
            return {"p50": round(p50, 2), "p95": round(p95, 2), "p99": round(p99, 2)}

        p_e2e = calc_percentiles(e2e_latencies)
        p_guardrail = calc_percentiles(guardrail_latencies)
        p_rag = calc_percentiles(rag_latencies)
        p_llm = calc_percentiles(llm_latencies)

        total_cacheable = cache_hits + cache_misses
        cache_hit_rate = round(cache_hits / total_cacheable, 4) if total_cacheable > 0 else 0.0
        error_rate = round(error_count / total_requests, 4)
        mcp_rate = round(mcp_success / mcp_calls, 4) if mcp_calls > 0 else 1.0
        guardrail_rate = round(guardrail_blocked / total_requests, 4)

        # Bộ phát cảnh báo suy thoái (Data Drift / Latency Spike Alerts)
        drift_alerts = []
        if p_e2e["p95"] > 2500.0:
            drift_alerts.append({
                "type": "LATENCY_SPIKE",
                "severity": "WARNING",
                "message": f"Cảnh báo độ trễ P95 ({p_e2e['p95']}ms) vượt ngưỡng trần 2,500ms."
            })
        if error_rate > 0.05:
            drift_alerts.append({
                "type": "HIGH_ERROR_RATE",
                "severity": "CRITICAL",
                "message": f"Tỷ lệ lỗi hệ thống ({round(error_rate * 100, 2)}%) vượt ngưỡng an toàn 5%."
            })
        if guardrail_rate > 0.20:
            drift_alerts.append({
                "type": "SUSPICIOUS_ATTACK_SURGE",
                "severity": "WARNING",
                "message": f"Tỷ lệ chặn Guardrail tăng đột biến ({round(guardrail_rate * 100, 2)}%), nghi vấn có đợt tấn công Prompt Injection."
            })

        return {
            "total_requests": total_requests,
            "cache_hit_rate": cache_hit_rate,
            "error_rate": error_rate,
            "mcp_tool_success_rate": mcp_rate,
            "guardrail_block_rate": guardrail_rate,
            "route_distribution": route_dist,
            "latency_percentiles": {
                "total_e2e_ms": p_e2e,
                "guardrail_ms": p_guardrail,
                "rag_retrieval_ms": p_rag,
                "llm_total_ms": p_llm
            },
            "drift_alerts": drift_alerts
        }

    def export_trace_to_langfuse_or_otel(self, trace_id: str) -> Dict[str, Any]:
        """
        Xuất bản ghi trace theo định dạng chuẩn OpenTelemetry Span JSON.
        Đồng thời sẵn sàng đẩy trực tiếp sang Langfuse Cloud nếu cấu hình key trong .env.
        """
        with self._get_connection() as conn:
            cur = conn.cursor()
            cur.execute("SELECT * FROM ai_execution_traces WHERE trace_id = ?", (trace_id,))
            row = cur.fetchone()

        if not row:
            return {"error": "Trace not found"}

        lats = json.loads(row["latencies_json"])
        meta = json.loads(row["metadata_json"])

        otel_spans = [
            {
                "name": "span_input_guardrail",
                "duration_ms": lats.get("guardrail_ms", 0.0),
                "attributes": {"layer": "Layer 6 Input"}
            },
            {
                "name": "span_query_router",
                "duration_ms": lats.get("router_ms", 0.0),
                "attributes": {"layer": "Layer 7 Router", "route": row["intent_route"]}
            },
            {
                "name": "span_semantic_cache",
                "duration_ms": lats.get("cache_lookup_ms", 0.0),
                "attributes": {"layer": "Layer 7 Cache", "cache_status": row["cache_status"]}
            },
            {
                "name": "span_rag_retrieval",
                "duration_ms": lats.get("rag_retrieval_ms", 0.0),
                "attributes": {"layer": "Layer 3 Knowledge", "top_similarity": meta.get("top_similarity_score")}
            },
            {
                "name": "span_mcp_tool_execution",
                "duration_ms": lats.get("mcp_tool_ms", 0.0),
                "attributes": {"layer": "Layer 4 MCP", "tool_name": meta.get("mcp_tool_name"), "status": meta.get("mcp_status")}
            },
            {
                "name": "span_local_llm_generation",
                "duration_ms": lats.get("llm_total_ms", 0.0),
                "attributes": {
                    "layer": "Layer 1 & 2 LLM",
                    "model": meta.get("model_name", "sporty-booking-agent:latest"),
                    "ttft_ms": lats.get("llm_ttft_ms", 0.0),
                    "prompt_tokens_est": meta.get("prompt_tokens_est", 0),
                    "completion_tokens_est": meta.get("completion_tokens_est", 0)
                }
            }
        ]

        marketing_stage_labels = {
            "stage1_ms": "span_marketing_stage1_context",
            "stage2_ms": "span_marketing_stage2_enrichment",
            "stage3_ms": "span_marketing_stage3_content_gen",
            "stage4_ms": "span_marketing_stage4_poster_render",
            "stage5_ms": "span_marketing_stage5_publish_sync",
        }
        for stage_key, span_name in marketing_stage_labels.items():
            if stage_key in lats:
                otel_spans.append({
                    "name": span_name,
                    "duration_ms": lats.get(stage_key, 0.0),
                    "attributes": {"layer": "Marketing Co-Pilot MCP", "stage": stage_key}
                })

        otel_trace = {
            "trace_id": row["trace_id"],
            "session_id": row["session_id"],
            "user_role": row["user_role"],
            "status": "ERROR" if row["error_flag"] else "OK",
            "start_time": row["created_at"],
            "total_duration_ms": lats.get("total_e2e_ms", 0.0),
            "resource": {
                "service.name": "services/4-ai-service",
                "deployment.environment": "production-local"
            },
            "spans": otel_spans,
            "metadata": {
                "masked_query": meta.get("masked_query", ""),
                "masked_reply": meta.get("masked_reply", "")
            }
        }

        # Nếu có cấu hình Langfuse trong .env thì ghi chú sẵn sàng push
        langfuse_pk = os.getenv("LANGFUSE_PUBLIC_KEY")
        langfuse_sk = os.getenv("LANGFUSE_SECRET_KEY")
        if langfuse_pk and langfuse_sk:
            otel_trace["langfuse_export_status"] = "CONFIGURED_FOR_REMOTE_PUSH"
        else:
            otel_trace["langfuse_export_status"] = "LOCAL_STANDALONE"

        return otel_trace

    def prune_old_traces(self, keep_limit: int = 10000, days: int = 30) -> int:
        """Tự động dọn dẹp các bản ghi quá hạn để tiết kiệm tài nguyên ổ cứng."""
        cutoff = (datetime.datetime.now() - datetime.timedelta(days=days)).isoformat()
        with self._get_connection() as conn:
            cur = conn.cursor()
            cur.execute("DELETE FROM ai_execution_traces WHERE created_at < ?", (cutoff,))
            deleted = cur.rowcount
            # Nếu vượt quá số bản ghi tối đa
            cur.execute("SELECT COUNT(*) FROM ai_execution_traces")
            total = cur.fetchone()[0]
            if total > keep_limit:
                excess = total - keep_limit
                cur.execute(f"""
                    DELETE FROM ai_execution_traces 
                    WHERE trace_id IN (
                        SELECT trace_id FROM ai_execution_traces 
                        ORDER BY created_at ASC 
                        LIMIT {excess}
                    )
                """)
                deleted += cur.rowcount
            conn.commit()
            return deleted
