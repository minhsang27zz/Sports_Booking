"""Date and timestamp presentation for Vietnamese SPORTY surfaces."""

from datetime import date, datetime
import re
from zoneinfo import ZoneInfo

VIETNAM = ZoneInfo("Asia/Ho_Chi_Minh")
MISSING_DATE = "—"
_ISO_DATE = r"\d{4}-\d{2}-\d{2}"
_ISO_CLOCK = r"\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})?"
_ISO_TIMESTAMP = re.compile(rf"{_ISO_DATE}[T ]{_ISO_CLOCK}")
_TEXT_DATE = re.compile(
    rf"(?P<literal>https?://[^\s<>]+|`[^`]*`)"
    rf"|(?<![\w/.-])(?P<iso>{_ISO_DATE}(?:[T ]{_ISO_CLOCK})?)(?![\w/:-])"
    rf"|(?<![\w/.-])(?P<local>\d{{1,2}}/\d{{1,2}}/(?:\d{{4}}|\d{{2}}))(?P<clock> \d{{1,2}}:\d{{2}})?(?![\w/:-])"
)


def _as_datetime(value: object) -> datetime | None:
    if isinstance(value, datetime):
        return value
    if isinstance(value, str) and _ISO_TIMESTAMP.fullmatch(value):
        try:
            return datetime.fromisoformat(value.replace("Z", "+00:00"))
        except ValueError:
            return None
    return None


def format_booking_date(value: object) -> str:
    """Render a booking calendar date without changing its day."""
    if isinstance(value, date):
        return value.strftime("%d/%m/%y")
    if isinstance(value, str):
        source = value.strip()
        try:
            if re.fullmatch(_ISO_DATE, source):
                return date.fromisoformat(source).strftime("%d/%m/%y")
            # Some SQL DATE values use a datetime wrapper. The calendar day is still literal.
            wrapped = _as_datetime(source)
            if wrapped is not None:
                return wrapped.date().strftime("%d/%m/%y")
        except ValueError:
            pass
    return MISSING_DATE


def format_vietnam_datetime(value: object) -> str:
    """Render instants in Vietnam and ISO dates without an invented hour."""
    source = value.strip() if isinstance(value, str) else value
    instant = _as_datetime(source)
    if instant is None:
        return format_booking_date(source)
    # Zone-less SQL/marketing schedule values are local wall time.
    local = instant.astimezone(VIETNAM) if instant.tzinfo is not None else instant
    return local.strftime("%d/%m/%y %H:%M")


def format_dates_in_text(text: str) -> str:
    """Normalize complete date mentions in display copy, including model output."""
    def replace(match: re.Match) -> str:
        if match["literal"]:
            return match[0]
        if match["iso"]:
            return format_vietnam_datetime(match["iso"])
        day, month, year = (int(part) for part in match["local"].split("/"))
        if len(match["local"].rsplit("/", 1)[1]) == 2:
            year += 2000
        try:
            if match["clock"]:
                hour, minute = (int(part) for part in match["clock"].strip().split(":"))
                return format_vietnam_datetime(datetime(year, month, day, hour, minute))
            return format_booking_date(date(year, month, day))
        except ValueError:
            return MISSING_DATE

    return _TEXT_DATE.sub(replace, text)
