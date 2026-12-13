"""Vietnamese natural language parsing for SPORTY booking criteria and preferences."""

import re
import unicodedata
from datetime import date, datetime, timedelta
from decimal import Decimal
from zoneinfo import ZoneInfo

VIETNAM = ZoneInfo("Asia/Ho_Chi_Minh")

PERIOD_WINDOWS: dict[str, tuple[int, int]] = {
    "sang": (7, 11),
    "trua": (11, 14),
    "chieu": (15, 18),
    "toi": (18, 22),
}

WEEKDAYS = {
    "2": 0, "hai": 0, "3": 1, "ba": 1, "4": 2, "tu": 2,
    "5": 3, "nam": 3, "6": 4, "sau": 4, "7": 5, "bay": 5,
}
WEEKDAY = re.compile(r"\b(?:thu\s*([2-7]|hai|ba|tu|nam|sau|bay)|(chu nhat))\b")
EXPLICIT_DMY_DATE = re.compile(r"(?<![\d/-])(\d{1,2})[/-](\d{1,2})[/-](\d{4}|\d{2})(?![\d/-])")

HOUR = r"(?:[01]?\d|2[0-3])"
CLOCK = rf"{HOUR}(?:(?:\s*h|\s+gio)\s*(?:[0-5]\d|ruoi)?|:[0-5]\d)?"
CLOCK_RANGE = re.compile(
    rf"(?<!\w)(?P<start>{CLOCK})\s*(?P<start_period>sang|trua|chieu|toi)?\s*"
    rf"(?:[-–—]|\bden\b|\btoi\b)\s*(?P<end>{CLOCK})"
    r"\s*(?P<end_period>sang|trua|chieu|toi)?(?!\w)"
)
LABELED_CLOCK = re.compile(
    rf"\b(?P<clock>{HOUR}(?:h(?:[0-5]\d|\s*ruoi)?\b|:[0-5]\d\b|\s+gio(?:\s+(?:[0-5]\d|ruoi))?\b))"
    r"(?:\s*(?P<period>sang|trua|chieu|toi)(?!\s*\d)\b)?"
)

DURATION = re.compile(
    r"\b(?:(?:trong|chuyen thanh|keo dai)\s+(\d{1,2})\s*(?:tieng|gio)|"
    r"(\d{1,2})\s*tieng|(\d{1,2})\s*gio\s+thoi)\b"
)

BUDGET = re.compile(
    r"\b(?:(?:khoang|tam)\s+)?(?:duoi|toi da|ngan sach(?:\s+la)?|khong qua|khong vuot qua|tam|khoang|max)\s*"
    r"([0-9]+(?:[.,][0-9]+)*)\s*(nghin|ngan|trieu|vnd|dong|k|tr|d)?\b"
)
PER_HOUR_BUDGET = re.compile(
    r"\b([0-9]+(?:[.,][0-9]+)*)\s*(nghin|ngan|trieu|vnd|dong|k|tr|d)\s*"
    r"(?:/\s*(?:tieng|gio|h)\b|\b(?:moi|mot|1)\s*(?:tieng|gio|h)\b)"
)

_NON_CURRENCY_FOLLOW = re.compile(r"^\s*(?:h\b|gio\b|tieng\b|phut\b|p\b|nguoi\b|san\b|ngay\b|thang\b|nam\b)")
_TIME_FOLLOW = re.compile(r"^\s*(?:h\b|gio\b|sang\b|trua\b|chieu\b|toi\b|nguoi\b|tieng\b|phut\b|k\b|tr\b)")
_DATE_PREFIX = re.compile(r"\b(?:ngay|mung|hom)\s+$")
_NON_DATE_PREFIX = re.compile(r"\b(?:tu|khoang|luc)\s+$")


def _normalize_text(text: str) -> str:
    if not text:
        return ""
    folded = unicodedata.normalize("NFD", text.lower().replace("đ", "d"))
    stripped = "".join(c for c in folded if unicodedata.category(c) != "Mn")
    return " ".join(stripped.split())


def _resolve_day_month(day_val: int, month_val: int, today: date) -> date | None:
    if not (1 <= month_val <= 12 and 1 <= day_val <= 31):
        return None
    for year in (today.year, today.year + 1, today.year + 4):
        try:
            candidate = date(year, month_val, day_val)
        except ValueError:
            continue
        if candidate >= today:
            return candidate
    return None


def _date_spans(norm: str) -> list[tuple[int, int, date]]:
    spans: list[tuple[int, int, date]] = []
    # ISO YYYY-MM-DD
    for m in re.finditer(r"\b(\d{4})-(\d{2})-(\d{2})\b", norm):
        try:
            spans.append((m.start(), m.end(), date.fromisoformat(m.group(0))))
        except ValueError:
            pass
    for m in EXPLICIT_DMY_DATE.finditer(norm):
        try:
            spans.append((m.start(), m.end(), _parse_explicit_dmy(m)))
        except ValueError:
            pass
    return spans


def _parse_explicit_dmy(match: re.Match) -> date:
    day, month, year = map(int, match.groups())
    return date(year + (2000 if len(match[3]) == 2 else 0), month, day)


def booking_date(text, today=None):
    norm = _normalize_text(text or "")
    today = today or datetime.now(VIETNAM).date()

    iso = re.search(r"\b\d{4}-\d\d-\d\d\b", norm)
    if iso:
        try:
            return date.fromisoformat(iso[0])
        except ValueError:
            return None

    # Accept the short year shown by SPORTY as well as existing full years.
    dmy = EXPLICIT_DMY_DATE.search(norm)
    if dmy:
        try:
            return _parse_explicit_dmy(dmy)
        except ValueError:
            return None

    # Explicit dd/mm
    for m in re.finditer(r"(?<!\d)(?<!/)(\d{1,2})/(\d{1,2})(?!/\d)(?!\d)", norm):
        tail = norm[m.end():]
        if re.match(r"^\s*(?:tieng|gio|h|phut|k|tr|trieu|nghin|ngan|vnd|dong|nguoi)\b", tail):
            continue
        resolved = _resolve_day_month(int(m.group(1)), int(m.group(2)), today)
        if resolved is not None:
            return resolved

    # Explicit dd-mm (guarded against time ranges like 6-8 toi, 18-20h, san 5-7)
    for m in re.finditer(r"(?<!\d)(?<!-)(\d{1,2})-(\d{1,2})(?!-\d)(?!\d)", norm):
        head = norm[:m.start()]
        tail = norm[m.end():]
        if _TIME_FOLLOW.match(tail):
            continue
        d_str, m_str = m.group(1), m.group(2)
        d_val, m_val = int(d_str), int(m_str)
        if not (1 <= d_val <= 31 and 1 <= m_val <= 12):
            continue
        explicit_prefix = bool(_DATE_PREFIX.search(head))
        if not explicit_prefix:
            if _NON_DATE_PREFIX.search(head):
                continue
            if not (d_val > 12 or (len(d_str) == 2 and len(m_str) == 2)):
                continue
        resolved = _resolve_day_month(d_val, m_val, today)
        if resolved is not None:
            return resolved

    if re.search(r"\b(?:ngay kia|mai mot)\b", norm):
        return today + timedelta(days=2)

    weekday = WEEKDAY.search(norm)
    if weekday:
        day_index = WEEKDAYS[weekday[1]] if weekday[1] else 6
        if "tuan nay" in norm or "tuan sau" in norm or "tuan toi" in norm:
            offset = 7 if "tuan sau" in norm or "tuan toi" in norm else 0
            return today + timedelta(days=offset + day_index - today.weekday())
        return today + timedelta(days=(day_index - today.weekday()) % 7)

    if re.search(r"\bcuoi tuan (?:sau|toi)\b", norm):
        return today + timedelta(days=7 + 5 - today.weekday())
    if re.search(r"\bcuoi tuan(?: nay)?\b", norm):
        if today.weekday() in (5, 6):
            return today
        return today + timedelta(days=5 - today.weekday())

    if re.search(r"\bmai\b", norm):
        return today + timedelta(days=1)
    if re.search(r"\bnay\b", norm):
        return today
    return None


def _clock(token: str, period: str | None) -> str:
    fields = re.findall(r"\d+", token)
    hour = int(fields[0])
    if len(fields) > 1:
        minute = int(fields[1])
    elif "ruoi" in token:
        minute = 30
    else:
        minute = 0
    if period == "trua" and 1 <= hour <= 3:
        hour += 12
    elif period in ("chieu", "toi") and 1 <= hour < 12:
        hour += 12
    return f"{hour:02d}:{minute:02d}"


def booking_period(text, original=""):
    orig_lower = (original or text or "").lower()
    norm = _normalize_text(text or "")
    normalized = re.sub(r"\b(?:doi|chuyen)\s+sang\b", "", norm)
    if re.search(r"\bsáng\b", orig_lower) or re.search(
        rf"\b(?:buoi sang|sang mai|sang nay|sang thu|sang som|sang cuoi tuan)\b|{CLOCK}\s+sang\b",
        normalized,
    ):
        return "sang"
    if re.search(r"\btrưa\b", orig_lower) or re.search(
        rf"\b(?:buoi trua|gio trua|trua nay|trua mai|trua thu|trua cuoi tuan|trua)\b|{CLOCK}\s+trua\b",
        normalized,
    ):
        return "trua"
    if re.search(r"\bchiều\b", orig_lower) or re.search(r"\bchieu\b", normalized):
        return "chieu"
    if re.search(r"\btối(?!\s+(?:đa|thiểu))\b", orig_lower) or re.search(
        rf"\b(?:buoi toi|toi mai|toi nay|toi thu|toi cuoi tuan)\b|{CLOCK}\s+toi(?!\s*\d)\b",
        normalized,
    ):
        return "toi"
    return None


def period_candidate_windows(
    period: str,
    duration_minutes: int = 60,
    *,
    target_date=None,
    now_dt=None,
) -> list[tuple[str, str]]:
    """Return hourly (start_hhmm, end_hhmm) candidate windows for a Vietnamese time period."""
    key = _normalize_text(period or "")
    bounds = PERIOD_WINDOWS.get(key)
    if not bounds:
        return []
    win_start, win_end = bounds
    dur_min = 60 if not duration_minutes or duration_minutes <= 0 else int(duration_minutes)
    dur_h = max(1, (dur_min + 59) // 60)

    slots: list[tuple[str, str]] = []
    for h in range(max(6, win_start), min(23, win_end)):
        if h + dur_h <= win_end and h + dur_h <= 23:
            slots.append((f"{h:02d}:00", f"{h + dur_h:02d}:00"))
    if not slots and max(6, win_start) + dur_h <= 23:
        h = max(6, win_start)
        slots.append((f"{h:02d}:00", f"{h + dur_h:02d}:00"))

    if target_date is not None and now_dt is not None:
        if isinstance(target_date, datetime):
            t_date = target_date.date()
        elif isinstance(target_date, str):
            try:
                t_date = date.fromisoformat(target_date[:10])
            except ValueError:
                t_date = None
        else:
            t_date = target_date

        if t_date is not None:
            now_date = now_dt.date()
            if t_date < now_date:
                return []
            if t_date == now_date:
                now_hhmm = now_dt.strftime("%H:%M")
                slots = [(s, e) for s, e in slots if s > now_hhmm]

    return slots


def _find_duration_match(norm: str) -> tuple[int, int, int] | None:
    """Return (minutes, start_idx, end_idx) for the first duration phrase found."""
    # 1. Half-hour idioms: "1 tieng ruoi", "1 gio ruoi", "1h ruoi"
    m = re.search(r"\b(\d{1,2})\s*(?:tieng|gio)\s*ruoi\b", norm)
    if m:
        hours = int(m.group(1))
        if 0 <= hours <= 16:
            return hours * 60 + 30, m.start(), m.end()

    m = re.search(r"\bnua\s*(?:tieng|gio)\b", norm)
    if m:
        return 30, m.start(), m.end()

    for m in re.finditer(r"\b([1-4])\s*h\s*ruoi\b", norm):
        head = norm[:m.start()]
        tail = norm[m.end():]
        if re.search(r"\b(?:luc|tu|sau|den|toi|sang|chieu|trua|vao)\s+$", head):
            continue
        if re.match(r"^\s*(?:sang|trua|chieu|toi)\b", tail):
            continue
        return int(m.group(1)) * 60 + 30, m.start(), m.end()

    # 2. Explicit hours + minutes: "1 tieng 30 phut", "1h30p", "1 tieng 30"
    m = re.search(r"\b(\d{1,2})\s*(?:tieng|gio)\s*(\d{1,2})\s*(?:phut|p)\b", norm)
    if m:
        mins = int(m.group(1)) * 60 + int(m.group(2))
        if 30 <= mins <= 1020:
            return mins, m.start(), m.end()

    m = re.search(r"\b(\d{1,2})\s*tieng\s*(15|30|45)\b", norm)
    if m:
        mins = int(m.group(1)) * 60 + int(m.group(2))
        if 30 <= mins <= 1020:
            return mins, m.start(), m.end()

    m = re.search(r"\b([1-4])\s*h\s*(15|30|45)\s*(?:phut|p)\b", norm)
    if m:
        mins = int(m.group(1)) * 60 + int(m.group(2))
        if 30 <= mins <= 1020:
            return mins, m.start(), m.end()

    # 3. Decimal hours: "1,5 tieng", "1.5 gio", "1.5h"
    m = re.search(r"\b(\d{1,2})[.,](\d)\s*(?:tieng|gio|h)\b", norm)
    if m:
        mins = int(round(float(f"{m.group(1)}.{m.group(2)}") * 60))
        if 15 <= mins <= 1020:
            return mins, m.start(), m.end()

    # 4. Explicit minutes: "90 phut", "90p", "60 phut", "120 phut"
    for m in re.finditer(r"\b(\d{2,3})\s*(?:phut|p)\b", norm):
        head = norm[:m.start()]
        if re.search(r"\b(?:muon|tre|truoc|giu cho|khoa|them|duoi)\s+$", head):
            continue
        mins = int(m.group(1))
        if 30 <= mins <= 1020:
            return mins, m.start(), m.end()

    # 5. Whole hours with "tieng" / "gio"
    m = re.search(
        r"\b(?:(?:trong|chuyen thanh|keo dai|choi|da|danh|thue|dat|khoang|tam)\s+(\d{1,2})\s*(?:tieng|gio)|"
        r"(\d{1,2})\s*tieng|(\d{1,2})\s*(?:gio|h)\s*(?:thoi|lien tuc|lien))\b",
        norm,
    )
    if m:
        hours = int(next(v for v in m.groups() if v is not None))
        if 1 <= hours <= 17:
            return hours * 60, m.start(), m.end()

    # 6. Action verb + short hour "choi 2h", "da 2h", "thue 3h"
    for m in re.finditer(
        r"\b(?:trong|chuyen thanh|keo dai|choi|da|danh|thue|khoang)\s+([1-9]|1[0-7])\s*h\b",
        norm,
    ):
        tail = norm[m.end():]
        if re.match(r"^\s*(?:[0-5]\d|:\d\d|ruoi|sang|trua|chieu|toi|[-–—]|den\b|toi\b)", tail):
            continue
        hours = int(m.group(1))
        if 1 <= hours <= 17:
            return hours * 60, m.start(), m.end()

    # 7. Bare "1h".."4h" when not used as a clock time
    for m in re.finditer(r"\b([1-4])\s*h\b", norm):
        head = norm[:m.start()]
        tail = norm[m.end():]
        if re.search(
            r"\b(?:luc|tu|sau|den|toi|sang|chieu|trua|vao|doi sang|chuyen sang|"
            r"(?:chieu|trua)\s+(?:nay|mai))\s+$",
            head,
        ):
            continue
        if re.match(r"^\s*(?:[0-5]\d|:\d\d|ruoi|sang|trua|chieu|toi|[-–—]|den\b|toi\b|/)", tail):
            continue
        return int(m.group(1)) * 60, m.start(), m.end()

    return None


def booking_duration_detail(text) -> tuple[int | None, bool]:
    """Parse duration into (minutes, is_non_hourly). E.g. '1 tieng ruoi' -> (90, True)."""
    norm = _normalize_text(text or "")
    found = _find_duration_match(norm)
    if not found:
        return None, False
    minutes = found[0]
    return minutes, (minutes % 60 != 0)


def booking_duration(text):
    """Return duration in full-hour multiples (60..1020) for existing callers, or None."""
    minutes, is_non_hourly = booking_duration_detail(text)
    if minutes is None or is_non_hourly:
        return None
    return minutes if 60 <= minutes <= 1020 else None


def _strip_non_clock_tokens(norm: str) -> str:
    cleaned = re.sub(r"\b\d{4}-\d{2}-\d{2}\b", " ", norm)
    cleaned = re.sub(r"(?<!\d)\d{1,2}[/-]\d{1,2}[/-]\d{4}(?!\d)", " ", cleaned)
    cleaned = re.sub(r"(?<!\d)(?<!/)\d{1,2}/\d{1,2}(?!/\d)(?!\d)", " ", cleaned)
    # Strip recognized duration span so "18h choi 2h" or "1.5h" doesn't pollute clock extraction
    found = _find_duration_match(cleaned)
    if found:
        _, s_idx, e_idx = found
        cleaned = cleaned[:s_idx] + " " + cleaned[e_idx:]
    cleaned = DURATION.sub(" ", cleaned)
    return cleaned


def booking_times(text, original=""):
    orig = original or text or ""
    norm = _normalize_text(text or "")
    cleaned = _strip_non_clock_tokens(norm)
    period = booking_period(cleaned, orig)

    match = CLOCK_RANGE.search(cleaned)
    if match:
        start_period = match["start_period"] or match["end_period"] or period
        end_period = match["end_period"] or match["start_period"] or period
        return [_clock(match["start"], start_period), _clock(match["end"], end_period)]

    times: list[str] = []
    for match in LABELED_CLOCK.finditer(cleaned):
        local_period = match.group("period") or period
        times.append(_clock(match.group("clock"), local_period))
    return times


def _parse_vnd_amount(amount: str, unit: str | None) -> int | None:
    multiplier = {
        "nghin": 1000, "ngan": 1000, "k": 1000,
        "trieu": 1000000, "tr": 1000000,
    }.get(unit, 1)
    if re.fullmatch(r"\d{1,3}(?:[.,]\d{3})+", amount):
        value = Decimal(re.sub(r"[.,]", "", amount))
    elif re.fullmatch(r"\d+(?:[.,]\d{1,2})?", amount):
        value = Decimal(amount.replace(",", "."))
    else:
        return None
    total = value * multiplier
    if unit is None and total < 1000:
        return None
    return int(total) if 0 < total <= 100_000_000 and total == int(total) else None


def booking_budget(text):
    norm = _normalize_text(text or "")
    for match in BUDGET.finditer(norm):
        amount, unit = match.groups()
        if unit is None and _NON_CURRENCY_FOLLOW.match(norm[match.end():]):
            continue
        parsed = _parse_vnd_amount(amount, unit)
        if parsed is not None:
            return parsed
    ph = PER_HOUR_BUDGET.search(norm)
    if ph:
        return _parse_vnd_amount(ph.group(1), ph.group(2))
    return None


def is_per_hour_budget(text) -> bool:
    """Return True when the user's budget is expressed per hour (e.g. 'duoi 200k/tieng')."""
    norm = _normalize_text(text or "")
    if not norm:
        return False
    if re.search(r"\b(?:cho ca buoi|tong cong|tong gia|ca tran)\b", norm) and not re.search(
        r"/\s*(?:tieng|gio|h)\b", norm
    ):
        return False
    if PER_HOUR_BUDGET.search(norm):
        return True
    if booking_budget(norm) is not None and re.search(
        r"(?:/\s*(?:tieng|gio|h)\b|\b(?:moi|mot|1)\s*(?:tieng|gio)\b)", norm
    ):
        return True
    return False


def _extract_after_time(norm: str, orig: str) -> str | None:
    cleaned = _strip_non_clock_tokens(norm)
    period = booking_period(cleaned, orig)
    has_range = bool(CLOCK_RANGE.search(cleaned))

    # Explicit "sau 6h toi" / "sau 18h" / "sau 18h30"
    m = re.search(
        rf"\bsau\s+(?P<clock>{HOUR}(?:h(?:[0-5]\d|\s*ruoi)?\b|:[0-5]\d\b|\s+gio(?:\s+(?:[0-5]\d|ruoi))?\b))"
        r"(?:\s*(?P<period>sang|trua|chieu|toi)(?!\s*\d)\b)?",
        cleaned,
    )
    if m:
        return _clock(m.group("clock"), m.group("period") or period)

    # "tu 6h toi" / "tu 18h tro di" (when NOT a range like "tu 6h den 8h")
    if not has_range:
        m = re.search(
            rf"\btu(?:\s+luc)?\s+(?P<clock>{HOUR}(?:h(?:[0-5]\d|\s*ruoi)?\b|:[0-5]\d\b|\s+gio(?:\s+(?:[0-5]\d|ruoi))?\b))"
            r"(?:\s*(?P<period>sang|trua|chieu|toi)(?!\s*\d)\b)?",
            cleaned,
        )
        if m:
            return _clock(m.group("clock"), m.group("period") or period)

    return None


def booking_preferences(text: str, original: str = "") -> dict:
    """Extract rich Vietnamese natural preferences & conversational intents."""
    orig = original or text or ""
    norm = _normalize_text(text or "")

    # Indoor / outdoor preference
    indoor_pref: bool | None = None
    if re.search(r"\b(?:khong can mai che|khong trong nha)\b", norm):
        indoor_pref = False
    elif re.search(r"\b(?:co mai che|mai che|trong nha|indoor|san kin|che mua|tranh mua|khong so mua|co may lanh|may lanh)\b", norm):
        indoor_pref = True

    outdoor_pref: bool | None = None
    if re.search(r"\b(?:khong choi ngoai troi|tranh ngoai troi|khong ngoai troi)\b", norm):
        outdoor_pref = False
    elif re.search(r"\b(?:ngoai troi|outdoor|san mo|khong mai che|lo thien)\b", norm):
        outdoor_pref = True

    # People count ("5 nguoi", "san 5", "san 7", "san 11", "di 6 ban", "di mot minh")
    people_count: int | None = None
    m_people = re.search(
        r"\b(?:di|nhom|team|doi|co|khoang|tam)?\s*(\d{1,2})\s*(?:nguoi|ban|dua|thanh vien|cau thu|anh em|ae)\b",
        norm,
    )
    if m_people:
        val = int(m_people.group(1))
        if 1 <= val <= 50:
            people_count = val
    elif re.search(r"\bsan\s*(5|7|11)\b", norm):
        people_count = int(re.search(r"\bsan\s*(5|7|11)\b", norm).group(1))
    elif re.search(r"\b(?:di\s+|choi\s+)?(?:mot|1)\s+minh\b", norm):
        people_count = 1

    # Cheaper hint
    cheaper_hint = bool(
        re.search(
            r"\b(?:re hon|gia re|mem hon|gia mem|tiet kiem|it tien hon|re nhat|"
            r"gia tot hon|bot tien|thap hon|khong dat|binh dan|gia sinh vien|"
            r"phu hop tui tien|re chut|re xiu)\b",
            norm,
        )
    )

    # Skill level hint
    level_hint: str | None = None
    if re.search(r"\b(?:moi choi|moi tap|nguoi moi|nhap mon|chua biet choi|lan dau|tap tanh|newbie|co ban)\b", norm):
        level_hint = "beginner"
    elif re.search(r"\b(?:ban chuyen|kha cung|trinh kha|chuyen nghiep|thi dau|elo cao|pro)\b", norm):
        level_hint = "semi_pro"
    elif re.search(r"\b(?:nghiep du|phong trao|giao luu|vui ve|choi vui|phui|da phui|keo dua hau|trung binh)\b", norm):
        level_hint = "amateur"

    # After-time constraint ("sau 6h toi", "tu 6h toi", "sau 18h")
    after_time = _extract_after_time(norm, orig)

    # Conversational intents
    want_compare = bool(
        re.search(
            r"\b(?:so sanh|khac gi nhau|khac nhau|san nao re hon|san nao tot hon|"
            r"san nao ok hon|san nao dep hon|nen chon san nao|chon san nao|"
            r"cai nao tot hon|cai nao re hon|compare|phan tich cac san)\b",
            norm,
        )
    )

    is_voucher_rule = bool(
        re.search(r"\b(?:may|bao nhieu)\s+(?:ma giam gia|voucher)\b|\bhoan\s+(?:lai\s+)?voucher\b|\bquy dinh\s+voucher\b", norm)
    )
    want_promotions = (not is_voucher_rule) and bool(
        re.search(
            r"\b(?:ma giam gia|voucher|khuyen mai|uu dai|ma uu dai|coupon|"
            r"giam gia nao|co ma nao|deal|san deal|chuong trinh giam gia)\b",
            norm,
        )
    )

    is_weather_policy = bool(
        re.search(r"\b(?:xu ly the nao|hoan tien|hoan coc|chinh sach|quy dinh)\b", norm)
    )
    want_weather = (not is_weather_policy) and bool(
        re.search(
            r"\b(?:thoi tiet|mua khong|co mua|troi mua|troi nang|du bao thoi tiet|"
            r"ngoai troi co mua|nhiet do|do am|xem thoi tiet)\b",
            norm,
        )
    )

    want_matchmaking = bool(
        re.search(
            r"\b(?:tim doi|ghep keo|ghep doi|cap keo|tim keo|chia tien|di it nguoi|"
            r"thieu nguoi|thieu chan|tuyen nguoi|matchmaking|choi mot minh|di mot minh|"
            r"di 1 minh|keo giao luu|keo phui|tim dong doi|da ghep|danh ghep)\b",
            norm,
        )
    )

    want_cancel_hold = bool(
        re.search(
            r"\b(?:huy giu cho|bo giu cho|huy khoa giu cho|huy hold|nha san|"
            r"tra lai san|khong giu cho nua|huy phien giu cho|cancel hold)\b",
            norm,
        )
    )

    want_other_court = bool(
        re.search(
            r"\b(?:san khac|doi san khac|goi y san khac|tim san khac|xem san khac|"
            r"khong thich san nay|chon san khac|con san nao khac)\b",
            norm,
        )
    )

    return {
        "indoor_pref": indoor_pref,
        "outdoor_pref": outdoor_pref,
        "people_count": people_count,
        "cheaper_hint": cheaper_hint,
        "level_hint": level_hint,
        "after_time": after_time,
        "want_compare": want_compare,
        "want_promotions": want_promotions,
        "want_weather": want_weather,
        "want_matchmaking": want_matchmaking,
        "want_cancel_hold": want_cancel_hold,
        "want_other_court": want_other_court,
    }
