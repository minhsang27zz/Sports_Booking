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


class ActiveLearningFeedbackLoop:
    """
    Hệ thống Vòng lặp Phản hồi Người dùng & Học Chủ động (Active Learning).
    Thu thập đánh giá thực tế (rating, thumbs up/down, lý do), tự động đưa các ca
    chất lượng thấp / cần hiệu chỉnh vào Hàng đợi Kiểm duyệt (Review Queue) cho Quản trị viên,
    cho phép Admin sửa câu trả lời chuẩn để bổ sung vào tập dữ liệu Fine-tuning SFT.
    """
    _instance: Optional["ActiveLearningFeedbackLoop"] = None

    def __init__(self, db_path: Path = DB_PATH):
        self.db_path = db_path
        self._init_db()

    @classmethod
    def get_instance(cls) -> "ActiveLearningFeedbackLoop":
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
                CREATE TABLE IF NOT EXISTS ai_user_feedback (
                    feedback_id TEXT PRIMARY KEY,
                    trace_id TEXT,
                    session_id TEXT NOT NULL,
                    user_id INTEGER,
                    user_role TEXT DEFAULT 'user',
                    rating INTEGER NOT NULL,
                    feedback_category TEXT NOT NULL,
                    user_comment TEXT,
                    corrected_response TEXT,
                    status TEXT DEFAULT 'PENDING_REVIEW',
                    auto_score_bonus INTEGER DEFAULT 0,
                    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP,
                    reviewed_at TIMESTAMP
                );
            """)
            conn.execute("CREATE INDEX IF NOT EXISTS idx_fb_session ON ai_user_feedback(session_id);")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_fb_status ON ai_user_feedback(status);")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_fb_rating ON ai_user_feedback(rating);")

            # Bảng Active Learning cho Marketing Co-Pilot (lưu cặp draft_before / admin_feedback / draft_after)
            conn.execute("""
                CREATE TABLE IF NOT EXISTS ai_marketing_active_learning (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    campaign_code TEXT NOT NULL,
                    version_from INTEGER NOT NULL,
                    version_to INTEGER NOT NULL,
                    regenerate_scope TEXT NOT NULL DEFAULT 'CONTENT_ONLY',
                    draft_before_json TEXT,
                    admin_feedback TEXT,
                    draft_after_json TEXT,
                    trace_id TEXT,
                    admin_user TEXT DEFAULT 'admin',
                    status TEXT DEFAULT 'QUEUED_FOR_SFT',
                    created_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
                );
            """)
            conn.execute("CREATE INDEX IF NOT EXISTS idx_mkt_al_campaign ON ai_marketing_active_learning(campaign_code);")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_mkt_al_status ON ai_marketing_active_learning(status);")
            conn.execute("CREATE INDEX IF NOT EXISTS idx_mkt_al_created ON ai_marketing_active_learning(created_at);")
            conn.commit()

    def submit_feedback(
        self,
        session_id: str,
        rating: int,
        feedback_category: str = "other",
        user_comment: Optional[str] = None,
        trace_id: Optional[str] = None,
        user_id: Optional[int] = None,
        user_role: Optional[str] = "user",
        auto_score_bonus: int = 0
    ) -> Dict[str, Any]:
        """
        Ghi nhận phản hồi thực tế từ người dùng / nhân viên.
        Nếu rating <= 2 hoặc thumbs down (-1), tự động xếp vào hàng đợi PENDING_REVIEW để Admin hiệu chỉnh.
        Nếu phiên chat dẫn đến hành động chốt sân thành công, cộng thêm điểm auto_score_bonus.
        """
        fid = str(uuid.uuid4())
        created_at = datetime.datetime.now().isoformat()

        # Che giấu PII trong comment
        clean_comment = InputGuardrail.mask_pii_and_secrets(user_comment) if user_comment else ""

        # Tự động gắn nhãn trạng thái
        is_low_score = (rating <= 2) or (rating == -1)
        initial_status = "PENDING_REVIEW" if is_low_score else "AUTO_RECORDED"

        with self._get_connection() as conn:
            conn.execute(
                """
                INSERT INTO ai_user_feedback
                (feedback_id, trace_id, session_id, user_id, user_role, rating, feedback_category, user_comment, corrected_response, status, auto_score_bonus, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?)
                """,
                (
                    fid,
                    trace_id,
                    session_id,
                    user_id,
                    user_role.lower() if user_role else "user",
                    rating,
                    feedback_category,
                    clean_comment,
                    initial_status,
                    auto_score_bonus,
                    created_at
                )
            )
            conn.commit()

        return {
            "feedback_id": fid,
            "session_id": session_id,
            "rating": rating,
            "status": initial_status,
            "auto_score_bonus": auto_score_bonus,
            "created_at": created_at,
            "message": "Cảm ơn bạn đã đóng góp phản hồi giúp cải thiện chất lượng SPORTY AI!"
        }

    def record_booking_success_bonus(self, session_id: str, user_id: Optional[int] = None) -> bool:
        """Tự động cộng thưởng điểm chất lượng khi người dùng hoàn tất đặt sân qua AI."""
        with self._get_connection() as conn:
            cur = conn.cursor()
            cur.execute("""
                SELECT feedback_id FROM ai_user_feedback 
                WHERE session_id = ? 
                ORDER BY created_at DESC LIMIT 1
            """, (session_id,))
            row = cur.fetchone()
            if row:
                fid = row["feedback_id"]
                conn.execute("UPDATE ai_user_feedback SET auto_score_bonus = auto_score_bonus + 1 WHERE feedback_id = ?", (fid,))
                conn.commit()
                return True
            else:
                # Nếu chưa có feedback cụ thể, tự động tạo 1 bản ghi positive implicit feedback
                self.submit_feedback(
                    session_id=session_id,
                    rating=5,
                    feedback_category="perfect",
                    user_comment="Tự động ghi nhận: Khách hàng chốt giữ chỗ sân thành công",
                    user_id=user_id,
                    auto_score_bonus=1
                )
                return True

    def get_review_queue(
        self,
        status: Optional[str] = "PENDING_REVIEW",
        limit: int = 50,
        offset: int = 0
    ) -> Tuple[List[Dict[str, Any]], int]:
        """Lấy danh sách các ca phản hồi cần duyệt cho Quản trị viên (Admin)."""
        clauses = []
        params = []
        if status:
            clauses.append("status = ?")
            params.append(status)

        where_sql = ("WHERE " + " AND ".join(clauses)) if clauses else ""

        with self._get_connection() as conn:
            cur = conn.cursor()
            cur.execute(f"SELECT COUNT(*) FROM ai_user_feedback {where_sql}", params)
            total = cur.fetchone()[0]

            query_sql = f"""
                SELECT feedback_id, trace_id, session_id, user_id, user_role, rating,
                       feedback_category, user_comment, corrected_response, status,
                       auto_score_bonus, created_at, reviewed_at
                FROM ai_user_feedback
                {where_sql}
                ORDER BY created_at DESC
                LIMIT ? OFFSET ?
            """
            cur.execute(query_sql, params + [limit, offset])
            rows = cur.fetchall()

            queue = []
            for r in rows:
                queue.append({
                    "feedback_id": r["feedback_id"],
                    "trace_id": r["trace_id"],
                    "session_id": r["session_id"],
                    "user_id": r["user_id"],
                    "user_role": r["user_role"],
                    "rating": r["rating"],
                    "feedback_category": r["feedback_category"],
                    "user_comment": r["user_comment"],
                    "corrected_response": r["corrected_response"],
                    "status": r["status"],
                    "auto_score_bonus": r["auto_score_bonus"],
                    "created_at": r["created_at"],
                    "reviewed_at": r["reviewed_at"]
                })
            return queue, total

    def approve_sample(
        self,
        feedback_id: str,
        decision: str = "APPROVED_FOR_SFT",
        corrected_response: Optional[str] = None
    ) -> Dict[str, Any]:
        """
        Quản trị viên (Admin) phê duyệt hoặc từ chối mẫu hội thoại.
        Có thể cung cấp câu trả lời chuẩn (Human-in-the-loop Ground Truth) để nạp vào tập huấn luyện SFT.
        """
        now = datetime.datetime.now().isoformat()
        clean_corrected = InputGuardrail.mask_pii_and_secrets(corrected_response) if corrected_response else None

        with self._get_connection() as conn:
            conn.execute(
                """
                UPDATE ai_user_feedback
                SET status = ?, corrected_response = COALESCE(?, corrected_response), reviewed_at = ?
                WHERE feedback_id = ?
                """,
                (decision, clean_corrected, now, feedback_id)
            )
            conn.commit()

        return {
            "feedback_id": feedback_id,
            "status": decision,
            "corrected_response": clean_corrected,
            "reviewed_at": now,
            "message": f"Mẫu phản hồi đã được cập nhật trạng thái '{decision}' thành công."
        }

    def get_approved_samples_for_sft(self, limit: int = 500) -> List[Dict[str, Any]]:
        """Trích xuất các mẫu đã được phê duyệt sẵn sàng để nạp vào tập dữ liệu huấn luyện SFT."""
        with self._get_connection() as conn:
            cur = conn.cursor()
            cur.execute("""
                SELECT f.feedback_id, f.session_id, f.user_role, f.user_comment, f.corrected_response,
                       t.intent_route, t.metadata_json
                FROM ai_user_feedback f
                LEFT JOIN ai_execution_traces t ON f.trace_id = t.trace_id
                WHERE f.status = 'APPROVED_FOR_SFT'
                ORDER BY f.reviewed_at DESC
                LIMIT ?
            """, (limit,))
            rows = cur.fetchall()

            samples = []
            for r in rows:
                meta = json.loads(r["metadata_json"]) if r["metadata_json"] else {}
                query = meta.get("masked_query") or r["user_comment"] or "Đặt sân thể thao"
                reply = r["corrected_response"] or meta.get("masked_reply") or "Dạ SPORTY sẵn sàng hỗ trợ bạn ạ."
                samples.append({
                    "feedback_id": r["feedback_id"],
                    "session_id": r["session_id"],
                    "user_role": r["user_role"],
                    "intent_route": r["intent_route"] or "BOOKING_ACTION",
                    "user_query": query,
                    "ideal_response": reply
                })
            return samples

    @classmethod
    def _mask_recursive(cls, value: Any) -> Any:
        """Đệ quy che giấu PII/Secrets cho mọi chuỗi nằm trong cấu trúc dict/list."""
        if isinstance(value, str):
            return InputGuardrail.mask_pii_and_secrets(value)
        if isinstance(value, dict):
            return {k: cls._mask_recursive(v) for k, v in value.items()}
        if isinstance(value, list):
            return [cls._mask_recursive(item) for item in value]
        return value

    @classmethod
    def _serialize_and_mask_json(cls, payload: Any) -> str:
        """Chuyển đổi payload draft sang JSON string sau khi đã che sạch toàn bộ PII/Secrets."""
        if payload is None:
            return "{}"
        if isinstance(payload, str):
            return InputGuardrail.mask_pii_and_secrets(payload)
        masked_payload = cls._mask_recursive(payload)
        return json.dumps(masked_payload, ensure_ascii=False, default=str)

    def record_marketing_revision(
        self,
        campaign_code: str,
        version_from: int,
        version_to: int,
        draft_before: Any,
        admin_feedback: Optional[str],
        draft_after: Any,
        regenerate_scope: str = "CONTENT_ONLY",
        trace_id: Optional[str] = None,
        admin_user: str = "admin"
    ) -> Dict[str, Any]:
        """
        Ghi nhận cặp hiệu chỉnh Marketing Co-Pilot (draft_before -> admin_feedback -> draft_after)
        vào bảng ai_marketing_active_learning với cơ chế che giấu PII/Secrets nghiêm ngặt.
        """
        created_at = datetime.datetime.now().isoformat()
        clean_campaign_code = InputGuardrail.mask_pii_and_secrets(str(campaign_code or ""))
        clean_feedback = InputGuardrail.mask_pii_and_secrets(str(admin_feedback)) if admin_feedback else ""
        clean_admin_user = InputGuardrail.mask_pii_and_secrets(str(admin_user)) if admin_user else "admin"
        scope = str(regenerate_scope or "CONTENT_ONLY").upper()
        draft_before_json = self._serialize_and_mask_json(draft_before)
        draft_after_json = self._serialize_and_mask_json(draft_after)
        status = "QUEUED_FOR_SFT"

        with self._get_connection() as conn:
            cur = conn.execute(
                """
                INSERT INTO ai_marketing_active_learning
                (campaign_code, version_from, version_to, regenerate_scope,
                 draft_before_json, admin_feedback, draft_after_json,
                 trace_id, admin_user, status, created_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    clean_campaign_code,
                    int(version_from),
                    int(version_to),
                    scope,
                    draft_before_json,
                    clean_feedback,
                    draft_after_json,
                    trace_id,
                    clean_admin_user,
                    status,
                    created_at
                )
            )
            row_id = cur.lastrowid
            conn.commit()

        return {
            "id": row_id,
            "campaign_code": clean_campaign_code,
            "version_from": int(version_from),
            "version_to": int(version_to),
            "regenerate_scope": scope,
            "draft_before_json": draft_before_json,
            "admin_feedback": clean_feedback,
            "draft_after_json": draft_after_json,
            "trace_id": trace_id,
            "admin_user": clean_admin_user,
            "status": status,
            "created_at": created_at
        }

    def get_marketing_revisions(
        self,
        campaign_code: Optional[str] = None,
        limit: int = 50
    ) -> List[Dict[str, Any]]:
        """Truy vấn lịch sử cặp chỉnh sửa Marketing Active Learning để audit / kiểm thử."""
        safe_limit = max(1, min(int(limit), 500))
        with self._get_connection() as conn:
            cur = conn.cursor()
            if campaign_code:
                cur.execute(
                    """
                    SELECT id, campaign_code, version_from, version_to, regenerate_scope,
                           draft_before_json, admin_feedback, draft_after_json,
                           trace_id, admin_user, status, created_at
                    FROM ai_marketing_active_learning
                    WHERE campaign_code = ?
                    ORDER BY id DESC
                    LIMIT ?
                    """,
                    (campaign_code, safe_limit)
                )
            else:
                cur.execute(
                    """
                    SELECT id, campaign_code, version_from, version_to, regenerate_scope,
                           draft_before_json, admin_feedback, draft_after_json,
                           trace_id, admin_user, status, created_at
                    FROM ai_marketing_active_learning
                    ORDER BY id DESC
                    LIMIT ?
                    """,
                    (safe_limit,)
                )
            rows = cur.fetchall()

            results: List[Dict[str, Any]] = []
            for r in rows:
                try:
                    parsed_before = json.loads(r["draft_before_json"]) if r["draft_before_json"] else {}
                except Exception:
                    parsed_before = r["draft_before_json"]
                try:
                    parsed_after = json.loads(r["draft_after_json"]) if r["draft_after_json"] else {}
                except Exception:
                    parsed_after = r["draft_after_json"]

                results.append({
                    "id": r["id"],
                    "campaign_code": r["campaign_code"],
                    "version_from": r["version_from"],
                    "version_to": r["version_to"],
                    "regenerate_scope": r["regenerate_scope"],
                    "draft_before_json": r["draft_before_json"],
                    "draft_before": parsed_before,
                    "admin_feedback": r["admin_feedback"],
                    "draft_after_json": r["draft_after_json"],
                    "draft_after": parsed_after,
                    "trace_id": r["trace_id"],
                    "admin_user": r["admin_user"],
                    "status": r["status"],
                    "created_at": r["created_at"]
                })
            return results

    def record_ab_winner_signal(
        self,
        campaign_code: str,
        winner_variant: str,
        winning_variant_data: Dict[str, Any],
        losing_variant_data: Optional[Dict[str, Any]] = None,
        metrics: Optional[Dict[str, Any]] = None,
        admin_user: str = "admin",
        version_from: int = 1,
        version_to: int = 2,
    ) -> Dict[str, Any]:
        """Ghi nhận tín hiệu bản thắng A/B Testing thực tế để nuôi vòng lặp Active Learning (0% GPU)."""
        win_key = str(winner_variant or "A").strip().upper()
        feedback_text = (
            f"A/B Winner Promoted: Variant {win_key} | "
            f"Theme={winning_variant_data.get('poster_theme') or 'N/A'} | "
            f"CTA={winning_variant_data.get('cta_label') or 'N/A'}"
        )
        return self.record_marketing_revision(
            campaign_code=campaign_code,
            version_from=version_from,
            version_to=version_to,
            draft_before={
                "losing_variant": losing_variant_data or {},
                "metrics": metrics or {},
            },
            admin_feedback=feedback_text,
            draft_after={
                "winner_variant": win_key,
                "winning_variant": winning_variant_data or {},
                "metrics": metrics or {},
            },
            regenerate_scope="AB_WINNER_PROMOTED",
            trace_id=None,
            admin_user=admin_user,
        )

    def get_marketing_performance_grounding(
        self,
        sport_type: Optional[str] = None,
        campaign_type: Optional[str] = None,
    ) -> Dict[str, Any]:
        """
        Closed-Loop Active Learning Grounding (100% SQL/CPU, 0% GPU VRAM):
        Đọc dữ liệu CTR thực tế từ dbo.MarketingVariantDailyStats, dbo.MarketingCampaigns
        (ab_winner_variant, poster_theme, homepage_banner_headline, cta_label), dbo.marketing_leads
        và lịch sử AB_WINNER_PROMOTED để trích xuất Top 3 mẫu tiêu đề, CTA verbs, theme CTR cao nhất
        và các mẫu CTR thấp cần tránh.
        """
        from app.database.connection import get_connection

        sport_filter = str(sport_type or "").strip().lower()
        ctype_filter = str(campaign_type or "").strip().upper()
        if ctype_filter in ("", "ALL"):
            ctype_filter = ""

        campaigns_rows: List[Dict[str, Any]] = []
        stats_rows: List[Dict[str, Any]] = []
        leads_by_camp: Dict[str, int] = {}

        conn = get_connection()
        if conn is not None:
            try:
                with conn.cursor(as_dict=True) as cur:
                    cur.execute(
                        """
                        IF OBJECT_ID(N'dbo.MarketingCampaigns', N'U') IS NOT NULL
                        SELECT TOP 200
                            campaign_code, campaign_type, sport_types, poster_theme,
                            homepage_banner_headline, cta_label,
                            ab_test_enabled, ab_variants_json, ab_winner_variant, status
                        FROM dbo.MarketingCampaigns
                        ORDER BY updated_at DESC
                        """
                    )
                    campaigns_rows = cur.fetchall() or []

                    cur.execute(
                        """
                        IF OBJECT_ID(N'dbo.MarketingVariantDailyStats', N'U') IS NOT NULL
                        SELECT
                            campaign_code,
                            UPPER(ISNULL(variant_key, 'SINGLE')) AS variant_key,
                            SUM(ISNULL(impressions, 0)) AS impressions,
                            SUM(ISNULL(unique_views, 0)) AS unique_views,
                            SUM(ISNULL(clicks, 0)) AS clicks,
                            SUM(ISNULL(voucher_copies, 0)) AS voucher_copies
                        FROM dbo.MarketingVariantDailyStats
                        GROUP BY campaign_code, UPPER(ISNULL(variant_key, 'SINGLE'))
                        """
                    )
                    stats_rows = cur.fetchall() or []

                    cur.execute(
                        """
                        IF OBJECT_ID(N'dbo.marketing_leads', N'U') IS NOT NULL
                        SELECT campaign_code, COUNT(1) AS lead_cnt
                        FROM dbo.marketing_leads
                        WHERE campaign_code IS NOT NULL AND LTRIM(RTRIM(campaign_code)) <> ''
                        GROUP BY campaign_code
                        """
                    )
                    for lr in (cur.fetchall() or []):
                        cc = str(lr.get("campaign_code") or "").strip()
                        if cc:
                            leads_by_camp[cc] = int(lr.get("lead_cnt") or 0)
            except Exception:
                campaigns_rows = []
                stats_rows = []
            finally:
                try:
                    conn.close()
                except Exception:
                    pass

        # Safe fallback to SQLite marketing_copilot_fallback.db if MSSQL returned nothing
        fallback_sqlite = DB_DIR / "marketing_copilot_fallback.db"
        if not campaigns_rows and fallback_sqlite.is_file():
            try:
                sconn = sqlite3.connect(str(fallback_sqlite), timeout=3.0)
                sconn.row_factory = sqlite3.Row
                try:
                    tbls = {
                        r[0] for r in sconn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()
                    }
                    if "marketing_campaigns_copilot" in tbls:
                        campaigns_rows = [
                            dict(r)
                            for r in sconn.execute(
                                "SELECT * FROM marketing_campaigns_copilot ORDER BY updated_at DESC LIMIT 200"
                            ).fetchall()
                        ]
                    if "marketing_variant_daily_stats_copilot" in tbls:
                        stats_rows = [
                            dict(r)
                            for r in sconn.execute(
                                """
                                SELECT campaign_code, UPPER(COALESCE(variant_key, 'SINGLE')) AS variant_key,
                                       SUM(impressions) AS impressions, SUM(unique_views) AS unique_views,
                                       SUM(clicks) AS clicks, SUM(voucher_copies) AS voucher_copies
                                FROM marketing_variant_daily_stats_copilot
                                GROUP BY campaign_code, UPPER(COALESCE(variant_key, 'SINGLE'))
                                """
                            ).fetchall()
                        ]
                    if "marketing_leads_copilot" in tbls:
                        for lr in sconn.execute(
                            "SELECT campaign_code, COUNT(1) AS lead_cnt FROM marketing_leads_copilot WHERE campaign_code IS NOT NULL GROUP BY campaign_code"
                        ).fetchall():
                            cc = str(lr["campaign_code"] or "").strip()
                            if cc:
                                leads_by_camp[cc] = int(lr["lead_cnt"] or 0)
                finally:
                    sconn.close()
            except Exception:
                pass

        camp_by_code: Dict[str, Dict[str, Any]] = {}
        for c in campaigns_rows:
            code = str(c.get("campaign_code") or "").strip()
            if code:
                camp_by_code[code] = c

        def _matches_filter(c: Dict[str, Any]) -> bool:
            if ctype_filter and str(c.get("campaign_type") or "PROMOTION").strip().upper() != ctype_filter:
                return False
            if sport_filter:
                csport = str(c.get("sport_types") or "").lower()
                if csport and sport_filter not in csport:
                    return False
            return True

        def _parse_variants(raw_json: Any) -> Dict[str, Any]:
            if isinstance(raw_json, dict):
                return raw_json
            if isinstance(raw_json, str) and raw_json.strip():
                try:
                    parsed = json.loads(raw_json)
                    if isinstance(parsed, dict):
                        return parsed
                except Exception:
                    pass
            return {}

        # Build performance entries per (campaign_code, variant_key)
        perf_entries: List[Dict[str, Any]] = []
        total_impressions = 0
        seen_campaigns = set()

        # First evaluate filtered set; if empty, widen to all campaigns so Active Learning still learns globally
        for use_filters in (True, False):
            perf_entries = []
            total_impressions = 0
            seen_campaigns = set()
            for sr in stats_rows:
                code = str(sr.get("campaign_code") or "").strip()
                vkey = str(sr.get("variant_key") or "SINGLE").strip().upper()
                imp = int(sr.get("impressions") or 0)
                clk = int(sr.get("clicks") or 0)
                if imp <= 0 and clk <= 0:
                    continue
                camp = camp_by_code.get(code)
                if use_filters and camp and not _matches_filter(camp):
                    continue
                if not camp and use_filters and (ctype_filter or sport_filter):
                    continue

                variants = _parse_variants(camp.get("ab_variants_json")) if camp else {}
                vdata = variants.get(vkey) if isinstance(variants.get(vkey), dict) else {}
                winner = str(camp.get("ab_winner_variant") or "").strip().upper() if camp else ""

                theme = str(
                    vdata.get("poster_theme")
                    or (camp.get("poster_theme") if camp else None)
                    or "emerald_stadium"
                ).strip()
                headline = str(
                    vdata.get("headline")
                    or (camp.get("homepage_banner_headline") if camp else None)
                    or ""
                ).strip()
                cta_label = str(
                    vdata.get("cta_label")
                    or (camp.get("cta_label") if camp else None)
                    or ""
                ).strip()
                ctr_pct = round((clk * 100.0 / imp), 2) if imp > 0 else 0.0
                leads_cnt = leads_by_camp.get(code, 0)
                is_winner = bool(winner and vkey == winner)
                is_loser = bool(winner and vkey in ("A", "B") and vkey != winner)

                total_impressions += imp
                seen_campaigns.add(code)
                perf_entries.append({
                    "campaign_code": code,
                    "variant_key": vkey,
                    "poster_theme": theme,
                    "headline": headline,
                    "cta_label": cta_label,
                    "impressions": imp,
                    "clicks": clk,
                    "ctr_pct": ctr_pct,
                    "leads": leads_cnt,
                    "is_winner": is_winner,
                    "is_loser": is_loser,
                })
            if perf_entries or not (ctype_filter or sport_filter):
                break

        # Also incorporate explicitly promoted A/B winners from dbo.MarketingCampaigns & SQLite active learning log
        promoted_winners: List[Dict[str, Any]] = []
        losing_patterns: List[str] = []
        for code, camp in camp_by_code.items():
            winner = str(camp.get("ab_winner_variant") or "").strip().upper()
            if winner in ("A", "B"):
                variants = _parse_variants(camp.get("ab_variants_json"))
                w_data = variants.get(winner) if isinstance(variants.get(winner), dict) else {}
                loser_key = "B" if winner == "A" else "A"
                l_data = variants.get(loser_key) if isinstance(variants.get(loser_key), dict) else {}
                promoted_winners.append({
                    "campaign_code": code,
                    "poster_theme": str(w_data.get("poster_theme") or camp.get("poster_theme") or "").strip(),
                    "headline": str(w_data.get("headline") or camp.get("homepage_banner_headline") or "").strip(),
                    "cta_label": str(w_data.get("cta_label") or camp.get("cta_label") or "").strip(),
                })
                l_hl = str(l_data.get("headline") or "").strip()
                if l_hl and l_hl not in losing_patterns:
                    losing_patterns.append(l_hl[:90])

        # Also inspect SQLite ai_marketing_active_learning AB_WINNER_PROMOTED logs
        try:
            with self._get_connection() as sconn:
                al_rows = sconn.execute(
                    """
                    SELECT campaign_code, draft_before_json, draft_after_json
                    FROM ai_marketing_active_learning
                    WHERE regenerate_scope = 'AB_WINNER_PROMOTED'
                    ORDER BY id DESC LIMIT 20
                    """
                ).fetchall()
                for ar in al_rows:
                    after = json.loads(ar["draft_after_json"]) if ar["draft_after_json"] else {}
                    before = json.loads(ar["draft_before_json"]) if ar["draft_before_json"] else {}
                    wv = after.get("winning_variant") if isinstance(after, dict) else {}
                    lv = before.get("losing_variant") if isinstance(before, dict) else {}
                    if isinstance(wv, dict) and (wv.get("headline") or wv.get("poster_theme")):
                        promoted_winners.append({
                            "campaign_code": ar["campaign_code"],
                            "poster_theme": str(wv.get("poster_theme") or "").strip(),
                            "headline": str(wv.get("headline") or "").strip(),
                            "cta_label": str(wv.get("cta_label") or "").strip(),
                        })
                    if isinstance(lv, dict) and lv.get("headline"):
                        l_hl = str(lv.get("headline")).strip()[:90]
                        if l_hl and l_hl not in losing_patterns:
                            losing_patterns.append(l_hl)
        except Exception:
            pass

        # Aggregate theme CTR leaderboard
        theme_agg: Dict[str, Dict[str, Any]] = {}
        for pe in perf_entries:
            th = pe["poster_theme"] or "emerald_stadium"
            if th not in theme_agg:
                theme_agg[th] = {"poster_theme": th, "impressions": 0, "clicks": 0, "winner_bonus": 0}
            theme_agg[th]["impressions"] += pe["impressions"]
            theme_agg[th]["clicks"] += pe["clicks"]
            if pe["is_winner"]:
                theme_agg[th]["winner_bonus"] += 1

        theme_leaderboard: List[Dict[str, Any]] = []
        for th, agg in theme_agg.items():
            imp = agg["impressions"]
            clk = agg["clicks"]
            ctr = round((clk * 100.0 / imp), 2) if imp > 0 else 0.0
            theme_leaderboard.append({
                "poster_theme": th,
                "impressions": imp,
                "clicks": clk,
                "ctr_pct": ctr,
                "winner_bonus": agg["winner_bonus"],
            })
        theme_leaderboard.sort(
            key=lambda x: (x["ctr_pct"], x["winner_bonus"], x["clicks"], x["impressions"]),
            reverse=True,
        )

        # Rank individual creatives by winner status + CTR% + leads
        ranked_entries = sorted(
            perf_entries,
            key=lambda x: (1 if x["is_winner"] else 0, x["ctr_pct"], x["clicks"], x["leads"]),
            reverse=True,
        )

        top_headline_patterns: List[str] = []
        top_cta_verbs: List[str] = []
        avoid_patterns: List[str] = []

        # Priority 1: Promoted A/B winners & highest-CTR entries
        for pw in promoted_winners:
            hl = pw.get("headline", "")
            cta = pw.get("cta_label", "")
            if hl and hl not in top_headline_patterns:
                top_headline_patterns.append(hl[:100])
            if cta and cta not in top_cta_verbs:
                top_cta_verbs.append(cta[:60])

        for pe in ranked_entries:
            if pe["is_loser"]:
                if pe["headline"] and pe["headline"] not in avoid_patterns:
                    avoid_patterns.append(f"{pe['headline'][:80]} (CTR {pe['ctr_pct']}%)")
                continue
            if pe["headline"] and pe["headline"] not in top_headline_patterns:
                top_headline_patterns.append(pe["headline"][:100])
            if pe["cta_label"] and pe["cta_label"] not in top_cta_verbs:
                top_cta_verbs.append(pe["cta_label"][:60])

        # Low-CTR patterns to avoid (< 2.0% CTR with >= 20 impressions)
        for pe in sorted(perf_entries, key=lambda x: x["ctr_pct"]):
            if pe["impressions"] >= 20 and pe["ctr_pct"] < 2.0 and pe["headline"]:
                item = f"{pe['headline'][:80]} (CTR {pe['ctr_pct']}%)"
                if item not in avoid_patterns and pe["headline"][:100] not in top_headline_patterns[:1]:
                    avoid_patterns.append(item)
        for lp in losing_patterns:
            if lp not in avoid_patterns:
                avoid_patterns.append(lp)

        top_ctr_theme: Optional[str] = None
        top_ctr_pct: float = 0.0
        if theme_leaderboard:
            top_ctr_theme = theme_leaderboard[0]["poster_theme"]
            top_ctr_pct = float(theme_leaderboard[0]["ctr_pct"])
        elif promoted_winners and promoted_winners[0].get("poster_theme"):
            top_ctr_theme = promoted_winners[0]["poster_theme"]

        has_data = bool(perf_entries or promoted_winners)
        top_headlines_3 = top_headline_patterns[:3]
        top_ctas_3 = top_cta_verbs[:3]
        avoid_3 = avoid_patterns[:3]

        if has_data and top_ctr_theme:
            if top_ctr_pct > 0:
                summary_badge = (
                    f"Đã tối ưu theo dữ liệu thực tế (Theme có CTR cao nhất: {top_ctr_theme} — {top_ctr_pct:.1f}%)"
                )
            else:
                summary_badge = (
                    f"Đã tối ưu theo dữ liệu A/B thắng thực tế (Theme ưu tiên: {top_ctr_theme})"
                )
        else:
            summary_badge = "Chưa đủ dữ liệu CTR thực tế — áp dụng chuẩn tối ưu chuyển đổi SPORTY"

        prompt_lines: List[str] = []
        if has_data:
            if top_ctr_theme:
                prompt_lines.append(f"- Theme Poster CTR cao nhất: {top_ctr_theme} ({top_ctr_pct:.1f}%)")
            if top_headlines_3:
                prompt_lines.append("- Mẫu tiêu đề hiệu quả cao: " + " | ".join(top_headlines_3[:2]))
            if top_ctas_3:
                prompt_lines.append("- CTA hiệu quả cao: " + ", ".join(top_ctas_3[:3]))
            if avoid_3:
                prompt_lines.append("- Tránh cách viết CTR thấp: " + " | ".join(avoid_3[:2]))

        return {
            "has_data": has_data,
            "sample_impressions": total_impressions,
            "sample_campaigns": len(seen_campaigns) or len({pw["campaign_code"] for pw in promoted_winners}),
            "top_ctr_theme": top_ctr_theme,
            "top_ctr_pct": top_ctr_pct,
            "recommended_poster_theme": top_ctr_theme,
            "theme_leaderboard": theme_leaderboard[:6],
            "top_headline_patterns": top_headlines_3,
            "top_cta_verbs": top_ctas_3,
            "avoid_patterns": avoid_3,
            "summary_badge": summary_badge,
            "prompt_grounding_block": "\n".join(prompt_lines),
        }
