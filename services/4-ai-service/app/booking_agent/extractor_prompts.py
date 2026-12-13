import re
import datetime
from typing import Dict, Any, Optional, List, Tuple
from app.booking_agent.slang_normalizer import slang_normalizer, VietnameseSportsSlangNormalizer
from app.booking_agent.persona_prompts import build_system_prompt_4blocks, PERSONA_ROLES

# System Extractor Prompt 4 khối chuẩn doanh nghiệp
SYSTEM_EXTRACTOR_PROMPT = build_system_prompt_4blocks("user")

SPORT_KEYWORDS = {
    "basketball": ["bóng rổ", "bong ro", "sân bóng rổ", "ném rổ", "ném bóng"],
    "pickleball": ["pickleball", "sân pickleball", "pikleball", "vợt pickleball"],
    "tennis": ["tennis", "sân tennis", "quần vợt", "quan vot", "sân đất nện", "sân cứng", "banh nỉ"],
    "badminton": ["cầu lông", "cau long", "sân cầu lông", "sân cầu", "đánh cầu", "danh cau", "vợt cầu lông", "thuê vợt", "sân thảm", "đập cầu"],
    "football": [
        "bóng đá", "bong da", "đá bóng", "da bong", "đá banh", "da banh", 
        "sân bóng đá", "sân bóng", "san bong", "futsal", "sân 5", "sân 7", "sân 7 đè",
        "sân cỏ nhân tạo", "cỏ nhân tạo", "đá banh 5 người", "đá bóng 7 người",
        "kèo phủi", "keo phui", "cáp kèo", "cap keo", "kèo dưa hấu", "đá phủi", "bắt gôn"
    ]
}

BRANCH_KEYWORDS = {
    "Quận 1": ["quận 1", "quan 1", "q1", "q.1", "quận nhất", "trung tâm", "lê lợi"],
    "Quận 7": ["quận 7", "quan 7", "q7", "q.7", "nam sài gòn", "phú mỹ hưng", "nguyễn văn linh"],
    "Thủ Đức": ["thủ đức", "thu duc", "quận 9", "quận 2", "lê văn việt", "làng đại học"]
}

class VietnameseBookingNLU:
    """
    Bộ phân tích NLU & Extractor tiếng Việt kết hợp Từ điển tiếng lóng phủi,
    Rule-based + Regex và Local LLM. Đảm bảo tỷ lệ chính xác trích xuất và chọn công cụ >= 85%.
    """

    @staticmethod
    def extract_entities_rule_based(
        text: str,
        current_date: datetime.date = None,
        user_role: str = "user"
    ) -> Dict[str, Any]:
        curr = current_date or datetime.date.today()
        text_lower = text.lower()

        # 0. Chuẩn hóa tiếng lóng thể thao phủi Việt Nam
        slang_meta = slang_normalizer.normalize(text)
        detected_slang_sport = slang_meta.get("detected_sport")
        time_hint = slang_meta.get("time_hint")
        court_format = slang_meta.get("court_format")
        surface = slang_meta.get("surface")

        # 1. Trích xuất Môn Thể Thao (Ưu tiên từ khóa chuẩn, sau đó fallback sang từ lóng)
        sport_type = None
        for sport, kws in SPORT_KEYWORDS.items():
            if any(kw in text_lower for kw in kws):
                sport_type = sport
                break
        if not sport_type and detected_slang_sport:
            sport_type = detected_slang_sport

        # 2. Trích xuất Chi Nhánh / Quận
        branch = None
        for br_name, kws in BRANCH_KEYWORDS.items():
            if any(kw in text_lower for kw in kws):
                branch = br_name
                break

        # 3. Trích xuất Ngày đặt (Ưu tiên ngày cụ thể ISO YYYY-MM-DD & DD/MM/YYYY trước từ tương đối)
        target_date = None
        iso_match = re.search(r'\b(\d{4})[/-](\d{1,2})[/-](\d{1,2})\b', text)
        if iso_match:
            y_s, m_s, d_s = iso_match.groups()
            try:
                dt_iso = datetime.date(int(y_s), int(m_s), int(d_s))
                target_date = dt_iso.strftime("%Y-%m-%d")
            except ValueError:
                pass

        if not target_date:
            d_match = re.search(r'\b(\d{1,2})[/-](\d{1,2})(?:[/-](\d{4}))?\b', text)
            if d_match:
                d, m, y = d_match.groups()
                year = int(y) if y else curr.year
                try:
                    dt_dmy = datetime.date(year, int(m), int(d))
                    target_date = dt_dmy.strftime("%Y-%m-%d")
                except ValueError:
                    pass

        if not target_date:
            if any(w in text_lower for w in ["hôm nay", "toi nay", "tối nay", "chieu nay", "chiều nay", "sáng nay", "trưa nay"]) or re.search(r'\bnay\b', text_lower):
                target_date = curr.strftime("%Y-%m-%d")
            elif any(w in text_lower for w in ["ngày mai", "sáng mai", "chiều mai", "tối mai"]) or re.search(r'\bmai\b', text_lower):
                target_date = (curr + datetime.timedelta(days=1)).strftime("%Y-%m-%d")
            elif "ngày kia" in text_lower or re.search(r'\bmốt\b', text_lower):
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

        # 4. Trích xuất Giờ (Time Slot) — hỗ trợ "8h", "08:00", "8 giờ", "18h", "8h và 18h"
        start_time = None
        end_time = None
        mentioned_hours: List[int] = []

        # Dạng "18h - 19h" hoặc "18:00 - 19:00" hoặc "17h30 đến 19h" hoặc "từ 16h đến 18h"
        range_match = re.search(r'(\d{1,2})\s*(?:h|:|giờ)\s*(\d{2})?\s*(?:-|đến|tới)\s*(\d{1,2})\s*(?:h|:|giờ)\s*(\d{2})?', text_lower)
        if range_match:
            sh, sm, eh, em = range_match.groups()
            sm = sm or "00"
            em = em or "00"
            start_time = f"{int(sh):02d}:{sm}"
            end_time = f"{int(eh):02d}:{em}"
            mentioned_hours.append(int(sh))
        else:
            # Bắt tất cả các mốc giờ xuất hiện trong câu (VD: "lúc 8h và 18h", "8 giờ sáng", "18:00")
            for m_hr in re.finditer(r'(?<!\d)(\d{1,2})\s*(?:h|:|giờ)\s*(\d{2})?(?:\s*(sáng|trưa|chiều|tối))?', text_lower):
                h_s, m_s, period = m_hr.groups()
                hour = int(h_s)
                if hour > 23:
                    continue
                m_s = m_s or "00"
                if period in ["chiều", "tối"] and hour < 12:
                    hour += 12
                if hour not in mentioned_hours:
                    mentioned_hours.append(hour)
                if not start_time:
                    start_time = f"{hour:02d}:{m_s}"
                    end_time = f"{min(23, hour + 1):02d}:{m_s}"

        # Nếu chưa trích xuất được giờ mà câu có từ lóng chỉ giờ (ví dụ: "giờ vàng", "giờ cao điểm")
        if not start_time and time_hint:
            start_time = time_hint.get("start_time")
            end_time = time_hint.get("end_time")

        # Nếu đã có start_time nhưng chưa có date, mặc định là hôm nay
        if start_time and not target_date:
            target_date = curr.strftime("%Y-%m-%d")

        # Trích xuất field_id nếu người dùng ghi rõ "sân #7" / "field 7" / "sân số 7"
        explicit_field_id = None
        m_explicit_fid = re.search(r'(?:sân\s*(?:#|số|id)\s*|field\s*#?\s*)(\d+)', text_lower)
        if m_explicit_fid:
            explicit_field_id = int(m_explicit_fid.group(1))

        # 5. Trích xuất Ngân sách
        budget = None
        b_match = re.search(r'(\d+(?:\.\d+)?)\s*(?:k|nghìn|ngàn|tram|trăm|vnđ|đ)', text_lower)
        if b_match:
            val_str = b_match.group(1).replace(".", "")
            try:
                val = float(val_str)
                if "k" in text_lower or "nghìn" in text_lower or "ngàn" in text_lower:
                    val *= 1000
                elif "trăm" in text_lower:
                    val *= 100000
                budget = val
            except:
                pass

        # 6. Xác định Ý Định (Intent) với thứ tự ưu tiên chuẩn xác
        intent = "general_inquiry"

        confirm_words = [
            "xác nhận", "xac nhan", "đồng ý", "dong y", "ok đặt", "ok dat", "đặt luôn",
            "giữ chỗ đi", "tiến hành giữ chỗ", "chốt", "chốt đặt", "chốt slot",
            "chốt sân", "vâng tôi xác nhận", "tôi xác nhận", "ok chốt", "xác nhận nha", "xác nhận nhé",
            "giữ chỗ sân này", "giữ slot này", "giữ slot này cho mình", "ok giữ slot",
            "ok bạn đặt giúp mình", "đặt giúp mình", "ok đặt giúp"
        ]
        
        hold_words = [
            "đặt sân", "thuê sân", "book sân", "giữ sân", "giữ chỗ", "book slot",
            "đặt slot", "đặt cho tôi", "giữ cho em", "muốn đá banh", "muốn chơi",
            "muốn thuê sân", "muốn book", "đặt", "thuê", "book", "cáp kèo", "kèo phủi"
        ]

        # 3. Tra cứu giá / khuyến mãi / định giá động (tránh nhầm với "tìm sân ... giá tốt/giá rẻ")
        price_triggers = [
            "bảng giá", "bao nhiêu tiền", "bao nhiêu 1 tiếng", "bao nhiêu 1 giờ", "bao nhiêu một giờ",
            "giá bao nhiêu", "hết bao nhiêu", "nhiêu tiền", "khuyến mãi", "voucher", "phụ thu",
            "giá thuê", "giá sân", "tiền sân", "giá lúc", "giá khung giờ", "giá giờ vàng",
            "giá giờ cao điểm", "giá giờ thấp điểm", "giá ưu đãi", "giá hôm nay", "giá ngày mai",
            "kiểm tra giá", "hỏi giá", "xem giá", "check giá", "định giá", "giá động"
        ]
        if any(w in text_lower for w in confirm_words):
            intent = "confirm_hold"
        # 2. Kiểm tra giờ trống (availability)
        elif any(w in text_lower for w in ["còn trống", "con trong", "trống không", "mấy giờ trống", "còn sân không", "còn slot nào", "có ai book chưa", "trống sau", "còn không"]):
            intent = "check_availability"
        # 3. Tra cứu giá trực tiếp
        elif (any(w in text_lower for w in price_triggers) or (re.search(r'\bgiá\b', text_lower) and not any(w in text_lower for w in ["dưới", "giá rẻ", "giá tốt"]))) and not any(w in text_lower for w in ["tìm sân", "có sân nào"]):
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
                    clarification_question = "Bạn dự định chơi vào ngày nào và khung giờ mấy giờ ạ? (Ví dụ: 18h tối nay hoặc 19h ngày mai)."
                else:
                    clarification_question = "Để hỗ trợ bạn đặt sân nhanh nhất, vui lòng cho biết môn thể thao và thời gian dự kiến chơi nhé!"

        elif intent == "search_fields":
            if not sport_type:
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
                "budget": budget,
                "court_format": court_format,
                "surface": surface,
                "field_id": explicit_field_id,
                "mentioned_hours": mentioned_hours,
            },
            "need_clarification": need_clarification,
            "clarification_question": clarification_question,
            "slang_meta": slang_meta
        }
