"""
SPORTY - Unified Editorial Context Packet, Query Gate & Local RAG Resolver (Stage 2/3/4)
File: services/4-ai-service/app/extensions/match_context_and_rag_resolver.py

Hợp nhất toàn bộ pipeline phân giải ngữ cảnh bài báo trước khi sinh nội dung Local Ollama
(< 25ms CPU khi offline, 0% GPU VRAM, Zero-Crash Air-Gap Safe):
1. Gọi Stage 1 `normalize_prompt_and_extract_seo_plan(...)` chuẩn hóa chính tả thực thể & từ khóa SEO
   (câu hỏi được viết lại thành cụm danh từ SEO, không bao giờ giữ nguyên câu hỏi).
2. Gọi Stage 4 `understand_query(...)` (< 5ms CPU) phân loại 14 `topic_intent`
   (8 LOOKUP + 6 EDITORIAL), bóc tách slot (`team`, `opponent`, `competition`, `time_scope`,
   `asked_field`, `is_question`) và bảng `REQUIRED_FACTS`.
3. Tra cứu dữ kiện:
   - Ý định LOOKUP: tra `sports_fixtures_store` (nhập lazy qua try/except) + hợp nhất `manual_facts`,
     kiểm tra cổng Answerability Gate (`missing_facts`, `answerable`, `suggested_actions`,
     `data_freshness`, `freshness_warning`) và giới hạn RAG cho riêng mục điểm nóng chiến thuật.
   - Ý định EDITORIAL: giữ nguyên toàn vẹn 3 tầng Match Telemetry (Tier A Inline -> Tier B SPORTY
     Internal DB -> Tier C Scoreboard JSON với fallback < 50ms khi offline) + `MatchNarrativeAnalyzer`
     + `EditorialLocalRAGRetriever`.
4. Dựng dàn ý 4 mục H2 chuẩn (`dynamic_h2_outline`) cho mọi ý định (bao gồm 8 ý định tra cứu).
5. Thiết lập khóa chống bịa tỷ số (`allow_score_claims = True` CHỈ khi có tỷ số xác thực từ
   Tier A, Tier C, hoặc fixture `FINISHED` trong Fixtures Store / `manual_facts`).
"""

from __future__ import annotations

import datetime
import json
import logging
import re
import time
import unicodedata
from typing import Any, Dict, List, Optional, Sequence, Set, Tuple
from zoneinfo import ZoneInfo

from app.extensions.editorial_rag_retriever import retrieve_grounding_knowledge
from app.extensions.internal_event_harvester import normalize_category, normalize_sport_type
from app.extensions.live_match_stats_adapter import (
    _scrub_external_urls,
    extract_inline_match_facts_from_text,
    fetch_espn_match_telemetry,
    resolve_internal_sporty_matchday,
)
from app.extensions.match_narrative_analyzer import MatchNarrativeAnalyzer
from app.extensions.newsroom_query_understanding import (
    ALL_INTENTS,
    EDITORIAL_INTENTS,
    INTENT_GROUP_EDITORIAL,
    INTENT_GROUP_LOOKUP,
    INTENT_VI_LABELS,
    LOOKUP_INTENTS,
    REQUIRED_FACTS,
    understand_query,
)
from app.extensions.sports_entity_normalizer import (
    EDITORIAL_MODE_TODAY,
    normalize_prompt_and_extract_seo_plan,
)

logger = logging.getLogger("sporty_editorial_context_resolver")

VIETNAM_TZ = ZoneInfo("Asia/Ho_Chi_Minh")
STALE_THRESHOLD_HOURS = 24.0

TOPIC_INTENTS: Tuple[str, ...] = ALL_INTENTS

RESOLUTION_SOURCES: Tuple[str, ...] = (
    "USER_INLINE_TIMELINE",
    "LOCAL_FIXTURES_STORE",
    "ADMIN_MANUAL_FACTS",
    "LIVE_MATCH_TELEMETRY",
    "SPORTY_INTERNAL_DB",
    "LOCAL_RAG_5SPORTS",
    "LOCAL_OFFLINE_KB",
    "FREEFORM_PROMPT",
)

_VN_ACCENT_LOWER_TRANS = str.maketrans({
    "à": "a", "á": "a", "ả": "a", "ã": "a", "ạ": "a",
    "ă": "a", "ằ": "a", "ắ": "a", "ẳ": "a", "ẵ": "a", "ặ": "a",
    "â": "a", "ầ": "a", "ấ": "a", "ẩ": "a", "ẫ": "a", "ậ": "a",
    "è": "e", "é": "e", "ẻ": "e", "ẽ": "e", "ẹ": "e",
    "ê": "e", "ề": "e", "ế": "e", "ể": "e", "ễ": "e", "ệ": "e",
    "ì": "i", "í": "i", "ỉ": "i", "ĩ": "i", "ị": "i",
    "ò": "o", "ó": "o", "ỏ": "o", "õ": "o", "ọ": "o",
    "ô": "o", "ồ": "o", "ố": "o", "ổ": "o", "ỗ": "o", "ộ": "o",
    "ơ": "o", "ờ": "o", "ớ": "o", "ở": "o", "ỡ": "o", "ợ": "o",
    "ù": "u", "ú": "u", "ủ": "u", "ũ": "u", "ụ": "u",
    "ư": "u", "ừ": "u", "ứ": "u", "ử": "u", "ữ": "u", "ự": "u",
    "ỳ": "y", "ý": "y", "ỷ": "y", "ỹ": "y", "ỵ": "y",
    "đ": "d",
})
_EXTRA_DIACRITIC_RE = re.compile(r"[\u00c0-\u024f\u0300-\u036f\u1e00-\u1eff]")

_MANDATORY_CUE_RE = re.compile(
    r"(?:nhấn\s+mạnh(?:\s+vào)?|lưu\s+ý(?:\s+rằng)?|yêu\s+cầu(?:\s+cụ\s+thể)?|tập\s+trung(?:\s+vào)?|nêu\s+bật)\s*[:\-]?\s*([^.;\n|]+)",
    re.IGNORECASE,
)

_MATCHUP_EXTRACT_RE = re.compile(
    r"\b([A-Za-zÀ-ỹ][A-Za-zÀ-ỹ0-9.\- ]{1,26}?)\s+(?:vs\.?|v\.s\.?|đấu\s+với|đối\s+đầu|chạm\s+trán)\s+([A-Za-zÀ-ỹ][A-Za-zÀ-ỹ0-9.\- ]{1,26})\b",
    re.IGNORECASE,
)

_COMPETITION_VI_DISPLAY: Dict[str, str] = {
    "Premier League": "Ngoại hạng Anh",
    "Ngoại hạng Anh (Premier League)": "Ngoại hạng Anh",
    "Champions League": "Champions League",
    "UEFA Champions League": "UEFA Champions League",
    "Europa League": "Europa League",
    "UEFA Europa League": "UEFA Europa League",
    "La Liga": "La Liga",
    "Serie A": "Serie A",
    "Bundesliga": "Bundesliga",
    "Ligue 1": "Ligue 1",
    "V-League 1": "V-League 1",
    "V-League": "V-League 1",
}


def _fold_vn(text: str) -> str:
    if not text:
        return ""
    out = str(text).lower().translate(_VN_ACCENT_LOWER_TRANS)
    if _EXTRA_DIACRITIC_RE.search(out):
        norm = unicodedata.normalize("NFD", out)
        out = "".join(ch for ch in norm if unicodedata.category(ch) != "Mn").replace("đ", "d")
    return re.sub(r"\s+", " ", out).strip()


def _clean_text(text: Any) -> str:
    return re.sub(r"\s+", " ", str(text or "")).strip()


def _get_fixtures_store_safe() -> Any:
    """Lazy import of `sports_fixtures_store` (developed in parallel; zero-crash if absent)."""
    try:
        from app.extensions import sports_fixtures_store
        return sports_fixtures_store
    except ImportError:
        return None
    except Exception as exc:
        logger.debug("[EditorialContextResolver] sports_fixtures_store unavailable: %s", exc)
        return None


def _parse_iso_dt_vn(raw_dt: Any) -> Optional[datetime.datetime]:
    s = _clean_text(raw_dt)
    if not s:
        return None
    try:
        iso_s = s.replace("Z", "+00:00")
        dt = datetime.datetime.fromisoformat(iso_s)
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=VIETNAM_TZ)
        else:
            dt = dt.astimezone(VIETNAM_TZ)
        return dt
    except Exception:
        return None


def _format_kickoff_vn_human(raw_kickoff: Any) -> str:
    s = _clean_text(raw_kickoff)
    if not s:
        return ""
    dt = _parse_iso_dt_vn(s)
    if dt is not None:
        return dt.strftime("%H:%M ngày %d/%m/%Y")
    return s


def _compute_freshness_state(
    synced_at: Optional[str],
    explicit_is_stale: Optional[bool] = None,
    threshold_hours: float = STALE_THRESHOLD_HOURS,
) -> Tuple[bool, Optional[float]]:
    dt = _parse_iso_dt_vn(synced_at)
    if dt is not None:
        now_vn = datetime.datetime.now(VIETNAM_TZ)
        age_h = max(0.0, (now_vn - dt).total_seconds() / 3600.0)
        return age_h > threshold_hours, round(age_h, 2)
    if isinstance(explicit_is_stale, bool):
        return explicit_is_stale, None
    return True, None


def _safe_int(val: Any) -> Optional[int]:
    if val is None or isinstance(val, bool):
        return None
    try:
        return int(str(val).strip())
    except Exception:
        return None


def _parse_locked_facts_list(locked_facts: Optional[Any]) -> List[str]:
    if not locked_facts:
        return []
    if isinstance(locked_facts, (list, tuple)):
        return [_clean_text(x).lstrip("-•* ").strip() for x in locked_facts if _clean_text(x)]
    text = str(locked_facts).strip()
    if not text:
        return []
    return [
        _clean_text(ln).lstrip("-•*0123456789. ").strip()
        for ln in re.split(r"[\r\n]+", text)
        if _clean_text(ln).lstrip("-•* ").strip()
    ]


def _parse_constraint_list(raw_val: Optional[Any]) -> List[str]:
    """Chuẩn hóa danh sách `must_include` / `avoid_points` (nhận list hoặc chuỗi tách bằng xuống dòng / `;` / `,`)."""
    if not raw_val:
        return []
    raw_items: List[str] = []
    if isinstance(raw_val, (list, tuple, set)):
        for item in raw_val:
            s = _clean_text(item)
            if s:
                raw_items.append(s)
    else:
        text = str(raw_val).strip()
        if text:
            for part in re.split(r"[\r\n;,]+", text):
                s = _clean_text(part)
                if s:
                    raw_items.append(s)

    out: List[str] = []
    seen: Set[str] = set()
    for item in raw_items:
        cleaned = _scrub_external_urls(item).lstrip("-•*0123456789. ").strip()
        if not cleaned:
            continue
        k = _fold_vn(cleaned)
        if k and k not in seen:
            seen.add(k)
            out.append(cleaned)
    return out[:10]


def _normalize_manual_facts(manual_facts: Optional[Any]) -> Dict[str, Any]:
    if not manual_facts:
        return {}
    if isinstance(manual_facts, str):
        raw_s = manual_facts.strip()
        if raw_s.startswith("{"):
            try:
                parsed = json.loads(raw_s)
                if isinstance(parsed, dict):
                    manual_facts = parsed
                else:
                    return {"notes": _scrub_external_urls(_clean_text(raw_s))}
            except Exception:
                return {"notes": _scrub_external_urls(_clean_text(raw_s))}
        else:
            return {"notes": _scrub_external_urls(_clean_text(raw_s))}
    if not isinstance(manual_facts, dict):
        return {}

    out: Dict[str, Any] = {}
    for k, v in manual_facts.items():
        if v is None:
            continue
        if isinstance(v, (int, float, bool)):
            out[k] = v
        elif isinstance(v, str):
            cleaned = _scrub_external_urls(_clean_text(v))
            if cleaned:
                out[k] = cleaned
        elif isinstance(v, list):
            cleaned_list: List[Any] = []
            for item in v:
                if isinstance(item, dict):
                    cleaned_list.append(_scrub_external_urls(item))
                elif isinstance(item, str) and _clean_text(item):
                    cleaned_list.append(_scrub_external_urls(_clean_text(item)))
            if cleaned_list:
                out[k] = cleaned_list
        elif isinstance(v, dict):
            out[k] = _scrub_external_urls(v)
    return out


def _extract_target_audience(normalized_prompt: str, sport_type: str) -> str:
    pf = _fold_vn(normalized_prompt)
    if any(k in pf for k in ("nguoi moi", "moi choi", "moi bat dau", "nhap mon", "beginner")):
        return f"Người mới bắt đầu chơi {sport_type} phong trào"
    if any(k in pf for k in ("dan van phong", "van phong", "cuoi tuan")):
        return f"Người chơi {sport_type} văn phòng & phong trào cuối tuần"
    if any(k in pf for k in ("san 7", "san 5", "san phui", "doi phui")):
        return "Đội bóng phủi sân 5 / sân 7 người phong trào tại SPORTY"
    if any(k in pf for k in ("danh doi", "cap doi", "doi nam nu")):
        return f"Các cặp đôi thi đấu {sport_type} phong trào"
    if any(k in pf for k in ("trung cap", "nang cao", "ban chuyen")):
        return f"Người chơi {sport_type} phong trào trình độ trung cấp – nâng cao"
    return f"Cộng đồng người chơi và yêu thích {sport_type} tại SPORTY"


def _clean_mandatory_clause(raw_clause: str) -> str:
    c = _clean_text(raw_clause).strip(" ,;:-–|.")
    c = re.sub(
        r"^(?:cần\s+|hãy\s+)?(?:nhấn\s+mạnh(?:\s+vào)?|lưu\s+ý(?:\s+rằng)?|yêu\s+cầu(?:\s+cụ\s+thể)?|tập\s+trung(?:\s+vào)?|nêu\s+bật)\s*[:\-]?\s*",
        "",
        c,
        flags=re.IGNORECASE,
    ).strip(" ,;:-–|.")
    return c


def _extract_mandatory_points(normalized_prompt: str) -> List[str]:
    text = str(normalized_prompt or "").strip()
    if not text:
        return []
    points: List[str] = []
    seen: Set[str] = set()

    def _add(raw_p: str) -> None:
        cleaned = _clean_mandatory_clause(raw_p)
        if len(cleaned) >= 4:
            k = _fold_vn(cleaned)
            if k not in seen:
                seen.add(k)
                points.append(cleaned)

    if "|" in text:
        for seg in text.split("|")[1:]:
            for sub in re.split(r"[;\n]+", seg):
                if sub.strip():
                    _add(sub)

    for m_dash in re.finditer(
        r"(?:\s+[-–—]\s+)(?:nhấn\s+mạnh|lưu\s+ý|yêu\s+cầu|tập\s+trung)[^|\n;]*",
        text,
        flags=re.IGNORECASE,
    ):
        _add(m_dash.group(0))

    for m_cue in _MANDATORY_CUE_RE.finditer(text):
        _add(m_cue.group(1))

    return points[:6]


def _classify_topic_intent(
    normalized_prompt: str,
    seo_plan: Dict[str, Any],
    inline_match: Optional[Dict[str, Any]],
    sport_type: str,
) -> str:
    """
    Phân loại 14 `topic_intent` thông qua lớp `understand_query()` (CPU < 5ms):
    - `inline_match is not None` luôn trả về `MATCH_RECAP`.
    - 8 ý định tra cứu (LOOKUP) được ưu tiên trước nhánh mặc định `TACTICAL_PREVIEW`.
    - Bảo toàn 100% hành vi phân loại 6 ý định biên tập (EDITORIAL) của Giai đoạn 1–3.
    """
    if inline_match is not None:
        return "MATCH_RECAP"

    qu = understand_query(
        raw_prompt=normalized_prompt,
        sport_type=sport_type,
        inline_match=None,
        skip_inline_check=True,
    )
    intent = str(qu.get("intent") or "TECHNIQUE_GUIDE")
    if intent in LOOKUP_INTENTS:
        return intent

    if intent == "TECHNIQUE_GUIDE" and seo_plan.get("editorial_mode") == EDITORIAL_MODE_TODAY:
        return "DAILY_MATCHDAY"

    return intent


def _cap_first(text: str) -> str:
    t = _clean_text(text)
    if not t:
        return ""
    return t[0].upper() + t[1:]


_YEAR_MODIFIER_RE = re.compile(
    r"\b(?:(?:asian\s+cup|world\s+cup|asean\s+cup|aff\s+cup|sea\s+games|euro)\s+20[2-3]\d(?:/\d{2,4})?|20[2-3]\d(?:\s*[-/]\s*(?:20)?[2-3]\d)?)\b",
    re.IGNORECASE,
)
_EXPLICIT_ANGLE_OR_DRILL_RE = re.compile(
    r"(?<![a-z0-9])(?:"
    r"sut\s+mu|mu\s+ban\s+chan|ky\s+thuat\s+|luat\s+|chon\s+(?:vot|giay|day)|phong\s+tranh|hoi\s+chung|"
    r"khoi\s+dong|dinh\s+duong|so\s+sanh|khai\s+thac|thoat\s+pressing|half-space|"
    r"hanh\s+trinh\s+va\s+ban\s+sac|giai\s+dau\s+phong\s+trao|khai\s+truong|uu\s+dai|khuyen\s+mai|"
    r"tom\s+tat\s+dien\s+bien|tuong\s+thuat|5w1h|2-1|3-0|3-1|3-2|16mm|4u|5u|3x3|5x5"
    r")(?![a-z0-9])",
    re.IGNORECASE,
)


def _infer_intent_category(topic_intent: str, normalized_prompt: str, internal_today_context: Optional[Dict[str, Any]]) -> str:
    return {
        "NEXT_FIXTURE": "Chiến thuật & Luật chơi",
        "LAST_RESULT": "Chiến thuật & Luật chơi",
        "FIXTURE_LIST": "Nhịp đập cộng đồng",
        "STANDINGS": "Nhịp đập cộng đồng",
        "HEAD_TO_HEAD": "Chiến thuật & Luật chơi",
        "INJURY_NEWS": "Dinh dưỡng & Thể lực",
        "TRANSFER_NEWS": "Nhịp đập cộng đồng",
        "PLAYER_FORM": "Chiến thuật & Luật chơi",
        "MATCH_RECAP": "Chiến thuật & Luật chơi",
        "TACTICAL_PREVIEW": "Chiến thuật & Luật chơi",
        "CLUB_STORY": "Nhịp đập cộng đồng",
        "GENERAL_EDITORIAL": "Nhịp đập cộng đồng",
        "DAILY_MATCHDAY": (
            "Sự kiện SPORTY"
            if (internal_today_context and internal_today_context.get("has_db_events"))
            else "Nhịp đập cộng đồng"
        ),
        "GEAR_AND_HEALTH": (
            "Dinh dưỡng & Thể lực"
            if any(k in _fold_vn(normalized_prompt) for k in ("khoi dong", "chan thuong", "gian co", "dinh duong", "dien giai", "the luc", "phuc hoi", "achilles", "acl"))
            else "Dụng cụ & Sân bãi"
        ),
        "EVENT_PROMO": "Sự kiện SPORTY",
        "TECHNIQUE_GUIDE": (
            "Chiến thuật & Luật chơi"
            if any(k in _fold_vn(normalized_prompt) for k in ("chien thuat", "luat", "pressing", "so do", "zone defense", "pick and roll", "fiba"))
            else "Cẩm nang kỹ thuật"
        ),
    }.get(topic_intent, "Cẩm nang kỹ thuật")


def _build_suggested_angles(
    *,
    raw_prompt: str,
    normalized_prompt: str,
    topic_intent: str,
    intent_group: str,
    resolved_sport: str,
    slots: Dict[str, Any],
    player_name: Optional[str],
    effective_focus_kw: str,
    inline_match: Optional[Dict[str, Any]],
    mandatory_points: Sequence[str],
    temporal_focus: str = "",
) -> List[Dict[str, str]]:
    """
    Smart Angle Expander 100% CPU (< 1ms):
    Sinh 3-4 gợi ý góc viết cụ thể khi prompt ngắn (<= 5 từ) hoặc mở/chung chung,
    và trả về `[]` khi prompt đã nêu rõ tỷ số, bài tập kỹ thuật, điểm nhấn, hoặc câu hỏi tra cứu.
    """
    if inline_match is not None or intent_group == INTENT_GROUP_LOOKUP or mandatory_points:
        return []
    if topic_intent in ("DAILY_MATCHDAY", "GENERAL_EDITORIAL"):
        return []

    raw_clean = _clean_text(raw_prompt)
    words = raw_clean.split()
    norm_fold = _fold_vn(normalized_prompt)
    if len(words) > 5:
        return []
    if _EXPLICIT_ANGLE_OR_DRILL_RE.search(norm_fold):
        return []

    team = _clean_text(slots.get("team") or "")
    opp = _clean_text(slots.get("opponent") or "")
    comp = _clean_text(slots.get("competition") or "")
    m_yr = _YEAR_MODIFIER_RE.search(normalized_prompt)
    yr_tok = _clean_text(m_yr.group(0)) if m_yr else ""

    if team and opp:
        kw_vs = f"{team} vs {opp}"
        return [
            {
                "id": "matchup_tactics",
                "label": f"📊 Phân tích chiến thuật {kw_vs}",
                "expanded_prompt": f"Nhận định chiến thuật {kw_vs}: đối chiếu sơ đồ vận hành, điểm nóng trung tuyến và khả năng kiểm soát bóng",
                "intent": "TACTICAL_PREVIEW",
                "category": "Chiến thuật & Luật chơi",
                "angle_note": "Phân tích chiến thuật & Đối đầu",
                "seo_keyword": kw_vs,
            },
            {
                "id": "matchup_wings",
                "label": "⚡ Điểm nóng hai biên & Chuyển trạng thái",
                "expanded_prompt": f"Phân tích điểm nóng hai hành lang biên và bài toán chuyển đổi trạng thái trong màn so tài {kw_vs}",
                "intent": "TACTICAL_PREVIEW",
                "category": "Chiến thuật & Luật chơi",
                "angle_note": "Hai biên & Chuyển trạng thái",
                "seo_keyword": kw_vs,
            },
            {
                "id": "matchup_key_factors",
                "label": "🔥 Kịch bản nhập cuộc & Nhân tố đột biến",
                "expanded_prompt": f"Bình luận kịch bản nhập cuộc, thế trận pressing và các nhân tố tạo đột biến trước trận {kw_vs}",
                "intent": "TACTICAL_PREVIEW",
                "category": "Chiến thuật & Luật chơi",
                "angle_note": "Kịch bản nhập cuộc & Đột biến",
                "seo_keyword": kw_vs,
            },
        ]

    if team:
        yr_sfx = f" {yr_tok}" if yr_tok else ""
        cycle_tok = _short_temporal_cycle_phrase(temporal_focus)
        focus_phrase = yr_tok or cycle_tok
        kw_team = (
            _clean_text(effective_focus_kw)
            if (focus_phrase and effective_focus_kw and _fold_vn(team) in _fold_vn(effective_focus_kw))
            else f"{team}{yr_sfx}".strip()
        )
        short_lbl = "ĐTVN" if team == "Đội tuyển Việt Nam" else team
        if focus_phrase:
            slug_tok = re.sub(r"[^a-z0-9]+", "_", _fold_vn(focus_phrase)).strip("_") or "cycle"
            period_label = f"giai đoạn {yr_tok}" if yr_tok else focus_phrase
            is_youth_or_nt = ("việt nam" in team.lower()) or ("u23" in team.lower())
            squad_label = "🌟 Lực lượng trẻ & Thế hệ kế cận" if is_youth_or_nt else "🌟 Điểm nhấn lực lượng & Phong độ"
            squad_angle = "Lực lượng trẻ & Thế hệ kế cận" if is_youth_or_nt else "Điểm nhấn lực lượng & Phong độ"
            squad_prompt = (
                f"{team} {period_label}: cơ hội cho thế hệ cầu thủ trẻ kế cận, sự gắn kết tập thể và động lực đổi mới"
                if is_youth_or_nt
                else f"{team} trong {period_label}: điểm nhấn lực lượng, sự gắn kết tập thể và động lực bứt phá"
            )
            return [
                {
                    "id": f"roadmap_{slug_tok}",
                    "label": f"🎯 Lộ trình & Mục tiêu {focus_phrase}",
                    "expanded_prompt": f"{team} hướng tới {focus_phrase}: lộ trình chuẩn bị, mục tiêu vươn tầm và khát vọng chinh phục thử thách mới",
                    "intent": "CLUB_STORY",
                    "category": "Nhịp đập cộng đồng",
                    "angle_note": f"Lộ trình & Mục tiêu {focus_phrase}",
                    "seo_keyword": kw_team,
                },
                {
                    "id": "youth_generation",
                    "label": squad_label,
                    "expanded_prompt": squad_prompt,
                    "intent": "CLUB_STORY",
                    "category": "Nhịp đập cộng đồng",
                    "angle_note": squad_angle,
                    "seo_keyword": kw_team,
                },
                {
                    "id": "fan_journey",
                    "label": "❤️ Hành trình & Kỳ vọng người hâm mộ",
                    "expanded_prompt": f"Hành trình đồng hành và kỳ vọng của người hâm mộ dành cho {team} trên chặng đường {focus_phrase}",
                    "intent": "CLUB_STORY",
                    "category": "Nhịp đập cộng đồng",
                    "angle_note": "Hành trình & Kỳ vọng người hâm mộ",
                    "seo_keyword": kw_team,
                },
                {
                    "id": "tactical_identity",
                    "label": f"📊 Phân tích lối chơi & Bản sắc {short_lbl}",
                    "expanded_prompt": f"Phân tích bản sắc lối chơi, khả năng chuyển trạng thái và điểm tựa tinh thần của {team} hướng tới {focus_phrase}",
                    "intent": "TACTICAL_PREVIEW",
                    "category": "Chiến thuật & Luật chơi",
                    "angle_note": f"Phân tích lối chơi & Bản sắc {short_lbl}",
                    "seo_keyword": kw_team,
                },
            ]
        return [
            {
                "id": "club_identity",
                "label": f"🎯 Hành trình & Bản sắc {short_lbl}",
                "expanded_prompt": f"Hành trình phát triển, truyền thống sân cỏ và bản sắc đặc trưng của {team}",
                "intent": "CLUB_STORY",
                "category": "Nhịp đập cộng đồng",
                "angle_note": f"Hành trình & Bản sắc {short_lbl}",
                "seo_keyword": kw_team,
            },
            {
                "id": "club_heritage",
                "label": "🏟️ Di sản & Tinh thần sân nhà",
                "expanded_prompt": f"Di sản lịch sử, bầu không khí sân nhà và những biểu tượng làm nên tên tuổi {team}",
                "intent": "CLUB_STORY",
                "category": "Nhịp đập cộng đồng",
                "angle_note": "Di sản & Tinh thần sân nhà",
                "seo_keyword": kw_team,
            },
            {
                "id": "club_fans",
                "label": "❤️ Cảm nhận & Ký ức người hâm mộ",
                "expanded_prompt": f"Vì sao {team} là đội bóng tôi yêu: ký ức khó quên và tình yêu bền bỉ của người hâm mộ",
                "intent": "CLUB_STORY",
                "category": "Nhịp đập cộng đồng",
                "angle_note": "Cảm nhận & Ký ức người hâm mộ",
                "seo_keyword": kw_team,
            },
            {
                "id": "club_tactics",
                "label": f"📊 Phân tích lối chơi & Chiến thuật {short_lbl}",
                "expanded_prompt": f"Phân tích triết lý thi đấu, cách vận hành đội hình và điểm mạnh chiến thuật của {team}",
                "intent": "TACTICAL_PREVIEW",
                "category": "Chiến thuật & Luật chơi",
                "angle_note": f"Phân tích lối chơi & Chiến thuật {short_lbl}",
                "seo_keyword": kw_team,
            },
        ]

    if player_name:
        kw_p = f"{player_name}{f' {yr_tok}' if yr_tok else ''}".strip()
        return [
            {
                "id": "player_portrait",
                "label": f"🌟 Chân dung & Hành trình {player_name}",
                "expanded_prompt": f"Chân dung và hành trình vươn lên đầy bản lĩnh của {player_name} trong màu áo chuyên nghiệp",
                "intent": "CLUB_STORY",
                "category": "Nhịp đập cộng đồng",
                "angle_note": "Chân dung & Hành trình",
                "seo_keyword": kw_p,
            },
            {
                "id": "player_style",
                "label": "⚡ Phong cách thi đấu & Điểm mạnh",
                "expanded_prompt": f"Phân tích phong cách thi đấu, tư duy di chuyển và kỹ năng nổi bật của {player_name}",
                "intent": "TACTICAL_PREVIEW",
                "category": "Chiến thuật & Luật chơi",
                "angle_note": "Phong cách thi đấu",
                "seo_keyword": kw_p,
            },
            {
                "id": "player_lesson",
                "label": "🎯 Bài học rèn luyện cho người chơi",
                "expanded_prompt": f"Những thói quen tập luyện và tinh thần chuyên nghiệp đáng học hỏi từ {player_name}",
                "intent": "TECHNIQUE_GUIDE",
                "category": "Cẩm nang kỹ thuật",
                "angle_note": "Bài học rèn luyện",
                "seo_keyword": kw_p,
            },
        ]

    sp_lbl = comp or (resolved_sport if resolved_sport != "Thể thao chung" else "Thể thao")
    return [
        {
            "id": "sport_technique",
            "label": f"🎯 Kỹ thuật nền tảng {sp_lbl}",
            "expanded_prompt": f"Cẩm nang kỹ thuật {sp_lbl} cơ bản cho người mới: tư thế chuẩn, lỗi thường gặp và bài tập thực hành",
            "intent": "TECHNIQUE_GUIDE",
            "category": "Cẩm nang kỹ thuật",
            "angle_note": "Kỹ thuật nền tảng cho người mới",
            "seo_keyword": f"kỹ thuật {sp_lbl} cho người mới",
        },
        {
            "id": "sport_tactics",
            "label": f"⚡ Chiến thuật & Luật chơi {sp_lbl}",
            "expanded_prompt": f"Chiến thuật thi đấu thực chiến và những điểm luật quan trọng trong {sp_lbl} phong trào",
            "intent": "TECHNIQUE_GUIDE",
            "category": "Chiến thuật & Luật chơi",
            "angle_note": "Chiến thuật & Luật chơi thực chiến",
            "seo_keyword": f"chiến thuật {sp_lbl}",
        },
        {
            "id": "sport_gear",
            "label": f"🛠️ Chọn dụng cụ & Sân bãi {sp_lbl}",
            "expanded_prompt": f"Kinh nghiệm chọn dụng cụ, giày thi đấu và mặt sân {sp_lbl} phù hợp thể trạng người chơi phong trào",
            "intent": "GEAR_AND_HEALTH",
            "category": "Dụng cụ & Sân bãi",
            "angle_note": "Chọn dụng cụ & Mặt sân chuẩn",
            "seo_keyword": f"chọn dụng cụ {sp_lbl}",
        },
        {
            "id": "sport_health",
            "label": "🏃 Khởi động & Phòng tránh chấn thương",
            "expanded_prompt": f"Quy trình khởi động 10 phút, bù điện giải và bảo vệ khớp khi chơi {sp_lbl} cường độ cao",
            "intent": "GEAR_AND_HEALTH",
            "category": "Dinh dưỡng & Thể lực",
            "angle_note": "Khởi động & Phòng tránh chấn thương",
            "seo_keyword": f"khởi động chống chấn thương {sp_lbl}",
        },
    ]


def _is_pro_match_context(
    *,
    normalized_prompt: str,
    team: str,
    opp: str,
    comp: str,
    match_telemetry: Optional[Dict[str, Any]],
) -> bool:
    """Phân biệt trận đấu chuyên nghiệp (Liverpool vs Chelsea...) với trận phủi / nội bộ SPORTY."""
    combined_prompt = _fold_vn(normalized_prompt)
    if any(k in combined_prompt for k in ("san 7", "san 5", "7v7", "5v5", "phong trao", "phui", "sporty", "giao huu doanh nghiep", "fc thu duc")):
        return False

    from app.extensions.sports_entity_normalizer import load_sports_entities_kb

    pro_clubs: Set[str] = set()
    pro_leagues: Set[str] = set()
    for ent in load_sports_entities_kb():
        et = str(ent.get("entity_type") or "").upper()
        cn = _fold_vn(ent.get("canonical_name") or "")
        if not cn:
            continue
        if et == "CLUB":
            pro_clubs.add(cn)
        elif et == "LEAGUE":
            pro_leagues.add(cn)

    mt = match_telemetry or {}
    candidates = [
        _fold_vn(team),
        _fold_vn(opp),
        _fold_vn(mt.get("home_team") or ""),
        _fold_vn(mt.get("away_team") or ""),
    ]
    if any(c and c in pro_clubs for c in candidates):
        return True
    lg_candidates = [_fold_vn(comp), _fold_vn(mt.get("league_name_vi") or mt.get("competition") or "")]
    if any(lc and lc in pro_leagues for lc in lg_candidates):
        return True
    return False


def _short_temporal_cycle_phrase(temporal_focus: str) -> str:
    tf = _clean_text(temporal_focus)
    if not tf:
        return ""
    m_ev = re.search(r"\b(?:SEA\s+Games|World\s+Cup|Asian\s+Cup|ASEAN\s+Cup|Euro)(?:\s+20[2-3]\d)?\b", tf, re.IGNORECASE)
    if m_ev and "Asian Cup 2027" not in tf:
        return m_ev.group(0)
    m_sea = re.search(r"\b20[2-3]\d\s*[-/]\s*(?:20)?[2-3]\d\b", tf)
    if m_sea:
        return f"mùa giải {m_sea.group(0)}"
    if "mùa giải hiện tại" in tf.lower():
        return "mùa giải hiện tại"
    if "mùa giải mới" in tf.lower():
        return "mùa giải mới"
    m_yr = re.search(r"\b(202[6-9]|2030)\b", tf)
    if m_yr:
        return f"giai đoạn {m_yr.group(1)}"
    return ""


def _build_dynamic_h2_outline(
    *,
    topic_intent: str,
    sport_type: str,
    focus_keyword: str,
    mandatory_points: Sequence[str],
    match_telemetry: Optional[Dict[str, Any]],
    allow_score_claims: bool,
    tactical_archetype: str,
    query_slots: Optional[Dict[str, Any]] = None,
    lookup_facts: Optional[Dict[str, Any]] = None,
    player_name: Optional[str] = None,
    editorial_angle: Optional[str] = None,
    temporal_focus: Optional[str] = None,
    normalized_prompt: str = "",
) -> List[str]:
    """
    Sinh dàn ý 4 mục H2 chuẩn (preset `standard`) cho đủ 14 ý định (8 LOOKUP + 6 EDITORIAL).
    Mọi mục H2 đều >= 12 ký tự, bám sát dữ kiện đã xác thực và `mandatory_points`.
    """
    kw = _clean_text(focus_keyword) or sport_type
    mp_focus = _clean_text(mandatory_points[0]) if mandatory_points else ""
    mp_cap = _cap_first(mp_focus)
    slots = query_slots or {}
    lf = lookup_facts or {}
    team = _clean_text(lf.get("team") or slots.get("team") or "")
    opp = _clean_text(lf.get("opponent") or slots.get("opponent") or "")
    comp_raw = _clean_text(lf.get("competition") or slots.get("competition") or "")
    comp_vi = _COMPETITION_VI_DISPLAY.get(comp_raw, comp_raw)
    kickoff_h = _format_kickoff_vn_human(lf.get("kickoff_vn") or (match_telemetry or {}).get("kickoff_vn"))
    subject = _clean_text(player_name or team or comp_vi or kw)

    # ------------------------------------------------------------------
    # 8 LOOKUP intents (4 H2 sections each, aligned with approved plan)
    # ------------------------------------------------------------------
    if topic_intent == "NEXT_FIXTURE":
        t_lbl = team or kw
        o_lbl = opp or "đối thủ sắp tới"
        k_lbl = kickoff_h or "khung giờ dự kiến"
        c_bit = f" ({comp_vi})" if comp_vi else ""
        h2_3 = (
            f"Điểm nóng chiến thuật: {mp_cap}"
            if mp_cap
            else "Điểm nóng chiến thuật cần theo dõi"
        )
        return [
            f"Lịch thi đấu: {t_lbl} gặp {o_lbl} lúc {k_lbl}{c_bit}",
            "Phong độ gần đây và tương quan lực lượng",
            h2_3,
            f"Góc nhìn cho người chơi {sport_type} phong trào SPORTY",
        ]

    if topic_intent == "LAST_RESULT":
        ht = _clean_text((match_telemetry or {}).get("home_team") or lf.get("home_team") or team)
        at = _clean_text((match_telemetry or {}).get("away_team") or lf.get("away_team") or opp)
        hs = (match_telemetry or {}).get("home_score") if match_telemetry else lf.get("home_score")
        as_ = (match_telemetry or {}).get("away_score") if match_telemetry else lf.get("away_score")
        if allow_score_claims and ht and at and hs is not None and as_ is not None:
            c_bit = f" ({comp_vi})" if comp_vi else ""
            h2_1 = f"Kết quả trận gần nhất: {ht} {hs}-{as_} {at}{c_bit}"
        else:
            h2_1 = f"Kết quả thi đấu gần nhất của {team or kw}"
        h2_2 = (
            f"Diễn biến chính và điểm nhấn: {mp_cap}"
            if mp_cap
            else "Diễn biến chính và bước ngoặt quyết định cục diện trận đấu"
        )
        return [
            h2_1,
            h2_2,
            "Điểm nóng chiến thuật và những thông số đáng chú ý sau trận",
            f"Bài học thực chiến cho người chơi {sport_type} phong trào SPORTY",
        ]

    if topic_intent == "FIXTURE_LIST":
        scope_lbl = comp_vi or team or sport_type
        h2_2 = (
            f"Trọng tâm lịch thi đấu: {mp_cap}"
            if mp_cap
            else f"Các cặp đấu tâm điểm và áp lực mật độ thi đấu tại {scope_lbl}"
        )
        return [
            f"Lịch thi đấu {scope_lbl} sắp tới: Mốc giờ và các cặp đấu đáng chú ý",
            h2_2,
            "Điểm nóng chiến thuật đáng chờ đợi trong loạt trận tới",
            f"Gợi ý khung giờ theo dõi và ra sân {sport_type} cùng cộng đồng SPORTY",
        ]

    if topic_intent == "STANDINGS":
        comp_lbl = comp_vi or sport_type
        pos_bit = f" và vị trí {team}" if team else ""
        h2_2 = (
            f"Phân tích bảng điểm: {mp_cap}"
            if mp_cap
            else f"Cuộc đua nhóm đầu và khoảng cách điểm số tại {comp_lbl}"
        )
        return [
            f"Bảng xếp hạng {comp_lbl}: Toàn cảnh cục diện{pos_bit}",
            h2_2,
            "Điểm nóng chiến thuật tạo nên khác biệt trên bảng điểm",
            f"Góc nhìn duy trì phong độ cho người chơi {sport_type} phong trào SPORTY",
        ]

    if topic_intent == "HEAD_TO_HEAD":
        pair_lbl = f"{team} vs {opp}" if (team and opp) else (team or kw)
        h2_2 = (
            f"Điểm nhấn đối đầu: {mp_cap}"
            if mp_cap
            else f"Xu hướng kết quả và yếu tố sân bãi trong các lần chạm trán {pair_lbl}"
        )
        return [
            f"Lịch sử đối đầu {pair_lbl}: Thống kê những lần gặp nhau gần nhất",
            h2_2,
            "Điểm nóng chiến thuật thường định đoạt màn so tài này",
            f"Bài học chuẩn bị tâm lý thi đấu cho người chơi {sport_type} tại SPORTY",
        ]

    if topic_intent == "INJURY_NEWS":
        h2_2 = (
            f"Tác động chuyên môn: {mp_cap}"
            if mp_cap
            else f"Ảnh hưởng đến bài toán nhân sự và cấu trúc đội hình của {team or subject}"
        )
        return [
            f"Cập nhật tình hình chấn thương {subject} theo dữ kiện xác nhận",
            h2_2,
            "Điểm nóng chiến thuật: Phương án xoay tua và lấp khoảng trống",
            f"Bài học phòng ngừa chấn thương cho người chơi {sport_type} phong trào SPORTY",
        ]

    if topic_intent == "TRANSFER_NEWS":
        h2_2 = (
            f"Góc nhìn chuyên môn: {mp_cap}"
            if mp_cap
            else f"Mức độ phù hợp chiến thuật và vai trò dự kiến của {subject}"
        )
        return [
            f"Cập nhật thông tin chuyển nhượng {subject} theo dữ kiện xác nhận",
            h2_2,
            "Điểm nóng chiến thuật và tác động đến chiều sâu đội hình",
            f"Góc nhìn cộng đồng người chơi {sport_type} phong trào tại SPORTY",
        ]

    if topic_intent == "PLAYER_FORM":
        h2_2 = (
            f"Phân tích phong độ: {mp_cap}"
            if mp_cap
            else f"Vai trò chiến thuật và đóng góp nổi bật của {subject} thời gian gần đây"
        )
        return [
            f"Cập nhật phong độ {subject} qua các dữ kiện thực tế gần đây",
            h2_2,
            "Điểm nóng kỹ thuật và thói quen di chuyển tạo nên khác biệt",
            f"Bài học rèn luyện phong độ ổn định cho người chơi {sport_type} tại SPORTY",
        ]

    # ------------------------------------------------------------------
    # 6 EDITORIAL intents (4 H2 sections each; preserves H2[0] & H2[1] cues)
    # ------------------------------------------------------------------
    if topic_intent == "MATCH_RECAP":
        is_pro = _is_pro_match_context(
            normalized_prompt=normalized_prompt or kw,
            team=team,
            opp=opp,
            comp=comp_raw,
            match_telemetry=match_telemetry,
        )
        if allow_score_claims and match_telemetry and match_telemetry.get("home_score") is not None:
            ht = match_telemetry.get("home_team") or "Đội chủ nhà"
            at = match_telemetry.get("away_team") or "Đội khách"
            hs = match_telemetry.get("home_score")
            as_ = match_telemetry.get("away_score")
            h2_2 = (
                f"Phân tích chiến thuật: {mp_cap}"
                if mp_cap
                else f"Giải mã chiến thuật: Chuyển đổi trạng thái và kiểm soát không gian trận {ht} vs {at}"
            )
            h2_4 = (
                f"Ý nghĩa cục diện và chặng đường tiếp theo của {ht} và {at}"
                if is_pro
                else f"Bài học thực chiến cho người chơi {sport_type} phong trào tại SPORTY"
            )
            return [
                f"Diễn biến chính và bước ngoặt trận {ht} {hs}-{as_} {at}",
                h2_2,
                f"Điểm nhấn nhân sự, thông số chuyên môn và hiệu suất dứt điểm trận {ht} vs {at}",
                h2_4,
            ]
        h2_2 = (
            f"Điểm nóng chiến thuật: {mp_cap}"
            if mp_cap
            else "Điểm nóng chiến thuật: Cấu trúc đội hình và khả năng chuyển đổi trạng thái"
        )
        h2_4 = (
            "Ý nghĩa cục diện và những điều rút ra cho chặng đường tiếp theo"
            if is_pro
            else f"Bài học áp dụng thực tế khi ra sân {sport_type} tại SPORTY"
        )
        return [
            f"Bối cảnh đối đầu và bản sắc lối chơi {kw}",
            h2_2,
            "Nhịp độ kiểm soát bóng, áp lực khu trung tuyến và bài toán hai biên",
            h2_4,
        ]

    if topic_intent == "CLUB_STORY":
        subject_lbl = _clean_text(player_name or team or kw)
        angle_cap = _cap_first(editorial_angle or "")
        tf_phrase = _short_temporal_cycle_phrase(temporal_focus or "")
        if tf_phrase:
            h2_1 = f"Bối cảnh và mục tiêu trọng tâm của {subject_lbl} trong {tf_phrase}"
            h2_2 = (
                f"Dấu ấn trọng tâm: {mp_cap}"
                if mp_cap
                else (
                    f"Trọng tâm góc nhìn: {angle_cap}"
                    if angle_cap
                    else f"Lực lượng kế cận, bản sắc lối chơi và điểm tựa của {subject_lbl}"
                )
            )
            h2_3 = f"Sự chuẩn bị, khát vọng bứt phá và kỳ vọng hướng tới {tf_phrase}"
            h2_4 = f"Niềm tin cộng đồng và sức lan tỏa của {subject_lbl} trong lòng người hâm mộ"
        else:
            h2_1 = f"Khởi nguồn, truyền thống và di sản đặc trưng của {subject_lbl}"
            h2_2 = (
                f"Dấu ấn khó quên: {mp_cap}"
                if mp_cap
                else (
                    f"Trọng tâm góc nhìn: {angle_cap}"
                    if angle_cap
                    else f"Bản sắc thi đấu, niềm tự hào sân nhà và những dấu ấn tạo nên {subject_lbl}"
                )
            )
            h2_3 = f"Thế hệ biểu tượng, khát vọng vươn tầm và ký ức gắn bó cùng {subject_lbl}"
            h2_4 = f"Giá trị tinh thần và sức sống bền bỉ của {subject_lbl} trong lòng người hâm mộ"
        return [h2_1, h2_2, h2_3, h2_4]

    if topic_intent == "TACTICAL_PREVIEW":
        is_matchup_ctx = bool(opp) or (" vs " in kw.lower())
        if not is_matchup_ctx and (team or kw):
            club_lbl = team or kw
            h2_1 = f"Bản sắc chiến thuật và lối chơi đặc trưng của {club_lbl}"
            h2_2 = (
                f"Chìa khóa vận hành: {mp_cap}"
                if mp_cap
                else "Điểm nóng khu trung tuyến và bài toán kiểm soát hai hành lang biên"
            )
            h2_3 = "Cấu trúc đội hình, chuyển đổi trạng thái và các nhân tố tạo đột biến"
        else:
            h2_1 = f"Tương quan bản sắc chiến thuật trước màn so tài {kw}"
            h2_2 = (
                f"Chìa khóa trận đấu: {mp_cap}"
                if mp_cap
                else "Điểm nóng khu trung tuyến và bài toán kiểm soát hai hành lang biên"
            )
            h2_3 = "Kịch bản nhập cuộc, chuyển đổi trạng thái và các nhân tố tạo đột biến"
        return [
            h2_1,
            h2_2,
            h2_3,
            f"Góc nhìn ứng dụng cho người chơi {sport_type} phong trào trên sân SPORTY",
        ]

    if topic_intent == "GENERAL_EDITORIAL":
        topic_lbl = kw or _clean_text(normalized_prompt) or sport_type
        angle_cap = _cap_first(editorial_angle or "")
        h2_2 = (
            f"Trọng tâm góc nhìn: {mp_cap}"
            if mp_cap
            else (
                f"Điểm nhấn nổi bật: {angle_cap}"
                if angle_cap
                else f"Những khía cạnh đáng chú ý và dấu ấn phát triển của {topic_lbl}"
            )
        )
        return [
            f"Tổng quan bối cảnh và cột mốc phát triển của {topic_lbl}",
            h2_2,
            f"Tác động thực tiễn và giá trị lan tỏa từ {topic_lbl}",
            f"Góc nhìn kết nối cộng đồng và triển vọng của {topic_lbl}",
        ]

    if topic_intent == "DAILY_MATCHDAY":
        return [
            f"Toàn cảnh nhịp đập {sport_type} hôm nay và điểm nhấn nổi bật",
            "Lịch giải đấu, sàn cáp kèo và khung giờ ra sân đẹp hôm nay tại SPORTY",
            f"Lưu ý mặt sân, nhịp thi đấu và cách chọn kèo {sport_type} phù hợp trong ngày",
            f"Kế hoạch chuẩn bị thể lực và đặt sân {sport_type} tối ưu trong ngày",
        ]

    if topic_intent == "GEAR_AND_HEALTH":
        h2_2 = (
            f"Lưu ý chuyên sâu: {mp_cap}"
            if mp_cap
            else f"Những sai lầm phổ biến gây quá tải khớp và cách phòng tránh trong {sport_type}"
        )
        return [
            f"Thông số kỹ thuật chuẩn cho chủ đề {kw}",
            h2_2,
            f"Cách đối chiếu thông số với thể trạng và trình độ người chơi {sport_type}",
            f"Quy trình khởi động và lựa chọn trang bị an toàn khi ra sân {sport_type} tại SPORTY",
        ]

    if topic_intent == "EVENT_PROMO":
        return [
            f"Toàn cảnh 5W1H sự kiện và điểm nhấn nổi bật: {kw}",
            "Thể thức thi đấu, ưu đãi áp dụng và mốc thời gian quan trọng",
            "Không khí cộng đồng, tiêu chuẩn sân bãi và quyền lợi người tham gia",
            "Hướng dẫn đăng ký giữ suất và chuẩn bị phong độ trước giờ G tại SPORTY",
        ]

    # TECHNIQUE_GUIDE
    h2_2 = (
        f"Trọng tâm thực chiến: {mp_cap}"
        if mp_cap
        else f"Các lỗi thường gặp của người chơi {sport_type} phong trào và cách khắc phục"
    )
    return [
        f"Nguyên lý cốt lõi và thông số chuẩn của {kw}",
        h2_2,
        f"Bài tập mô phỏng từng bước giúp tạo phản xạ ổn định trong {sport_type}",
        f"Lộ trình áp dụng ngay trên sân để nâng trình {sport_type} cùng cộng đồng SPORTY",
    ]


def _extract_target_teams(normalized_prompt: str, seo_plan: Dict[str, Any]) -> List[str]:
    teams: List[str] = []
    from app.extensions.sports_entity_normalizer import load_sports_entities_kb

    club_names = {
        str(e.get("canonical_name"))
        for e in load_sports_entities_kb()
        if str(e.get("entity_type") or "").upper() == "CLUB"
    }
    for ent_name in (seo_plan.get("matched_entities") or []):
        if ent_name in club_names and ent_name not in teams:
            teams.append(ent_name)
    if len(teams) >= 2:
        return teams[:2]

    m = _MATCHUP_EXTRACT_RE.search(normalized_prompt)
    if m:
        for grp in (m.group(1), m.group(2)):
            cand = _clean_text(grp).strip(" ,;:-–|")
            if cand and cand not in teams:
                teams.append(cand)
    return teams[:2]


def _format_score_summary(match_telemetry: Optional[Dict[str, Any]], allow_score_claims: bool) -> str:
    if not allow_score_claims or not isinstance(match_telemetry, dict):
        return ""
    ht = _clean_text(match_telemetry.get("home_team"))
    at = _clean_text(match_telemetry.get("away_team"))
    hs = match_telemetry.get("home_score")
    as_ = match_telemetry.get("away_score")
    if not ht or not at or hs is None or as_ is None:
        return ""
    base = f"{ht} {hs}-{as_} {at}"
    events = match_telemetry.get("timeline_events") or match_telemetry.get("key_events") or []
    ev_bits: List[str] = []
    for ev in events[:5]:
        if not isinstance(ev, dict):
            continue
        p = _clean_text(ev.get("player_name") or ev.get("player"))
        md = _clean_text(ev.get("minute_display") or (f"{ev.get('minute')}'" if ev.get("minute") else ""))
        kind = str(ev.get("event_kind") or "GOAL").upper()
        suffix = (
            " (pen)"
            if kind == "PENALTY_GOAL"
            else (" (OG)" if kind == "OWN_GOAL" else (" (thẻ đỏ)" if kind == "RED_CARD" else ""))
        )
        if p and md:
            ev_bits.append(f"{p} {md}{suffix}")
    if ev_bits:
        return f"{base} ({', '.join(ev_bits)})"
    return base


def _build_match_telemetry_facts(match_telemetry: Dict[str, Any], allow_score_claims: bool) -> List[str]:
    facts: List[str] = []
    ht = _clean_text(match_telemetry.get("home_team"))
    at = _clean_text(match_telemetry.get("away_team"))
    hs = match_telemetry.get("home_score")
    as_ = match_telemetry.get("away_score")
    lg = _clean_text(match_telemetry.get("league_name_vi") or match_telemetry.get("competition"))
    kickoff = _format_kickoff_vn_human(match_telemetry.get("kickoff_vn"))
    venue = _clean_text(match_telemetry.get("venue_name") or match_telemetry.get("venue"))

    if allow_score_claims and ht and at and hs is not None and as_ is not None:
        lg_bit = f" ({lg})" if lg else ""
        ht_bit = f", hiệp 1: {match_telemetry['halftime_score']}" if match_telemetry.get("halftime_score") else ""
        facts.append(f"Kết quả xác thực trận đấu{lg_bit}: {ht} {hs}-{as_} {at}{ht_bit}.")
    elif ht and at and kickoff:
        lg_bit = f" ({lg})" if lg else ""
        facts.append(f"Lịch thi đấu xác thực{lg_bit}: {ht} vs {at} lúc {kickoff} (giờ Việt Nam).")

    if venue:
        facts.append(f"Địa điểm thi đấu: sân vận động {venue}.")

    events = match_telemetry.get("timeline_events") or match_telemetry.get("key_events") or []
    if allow_score_claims and events:
        ev_strs: List[str] = []
        for ev in events[:8]:
            if not isinstance(ev, dict):
                continue
            p = _clean_text(ev.get("player_name") or ev.get("player"))
            md = _clean_text(ev.get("minute_display") or (f"{ev.get('minute')}'" if ev.get("minute") else ""))
            tn = _clean_text(ev.get("team_name"))
            kind = str(ev.get("event_kind") or "GOAL").upper()
            kind_lbl = {
                "PENALTY_GOAL": "phạt đền",
                "OWN_GOAL": "phản lưới",
                "RED_CARD": "thẻ đỏ",
            }.get(kind, "")
            meta_parts = [x for x in (tn, kind_lbl) if x]
            meta_txt = f" [{', '.join(meta_parts)}]" if meta_parts else ""
            if p and md:
                ev_strs.append(f"{p} {md}{meta_txt}")
        if ev_strs:
            facts.append(f"Diễn biến mốc phút xác thực: {', '.join(ev_strs)}.")

    stats = match_telemetry.get("team_stats") if isinstance(match_telemetry.get("team_stats"), dict) else {}
    if stats.get("home_possession_pct") is not None and stats.get("away_possession_pct") is not None:
        facts.append(
            f"Tỷ lệ kiểm soát bóng: {ht} {stats['home_possession_pct']}% – {at} {stats['away_possession_pct']}%."
        )
    if stats.get("home_total_shots") is not None and stats.get("away_total_shots") is not None:
        sot_note = ""
        if stats.get("home_shots_on_target") is not None and stats.get("away_shots_on_target") is not None:
            sot_note = f" (trúng đích {stats['home_shots_on_target']}–{stats['away_shots_on_target']})"
        facts.append(
            f"Số cú sút: {ht} {stats['home_total_shots']} – {at} {stats['away_total_shots']}{sot_note}."
        )
    if stats.get("home_corners") is not None and stats.get("away_corners") is not None:
        facts.append(f"Phạt góc: {ht} {stats['home_corners']} – {at} {stats['away_corners']}.")

    extra_matches = match_telemetry.get("matches") or []
    if isinstance(extra_matches, list) and len(extra_matches) > 1:
        fixture_bits: List[str] = []
        for m in extra_matches[:5]:
            if not isinstance(m, dict):
                continue
            mh, ma = _clean_text(m.get("home_team")), _clean_text(m.get("away_team"))
            if not mh or not ma:
                continue
            if m.get("home_score") is not None and m.get("away_score") is not None:
                fixture_bits.append(f"{mh} {m['home_score']}-{m['away_score']} {ma}")
            elif m.get("kickoff_vn"):
                fixture_bits.append(f"{mh} vs {ma} ({_format_kickoff_vn_human(m['kickoff_vn'])})")
        if fixture_bits:
            facts.append(f"Các trận cầu đáng chú ý trong khung ngày thi đấu: {'; '.join(fixture_bits)}.")

    return [_scrub_external_urls(f) for f in facts if _scrub_external_urls(f)]


def _opponent_from_fixture(fixture: Dict[str, Any], team: Optional[str]) -> str:
    ht = _clean_text(fixture.get("home_team"))
    at = _clean_text(fixture.get("away_team"))
    if not team:
        return at or ht
    tf = _fold_vn(team)
    htf, atf = _fold_vn(ht), _fold_vn(at)
    if tf and (tf == htf or tf in htf or htf in tf):
        return at
    if tf and (tf == atf or tf in atf or atf in tf):
        return ht
    return at or ht


def _fixture_to_telemetry_safe(store: Any, fixture: Dict[str, Any]) -> Dict[str, Any]:
    if store is not None and hasattr(store, "fixture_to_match_telemetry"):
        try:
            tel = store.fixture_to_match_telemetry(fixture)
            if isinstance(tel, dict):
                return tel
        except Exception as exc:
            logger.debug("[EditorialContextResolver] fixture_to_match_telemetry error: %s", exc)
    events = list(fixture.get("key_events") or fixture.get("timeline_events") or [])
    return {
        "home_team": _clean_text(fixture.get("home_team")),
        "away_team": _clean_text(fixture.get("away_team")),
        "home_score": _safe_int(fixture.get("home_score")),
        "away_score": _safe_int(fixture.get("away_score")),
        "timeline_events": events,
        "key_events": events,
        "team_stats": dict(fixture.get("team_stats") or {}) if isinstance(fixture.get("team_stats"), dict) else {},
        "league_name_vi": _clean_text(fixture.get("competition")),
        "kickoff_vn": _clean_text(fixture.get("kickoff_vn")),
        "venue_name": _clean_text(fixture.get("venue")),
        "match_status": str(fixture.get("status") or "UPCOMING").upper(),
    }


def _resolve_lookup_context(
    *,
    topic_intent: str,
    slots: Dict[str, Any],
    player_name: Optional[str],
    sport_type: str,
    manual_facts: Dict[str, Any],
    user_locked_list: List[str],
) -> Dict[str, Any]:
    """
    Tra cứu dữ kiện cho 8 ý định LOOKUP từ `sports_fixtures_store` (Contract A) + hợp nhất `manual_facts`,
    đồng thời chạy Answerability Gate tính `required_facts`, `missing_facts`, `answerable`,
    `data_freshness`, `freshness_warning`, `suggested_actions`, và `lookup_fact_lines`.
    """
    store = _get_fixtures_store_safe()
    team = _clean_text(manual_facts.get("team") or slots.get("team") or "")
    opp_slot = _clean_text(slots.get("opponent") or "")
    comp_slot = _clean_text(slots.get("competition") or "")

    sync_status: Dict[str, Any] = {}
    if store is not None and hasattr(store, "get_sync_status"):
        try:
            sync_status = store.get_sync_status() or {}
        except Exception as exc:
            logger.debug("[EditorialContextResolver] get_sync_status error: %s", exc)

    last_sync_at: Optional[str] = _clean_text(sync_status.get("last_sync_at")) or None
    is_stale_default, age_hours_default = _compute_freshness_state(
        last_sync_at,
        explicit_is_stale=sync_status.get("is_stale") if isinstance(sync_status.get("is_stale"), bool) else None,
    )

    lookup_facts: Dict[str, Any] = {
        "team": team or None,
        "opponent": opp_slot or None,
        "competition": comp_slot or None,
    }
    lookup_fact_lines: List[str] = []
    manual_locked_lines: List[str] = []
    match_telemetry: Optional[Dict[str, Any]] = None
    allow_score_claims = False
    resolution_source = "LOCAL_OFFLINE_KB"

    record_synced_at: Optional[str] = None
    record_is_stale: Optional[bool] = None
    used_manual = False

    # Collect admin notes/facts from manual_facts + explicit locked_facts
    manual_notes_list: List[str] = []
    for k in ("admin_supplied_facts", "facts", "notes"):
        val = manual_facts.get(k)
        if isinstance(val, str) and val.strip():
            manual_notes_list.extend(_parse_locked_facts_list(val))
        elif isinstance(val, list):
            for item in val:
                s = _clean_text(item)
                if s:
                    manual_notes_list.append(s)

    # ------------------------------------------------------------------
    # Resolve by specific LOOKUP intent
    # ------------------------------------------------------------------
    if topic_intent == "NEXT_FIXTURE":
        fixture: Optional[Dict[str, Any]] = None
        recent_matches: List[Dict[str, Any]] = []
        if store is not None and team:
            try:
                fixture = store.get_next_fixture(team, sport_type=sport_type)
            except Exception as exc:
                logger.debug("[EditorialContextResolver] get_next_fixture error: %s", exc)
            try:
                recent_matches = store.get_fixtures(team=team, status="FINISHED", limit=5) or []
            except Exception:
                recent_matches = []

        opponent = _clean_text(manual_facts.get("opponent") or "")
        kickoff_vn = _clean_text(manual_facts.get("kickoff_vn") or "")
        competition = _clean_text(manual_facts.get("competition") or "")
        venue = _clean_text(manual_facts.get("venue") or "")
        home_team = _clean_text(manual_facts.get("home_team") or "")
        away_team = _clean_text(manual_facts.get("away_team") or "")

        if fixture is not None:
            resolution_source = "LOCAL_FIXTURES_STORE"
            record_synced_at = _clean_text(fixture.get("synced_at")) or last_sync_at
            record_is_stale = fixture.get("is_stale") if isinstance(fixture.get("is_stale"), bool) else None
            if not opponent:
                opponent = _opponent_from_fixture(fixture, team)
            if not kickoff_vn:
                kickoff_vn = _clean_text(fixture.get("kickoff_vn"))
            if not competition:
                competition = _clean_text(fixture.get("competition"))
            if not venue:
                venue = _clean_text(fixture.get("venue"))
            if not home_team:
                home_team = _clean_text(fixture.get("home_team"))
            if not away_team:
                away_team = _clean_text(fixture.get("away_team"))
            match_telemetry = _fixture_to_telemetry_safe(store, fixture)
            allow_score_claims = False  # UPCOMING match must never fabricate scores

        if any(manual_facts.get(k) for k in ("opponent", "kickoff_vn", "competition", "venue", "home_team", "away_team")):
            used_manual = True
            if fixture is None:
                resolution_source = "ADMIN_MANUAL_FACTS"
                ht_m = home_team or team or "Đội chủ nhà"
                at_m = away_team or opponent or ""
                if ht_m and at_m:
                    match_telemetry = {
                        "home_team": ht_m,
                        "away_team": at_m,
                        "home_score": None,
                        "away_score": None,
                        "timeline_events": [],
                        "key_events": [],
                        "team_stats": {},
                        "league_name_vi": competition or comp_slot,
                        "kickoff_vn": kickoff_vn,
                        "venue_name": venue,
                        "match_status": "UPCOMING",
                    }

        if not competition:
            competition = comp_slot

        lookup_facts.update({
            "team": team or home_team or None,
            "opponent": opponent or None,
            "kickoff_vn": kickoff_vn or None,
            "kickoff_vn_human": _format_kickoff_vn_human(kickoff_vn) or None,
            "competition": competition or None,
            "venue": venue or None,
            "home_team": home_team or None,
            "away_team": away_team or None,
            "fixture": fixture,
            "recent_matches": recent_matches[:5],
            "manual_notes": manual_notes_list,
        })

        # Build explicit verified lookup fact lines
        t_disp = team or home_team
        if t_disp and opponent:
            k_h = _format_kickoff_vn_human(kickoff_vn)
            c_bit = f" thuộc giải {competition}" if competition else ""
            k_bit = f" vào lúc {k_h} (giờ Việt Nam)" if k_h else ""
            v_bit = f" tại sân {venue}" if venue else ""
            line = f"Lịch thi đấu trận tiếp theo xác thực: {t_disp} sẽ gặp {opponent}{c_bit}{k_bit}{v_bit}."
            lookup_fact_lines.append(line)
            if used_manual:
                manual_locked_lines.append(line)
        if recent_matches:
            rec_bits: List[str] = []
            for rm in recent_matches[:5]:
                rh, ra = _clean_text(rm.get("home_team")), _clean_text(rm.get("away_team"))
                rhs, ras = rm.get("home_score"), rm.get("away_score")
                if rh and ra and rhs is not None and ras is not None:
                    rec_bits.append(f"{rh} {rhs}-{ras} {ra}")
            if rec_bits:
                lookup_fact_lines.append(f"Phong độ gần đây của {t_disp} (từ kho dữ liệu): {'; '.join(rec_bits)}.")

    elif topic_intent == "LAST_RESULT":
        fixture = None
        if store is not None and team:
            try:
                fixture = store.get_last_result(team, sport_type=sport_type)
            except Exception as exc:
                logger.debug("[EditorialContextResolver] get_last_result error: %s", exc)

        opponent = _clean_text(manual_facts.get("opponent") or opp_slot or "")
        home_team = _clean_text(manual_facts.get("home_team") or "")
        away_team = _clean_text(manual_facts.get("away_team") or "")
        home_score = _safe_int(manual_facts.get("home_score"))
        away_score = _safe_int(manual_facts.get("away_score"))
        competition = _clean_text(manual_facts.get("competition") or comp_slot or "")
        kickoff_vn = _clean_text(manual_facts.get("kickoff_vn") or "")
        venue = _clean_text(manual_facts.get("venue") or "")

        if fixture is not None:
            resolution_source = "LOCAL_FIXTURES_STORE"
            record_synced_at = _clean_text(fixture.get("synced_at")) or last_sync_at
            record_is_stale = fixture.get("is_stale") if isinstance(fixture.get("is_stale"), bool) else None
            if not opponent:
                opponent = _opponent_from_fixture(fixture, team)
            if not home_team:
                home_team = _clean_text(fixture.get("home_team"))
            if not away_team:
                away_team = _clean_text(fixture.get("away_team"))
            if home_score is None:
                home_score = _safe_int(fixture.get("home_score"))
            if away_score is None:
                away_score = _safe_int(fixture.get("away_score"))
            if not competition:
                competition = _clean_text(fixture.get("competition"))
            if not kickoff_vn:
                kickoff_vn = _clean_text(fixture.get("kickoff_vn"))
            if not venue:
                venue = _clean_text(fixture.get("venue"))
            # Contract (B): LAST_RESULT with a FINISHED fixture => allow_score_claims=True & match_telemetry filled
            if str(fixture.get("status") or "").upper() == "FINISHED" and home_score is not None and away_score is not None:
                match_telemetry = _fixture_to_telemetry_safe(store, fixture)
                allow_score_claims = True

        if any(manual_facts.get(k) is not None for k in ("opponent", "home_score", "away_score", "home_team", "away_team")):
            used_manual = True
            if fixture is None:
                resolution_source = "ADMIN_MANUAL_FACTS"
            ht_m = home_team or team
            at_m = away_team or opponent
            if ht_m and at_m and home_score is not None and away_score is not None:
                match_telemetry = {
                    "home_team": ht_m,
                    "away_team": at_m,
                    "home_score": home_score,
                    "away_score": away_score,
                    "timeline_events": list(manual_facts.get("key_events") or []),
                    "key_events": list(manual_facts.get("key_events") or []),
                    "team_stats": dict(manual_facts.get("team_stats") or {}) if isinstance(manual_facts.get("team_stats"), dict) else {},
                    "league_name_vi": competition,
                    "kickoff_vn": kickoff_vn,
                    "venue_name": venue,
                    "match_status": "FINISHED",
                }
                allow_score_claims = True

        lookup_facts.update({
            "team": team or home_team or None,
            "opponent": opponent or None,
            "home_team": home_team or None,
            "away_team": away_team or None,
            "home_score": home_score,
            "away_score": away_score,
            "competition": competition or None,
            "kickoff_vn": kickoff_vn or None,
            "venue": venue or None,
            "fixture": fixture,
            "manual_notes": manual_notes_list,
        })

        if (home_team or team) and (away_team or opponent) and home_score is not None and away_score is not None:
            ht_d = home_team or team
            at_d = away_team or opponent
            c_bit = f" ({competition})" if competition else ""
            line = f"Kết quả trận gần nhất xác thực{c_bit}: {ht_d} {home_score}-{away_score} {at_d}."
            lookup_fact_lines.append(line)
            if used_manual:
                manual_locked_lines.append(line)

    elif topic_intent == "FIXTURE_LIST":
        fixtures: List[Dict[str, Any]] = []
        if store is not None:
            try:
                fixtures = store.get_fixtures(
                    team=team or None,
                    competition=comp_slot or None,
                    status="UPCOMING",
                    limit=15,
                ) or []
            except Exception as exc:
                logger.debug("[EditorialContextResolver] get_fixtures error: %s", exc)

        if fixtures:
            resolution_source = "LOCAL_FIXTURES_STORE"
            record_synced_at = _clean_text(fixtures[0].get("synced_at")) or last_sync_at
            record_is_stale = fixtures[0].get("is_stale") if isinstance(fixtures[0].get("is_stale"), bool) else None

        # Merge manual_facts fixtures or single manual fixture entry
        manual_fx = manual_facts.get("fixtures")
        if isinstance(manual_fx, list) and manual_fx:
            used_manual = True
            if not fixtures:
                resolution_source = "ADMIN_MANUAL_FACTS"
            for item in manual_fx:
                if isinstance(item, dict):
                    fixtures.append(item)
                elif isinstance(item, str) and item.strip():
                    manual_notes_list.append(item.strip())
        elif isinstance(manual_fx, str) and manual_fx.strip():
            used_manual = True
            if not fixtures:
                resolution_source = "ADMIN_MANUAL_FACTS"
            manual_notes_list.extend(_parse_locked_facts_list(manual_fx))
        elif manual_facts.get("opponent") and manual_facts.get("kickoff_vn"):
            used_manual = True
            if not fixtures:
                resolution_source = "ADMIN_MANUAL_FACTS"
            fixtures.append({
                "competition": _clean_text(manual_facts.get("competition") or comp_slot or sport_type),
                "home_team": _clean_text(manual_facts.get("home_team") or team or ""),
                "away_team": _clean_text(manual_facts.get("away_team") or manual_facts.get("opponent") or ""),
                "kickoff_vn": _clean_text(manual_facts.get("kickoff_vn")),
                "venue": _clean_text(manual_facts.get("venue") or ""),
                "status": "UPCOMING",
                "data_source": "ADMIN_MANUAL",
            })

        lookup_facts.update({
            "team": team or None,
            "competition": _clean_text(manual_facts.get("competition") or comp_slot) or None,
            "fixtures": fixtures[:15],
            "fixtures_count": len(fixtures),
            "manual_notes": manual_notes_list,
        })

        for fx in fixtures[:8]:
            if not isinstance(fx, dict):
                continue
            ht, at = _clean_text(fx.get("home_team")), _clean_text(fx.get("away_team"))
            ko = _format_kickoff_vn_human(fx.get("kickoff_vn"))
            cp = _clean_text(fx.get("competition"))
            if ht and at:
                c_bit = f" ({cp})" if cp else ""
                k_bit = f" – {ko}" if ko else ""
                lookup_fact_lines.append(f"Lịch thi đấu{c_bit}: {ht} vs {at}{k_bit}.")

    elif topic_intent == "STANDINGS":
        standings_obj: Optional[Dict[str, Any]] = None
        rows: List[Dict[str, Any]] = []
        comp_target = _clean_text(manual_facts.get("competition") or comp_slot)
        if store is not None and comp_target:
            try:
                standings_obj = store.get_standings(comp_target)
            except Exception as exc:
                logger.debug("[EditorialContextResolver] get_standings error: %s", exc)

        if isinstance(standings_obj, dict) and standings_obj.get("rows"):
            rows = list(standings_obj.get("rows") or [])
            resolution_source = "LOCAL_FIXTURES_STORE"
            record_synced_at = _clean_text(standings_obj.get("synced_at")) or last_sync_at
            record_is_stale = standings_obj.get("is_stale") if isinstance(standings_obj.get("is_stale"), bool) else None
            if not comp_target:
                comp_target = _clean_text(standings_obj.get("competition"))

        manual_rows = manual_facts.get("standings_rows")
        if isinstance(manual_rows, list) and manual_rows:
            used_manual = True
            if not rows:
                resolution_source = "ADMIN_MANUAL_FACTS"
            rows = list(manual_rows)
        elif isinstance(manual_rows, str) and manual_rows.strip():
            used_manual = True
            if not rows:
                resolution_source = "ADMIN_MANUAL_FACTS"
            manual_notes_list.extend(_parse_locked_facts_list(manual_rows))

        team_standing: Optional[Dict[str, Any]] = None
        if team and rows:
            tf = _fold_vn(team)
            for r in rows:
                if not isinstance(r, dict):
                    continue
                rtf = _fold_vn(r.get("team") or "")
                if rtf and (rtf == tf or tf in rtf or rtf in tf):
                    team_standing = r
                    break

        lookup_facts.update({
            "team": team or None,
            "competition": comp_target or None,
            "season": _clean_text((standings_obj or {}).get("season")) or None,
            "standings_rows": rows[:20],
            "team_standing": team_standing,
            "manual_notes": manual_notes_list,
        })

        if team_standing:
            lookup_fact_lines.append(
                f"Vị trí hiện tại của {team_standing.get('team') or team} tại {comp_target or 'giải đấu'}: "
                f"hạng {team_standing.get('rank')} với {team_standing.get('points')} điểm "
                f"sau {team_standing.get('played')} trận (thắng {team_standing.get('won')}, "
                f"hòa {team_standing.get('drawn')}, thua {team_standing.get('lost')}, hiệu số {team_standing.get('goal_diff')})."
            )
        if rows:
            top_bits = [
                f"#{r.get('rank')} {r.get('team')} ({r.get('points')}đ)"
                for r in rows[:6]
                if isinstance(r, dict) and r.get("team")
            ]
            if top_bits:
                lookup_fact_lines.append(
                    f"Nhóm đầu bảng xếp hạng {comp_target or sport_type}: {', '.join(top_bits)}."
                )

    elif topic_intent == "HEAD_TO_HEAD":
        opp_target = _clean_text(manual_facts.get("opponent") or opp_slot)
        h2h_matches: List[Dict[str, Any]] = []
        if store is not None and team and opp_target:
            try:
                h2h_matches = store.get_head_to_head(team, opp_target, limit=5) or []
            except Exception as exc:
                logger.debug("[EditorialContextResolver] get_head_to_head error: %s", exc)

        if h2h_matches:
            resolution_source = "LOCAL_FIXTURES_STORE"
            record_synced_at = _clean_text(h2h_matches[0].get("synced_at")) or last_sync_at
            record_is_stale = h2h_matches[0].get("is_stale") if isinstance(h2h_matches[0].get("is_stale"), bool) else None

        manual_h2h = manual_facts.get("h2h_matches")
        if isinstance(manual_h2h, list) and manual_h2h:
            used_manual = True
            if not h2h_matches:
                resolution_source = "ADMIN_MANUAL_FACTS"
            h2h_matches = list(manual_h2h)
        elif isinstance(manual_h2h, str) and manual_h2h.strip():
            used_manual = True
            if not h2h_matches:
                resolution_source = "ADMIN_MANUAL_FACTS"
            manual_notes_list.extend(_parse_locked_facts_list(manual_h2h))

        team_wins = opp_wins = draws = 0
        finished_count = 0
        for hm in h2h_matches:
            if not isinstance(hm, dict):
                continue
            hs_m, as_m = _safe_int(hm.get("home_score")), _safe_int(hm.get("away_score"))
            ht_m, at_m = _clean_text(hm.get("home_team")), _clean_text(hm.get("away_team"))
            if hs_m is not None and as_m is not None and ht_m and at_m:
                finished_count += 1
                if hs_m == as_m:
                    draws += 1
                else:
                    winner_f = _fold_vn(ht_m if hs_m > as_m else at_m)
                    if team and _fold_vn(team) in winner_f:
                        team_wins += 1
                    else:
                        opp_wins += 1
                ko_bit = f" ({_format_kickoff_vn_human(hm.get('kickoff_vn'))})" if hm.get("kickoff_vn") else ""
                lookup_fact_lines.append(f"Đối đầu gần đây{ko_bit}: {ht_m} {hs_m}-{as_m} {at_m}.")

        if finished_count > 0:
            allow_score_claims = True
            if team and opp_target:
                lookup_fact_lines.insert(
                    0,
                    f"Thống kê {finished_count} lần đối đầu gần nhất giữa {team} và {opp_target}: "
                    f"{team} thắng {team_wins}, {opp_target} thắng {opp_wins}, hòa {draws}.",
                )

        lookup_facts.update({
            "team": team or None,
            "opponent": opp_target or None,
            "h2h_matches": h2h_matches[:5],
            "summary": {
                "total": finished_count,
                "team_wins": team_wins,
                "opponent_wins": opp_wins,
                "draws": draws,
            },
            "manual_notes": manual_notes_list,
        })

    else:
        # INJURY_NEWS | TRANSFER_NEWS | PLAYER_FORM — admin-supplied facts only (no external auto-sync)
        extra_manual_bits: List[str] = []
        for k, v in manual_facts.items():
            if k in ("admin_supplied_facts", "facts", "notes", "team", "opponent", "competition"):
                continue
            if isinstance(v, str) and v.strip():
                extra_manual_bits.append(f"{k}: {v.strip()}")
        supplied = list(dict.fromkeys(manual_notes_list + extra_manual_bits + user_locked_list))
        if supplied:
            used_manual = True
            resolution_source = "ADMIN_MANUAL_FACTS"
            for sf in supplied:
                lookup_fact_lines.append(sf)
                manual_locked_lines.append(sf)
        lookup_facts.update({
            "team": team or None,
            "opponent": opp_slot or None,
            "player": player_name,
            "admin_supplied_facts": supplied,
        })

    # Always lock explicit manual notes provided alongside fixture/standings lookups
    for mn in manual_notes_list:
        if mn not in lookup_fact_lines:
            lookup_fact_lines.append(mn)
        if mn not in manual_locked_lines:
            manual_locked_lines.append(mn)
        used_manual = True

    # ------------------------------------------------------------------
    # Answerability Gate
    # ------------------------------------------------------------------
    required_facts = list(REQUIRED_FACTS.get(topic_intent, []))
    missing_facts: List[str] = []

    for req in required_facts:
        if req == "opponent":
            if not _clean_text(lookup_facts.get("opponent")):
                missing_facts.append("opponent")
        elif req == "kickoff_vn":
            if not _clean_text(lookup_facts.get("kickoff_vn")):
                missing_facts.append("kickoff_vn")
        elif req == "competition":
            if not _clean_text(lookup_facts.get("competition")):
                missing_facts.append("competition")
        elif req == "home_score":
            if lookup_facts.get("home_score") is None:
                missing_facts.append("home_score")
        elif req == "away_score":
            if lookup_facts.get("away_score") is None:
                missing_facts.append("away_score")
        elif req == "fixtures":
            if not (lookup_facts.get("fixtures") or manual_notes_list):
                missing_facts.append("fixtures")
        elif req == "standings_rows":
            if not (lookup_facts.get("standings_rows") or manual_notes_list):
                missing_facts.append("standings_rows")
        elif req == "h2h_matches":
            if not (lookup_facts.get("h2h_matches") or manual_notes_list):
                missing_facts.append("h2h_matches")
        elif req == "admin_supplied_facts":
            if not (lookup_facts.get("admin_supplied_facts")):
                missing_facts.append("admin_supplied_facts")

    answerable = len(missing_facts) == 0

    if answerable:
        suggested_actions: List[str] = []
    elif topic_intent in ("INJURY_NEWS", "TRANSFER_NEWS", "PLAYER_FORM"):
        suggested_actions = ["MANUAL_FACTS", "FALLBACK_TACTICAL"]
    else:
        suggested_actions = ["SYNC_FIXTURES", "MANUAL_FACTS", "FALLBACK_TACTICAL"]

    # Compute freshness metadata & >24h UPCOMING warning
    eff_synced_at = record_synced_at or last_sync_at
    if used_manual and resolution_source == "ADMIN_MANUAL_FACTS":
        eff_is_stale = False
        eff_age_h = 0.0
    else:
        eff_is_stale, eff_age_h = _compute_freshness_state(
            eff_synced_at,
            explicit_is_stale=record_is_stale if record_is_stale is not None else is_stale_default,
        )

    freshness_warning: Optional[str] = None
    is_upcoming_q = (
        str(slots.get("time_scope") or "").upper() == "UPCOMING"
        or topic_intent in ("NEXT_FIXTURE", "FIXTURE_LIST", "STANDINGS")
    )
    if answerable and eff_is_stale and is_upcoming_q and resolution_source != "ADMIN_MANUAL_FACTS":
        sync_lbl = _format_kickoff_vn_human(eff_synced_at) if eff_synced_at else "chưa ghi nhận"
        freshness_warning = (
            f"Dữ liệu lịch thi đấu được đồng bộ lần cuối lúc {sync_lbl} (đã quá 24 giờ) — "
            f"nên bấm Đồng bộ ngay để đảm bảo giờ thi đấu chính xác nhất."
        )

    data_freshness: Dict[str, Any] = {
        "last_sync_at": eff_synced_at,
        "is_stale": bool(eff_is_stale),
        "age_hours": eff_age_h,
        "warning": freshness_warning,
    }

    return {
        "lookup_facts": _scrub_external_urls(lookup_facts),
        "lookup_fact_lines": lookup_fact_lines,
        "manual_locked_lines": manual_locked_lines,
        "required_facts": required_facts,
        "missing_facts": missing_facts,
        "answerable": answerable,
        "suggested_actions": suggested_actions,
        "data_freshness": data_freshness,
        "freshness_warning": freshness_warning,
        "match_telemetry": match_telemetry,
        "allow_score_claims": allow_score_claims,
        "resolution_source": resolution_source,
    }


def build_context_summary(packet: Dict[str, Any]) -> Dict[str, Any]:
    """Trích xuất tóm tắt gọn sạch cho UI badge & response `generate-from-prompt` / `resolve-context`."""
    return {
        "topic_intent": packet.get("topic_intent") or "TECHNIQUE_GUIDE",
        "resolution_source": packet.get("resolution_source") or "LOCAL_RAG_5SPORTS",
        "resolved_facts_preview": list(packet.get("resolved_facts_preview") or []),
        "tactical_archetype": str(packet.get("tactical_archetype") or ""),
        "turning_point": str(packet.get("turning_point") or ""),
        "narrative_insight": str(packet.get("narrative_insight") or ""),
        "score_summary": str(packet.get("score_summary") or ""),
        "matched_rag_count": int(packet.get("matched_rag_count") or 0),
        "allow_score_claims": bool(packet.get("allow_score_claims", False)),
        "mandatory_points": list(packet.get("mandatory_points") or []),
        "must_include": list(packet.get("must_include") or []),
        "avoid_points": list(packet.get("avoid_points") or []),
        "editorial_angle": packet.get("editorial_angle"),
        "temporal_focus": str(packet.get("temporal_focus") or ""),
        "freeform_mode": bool(packet.get("freeform_mode", False)),
        "needs_llm_nlu": bool(packet.get("needs_llm_nlu", False)),
        "low_confidence": bool(packet.get("low_confidence", False)),
        "inferred_category": str(packet.get("inferred_category") or "Cẩm nang kỹ thuật"),
        "suggested_angles": list(packet.get("suggested_angles") or []),
        "dynamic_h2_outline": list(packet.get("dynamic_h2_outline") or []),
        "sport_type": str(packet.get("sport_type") or "Thể thao chung"),
        "normalized_prompt": str(packet.get("normalized_prompt") or ""),
        "effective_focus_keyword": str(packet.get("effective_focus_keyword") or ""),
        "elapsed_ms": float(packet.get("elapsed_ms") or 0.0),
        # Stage 4 Contract (B) additions
        "query_understanding": dict(packet.get("query_understanding") or {}),
        "query_slots": dict(packet.get("query_slots") or {}),
        "required_facts": list(packet.get("required_facts") or []),
        "missing_facts": list(packet.get("missing_facts") or []),
        "answerable": bool(packet.get("answerable", True)),
        "data_freshness": dict(packet.get("data_freshness") or {"last_sync_at": None, "is_stale": False}),
        "freshness_warning": packet.get("freshness_warning"),
        "lookup_facts": dict(packet.get("lookup_facts") or {}),
        "suggested_actions": list(packet.get("suggested_actions") or []),
    }


async def build_editorial_context_packet(
    raw_prompt: str,
    sport_type: Optional[str] = None,
    category: Optional[str] = None,
    explicit_focus_keyword: Optional[str] = None,
    locked_facts: Optional[Any] = None,
    manual_facts: Optional[Dict[str, Any]] = None,
    intent_override: Optional[str] = None,
    team_override: Optional[str] = None,
    must_include: Optional[Any] = None,
    avoid_points: Optional[Any] = None,
    editorial_angle: Optional[str] = None,
    freeform_mode: bool = False,
) -> Dict[str, Any]:
    """
    Xây dựng `EditorialContextPacket` hợp nhất toàn bộ Stage 1 + Stage 2/3 + Stage 4:
    - Chuẩn hóa chính tả thực thể & từ khóa SEO (tự viết lại câu hỏi thành cụm danh từ SEO)
    - Chạy `understand_query()` (< 5ms CPU) phân loại 14 ý định & bóc tách slots
    - Ý định LOOKUP: tra `sports_fixtures_store` (Contract A) + `manual_facts` -> Answerability Gate
    - Ý định EDITORIAL: giữ nguyên 3 tầng Match Telemetry (Tier A Inline -> Tier B SPORTY DB ->
      Tier C Scoreboard JSON với fallback `< 50ms`) + `MatchNarrativeAnalyzer` + Local RAG 5 môn
    - Dựng `dynamic_h2_outline` 4 mục chuẩn cho mọi ý định.
    """
    t0 = time.perf_counter()
    raw_str = unicodedata.normalize("NFC", str(raw_prompt or "")).strip()
    user_locked_list = _parse_locked_facts_list(locked_facts)
    norm_manual_facts = _normalize_manual_facts(manual_facts)

    # 1. Stage 1 entity & SEO plan normalization (already rewrites question focus keywords)
    seo_plan = normalize_prompt_and_extract_seo_plan(
        raw_prompt=raw_str,
        sport_type=sport_type,
        explicit_focus_keyword=explicit_focus_keyword,
    )
    normalized_prompt = str(seo_plan.get("normalized_prompt") or raw_str)
    inferred_sport = str(seo_plan.get("inferred_sport_type") or "Thể thao chung")

    if seo_plan.get("sport_detected_from_prompt") and inferred_sport != "Thể thao chung":
        resolved_sport = inferred_sport
    elif sport_type and str(sport_type).strip():
        resolved_sport = normalize_sport_type(sport_type)
    else:
        resolved_sport = inferred_sport

    effective_focus_kw = str(seo_plan.get("effective_focus_keyword") or explicit_focus_keyword or "").strip()
    typo_corrections = list(seo_plan.get("typo_corrections") or [])
    lsi_keywords = list(seo_plan.get("lsi_keywords") or [])

    # 2. Extract target_audience, mandatory_points (merged with Admin must_include) & editorial_angle
    target_audience = _extract_target_audience(normalized_prompt, resolved_sport)
    mandatory_points = _extract_mandatory_points(normalized_prompt)
    parsed_must_include = _parse_constraint_list(must_include)
    parsed_avoid_points = _parse_constraint_list(avoid_points)
    raw_angle_clean = _scrub_external_urls(_clean_text(editorial_angle))
    editorial_angle_clean: Optional[str] = (
        None if not raw_angle_clean or _fold_vn(raw_angle_clean) in ("tu dong", "auto") else raw_angle_clean
    )
    if parsed_must_include:
        seen_mp = {_fold_vn(p) for p in mandatory_points}
        for mi in parsed_must_include:
            kf = _fold_vn(mi)
            if kf and kf not in seen_mp:
                seen_mp.add(kf)
                mandatory_points.append(mi)
        mandatory_points = mandatory_points[:10]

    # 3. Tier A — 100% Offline inline match facts extraction (< 2ms CPU)
    combined_inline_src = "\n".join([normalized_prompt] + user_locked_list).strip()
    inline_match = extract_inline_match_facts_from_text(combined_inline_src)
    if inline_match is not None:
        ht_f = _fold_vn(inline_match.get("home_team") or "")
        at_f = _fold_vn(inline_match.get("away_team") or "")
        if re.search(r"\b(?:zone\s+defense|phong\s+thu\s+khu\s+vuc|so\s+do|doi\s+hinh)\s+\d\s*[-–]\s*\d\b", _fold_vn(normalized_prompt)) or any(
            bad in ht_f or bad in at_f for bad in ("zone defense", "trong bong", "so do", "ky thuat", "chien thuat")
        ):
            inline_match = None

    # 4. Stage 4 Query Understanding (15 intents + slots + SEO keyword rewrite)
    qu_raw = understand_query(
        raw_prompt=normalized_prompt,
        sport_type=resolved_sport if resolved_sport != "Thể thao chung" else sport_type,
        inline_match=inline_match,
        fallback_focus_keyword=effective_focus_kw,
        skip_inline_check=True,
        editorial_angle=editorial_angle_clean,
    )

    if resolved_sport == "Thể thao chung" and qu_raw.get("sport_type") not in ("", "Thể thao chung"):
        resolved_sport = str(qu_raw["sport_type"])
        inferred_sport = resolved_sport

    topic_intent = str(qu_raw.get("intent") or "TECHNIQUE_GUIDE")
    if topic_intent == "TECHNIQUE_GUIDE" and seo_plan.get("editorial_mode") == EDITORIAL_MODE_TODAY and inline_match is None:
        topic_intent = "DAILY_MATCHDAY"

    # Optional Admin inline overrides from "🧠 AI hiểu là..." card
    override_intent_clean = str(intent_override or "").strip().upper()
    if override_intent_clean and override_intent_clean in ALL_INTENTS:
        topic_intent = override_intent_clean

    slots: Dict[str, Any] = dict(qu_raw.get("slots") or {})
    if team_override and _clean_text(team_override):
        slots["team"] = _clean_text(team_override)
    if norm_manual_facts.get("team") and not slots.get("team"):
        slots["team"] = _clean_text(norm_manual_facts["team"])

    intent_group = INTENT_GROUP_LOOKUP if topic_intent in LOOKUP_INTENTS else INTENT_GROUP_EDITORIAL
    player_name: Optional[str] = qu_raw.get("player")
    temporal_focus = str(qu_raw.get("temporal_focus") or "").strip()
    is_freeform = bool(freeform_mode)
    low_confidence = bool(qu_raw.get("low_confidence", False))
    needs_llm_nlu = bool(qu_raw.get("needs_llm_nlu", False)) and not is_freeform and not override_intent_clean

    # Ensure effective_focus_keyword uses rewritten SEO noun phrase for questions / lookup intents
    qu_seo_kw = _clean_text(qu_raw.get("seo_keyword"))
    if (intent_group == INTENT_GROUP_LOOKUP or slots.get("is_question")) and qu_seo_kw and not explicit_focus_keyword:
        effective_focus_kw = qu_seo_kw
    elif (
        not explicit_focus_keyword
        and qu_seo_kw
        and slots.get("team")
        and _fold_vn(slots["team"]) not in _fold_vn(effective_focus_kw)
        and _fold_vn(slots["team"]) in _fold_vn(qu_seo_kw)
    ):
        effective_focus_kw = qu_seo_kw
    elif inline_match is not None and not explicit_focus_keyword:
        ht = inline_match.get("home_team") or ""
        at = inline_match.get("away_team") or ""
        if ht and at and (not effective_focus_kw or len(effective_focus_kw.split()) > 6):
            effective_focus_kw = f"{ht} vs {at}"

    # Merge query understanding LSI keywords
    seen_lsi = {_fold_vn(k) for k in lsi_keywords}
    for ql in (qu_raw.get("lsi_keywords") or []):
        qc = _clean_text(ql)
        if qc and _fold_vn(qc) not in seen_lsi:
            seen_lsi.add(_fold_vn(qc))
            lsi_keywords.insert(0, qc)

    # Build Contract (B) `query_understanding` object
    query_understanding: Dict[str, Any] = {
        "intent": topic_intent,
        "intent_group": intent_group,
        "intent_label_vi": INTENT_VI_LABELS.get(topic_intent, topic_intent),
        "slots": {
            "team": slots.get("team"),
            "opponent": slots.get("opponent"),
            "competition": slots.get("competition"),
            "time_scope": str(slots.get("time_scope") or "ANY"),
            "asked_field": slots.get("asked_field"),
            "is_question": bool(slots.get("is_question", False)),
        },
        "seo_keyword": qu_seo_kw or effective_focus_kw,
        "lsi_keywords": list(qu_raw.get("lsi_keywords") or lsi_keywords[:5]),
        "temporal_focus": temporal_focus,
        "confidence": float(qu_raw.get("confidence") or 0.8),
        "low_confidence": low_confidence,
        "needs_llm_nlu": needs_llm_nlu,
    }

    # 5. Resolve Data & Answerability Gate (LOOKUP vs EDITORIAL)
    match_telemetry: Optional[Dict[str, Any]] = None
    internal_today_context: Optional[Dict[str, Any]] = None
    resolution_source = "LOCAL_RAG_5SPORTS"
    allow_score_claims = False

    required_facts: List[str] = []
    missing_facts: List[str] = []
    answerable = True
    suggested_actions: List[str] = []
    data_freshness: Dict[str, Any] = {"last_sync_at": None, "is_stale": False, "age_hours": None, "warning": None}
    freshness_warning: Optional[str] = None
    lookup_facts: Dict[str, Any] = {}
    lookup_fact_lines: List[str] = []
    manual_locked_lines: List[str] = []
    tactical_rag_facts: List[str] = []

    if is_freeform:
        # Freeform prompt mode: skip background RAG retrieval and rigid H2 scaffolding
        rag_res = {
            "query": normalized_prompt,
            "sport_type": resolved_sport,
            "matched_facts": [],
            "pro_journalist_terms": [],
            "suggested_court_tip": "",
            "matched_chunks": [],
            "matched_rag_count": 0,
            "matched_chunk_count": 0,
            "elapsed_ms": 0.0,
        }
        resolution_source = "FREEFORM_PROMPT"
        allow_score_claims = bool(
            inline_match is not None
            and inline_match.get("home_score") is not None
            and inline_match.get("away_score") is not None
        )
        if inline_match is not None:
            match_telemetry = inline_match
        if norm_manual_facts:
            for k, v in norm_manual_facts.items():
                if isinstance(v, str) and v.strip():
                    manual_locked_lines.append(v.strip() if k in ("notes", "facts") else f"{k}: {v.strip()}")
                elif isinstance(v, list):
                    for it in v:
                        if isinstance(it, str) and it.strip():
                            manual_locked_lines.append(it.strip())
    elif intent_group == INTENT_GROUP_LOOKUP:
        # 5A. LOOKUP branch: resolve primary facts from Fixtures Store + manual_facts
        lk_res = _resolve_lookup_context(
            topic_intent=topic_intent,
            slots=query_understanding["slots"],
            player_name=player_name,
            sport_type=resolved_sport,
            manual_facts=norm_manual_facts,
            user_locked_list=user_locked_list,
        )
        lookup_facts = lk_res["lookup_facts"]
        lookup_fact_lines = lk_res["lookup_fact_lines"]
        manual_locked_lines = lk_res["manual_locked_lines"]
        required_facts = lk_res["required_facts"]
        missing_facts = lk_res["missing_facts"]
        answerable = lk_res["answerable"]
        suggested_actions = lk_res["suggested_actions"]
        data_freshness = lk_res["data_freshness"]
        freshness_warning = lk_res["freshness_warning"]
        match_telemetry = lk_res["match_telemetry"]
        allow_score_claims = lk_res["allow_score_claims"]
        resolution_source = lk_res["resolution_source"]

        # Update slots with resolved opponent/competition if enriched from store/manual_facts
        if not query_understanding["slots"]["opponent"] and lookup_facts.get("opponent"):
            query_understanding["slots"]["opponent"] = lookup_facts["opponent"]
        if not query_understanding["slots"]["competition"] and lookup_facts.get("competition"):
            query_understanding["slots"]["competition"] = lookup_facts["competition"]

        # 5B. RAG for LOOKUP intents ONLY serves the tactical hot-spot section (strictly entity/tactical filtered!)
        entity_hints = [
            x for x in (
                query_understanding["slots"].get("team"),
                query_understanding["slots"].get("opponent"),
                query_understanding["slots"].get("competition"),
            )
            if x
        ]
        rag_query = " ".join(entity_hints + list(mandatory_points)).strip()
        if rag_query:
            rag_res = retrieve_grounding_knowledge(
                query=rag_query,
                sport_type=resolved_sport,
                top_k=2,
                intent=topic_intent,
                entities=entity_hints,
            )
        else:
            rag_res = {
                "query": "",
                "sport_type": resolved_sport,
                "matched_facts": [],
                "pro_journalist_terms": [],
                "suggested_court_tip": "",
                "matched_chunks": [],
                "matched_rag_count": 0,
                "matched_chunk_count": 0,
                "elapsed_ms": 0.0,
            }
        tactical_rag_facts = list(rag_res.get("matched_facts") or [])[:4]
    else:
        # 5C. EDITORIAL branch: preserve full Stage 2/3 RAG + Tier A/B/C pipeline
        rag_query = normalized_prompt
        if mandatory_points:
            rag_query = f"{normalized_prompt} {' '.join(mandatory_points)}"
        merged_entities = list(
            dict.fromkeys(
                [
                    x
                    for x in list(seo_plan.get("matched_entities") or [])
                    + [slots.get("team"), slots.get("opponent"), slots.get("competition")]
                    if _clean_text(x)
                ]
            )
        )
        rag_category_hint = (
            None
            if topic_intent in ("CLUB_STORY", "TACTICAL_PREVIEW", "MATCH_RECAP")
            and normalize_category(category) in ("Dụng cụ & Sân bãi", "Dinh dưỡng & Thể lực", "Cẩm nang kỹ thuật")
            else category
        )
        rag_res = retrieve_grounding_knowledge(
            query=rag_query,
            sport_type=resolved_sport,
            top_k=4,
            category=rag_category_hint,
            intent=topic_intent,
            entities=merged_entities,
        )
        if resolved_sport == "Thể thao chung" and rag_res.get("sport_type") not in ("", "Thể thao chung"):
            resolved_sport = str(rag_res["sport_type"])
            inferred_sport = resolved_sport

        if inline_match is not None:
            match_telemetry = inline_match
            resolution_source = "USER_INLINE_TIMELINE"
            allow_score_claims = (
                inline_match.get("home_score") is not None
                and inline_match.get("away_score") is not None
            )
        elif topic_intent == "DAILY_MATCHDAY":
            internal_today_context = await resolve_internal_sporty_matchday(
                sport_type=resolved_sport,
                timeout_seconds=1.4,
            )
            tier_c = await fetch_espn_match_telemetry(
                topic_intent="DAILY_MATCHDAY",
                sport_type=resolved_sport,
                target_teams=None,
            )
            if tier_c is not None:
                match_telemetry = tier_c
                resolution_source = "LIVE_MATCH_TELEMETRY"
                allow_score_claims = any(
                    isinstance(m, dict) and m.get("home_score") is not None and m.get("away_score") is not None
                    for m in (tier_c.get("matches") or [tier_c])
                )
            else:
                resolution_source = (
                    "SPORTY_INTERNAL_DB"
                    if (internal_today_context and (internal_today_context.get("has_db_events") or internal_today_context.get("facts")))
                    else "LOCAL_OFFLINE_KB"
                )
                allow_score_claims = False
        elif topic_intent in ("MATCH_RECAP", "TACTICAL_PREVIEW") and resolved_sport == "Bóng đá":
            target_teams = _extract_target_teams(normalized_prompt, seo_plan)
            tier_c = (
                await fetch_espn_match_telemetry(
                    topic_intent=topic_intent,
                    sport_type=resolved_sport,
                    target_teams=target_teams,
                )
                if target_teams
                else None
            )
            if (
                tier_c is not None
                and topic_intent == "TACTICAL_PREVIEW"
                and len(target_teams) < 2
                and str(tier_c.get("match_status") or "").upper() == "FINISHED"
            ):
                tier_c = None
            if tier_c is not None:
                match_telemetry = tier_c
                resolution_source = "LIVE_MATCH_TELEMETRY"
                allow_score_claims = (
                    tier_c.get("home_score") is not None
                    and tier_c.get("away_score") is not None
                )
            else:
                match_telemetry = None
                resolution_source = "LOCAL_OFFLINE_KB"
                allow_score_claims = False
        elif topic_intent == "EVENT_PROMO":
            internal_today_context = await resolve_internal_sporty_matchday(
                sport_type=resolved_sport,
                timeout_seconds=1.2,
            )
            resolution_source = (
                "SPORTY_INTERNAL_DB"
                if (internal_today_context and internal_today_context.get("has_db_events"))
                else ("LOCAL_RAG_5SPORTS" if rag_res.get("matched_facts") else "LOCAL_OFFLINE_KB")
            )
            allow_score_claims = False
        else:
            resolution_source = "LOCAL_RAG_5SPORTS" if rag_res.get("matched_facts") else "LOCAL_OFFLINE_KB"
            allow_score_claims = False

        # Manual facts can still enrich editorial prompts as locked facts
        if norm_manual_facts:
            for k, v in norm_manual_facts.items():
                if isinstance(v, str) and v.strip():
                    manual_locked_lines.append(v.strip() if k in ("notes", "facts") else f"{k}: {v.strip()}")
                elif isinstance(v, list):
                    for it in v:
                        if isinstance(it, str) and it.strip():
                            manual_locked_lines.append(it.strip())

    # 6. CPU Match Narrative Analysis (< 2ms CPU)
    narrative_res = (
        MatchNarrativeAnalyzer.analyze(match_telemetry)
        if (match_telemetry is not None and allow_score_claims)
        else {
            "tactical_archetype": "",
            "secondary_archetypes": [],
            "turning_point": "",
            "efficiency_commentary": "",
            "narrative_insight": "",
        }
    )
    tactical_archetype = str(narrative_res.get("tactical_archetype") or "")
    turning_point = str(narrative_res.get("turning_point") or "")
    narrative_insight = str(narrative_res.get("narrative_insight") or "")

    # 7. Build dynamic 4-section H2 outline tailored to topic_intent (cleared when freeform_mode=True)
    dynamic_h2_outline = (
        []
        if is_freeform
        else _build_dynamic_h2_outline(
            topic_intent=topic_intent,
            sport_type=resolved_sport,
            focus_keyword=effective_focus_kw,
            mandatory_points=mandatory_points,
            match_telemetry=match_telemetry,
            allow_score_claims=allow_score_claims,
            tactical_archetype=tactical_archetype,
            query_slots=query_understanding["slots"],
            lookup_facts=lookup_facts,
            player_name=player_name,
            editorial_angle=editorial_angle_clean,
            temporal_focus=temporal_focus,
            normalized_prompt=normalized_prompt,
        )
    )

    # 8. Assemble deduplicated, URL-free structured_fact_sheet & resolved_facts_preview
    structured_facts: List[str] = []
    seen_facts: Set[str] = set()

    def _add_fact(raw_f: str) -> None:
        clean_f = _scrub_external_urls(_clean_text(raw_f))
        if not clean_f:
            return
        k = _fold_vn(clean_f)
        if k and k not in seen_facts:
            seen_facts.add(k)
            structured_facts.append(clean_f)

    # Priority 1: Admin explicit locked facts & manual_facts
    for lf in user_locked_list:
        _add_fact(lf)
    for mf_line in manual_locked_lines:
        _add_fact(mf_line)

    # Priority 2: Verified lookup facts (Fixtures Store / Standings / H2H)
    for lkf in lookup_fact_lines:
        _add_fact(lkf)

    # Priority 3: Verified match telemetry & narrative turning point
    if match_telemetry is not None:
        for mf in _build_match_telemetry_facts(match_telemetry, allow_score_claims=allow_score_claims):
            _add_fact(mf)
        if turning_point:
            _add_fact(turning_point)

    # Priority 4: Internal SPORTY matchday facts (Tier B)
    if internal_today_context:
        for inf in (internal_today_context.get("facts") or []):
            _add_fact(inf)

    # Priority 5: Local RAG facts (for LOOKUP intents & focused club stories: avoid generic 7v7/pressing backfill!)
    has_matched_entity_chunk = any(
        str(c.get("chunk_id") or "").startswith("entity_")
        for c in (rag_res.get("matched_chunks") or [])
        if isinstance(c, dict)
    )
    has_explicit_drill_or_pressing = bool(
        re.search(
            r"(?<![a-z0-9])(?:san\s*7|san\s*5|7v7|5v5|futsal|pressing|counter-?press|thoat\s+pressing|2-3-1|1-2-1|phui|phong\s+trao)(?![a-z0-9])",
            _fold_vn(normalized_prompt),
            re.IGNORECASE,
        )
    )
    is_focused_club_scope = bool(
        intent_group != INTENT_GROUP_LOOKUP
        and (
            topic_intent == "CLUB_STORY"
            or (query_understanding["slots"].get("team") and has_matched_entity_chunk and not has_explicit_drill_or_pressing)
        )
    )
    if is_freeform:
        pass
    elif intent_group == INTENT_GROUP_LOOKUP:
        for trf in tactical_rag_facts:
            _add_fact(trf)
    elif not (topic_intent == "DAILY_MATCHDAY" and match_telemetry is None and internal_today_context):
        for rf in (rag_res.get("matched_facts") or []):
            _add_fact(rf)
        if not is_focused_club_scope and topic_intent != "GENERAL_EDITORIAL":
            for ef in (seo_plan.get("verified_tactical_facts") or []):
                _add_fact(ef)

    # Pro journalist terms (RAG + LSI deduplicated)
    pro_terms: List[str] = []
    seen_terms: Set[str] = set()
    for term in list(rag_res.get("pro_journalist_terms") or []) + lsi_keywords:
        ct = _scrub_external_urls(_clean_text(term))
        if ct and _fold_vn(ct) not in seen_terms:
            seen_terms.add(_fold_vn(ct))
            pro_terms.append(ct)

    score_summary = _format_score_summary(match_telemetry, allow_score_claims=allow_score_claims)

    # Always compute intent-aligned inferred_category so sticky mismatched UI defaults cannot hijack it
    inferred_category = _infer_intent_category(topic_intent, normalized_prompt, internal_today_context)

    suggested_angles = (
        []
        if is_freeform
        else _build_suggested_angles(
            raw_prompt=raw_str,
            normalized_prompt=normalized_prompt,
            topic_intent=topic_intent,
            intent_group=intent_group,
            resolved_sport=resolved_sport,
            slots=query_understanding["slots"],
            player_name=player_name,
            effective_focus_kw=effective_focus_kw,
            inline_match=inline_match,
            mandatory_points=mandatory_points,
            temporal_focus=temporal_focus,
        )
    )

    if is_focused_club_scope and match_telemetry is None and not user_locked_list and not manual_locked_lines:
        structured_facts = structured_facts[:5]

    auto_locked_merged = list(seo_plan.get("auto_locked_facts") or [])
    for ml in manual_locked_lines:
        if ml not in auto_locked_merged:
            auto_locked_merged.append(ml)

    elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)

    packet: Dict[str, Any] = {
        # Existing Stage 1–3 fields (preserved intact)
        "raw_prompt": raw_str,
        "normalized_prompt": normalized_prompt,
        "effective_focus_keyword": effective_focus_kw,
        "inferred_sport_type": inferred_sport,
        "sport_type": resolved_sport,
        "inferred_category": inferred_category,
        "typo_corrections": typo_corrections,
        "lsi_keywords": lsi_keywords[:10],
        "editorial_mode": seo_plan.get("editorial_mode"),
        "intent_type": seo_plan.get("intent_type"),
        "matched_entities": list(seo_plan.get("matched_entities") or []),
        "auto_locked_facts": auto_locked_merged,
        "topic_intent": topic_intent,
        "resolution_source": resolution_source,
        "allow_score_claims": allow_score_claims,
        "structured_fact_sheet": structured_facts[:14],
        "resolved_facts_preview": [] if is_freeform else structured_facts[:8],
        "narrative_insight": narrative_insight,
        "tactical_archetype": tactical_archetype,
        "turning_point": turning_point,
        "score_summary": score_summary,
        "pro_journalist_terms": pro_terms[:10],
        "suggested_court_tip": str(rag_res.get("suggested_court_tip") or ""),
        "target_audience": target_audience,
        "mandatory_points": mandatory_points,
        "must_include": parsed_must_include,
        "avoid_points": parsed_avoid_points,
        "editorial_angle": editorial_angle_clean,
        "temporal_focus": temporal_focus,
        "freeform_mode": is_freeform,
        "needs_llm_nlu": needs_llm_nlu,
        "low_confidence": low_confidence,
        "suggested_angles": suggested_angles,
        "dynamic_h2_outline": dynamic_h2_outline,
        "matched_rag_count": int(rag_res.get("matched_rag_count") or 0),
        "matched_rag_chunks": list(rag_res.get("matched_chunks") or []),
        "match_telemetry": _scrub_external_urls(match_telemetry) if match_telemetry is not None else None,
        "internal_today_context": internal_today_context,
        "elapsed_ms": elapsed_ms,
        # Stage 4 Contract (B) additions
        "query_understanding": query_understanding,
        "query_slots": dict(query_understanding["slots"]),
        "required_facts": required_facts,
        "missing_facts": missing_facts,
        "answerable": answerable,
        "data_freshness": data_freshness,
        "freshness_warning": freshness_warning,
        "lookup_facts": lookup_facts,
        "suggested_actions": suggested_actions,
        "tactical_rag_facts": tactical_rag_facts,
    }
    return packet


__all__ = [
    "TOPIC_INTENTS",
    "LOOKUP_INTENTS",
    "EDITORIAL_INTENTS",
    "RESOLUTION_SOURCES",
    "build_context_summary",
    "build_editorial_context_packet",
]
