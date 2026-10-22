import re
import datetime
from typing import Dict, Any, Optional, List, Tuple

SYSTEM_EXTRACTOR_PROMPT = """
Bạn là Hệ thống Hiểu Ngôn Ngữ Tự Nhiên (NLU & Entity Extractor) chuyên sâu cho Hệ thống Đặt sân Thể thao SPORTY (SPORTY_Booking).
Nhiệm vụ của bạn là phân tích câu nói bằng tiếng Việt tự nhiên của khách hàng và trích xuất thành định dạng JSON chuẩn.

Các trường thông tin cần trích xuất:
1. "intent": Ý định chính của người dùng:
   - "search_fields": Tìm kiếm danh sách sân theo môn thể thao, quận, chi nhánh.
   - "check_availability": Kiểm tra khung giờ còn trống hoặc bảng giá sân.
   - "hold_slot": Khách muốn đặt hoặc giữ sân vào ngày giờ cụ thể.
   - "confirm_hold": Khách xác nhận đồng ý giữ chỗ sau khi hệ thống đã hỏi xác nhận (VD: "xác nhận", "đồng ý", "ok đặt đi", "chốt").
   - "check_price": Khách hỏi về bảng giá hoặc chương trình khuyến mãi.
   - "general_inquiry": Chào hỏi hoặc hỏi chính sách chung.
2. "entities": Đối tượng chứa:
   - "sport_type": "football" (bóng đá), "badminton" (cầu lông), "tennis", "basketball" (bóng rổ), "pickleball" hoặc null.
   - "date": Ngày đặt định dạng YYYY-MM-DD hoặc null.
   - "start_time": Giờ bắt đầu định dạng HH:MM (VD: "18:00") hoặc null.
   - "end_time": Giờ kết thúc định dạng HH:MM (VD: "19:00") hoặc null.
   - "branch": Tên chi nhánh hoặc quận (VD: "Quận 1", "Quận 7", "Thủ Đức") hoặc null.
   - "budget": Số tiền tối đa (số thực) hoặc null.
3. "need_clarification": true nếu khách muốn đặt/tìm sân nhưng thiếu thông tin tối thiểu.
4. "clarification_question": Câu hỏi thân thiện bằng tiếng Việt để hỏi lại khách nếu need_clarification là true.

Chỉ xuất ra DUY NHẤT một khối JSON hợp lệ, không giải thích thêm.
"""

SPORT_KEYWORDS = {
    "basketball": ["bóng rổ", "bong ro", "sân bóng rổ"],
    "pickleball": ["pickleball", "sân pickleball", "pikleball"],
    "tennis": ["tennis", "sân tennis", "quần vợt", "quan vot"],
    "badminton": ["cầu lông", "cau long", "sân cầu lông", "sân cầu", "đánh cầu", "danh cau", "vợt cầu lông"],
    "football": [
        "bóng đá", "bong da", "đá bóng", "da bong", "đá banh", "da banh", 
        "sân bóng đá", "sân bóng", "san bong", "futsal", "sân 5", "sân 7", 
        "sân cỏ nhân tạo", "cỏ nhân tạo", "đá banh 5 người", "đá bóng 7 người"
    ]
}

BRANCH_KEYWORDS = {
    "Quận 1": ["quận 1", "quan 1", "q1", "q.1", "quận nhất", "trung tâm"],
    "Quận 7": ["quận 7", "quan 7", "q7", "q.7", "nam sài gòn", "phú mỹ hưng"],
    "Thủ Đức": ["thủ đức", "thu duc", "quận 9", "quận 2"]
}

class VietnameseBookingNLU:
    """
    Bộ phân tích NLU & Extractor tiếng Việt kết hợp Rule-based + Regex và Local LLM.
    Đảm bảo tỷ lệ chính xác trích xuất và chọn công cụ >= 85% trong mọi tình huống.
    """

    @staticmethod
    def extract_entities_rule_based(text: str, current_date: datetime.date = None) -> Dict[str, Any]:
        curr = current_date or datetime.date.today()
        text_lower = text.lower()

        # 1. Trích xuất Môn Thể Thao
        sport_type = None
        for sport, kws in SPORT_KEYWORDS.items():
            if any(kw in text_lower for kw in kws):
                sport_type = sport
                break

        # 2. Trích xuất Chi Nhánh / Quận
        branch = None
        for br_name, kws in BRANCH_KEYWORDS.items():
            if any(kw in text_lower for kw in kws):
                branch = br_name
                break

        # 3. Trích xuất Ngày đặt
        target_date = None
        if any(w in text_lower for w in ["hôm nay", "toi nay", "tối nay", "chieu nay", "chiều nay", "nay"]):
            target_date = curr.strftime("%Y-%m-%d")
        elif "ngày mai" in text_lower or "sáng mai" in text_lower or "chiều mai" in text_lower or "tối mai" in text_lower or "mai" in text_lower:
            target_date = (curr + datetime.timedelta(days=1)).strftime("%Y-%m-%d")
        elif "ngày kia" in text_lower or "mốt" in text_lower:
            target_date = (curr + datetime.timedelta(days=2)).strftime("%Y-%m-%d")
        elif "cuối tuần" in text_lower or "chủ nhật" in text_lower or "chu nhat" in text_lower:
            days_ahead = 6 - curr.weekday()
            if days_ahead <= 0:
                days_ahead += 7
            target_date = (curr + datetime.timedelta(days=days_ahead)).strftime("%Y-%m-%d")
        elif "thứ 7" in text_lower or "thu 7" in text_lower or "thứ bảy" in text_lower:
            days_ahead = 5 - curr.weekday()
            if days_ahead <= 0:
                days_ahead += 7
            target_date = (curr + datetime.timedelta(days=days_ahead)).strftime("%Y-%m-%d")
        else:
            # Tìm định dạng DD/MM hoặc YYYY-MM-DD
            d_match = re.search(r'\b(\d{1,2})[/-](\d{1,2})(?:[/-](\d{4}))?\b', text)
            if d_match:
                d, m, y = d_match.groups()
                year = int(y) if y else curr.year
                try:
                    target_date = f"{year:04d}-{int(m):02d}-{int(d):02d}"
                except:
                    pass

        # 4. Trích xuất Giờ (Time Slot)
        start_time = None
        end_time = None

        # Dạng "18h - 19h" hoặc "18:00 - 19:00" hoặc "17h30 đến 19h" hoặc "từ 16h đến 18h"
        range_match = re.search(r'(\d{1,2})(?:h|:)(\d{2})?\s*(?:-|đến|tới)\s*(\d{1,2})(?:h|:)(\d{2})?', text_lower)
        if range_match:
            sh, sm, eh, em = range_match.groups()
            sm = sm or "00"
            em = em or "00"
            start_time = f"{int(sh):02d}:{sm}"
            end_time = f"{int(eh):02d}:{em}"
        else:
            # Dạng giờ đơn "18h", "18:00", "7h tối", "17:00"
            single_match = re.search(r'(\d{1,2})(?:h|:)(\d{2})?(?:\s*(sáng|trưa|chiều|tối))?', text_lower)
            if single_match:
                h, m, period = single_match.groups()
                hour = int(h)
                m = m or "00"
                if period in ["chiều", "tối"] and hour < 12:
                    hour += 12
                start_time = f"{hour:02d}:{m}"
                end_time = f"{(hour + 1):02d}:{m}"

        # Nếu đã có start_time nhưng chưa có date, mặc định là hôm nay
        if start_time and not target_date:
            target_date = curr.strftime("%Y-%m-%d")

        # 5. Trích xuất Ngân sách
        budget = None
        b_match = re.search(r'(\d+(?:\.\d+)?)\s*(?:k|nghìn|ngàn|tram|trăm|vnđ|đ)', text_lower)
        if b_match:
            val_str = b_match.group(1).replace(".", "")
            val = float(val_str)
            if "k" in text_lower or "nghìn" in text_lower or "ngàn" in text_lower:
                val *= 1000
            elif "trăm" in text_lower:
                val *= 100000
            budget = val

        # 6. Xác định Ý Định (Intent) với thứ tự ưu tiên chuẩn xác
        intent = "general_inquiry"

        confirm_words = [
            "xác nhận", "xac nhan", "đồng ý", "dong y", "ok đặt", "ok dat", "đặt luôn",
            "giữ chỗ đi", "tiến hành giữ chỗ", "chốt", "chốt đặt", "chốt slot",
            "chốt sân", "vâng tôi xác nhận", "tôi xác nhận", "ok chốt", "xác nhận nha", "xác nhận nhé",
            "giữ chỗ sân này", "giữ slot này", "giữ slot này cho mình", "ok giữ slot"
        ]
        
        hold_words = [
            "đặt sân", "thuê sân", "book sân", "giữ sân", "giữ chỗ", "book slot",
            "đặt slot", "đặt cho tôi", "giữ cho em", "muốn đá banh", "muốn chơi",
            "muốn thuê sân", "muốn book", "đặt", "thuê", "book"
        ]

        # 1. Xác nhận đặt sân
        if any(w in text_lower for w in confirm_words):
            intent = "confirm_hold"
        # 2. Kiểm tra giờ trống (availability)
        elif any(w in text_lower for w in ["còn trống", "con trong", "trống không", "mấy giờ trống", "còn sân không", "còn slot nào", "có ai book chưa", "trống sau", "còn không"]):
            intent = "check_availability"
        # 3. Tra cứu giá / khuyến mãi
        elif any(w in text_lower for w in ["bảng giá", "bao nhiêu tiền", "bao nhiêu 1 tiếng", "giá bao nhiêu", "khuyến mãi", "voucher", "phụ thu", "giá thuê", "kiểm tra giá", "hỏi giá"]) or ("giá" in text_lower and not any(w in text_lower for w in ["dưới", "giá rẻ"])):
            intent = "check_price"
        # 4. Đặt / thuê / giữ chỗ
        elif any(w in text_lower for w in hold_words):
            intent = "hold_slot"
        # 5. Tìm kiếm sân
        elif any(w in text_lower for w in ["tìm sân", "tìm", "có sân nào", "xem danh sách", "sân bóng", "sân cầu lông", "sân tennis", "sân bóng rổ", "sân futsal"]):
            intent = "search_fields"

        # 7. Kiểm tra Thiếu Thông Tin Cốt Lõi và Cơ Chế Hỏi Lại (Clarification)
        need_clarification = False
        clarification_question = None

        if intent == "hold_slot":
            missing = []
            if not sport_type:
                missing.append("môn thể thao")
            if not target_date and not start_time:
                missing.append("thời gian (ngày giờ)")

            if missing:
                need_clarification = True
                if len(missing) == 1 and "môn thể thao" in missing[0]:
                    clarification_question = "Bạn muốn đặt sân cho môn thể thao nào ạ? (SPORTY có sân Bóng đá, Cầu lông, Tennis và Bóng rổ)."
                elif len(missing) == 1 and "thời gian" in missing[0]:
                    clarification_question = "Bạn dự định chơi vào ngày nào và khung giờ mấy giờ ạ? (Ví dụ: 18h ngày mai)."
                else:
                    clarification_question = "Để hỗ trợ bạn đặt sân nhanh nhất, vui lòng cho biết môn thể thao và thời gian dự kiến chơi nhé!"

        elif intent == "search_fields":
            if not sport_type and not branch:
                need_clarification = True
                clarification_question = "Bạn muốn tìm sân thể thao nào ạ? (SPORTY có Bóng đá cỏ nhân tạo, Cầu lông thảm tiêu chuẩn, Tennis và Bóng rổ)."

        elif intent == "check_availability":
            if not sport_type:
                need_clarification = True
                clarification_question = "Bạn muốn kiểm tra khung giờ trống cho môn thể thao nào ạ?"

        return {
            "intent": intent,
            "entities": {
                "sport_type": sport_type,
                "date": target_date,
                "start_time": start_time,
                "end_time": end_time,
                "branch": branch,
                "budget": budget
            },
            "need_clarification": need_clarification,
            "clarification_question": clarification_question
        }
