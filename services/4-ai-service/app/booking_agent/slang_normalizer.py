"""
SPORTY AI - VIETNAMESE SPORTS SLANG NORMALIZER
File: services/4-ai-service/app/booking_agent/slang_normalizer.py

Nhiệm vụ 2 – Chuẩn hóa & Từ điển từ lóng thể thao phủi Việt Nam:
Ánh xạ các thuật ngữ dân gian, tiếng lóng thể thao phủi phổ biến về đúng mã môn thể thao,
loại sân và khung giờ chuẩn trong hệ thống SPORTY.
"""

import re
from typing import Dict, Any, List, Tuple

# Từ điển ánh xạ từ lóng thể thao phủi Việt Nam
SLANG_SPORT_MAPPING: Dict[str, Dict[str, Any]] = {
    # Bóng đá phủi
    "đá banh": {"sport_type": "football", "court_format": None},
    "da banh": {"sport_type": "football", "court_format": None},
    "kèo phủi": {"sport_type": "football", "court_format": "phui_match"},
    "keo phui": {"sport_type": "football", "court_format": "phui_match"},
    "cáp kèo": {"sport_type": "football", "court_format": "matchmaking"},
    "cap keo": {"sport_type": "football", "court_format": "matchmaking"},
    "kèo dưa hấu": {"sport_type": "football", "court_format": "friendly_match"},
    "keo dua hau": {"sport_type": "football", "court_format": "friendly_match"},
    "sân cỏ nhân tạo": {"sport_type": "football", "surface": "artificial_turf"},
    "san co nhan tao": {"sport_type": "football", "surface": "artificial_turf"},
    "sân 5": {"sport_type": "football", "court_format": "5_a_side"},
    "san 5": {"sport_type": "football", "court_format": "5_a_side"},
    "sân 7": {"sport_type": "football", "court_format": "7_a_side"},
    "san 7": {"sport_type": "football", "court_format": "7_a_side"},
    "sân 7 đè": {"sport_type": "football", "court_format": "7_a_side_split"},
    "bắt gôn": {"sport_type": "football", "role_hint": "goalkeeper"},
    "bat gon": {"sport_type": "football", "role_hint": "goalkeeper"},
    "futsal": {"sport_type": "football", "court_format": "futsal_indoor"},
    "đá phủi": {"sport_type": "football", "court_format": "phui_match"},

    # Cầu lông
    "đánh cầu": {"sport_type": "badminton", "activity": "play_badminton"},
    "danh cau": {"sport_type": "badminton", "activity": "play_badminton"},
    "sân cầu": {"sport_type": "badminton", "court_format": "badminton_court"},
    "thuê vợt": {"sport_type": "badminton", "needs_racket": True},
    "thue vot": {"sport_type": "badminton", "needs_racket": True},
    "sân thảm": {"sport_type": "badminton", "surface": "mat"},
    "đập cầu": {"sport_type": "badminton", "activity": "play_badminton"},

    # Tennis (Quần vợt)
    "quần vợt": {"sport_type": "tennis", "court_format": "tennis_court"},
    "quan vot": {"sport_type": "tennis", "court_format": "tennis_court"},
    "sân đất nện": {"sport_type": "tennis", "surface": "clay"},
    "sân cứng": {"sport_type": "tennis", "surface": "hard"},
    "banh nỉ": {"sport_type": "tennis", "activity": "tennis_ball"},

    # Bóng rổ
    "ném bóng": {"sport_type": "basketball", "activity": "play_basketball"},
    "ném rổ": {"sport_type": "basketball", "activity": "play_basketball"},
    "bong ro": {"sport_type": "basketball", "court_format": "basketball_court"},
    "sân bóng rổ": {"sport_type": "basketball", "court_format": "basketball_court"},

    # Pickleball
    "pikleball": {"sport_type": "pickleball", "court_format": "pickleball_court"},
    "vợt pickleball": {"sport_type": "pickleball", "court_format": "pickleball_court"}
}

# Ánh xạ từ lóng khung giờ
SLANG_TIME_MAPPING: Dict[str, Dict[str, str]] = {
    "giờ vàng": {"start_time": "18:00", "end_time": "20:00", "label": "Khung giờ cao điểm (18:00 - 20:00)"},
    "gio vang": {"start_time": "18:00", "end_time": "20:00", "label": "Khung giờ cao điểm (18:00 - 20:00)"},
    "giờ cao điểm": {"start_time": "18:00", "end_time": "20:00", "label": "Khung giờ cao điểm (18:00 - 20:00)"},
    "gio cao diem": {"start_time": "18:00", "end_time": "20:00", "label": "Khung giờ cao điểm (18:00 - 20:00)"},
    "giờ vắng": {"start_time": "13:00", "end_time": "15:00", "label": "Khung giờ thấp điểm (13:00 - 15:00)"},
    "gio vang khach": {"start_time": "13:00", "end_time": "15:00", "label": "Khung giờ thấp điểm (13:00 - 15:00)"},
    "giờ trưa": {"start_time": "12:00", "end_time": "14:00", "label": "Khung giờ trưa (12:00 - 14:00)"},
    "sáng sớm": {"start_time": "06:00", "end_time": "08:00", "label": "Khung sáng sớm (06:00 - 08:00)"},
    "tối muộn": {"start_time": "21:00", "end_time": "22:30", "label": "Khung tối muộn (21:00 - 22:30)"},
    "tối nay": {"start_time": "19:00", "end_time": "20:00", "label": "Tối nay (19:00 - 20:00)"},
    "chieu nay": {"start_time": "17:00", "end_time": "18:00", "label": "Chiều nay (17:00 - 18:00)"},
    "chiều nay": {"start_time": "17:00", "end_time": "18:00", "label": "Chiều nay (17:00 - 18:00)"}
}

class VietnameseSportsSlangNormalizer:
    """
    Bộ chuẩn hóa tiếng lóng thể thao Việt Nam phục vụ trích xuất thực thể chính xác
    """

    @classmethod
    def normalize(cls, text: str) -> Dict[str, Any]:
        """
        Phân tích văn bản đầu vào, trích xuất các gợi ý từ lóng và trả về metadata tương ứng
        """
        text_lower = text.lower().strip()
        matched_slangs: List[str] = []
        detected_sport: str = None
        court_format: str = None
        surface: str = None
        time_hint: Dict[str, str] = None

        # 1. Quét từ lóng môn thể thao
        # Sắp xếp theo độ dài giảm dần để ưu tiên cụm từ dài ("sân cỏ nhân tạo" trước "sân")
        sorted_sport_slangs = sorted(SLANG_SPORT_MAPPING.keys(), key=lambda s: len(s), reverse=True)
        for slang in sorted_sport_slangs:
            pattern = r'\b' + re.escape(slang) + r'\b'
            if re.search(pattern, text_lower):
                matched_slangs.append(slang)
                meta = SLANG_SPORT_MAPPING[slang]
                if not detected_sport:
                    detected_sport = meta.get("sport_type")
                if not court_format and meta.get("court_format"):
                    court_format = meta.get("court_format")
                if not surface and meta.get("surface"):
                    surface = meta.get("surface")

        # 2. Quét từ lóng khung giờ
        sorted_time_slangs = sorted(SLANG_TIME_MAPPING.keys(), key=lambda s: len(s), reverse=True)
        for slang in sorted_time_slangs:
            pattern = r'\b' + re.escape(slang) + r'\b'
            if re.search(pattern, text_lower):
                matched_slangs.append(slang)
                if not time_hint:
                    time_hint = SLANG_TIME_MAPPING[slang]

        # 3. Chuẩn hóa câu nói (thay thế một số từ lóng thành từ chuẩn nếu cần diễn giải)
        normalized_text = text
        if "đá banh" in text_lower:
            normalized_text = re.sub(r'\bđá banh\b', 'bóng đá', normalized_text, flags=re.IGNORECASE)
        if "đánh cầu" in text_lower:
            normalized_text = re.sub(r'\bđánh cầu\b', 'cầu lông', normalized_text, flags=re.IGNORECASE)

        # Chuẩn hóa từ đồng nghĩa chi nhánh và tiện ích phục vụ Semantic Cache & Router
        normalized_text = re.sub(r'\b(q7|q\.7)\b', 'Quận 7', normalized_text, flags=re.IGNORECASE)
        normalized_text = re.sub(r'\b(q1|q\.1)\b', 'Quận 1', normalized_text, flags=re.IGNORECASE)
        normalized_text = re.sub(r'\b(xe hơi|xe ô tô)\b', 'ô tô', normalized_text, flags=re.IGNORECASE)
        normalized_text = re.sub(r'\b(chỗ đậu|chỗ đỗ)\b', 'bãi đỗ', normalized_text, flags=re.IGNORECASE)
        normalized_text = re.sub(r'\b(cơ sở)\b', 'chi nhánh', normalized_text, flags=re.IGNORECASE)

        return {
            "original_text": text,
            "normalized_text": normalized_text,
            "detected_sport": detected_sport,
            "court_format": court_format,
            "surface": surface,
            "time_hint": time_hint,
            "matched_slangs": list(set(matched_slangs))
        }

slang_normalizer = VietnameseSportsSlangNormalizer()

class SlangNormalizer:
    @staticmethod
    def normalize(text: str) -> str:
        if not text:
            return ""
        # 1. Bỏ các từ đệm chào hỏi / lịch sự ở đầu câu
        clean_text = re.sub(
            r'^(cho\s+hỏi|cho\s+em\s+hỏi|cho\s+mình\s+hỏi|làm\s+ơn\s+cho\s+hỏi|ad\s+cho\s+hỏi|shop\s+cho\s+hỏi|bạn\s+ơi\s+cho\s+hỏi|dạ\s+cho\s+hỏi|dạ|vui\s+lòng\s+cho\s+hỏi)\s*',
            '',
            text.strip(),
            flags=re.IGNORECASE
        )
        # 2. Bỏ các trợ từ cảm thán / hỏi ở cuối câu
        clean_text = re.sub(
            r'\s*(ạ|nhé|nha|với\s+ạ|vậy\s+ạ|được\s+không\s+ạ|được\s+không|ko\s+ạ|không\s+ạ|với)\s*[\?\!\.]*$',
            '',
            clean_text.strip(),
            flags=re.IGNORECASE
        )
        res = VietnameseSportsSlangNormalizer.normalize(clean_text)
        return res.get("normalized_text", clean_text)
