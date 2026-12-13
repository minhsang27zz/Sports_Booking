"""
Semantic Query Router for SPORTY Enterprise AI (Layer 7).
Routes queries into 4 independent streams in < 10ms on CPU:
1. SMALL_TALK: Fast template responses (< 5ms, 0% GPU).
2. FAQ_POLICY: Policy & regulations -> Route to Semantic Cache & RAG.
3. BOOKING_ACTION: Real-time booking & holding -> Always Bypass Cache.
4. ANALYTICS_REPORT: Demand forecast & revenue reports -> ML & Tabular Engine.

Features Session State Awareness for multi-turn booking continuations.
"""

import re
import time
import logging
from typing import Dict, Any, Optional, Tuple, List
import numpy as np

from app.booking_agent.slang_normalizer import SlangNormalizer

logger = logging.getLogger("sporty_query_router")

# Route Constants
ROUTE_SMALL_TALK = "SMALL_TALK"
ROUTE_FAQ_POLICY = "FAQ_POLICY"
ROUTE_BOOKING_ACTION = "BOOKING_ACTION"
ROUTE_ANALYTICS_REPORT = "ANALYTICS_REPORT"

# High-precision keywords & Regex patterns
PATTERNS_SMALL_TALK = [
    r"^(chào|xin chào|halo|hello|hi|helo|hey)(\s+.*)?$",
    r"^(bạn là ai|em là ai|bot là ai|mày là ai)(\s+.*)?$",
    r"^(cảm ơn|thank you|thanks|cam on)(\s+.*)?$",
    r"^(tạm biệt|bye|goodbye|see you)(\s+.*)?$",
    r"^(chúc|chúc bạn|chúc em|chúc một ngày)(\s+.*)?$",
    r"^(bạn có khỏe không|khỏe không|dạo này thế nào)(\s+.*)?$",
    r"^(alô|alo)(\s+.*)?$"
]

PATTERNS_ANALYTICS_REPORT = [
    r"\b(doanh thu|lợi nhuận|doanh số|thất thu)\b",
    r"\b(dự báo|dự đoán|forecast|nhu cầu|lượng khách)\b",
    r"\b(tỷ lệ lấp đầy|occupancy|hiệu suất sân)\b",
    r"\b(mô phỏng|simulation|báo cáo tài chính|báo cáo vận hành)\b",
    r"\b(random forest|mô hình ml|hệ số giá động|pricing log)\b"
]

# Luồng giá sân trực tiếp & lịch trống theo giờ/ngày -> BẮT BUỘC định tuyến BOOKING_ACTION & BYPASS Cache!
PATTERNS_LIVE_PRICE_AND_AVAILABILITY = [
    r"\b(giá sân|giá thuê sân|giá đặt sân|tiền sân|bảng giá sân|bảng giá thuê|check giá|xem giá|hỏi giá)\b",
    r"\b(giá lúc|giá khung giờ|giá giờ vàng|giá giờ cao điểm|giá giờ thấp điểm|giá ưu đãi|giá động|giá hiện tại|giá hôm nay|giá ngày mai|giá cuối tuần|giá tối nay|giá sáng nay|giá chiều nay)\b",
    r"\bgiá\s+\d{1,2}\s*(?:h|:|giờ)\b",
    r"\b(bao nhiêu tiền|giá bao nhiêu|bao nhiêu một giờ|bao nhiêu 1 giờ|bao nhiêu 1 tiếng|hết bao nhiêu|tốn bao nhiêu|nhiêu tiền)\b",
    r"\b(còn trống|trống không|lịch trống|còn sân|sân trống|trống sân|mấy giờ trống)\b"
]

# Từ khóa giá phụ trợ (giày, vợt, gửi xe...) chỉ thuộc FAQ khi không hỏi giá sân / khung giờ
PATTERNS_AUX_FAQ_PRICE_EXCLUSION = [
    r"\b(thuê giày|thuê vợt|mua cầu|áo bib|bảng giá phụ trợ|nước uống|quấn cán|phí gửi|gửi xe|thuê trọng tài)\b"
]

PATTERNS_BOOKING_ACTION = [
    r"\b(đặt sân|giữ chỗ|thuê sân|đặt giữ|book sân|booking)\b",
    r"\b(tìm sân|tra cứu sân|xem sân|còn sân|sân trống|lịch trống|trống sân)\b",
    r"\b(sân bóng đá|sân cỏ nhân tạo|sân 5|sân 7|sân 11|sân cầu lông|sân tennis|sân bóng rổ|sân pickleball|sân mini)\b",
    r"\b(giá sân|tiền sân|bao nhiêu tiền|bao nhiêu một giờ|bao nhiêu 1 giờ|bảng giá thuê|check giá|giá lúc|giá ưu đãi|giá giờ vàng|giá hôm nay)\b",
    r"\b(áp mã|voucher|mã giảm giá|khuyến mãi|mã voucher)\b",
    r"\b(xác nhận|đồng ý|chốt|tiến hành đặt|ok đặt|đặt đi)\b",
    r"\b(quét qr|checkin|check-in|vé qr|quét vé)\b",
    r"\b(hủy giữ chỗ|hủy phiên giữ|hủy hold)\b",
    r"\b(cáp kèo|đá banh|đá bóng|đánh cầu|chơi bóng|bắt kèo)\b",
    r"\b(hôm nay|tối nay|chiều nay|sáng nay|ngày mai|tối mai|cuối tuần)\b",
    r"\b(\d{1,2}h|\d{1,2}:\d{2}|\d{1,2}\s*giờ)\b"
]

PATTERNS_FAQ_POLICY = [
    r"\b(hủy sân|huỷ sân|hủy đơn|chính sách hủy|điều kiện hủy|trước mấy tiếng|trước 2 tiếng)\b",
    r"\b(hoàn tiền|hoàn cọc|trả lại tiền|mất cọc|napas247|bao lâu tiền về)\b",
    r"\b(mưa lớn|mưa bão|ngập sân|ngập úng|thời tiết bất khả kháng|ngoài trời)\b",
    r"\b(khóa giữ chỗ|10 phút|thời gian giữ chỗ|thanh toán vietqr|quá hạn 10 phút)\b",
    r"\b(bãi đỗ|đỗ xe|đậu xe|gửi xe|bãi giữ xe|xe hơi|ô tô|xe máy|phí gửi)\b",
    r"\b(thuê giày|thuê vợt|mua cầu|áo bib|bảng giá phụ trợ|nước uống|quấn cán)\b",
    r"\b(giờ mở cửa|đóng cửa|mấy giờ mở|mấy giờ đóng|thời gian hoạt động)\b",
    r"\b(elo|elo rating|tính elo|hệ số k|k-factor|điểm trình độ)\b",
    r"\b(haversine|khoảng cách|bán kính|gần tôi|tọa độ)\b",
    r"\b(split bill|chia tiền|chia đều)\b",
    r"\b(fair-play|fairplay|thẻ đỏ|bỏ kèo|bùng kèo|trừ điểm uy tín|no-show)\b",
    r"\b(nội quy|giày đinh tf|đinh sg|thảm bwf|non-marking|cấm hút thuốc|cấm bia rượu)\b",
    r"\b(camera|an ninh|trích xuất camera|thất lạc|quên đồ)\b",
    r"\b(trọng tài|thuê trọng tài|cứu thương|sơ cứu|bình xịt lạnh)\b",
    r"\b(hóa đơn vat|hóa đơn đỏ|sinh viên|giảm giá sinh viên|giải đấu|đặt cọc giải)\b",
    r"\b(hotline|tổng đài|số điện thoại hỗ trợ)\b"
]

# Static Small Talk templates tailored for the 3 Personas
STATIC_SMALL_TALK_RESPONSES = {
    "user": [
        "Xin chào quý khách! Em là **Trợ lý Đặt Sân Thông Minh SPORTY**. Hôm nay anh/chị muốn tìm sân bóng đá, cầu lông, tennis hay bóng rổ ạ? Em có thể giúp kiểm tra lịch trống và giữ sân tức thì trong 10 phút!",
        "Dạ **Trợ lý Đặt Sân SPORTY** xin chào anh/chị! Anh/chị cần đặt sân thể thao vào khung giờ nào để em hỗ trợ tra cứu nhanh nhất ạ?",
        "Dạ rất hân hạnh được hỗ trợ anh/chị! Em là **Trợ lý Đặt Sân**. Nếu cần tìm sân đá banh, đánh cầu lông hoặc hỏi chính sách sân, anh/chị cứ nhắn em nhé!"
    ],
    "staff": [
        "Chào đồng chí trực ca! Tôi là **Điều Phối Viên Ca Trực SPORTY (Staff Persona)**. Bạn cần hỗ trợ quét mã QR check-in, kiểm tra tình trạng sân hay tra cứu nội quy cơ sở vật chất?",
        "Xin chào nhân viên ca trực! Tôi là **Điều Phối Viên Ca Trực SPORTY**. Hãy nhớ đối chiếu mã QR vé và kiểm tra mặt sân trước khi bật hệ thống đèn chiếu sáng cho khách nhé."
    ],
    "admin": [
        "Kính chào Quản trị viên! Tôi là **Chuyên Viên Phân Tích Vận Hành SPORTY (Admin Persona)**. Hệ thống AI sẵn sàng cung cấp báo cáo doanh thu, dự báo nhu cầu ML và phê duyệt bảng giá động.",
        "Chào Quản trị viên! Tôi là **Chuyên Viên Phân Tích Vận Hành SPORTY**. Hôm nay anh muốn xem tổng quan doanh thu, tỷ lệ lấp đầy sân hay cấu hình chiến dịch Voucher mới ạ?"
    ]
}


class SemanticQueryRouter:
    _instance: Optional["SemanticQueryRouter"] = None

    def __init__(self):
        self._embedder = None
        self._route_anchors: Dict[str, List[str]] = {
            ROUTE_SMALL_TALK: [
                "Xin chào bạn", "Chào trợ lý bot", "Cảm ơn bạn nhiều nhé", "Tạm biệt hẹn gặp lại", "Bạn là ai vậy"
            ],
            ROUTE_FAQ_POLICY: [
                "Hủy sân trước mấy tiếng thì được hoàn tiền cọc?",
                "Trời mưa ngập sân bóng ngoài trời có được trả lại tiền không?",
                "Sân chi nhánh Quận 7 có chỗ đậu ô tô không?",
                "Bảng giá thuê giày và vợt cầu lông tại sân bao nhiêu?",
                "Quy định tính điểm ELO và phạt thẻ đỏ khi bỏ kèo sát giờ?"
            ],
            ROUTE_BOOKING_ACTION: [
                "Tôi muốn tìm đặt sân bóng đá cỏ nhân tạo tối nay",
                "Kiểm tra khung giờ 18h đến 19h sân cầu lông còn trống không",
                "Áp dụng mã giảm giá voucher WELCOME2026 cho đơn này",
                "Xác nhận khóa giữ chỗ sân trong 10 phút để thanh toán VietQR",
                "Hủy giữ chỗ khung giờ vừa đặt"
            ],
            ROUTE_ANALYTICS_REPORT: [
                "Xem báo cáo tổng hợp doanh thu tháng này",
                "Dự báo nhu cầu lượng khách đặt sân cuối tuần",
                "Tỷ lệ lấp đầy các sân và khung giờ cao điểm",
                "Phân tích hiệu quả thuật toán định giá động AI"
            ]
        }
        logger.info("SemanticQueryRouter initialized.")

    @classmethod
    def get_instance(cls) -> "SemanticQueryRouter":
        if cls._instance is None:
            cls._instance = cls()
        return cls._instance

    def _get_embedder(self):
        if self._embedder is None:
            from app.rag_engine.embedder import VietnameseEmbedder
            self._embedder = VietnameseEmbedder.get_instance()
        return self._embedder

    def route_query(
        self,
        raw_query: str,
        session_context: Optional[Dict[str, Any]] = None,
        user_role: str = "user"
    ) -> Tuple[str, float, str]:
        """
        Routes the user query into 1 of 4 streams in < 10ms.
        Returns: (route_name, confidence, reason)
        """
        t0 = time.time()
        raw_clean = re.sub(r"[?!.,:;]+$", "", raw_query.strip().lower())
        normalized = SlangNormalizer.normalize(raw_query).strip()
        lowered = re.sub(r"[?!.,:;]+$", "", normalized.lower())
        search_targets = [raw_clean, lowered]

        # -------------------------------------------------------------
        # BƯỚC 1: KIỂM TRA NGỮ CẢNH HỘI THOẠI ĐA LƯỢT (SESSION STATE AWARENESS)
        # -------------------------------------------------------------
        if session_context:
            has_pending_confirm = bool(session_context.get("pending_confirmation"))
            has_pending_intent = bool(session_context.get("pending_intent"))
            last_entities = session_context.get("last_entities", {})

            # Nếu đang chờ xác nhận giữ chỗ hoặc chờ làm rõ thông tin đặt sân
            if has_pending_confirm:
                elapsed_ms = (time.time() - t0) * 1000
                return (
                    ROUTE_BOOKING_ACTION,
                    1.0,
                    f"Session state awareness: Pending booking confirmation (latency: {elapsed_ms:.2f}ms)"
                )
            
            if has_pending_intent and has_pending_intent in ["hold_slot", "search_fields", "check_availability"]:
                elapsed_ms = (time.time() - t0) * 1000
                return (
                    ROUTE_BOOKING_ACTION,
                    0.98,
                    f"Session state awareness: Continuing multi-turn booking intent '{has_pending_intent}'"
                )

            # Câu nối tiếp ngắn chứa thực thể (ngày, giờ, môn, chi nhánh)
            short_tokens = lowered.split()
            if len(short_tokens) <= 5:
                if any(w in lowered for w in ["sân 5", "sân 7", "sân 11", "bóng đá", "cầu lông", "tennis", "bóng rổ", "18h", "19h", "20h", "hôm nay", "ngày mai", "quận 7", "quận 1", "thủ đức"]):
                    if last_entities:
                        elapsed_ms = (time.time() - t0) * 1000
                        return (
                            ROUTE_BOOKING_ACTION,
                            0.95,
                            f"Session state awareness: Short booking continuation query"
                        )

        # -------------------------------------------------------------
        # BƯỚC 2: QUY TẮC NEO TỪ KHÓA & REGEX TỐC ĐỘ CAO (< 1ms)
        # -------------------------------------------------------------

        # 2.0. ƯU TIÊN TUYỆT ĐỐI: Truy vấn giá sân trực tiếp / lịch trống theo giờ-ngày
        # -> BẮT BUỘC đi luồng BOOKING_ACTION và BYPASS SemanticCache để phản ánh ngay bảng giá AI Live!
        is_analytics_explicit = any(
            any(re.search(p, st) for st in search_targets)
            for p in PATTERNS_ANALYTICS_REPORT
        )
        is_aux_faq_only = any(
            any(re.search(p, st) for st in search_targets)
            for p in PATTERNS_AUX_FAQ_PRICE_EXCLUSION
        ) and not any(
            re.search(r"\b(giá sân|tiền sân|sân bóng|sân cầu lông|sân tennis|sân bóng rổ|sân mini|còn trống|lịch trống|\d{1,2}\s*(?:h|:|giờ))\b", st)
            for st in search_targets
        )
        if not is_analytics_explicit and not is_aux_faq_only:
            for pattern in PATTERNS_LIVE_PRICE_AND_AVAILABILITY:
                if any(re.search(pattern, st) for st in search_targets):
                    elapsed_ms = (time.time() - t0) * 1000
                    return (
                        ROUTE_BOOKING_ACTION,
                        0.99,
                        f"Live price/availability bypass rule: {pattern} ({elapsed_ms:.2f}ms)"
                    )

        # 2.1. Phân tích & Báo cáo (ANALYTICS_REPORT)
        for pattern in PATTERNS_ANALYTICS_REPORT:
            if any(re.search(pattern, st) for st in search_targets):
                elapsed_ms = (time.time() - t0) * 1000
                return ROUTE_ANALYTICS_REPORT, 0.95, f"Regex match: {pattern} ({elapsed_ms:.2f}ms)"

        # 2.2. FAQ & Chính sách chung (FAQ_POLICY) - Kiểm tra trước Booking để bắt rõ các câu hỏi về hủy sân, hoàn tiền, bãi xe
        for pattern in PATTERNS_FAQ_POLICY:
            if any(re.search(pattern, st) for st in search_targets):
                elapsed_ms = (time.time() - t0) * 1000
                return ROUTE_FAQ_POLICY, 0.95, f"Regex match: {pattern} ({elapsed_ms:.2f}ms)"

        # 2.3. Nghiệp vụ Đặt sân (BOOKING_ACTION)
        for pattern in PATTERNS_BOOKING_ACTION:
            if any(re.search(pattern, st) for st in search_targets):
                elapsed_ms = (time.time() - t0) * 1000
                return ROUTE_BOOKING_ACTION, 0.95, f"Regex match: {pattern} ({elapsed_ms:.2f}ms)"

        # 2.4. Chào hỏi Xã giao (SMALL_TALK)
        for pattern in PATTERNS_SMALL_TALK:
            if any(re.search(pattern, st) for st in search_targets):
                elapsed_ms = (time.time() - t0) * 1000
                return ROUTE_SMALL_TALK, 0.98, f"Regex match: {pattern} ({elapsed_ms:.2f}ms)"

        # -------------------------------------------------------------
        # BƯỚC 3: PHÂN LOẠI NGỮ NGHĨA VECTOR KHI CÂU MƠ HỒ (< 8ms TRÊN CPU)
        # -------------------------------------------------------------
        try:
            embedder = self._get_embedder()
            q_emb = np.array(embedder.embed_query(normalized), dtype=np.float32)

            # So khớp Cosine với các neo câu mẫu của từng luồng
            best_route = ROUTE_SMALL_TALK
            highest_score = -1.0

            for route_name, anchors in self._route_anchors.items():
                anchor_embs = [np.array(embedder.embed_query(a), dtype=np.float32) for a in anchors]
                # Dot product on normalized vectors
                sims = [float(np.dot(q_emb, a_emb)) for a_emb in anchor_embs]
                max_sim = max(sims)
                if max_sim > highest_score:
                    highest_score = max_sim
                    best_route = route_name

            elapsed_ms = (time.time() - t0) * 1000
            confidence = max(0.5, min(0.99, highest_score))
            return best_route, round(confidence, 3), f"Vector Cosine Match ({elapsed_ms:.2f}ms)"

        except Exception as e:
            elapsed_ms = (time.time() - t0) * 1000
            logger.warning(f"Vector routing fallback: {e}")
            return ROUTE_SMALL_TALK, 0.5, f"Default fallback ({elapsed_ms:.2f}ms)"

    @staticmethod
    def get_static_small_talk_response(user_role: str = "user", query: str = "") -> str:
        """Returns instantaneous customized Small Talk response based on Persona."""
        norm_role = "admin" if user_role == "admin" else ("staff" if user_role == "staff" else "user")
        templates = STATIC_SMALL_TALK_RESPONSES.get(norm_role, STATIC_SMALL_TALK_RESPONSES["user"])
        # Deterministic or alternating selection
        idx = abs(hash(query)) % len(templates)
        return templates[idx]

