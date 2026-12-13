"""
SPORTY AI - VIETNAMESE SPORTS SLANG NORMALIZER
File: services/4-ai-service/app/booking_agent/slang_normalizer.py

Nhiệm vụ 2 – Chuẩn hóa & Từ điển từ lóng thể thao phủi Việt Nam:
Ánh xạ các thuật ngữ dân gian, tiếng lóng thể thao phủi phổ biến về đúng mã môn thể thao,
loại sân, tiện ích, thời lượng và khung giờ chuẩn trong hệ thống SPORTY.
"""

import json
import re
from pathlib import Path
from typing import Dict, Any, List, Optional

_SLANG_JSON_PATH = Path(__file__).resolve().parent / "slang_dictionary.json"

# Từ điển ánh xạ từ lóng thể thao phủi Việt Nam (đồng bộ với slang_dictionary.json)
SLANG_SPORT_MAPPING: Dict[str, Dict[str, Any]] = {
    # Bóng đá phủi
    "đá banh": {"sport_type": "football", "court_format": None},
    "da banh": {"sport_type": "football", "court_format": None},
    "kèo phủi": {"sport_type": "football", "court_format": "phui_match", "matchmaking_hint": True},
    "keo phui": {"sport_type": "football", "court_format": "phui_match", "matchmaking_hint": True},
    "cáp kèo": {"sport_type": "football", "court_format": "matchmaking", "matchmaking_hint": True},
    "cap keo": {"sport_type": "football", "court_format": "matchmaking", "matchmaking_hint": True},
    "ghép kèo": {"sport_type": None, "court_format": "matchmaking", "matchmaking_hint": True},
    "ghep keo": {"sport_type": None, "court_format": "matchmaking", "matchmaking_hint": True},
    "tìm đối": {"sport_type": None, "court_format": "matchmaking", "matchmaking_hint": True},
    "tim doi": {"sport_type": None, "court_format": "matchmaking", "matchmaking_hint": True},
    "tìm kèo": {"sport_type": None, "court_format": "matchmaking", "matchmaking_hint": True},
    "tim keo": {"sport_type": None, "court_format": "matchmaking", "matchmaking_hint": True},
    "kèo dưa hấu": {"sport_type": "football", "court_format": "friendly_match"},
    "keo dua hau": {"sport_type": "football", "court_format": "friendly_match"},
    "sân cỏ nhân tạo": {"sport_type": "football", "surface": "artificial_turf"},
    "san co nhan tao": {"sport_type": "football", "surface": "artificial_turf"},
    "sân 5": {"sport_type": "football", "court_format": "5_a_side"},
    "san 5": {"sport_type": "football", "court_format": "5_a_side"},
    "sân 7": {"sport_type": "football", "court_format": "7_a_side"},
    "san 7": {"sport_type": "football", "court_format": "7_a_side"},
    "sân 11": {"sport_type": "football", "court_format": "11_a_side"},
    "san 11": {"sport_type": "football", "court_format": "11_a_side"},
    "sân 7 đè": {"sport_type": "football", "court_format": "7_a_side_split"},
    "bắt gôn": {"sport_type": "football", "role_hint": "goalkeeper"},
    "bat gon": {"sport_type": "football", "role_hint": "goalkeeper"},
    "futsal": {"sport_type": "football", "court_format": "futsal_indoor", "indoor_pref": True},
    "đá phủi": {"sport_type": "football", "court_format": "phui_match"},

    # Cầu lông
    "đánh cầu": {"sport_type": "badminton", "activity": "play_badminton"},
    "danh cau": {"sport_type": "badminton", "activity": "play_badminton"},
    "sân cầu": {"sport_type": "badminton", "court_format": "badminton_court"},
    "thuê vợt": {"sport_type": "badminton", "needs_racket": True},
    "thue vot": {"sport_type": "badminton", "needs_racket": True},
    "sân thảm": {"sport_type": "badminton", "surface": "mat"},
    "thảm pvc": {"sport_type": "badminton", "surface": "pvc_mat", "indoor_pref": True},
    "tham pvc": {"sport_type": "badminton", "surface": "pvc_mat", "indoor_pref": True},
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
    "vợt pickleball": {"sport_type": "pickleball", "court_format": "pickleball_court"},

    # Tiện ích / điều kiện phổ biến
    "có mái che": {"sport_type": None, "indoor_pref": True},
    "co mai che": {"sport_type": None, "indoor_pref": True},
    "trong nhà": {"sport_type": None, "indoor_pref": True},
    "trong nha": {"sport_type": None, "indoor_pref": True},
    "1 tiếng rưỡi": {"sport_type": None, "duration_minutes": 90, "is_non_hourly": True},
    "1 tieng ruoi": {"sport_type": None, "duration_minutes": 90, "is_non_hourly": True},
    "sau 6h tối": {"sport_type": None, "after_time": "18:00", "period": "toi"},
    "sau 6h toi": {"sport_type": None, "after_time": "18:00", "period": "toi"},
    "q1": {"sport_type": None, "branch_hint": "Quận 1"},
    "q7": {"sport_type": None, "branch_hint": "Quận 7"},
    "tđ": {"sport_type": None, "branch_hint": "Thủ Đức"},
}

try:
    if _SLANG_JSON_PATH.exists():
        _loaded = json.loads(_SLANG_JSON_PATH.read_text(encoding="utf-8"))
        if isinstance(_loaded, dict):
            for _k, _v in _loaded.items():
                if isinstance(_v, dict) and _k not in SLANG_SPORT_MAPPING:
                    SLANG_SPORT_MAPPING[_k] = _v
except Exception:
    pass

# Ánh xạ từ lóng khung giờ
SLANG_TIME_MAPPING: Dict[str, Dict[str, str]] = {
    "giờ vàng": {"start_time": "18:00", "end_time": "20:00", "label": "Khung giờ cao điểm (18:00 - 20:00)"},
    "gio vang": {"start_time": "18:00", "end_time": "20:00", "label": "Khung giờ cao điểm (18:00 - 20:00)"},
    "giờ cao điểm": {"start_time": "18:00", "end_time": "20:00", "label": "Khung giờ cao điểm (18:00 - 20:00)"},
    "gio cao diem": {"start_time": "18:00", "end_time": "20:00", "label": "Khung giờ cao điểm (18:00 - 20:00)"},
    "giờ vắng": {"start_time": "13:00", "end_time": "15:00", "label": "Khung giờ thấp điểm (13:00 - 15:00)"},
    "gio vang khach": {"start_time": "13:00", "end_time": "15:00", "label": "Khung giờ thấp điểm (13:00 - 15:00)"},
    "giờ trưa": {"start_time": "11:00", "end_time": "14:00", "label": "Khung giờ trưa (11:00 - 14:00)"},
    "gio trua": {"start_time": "11:00", "end_time": "14:00", "label": "Khung giờ trưa (11:00 - 14:00)"},
    "buổi trưa": {"start_time": "11:00", "end_time": "14:00", "label": "Khung giờ trưa (11:00 - 14:00)"},
    "buoi trua": {"start_time": "11:00", "end_time": "14:00", "label": "Khung giờ trưa (11:00 - 14:00)"},
    "sáng sớm": {"start_time": "06:00", "end_time": "08:00", "label": "Khung sáng sớm (06:00 - 08:00)"},
    "tối muộn": {"start_time": "21:00", "end_time": "22:30", "label": "Khung tối muộn (21:00 - 22:30)"},
    "tối nay": {"start_time": "18:00", "end_time": "22:00", "label": "Tối nay (18:00 - 22:00)"},
    "chieu nay": {"start_time": "15:00", "end_time": "18:00", "label": "Chiều nay (15:00 - 18:00)"},
    "chiều nay": {"start_time": "15:00", "end_time": "18:00", "label": "Chiều nay (15:00 - 18:00)"},
    "sau 6h tối": {"start_time": "18:00", "end_time": "22:00", "label": "Sau 18:00 (18:00 - 22:00)"},
    "sau 6h toi": {"start_time": "18:00", "end_time": "22:00", "label": "Sau 18:00 (18:00 - 22:00)"},
}


class VietnameseSportsSlangNormalizer:
    """
    Bộ chuẩn hóa tiếng lóng thể thao Việt Nam phục vụ trích xuất thực thể chính xác.
    """

    @classmethod
    def normalize(cls, text: str) -> Dict[str, Any]:
        """
        Phân tích văn bản đầu vào, trích xuất các gợi ý từ lóng và trả về metadata tương ứng.
        """
        text_lower = (text or "").lower().strip()
        matched_slangs: List[str] = []
        detected_sport: Optional[str] = None
        court_format: Optional[str] = None
        surface: Optional[str] = None
        time_hint: Optional[Dict[str, str]] = None
        indoor_pref: Optional[bool] = None
        matchmaking_hint: bool = False
        branch_hint: Optional[str] = None
        duration_hint: Optional[int] = None

        # 1. Quét từ lóng môn thể thao & điều kiện đặt sân (ưu tiên cụm dài trước)
        sorted_sport_slangs = sorted(SLANG_SPORT_MAPPING.keys(), key=lambda s: len(s), reverse=True)
        for slang in sorted_sport_slangs:
            pattern = r"(?<!\w)" + re.escape(slang) + r"(?!\w)"
            if re.search(pattern, text_lower):
                matched_slangs.append(slang)
                meta = SLANG_SPORT_MAPPING[slang]
                if not detected_sport and meta.get("sport_type"):
                    detected_sport = meta.get("sport_type")
                if not court_format and meta.get("court_format"):
                    court_format = meta.get("court_format")
                if not surface and meta.get("surface"):
                    surface = meta.get("surface")
                if indoor_pref is None and meta.get("indoor_pref") is not None:
                    indoor_pref = bool(meta.get("indoor_pref"))
                if meta.get("matchmaking_hint"):
                    matchmaking_hint = True
                if not branch_hint and meta.get("branch_hint"):
                    branch_hint = meta.get("branch_hint")
                if duration_hint is None and meta.get("duration_minutes"):
                    duration_hint = int(meta.get("duration_minutes"))

        # 2. Quét từ lóng khung giờ
        sorted_time_slangs = sorted(SLANG_TIME_MAPPING.keys(), key=lambda s: len(s), reverse=True)
        for slang in sorted_time_slangs:
            pattern = r"(?<!\w)" + re.escape(slang) + r"(?!\w)"
            if re.search(pattern, text_lower):
                matched_slangs.append(slang)
                if not time_hint:
                    time_hint = SLANG_TIME_MAPPING[slang]

        # 3. Chuẩn hóa câu nói (từ đồng nghĩa thể thao, chi nhánh & tiện ích)
        normalized_text = text or ""
        if "đá banh" in text_lower:
            normalized_text = re.sub(r"\bđá banh\b", "bóng đá", normalized_text, flags=re.IGNORECASE)
        if "da banh" in text_lower:
            normalized_text = re.sub(r"\bda banh\b", "bóng đá", normalized_text, flags=re.IGNORECASE)
        if "đánh cầu" in text_lower:
            normalized_text = re.sub(r"\bđánh cầu\b", "cầu lông", normalized_text, flags=re.IGNORECASE)
        if "danh cau" in text_lower:
            normalized_text = re.sub(r"\bdanh cau\b", "cầu lông", normalized_text, flags=re.IGNORECASE)

        normalized_text = re.sub(r"(?<!\w)(?:q\.?\s*7)(?!\w)", "Quận 7", normalized_text, flags=re.IGNORECASE)
        normalized_text = re.sub(r"(?<!\w)(?:q\.?\s*1)(?!\w)", "Quận 1", normalized_text, flags=re.IGNORECASE)
        normalized_text = re.sub(
            r"(?<!\w)(?:tđ|td|tp\.?\s*thủ đức|tp\.?\s*thu duc|q\.?\s*thủ đức|q\.?\s*thu duc)(?!\w)",
            "Thủ Đức",
            normalized_text,
            flags=re.IGNORECASE,
        )
        normalized_text = re.sub(r"\b(xe hơi|xe ô tô)\b", "ô tô", normalized_text, flags=re.IGNORECASE)
        normalized_text = re.sub(r"\b(chỗ đậu|chỗ đỗ)\b", "bãi đỗ", normalized_text, flags=re.IGNORECASE)
        normalized_text = re.sub(r"\b(cơ sở)\b", "chi nhánh", normalized_text, flags=re.IGNORECASE)

        return {
            "original_text": text,
            "normalized_text": normalized_text,
            "detected_sport": detected_sport,
            "court_format": court_format,
            "surface": surface,
            "time_hint": time_hint,
            "indoor_pref": indoor_pref,
            "matchmaking_hint": matchmaking_hint,
            "branch_hint": branch_hint,
            "duration_hint": duration_hint,
            "matched_slangs": list(set(matched_slangs)),
        }


slang_normalizer = VietnameseSportsSlangNormalizer()


class SlangNormalizer:
    @staticmethod
    def normalize(text: str) -> str:
        if not text:
            return ""
        # 1. Bỏ các từ đệm chào hỏi / lịch sự ở đầu câu
        clean_text = re.sub(
            r"^(cho\s+hỏi|cho\s+em\s+hỏi|cho\s+mình\s+hỏi|làm\s+ơn\s+cho\s+hỏi|ad\s+cho\s+hỏi|"
            r"shop\s+cho\s+hỏi|bạn\s+ơi\s+cho\s+hỏi|dạ\s+cho\s+hỏi|dạ|vui\s+lòng\s+cho\s+hỏi)\s*",
            "",
            text.strip(),
            flags=re.IGNORECASE,
        )
        # 2. Bỏ các trợ từ cảm thán / hỏi ở cuối câu
        clean_text = re.sub(
            r"\s*(ạ|nhé|nha|với\s+ạ|vậy\s+ạ|được\s+không\s+ạ|được\s+không|ko\s+ạ|không\s+ạ|với)\s*[\?\!\.]*$",
            "",
            clean_text.strip(),
            flags=re.IGNORECASE,
        )
        res = VietnameseSportsSlangNormalizer.normalize(clean_text)
        return res.get("normalized_text", clean_text)
