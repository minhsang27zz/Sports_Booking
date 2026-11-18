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
