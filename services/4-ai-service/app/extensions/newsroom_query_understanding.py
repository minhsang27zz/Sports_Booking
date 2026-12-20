"""
SPORTY - Newsroom Query Understanding Layer (Stage 4, Component 1)
File: services/4-ai-service/app/extensions/newsroom_query_understanding.py

Lớp hiểu câu hỏi & ý định biên tập 100% CPU thuần (< 5ms, 0 MiB VRAM, Zero-Network):
- Phân loại 14 ý định:
  * 8 ý định tra cứu (LOOKUP):
    NEXT_FIXTURE, LAST_RESULT, FIXTURE_LIST, STANDINGS, HEAD_TO_HEAD,
    INJURY_NEWS, TRANSFER_NEWS, PLAYER_FORM
  * 6 ý định biên tập (EDITORIAL):
    MATCH_RECAP, TACTICAL_PREVIEW, DAILY_MATCHDAY, TECHNIQUE_GUIDE,
    GEAR_AND_HEALTH, EVENT_PROMO
- Nhận diện câu hỏi tiếng Việt (có dấu và không dấu).
- Bóc tách slot (team, opponent, competition, time_scope, asked_field, is_question)
  chuẩn hóa qua `sports_entities_kb.json` + bí danh phổ biến của Admin Việt Nam.
- Viết lại từ khóa SEO từ câu hỏi thành cụm danh từ chuẩn SEO (không bao giờ giữ nguyên câu hỏi).
- Cung cấp bảng `REQUIRED_FACTS` cho Answerability Gate.
"""

from __future__ import annotations

import re
import time
import unicodedata
from dataclasses import asdict, dataclass
from typing import Any, Dict, List, Optional, Sequence, Set, Tuple

from app.extensions.internal_event_harvester import normalize_sport_type

# ---------------------------------------------------------------------------
# Public constants & schema
# ---------------------------------------------------------------------------

LOOKUP_INTENTS: Tuple[str, ...] = (
    "NEXT_FIXTURE",
    "LAST_RESULT",
    "FIXTURE_LIST",
    "STANDINGS",
    "HEAD_TO_HEAD",
    "INJURY_NEWS",
    "TRANSFER_NEWS",
    "PLAYER_FORM",
)

EDITORIAL_INTENTS: Tuple[str, ...] = (
    "MATCH_RECAP",
    "TACTICAL_PREVIEW",
    "CLUB_STORY",
    "GENERAL_EDITORIAL",
    "DAILY_MATCHDAY",
    "TECHNIQUE_GUIDE",
    "GEAR_AND_HEALTH",
    "EVENT_PROMO",
)

ALL_INTENTS: Tuple[str, ...] = LOOKUP_INTENTS + EDITORIAL_INTENTS

INTENT_GROUP_LOOKUP = "LOOKUP"
INTENT_GROUP_EDITORIAL = "EDITORIAL"

REQUIRED_FACTS: Dict[str, List[str]] = {
    "NEXT_FIXTURE": ["opponent", "kickoff_vn", "competition"],
    "LAST_RESULT": ["opponent", "home_score", "away_score"],
    "FIXTURE_LIST": ["fixtures"],
    "STANDINGS": ["standings_rows"],
    "HEAD_TO_HEAD": ["h2h_matches"],
    "INJURY_NEWS": ["admin_supplied_facts"],
    "TRANSFER_NEWS": ["admin_supplied_facts"],
    "PLAYER_FORM": ["admin_supplied_facts"],
}

INTENT_VI_LABELS: Dict[str, str] = {
    "NEXT_FIXTURE": "Tra cứu trận tiếp theo",
    "LAST_RESULT": "Tra cứu kết quả gần nhất",
    "FIXTURE_LIST": "Tra cứu lịch thi đấu",
    "STANDINGS": "Tra cứu bảng xếp hạng",
    "HEAD_TO_HEAD": "Tra cứu lịch sử đối đầu",
    "INJURY_NEWS": "Tin chấn thương / lực lượng",
    "TRANSFER_NEWS": "Tin chuyển nhượng",
    "PLAYER_FORM": "Phong độ cầu thủ / VĐV",
    "MATCH_RECAP": "Tường thuật / Tóm tắt trận đấu",
    "TACTICAL_PREVIEW": "Nhận định chiến thuật",
    "CLUB_STORY": "Chân dung & Câu chuyện CLB / Cảm nhận thể thao",
    "GENERAL_EDITORIAL": "Bài viết tự do / Tổng hợp chuyên đề",
    "DAILY_MATCHDAY": "Nhịp đập thể thao hôm nay",
    "TECHNIQUE_GUIDE": "Cẩm nang kỹ thuật & luật chơi",
    "GEAR_AND_HEALTH": "Dụng cụ & Sức khỏe thể thao",
    "EVENT_PROMO": "Sự kiện & Ưu đãi SPORTY",
}


@dataclass
class QuerySlots:
    team: Optional[str] = None
    opponent: Optional[str] = None
    competition: Optional[str] = None
    time_scope: str = "ANY"  # "PAST" | "TODAY" | "UPCOMING" | "ANY"
    asked_field: Optional[str] = None  # "opponent" | "kickoff" | "score" | "fixtures" | "rank" | "h2h" | "injury" | "transfer" | "form"
    is_question: bool = False

    def to_dict(self) -> Dict[str, Any]:
        return asdict(self)


# ---------------------------------------------------------------------------
# Fast Vietnamese accent folding
# ---------------------------------------------------------------------------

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


# ---------------------------------------------------------------------------
# Entity registries (KB-backed + Vietnamese sports shorthands + known athletes)
# ---------------------------------------------------------------------------

# Supplemental club/team aliases not present in sports_entities_kb.json
# Values: (canonical_name, sport_type)
_EXTRA_TEAM_ALIASES: Dict[str, Tuple[str, str]] = {
    "m.u": ("Manchester United", "Bóng đá"),
    "man u": ("Manchester United", "Bóng đá"),
    "man u.": ("Manchester United", "Bóng đá"),
    "manchester utd": ("Manchester United", "Bóng đá"),
    "man do": ("Manchester United", "Bóng đá"),
    "man xanh": ("Manchester City", "Bóng đá"),
    "lu doan do": ("Liverpool", "Bóng đá"),
    "bayern": ("Bayern Munich", "Bóng đá"),
    "paris sg": ("Paris Saint-Germain", "Bóng đá"),
    "atletico": ("Atletico Madrid", "Bóng đá"),
    "atletico de madrid": ("Atletico Madrid", "Bóng đá"),
    "real": ("Real Madrid", "Bóng đá"),
    "brighton": ("Brighton", "Bóng đá"),
    "west ham": ("West Ham", "Bóng đá"),
    "everton": ("Everton", "Bóng đá"),
    "fulham": ("Fulham", "Bóng đá"),
    "brentford": ("Brentford", "Bóng đá"),
    "crystal palace": ("Crystal Palace", "Bóng đá"),
    "wolves": ("Wolverhampton", "Bóng đá"),
    "wolverhampton": ("Wolverhampton", "Bóng đá"),
    "nottingham forest": ("Nottingham Forest", "Bóng đá"),
    "bournemouth": ("Bournemouth", "Bóng đá"),
    "leicester": ("Leicester City", "Bóng đá"),
    "leicester city": ("Leicester City", "Bóng đá"),
    "as roma": ("AS Roma", "Bóng đá"),
    "roma": ("AS Roma", "Bóng đá"),
    "lazio": ("Lazio", "Bóng đá"),
    "atalanta": ("Atalanta", "Bóng đá"),
    "fiorentina": ("Fiorentina", "Bóng đá"),
    "sevilla": ("Sevilla", "Bóng đá"),
    "real sociedad": ("Real Sociedad", "Bóng đá"),
    "real betis": ("Real Betis", "Bóng đá"),
    "villarreal": ("Villarreal", "Bóng đá"),
    "rb leipzig": ("RB Leipzig", "Bóng đá"),
    "leipzig": ("RB Leipzig", "Bóng đá"),
    "marseille": ("Marseille", "Bóng đá"),
    "lyon": ("Lyon", "Bóng đá"),
    "as monaco": ("AS Monaco", "Bóng đá"),
    "monaco": ("AS Monaco", "Bóng đá"),
    "ha noi fc": ("Hà Nội FC", "Bóng đá"),
    "clb ha noi": ("Hà Nội FC", "Bóng đá"),
    "cong an ha noi": ("Công An Hà Nội", "Bóng đá"),
    "cahn": ("Công An Hà Nội", "Bóng đá"),
    "thep xanh nam dinh": ("Thép Xanh Nam Định", "Bóng đá"),
    "clb nam dinh": ("Thép Xanh Nam Định", "Bóng đá"),
    "nam dinh fc": ("Thép Xanh Nam Định", "Bóng đá"),
    "hoang anh gia lai": ("Hoàng Anh Gia Lai", "Bóng đá"),
    "hagl": ("Hoàng Anh Gia Lai", "Bóng đá"),
    "the cong viettel": ("Thể Công Viettel", "Bóng đá"),
    "viettel fc": ("Thể Công Viettel", "Bóng đá"),
    "becamex binh duong": ("Becamex Bình Dương", "Bóng đá"),
    "dong a thanh hoa": ("Đông Á Thanh Hóa", "Bóng đá"),
    "hai phong fc": ("Hải Phòng FC", "Bóng đá"),
    "dtvn": ("Đội tuyển Việt Nam", "Bóng đá"),
    "đtvn": ("Đội tuyển Việt Nam", "Bóng đá"),
    "dt viet nam": ("Đội tuyển Việt Nam", "Bóng đá"),
    "tuyen viet nam": ("Đội tuyển Việt Nam", "Bóng đá"),
    "doi tuyen viet nam": ("Đội tuyển Việt Nam", "Bóng đá"),
    "doi tuyen vn": ("Đội tuyển Việt Nam", "Bóng đá"),
    "dt vn": ("Đội tuyển Việt Nam", "Bóng đá"),
    "tuyen vn": ("Đội tuyển Việt Nam", "Bóng đá"),
    "bong da viet nam": ("Đội tuyển Việt Nam", "Bóng đá"),
    "doi tuyen nu viet nam": ("Đội tuyển nữ Việt Nam", "Bóng đá"),
    "tuyen nu viet nam": ("Đội tuyển nữ Việt Nam", "Bóng đá"),
    "tuyen nu bong da viet nam": ("Đội tuyển nữ Việt Nam", "Bóng đá"),
    "doi tuyen nu bong da viet nam": ("Đội tuyển nữ Việt Nam", "Bóng đá"),
    "dt nu viet nam": ("Đội tuyển nữ Việt Nam", "Bóng đá"),
    "dt nu vn": ("Đội tuyển nữ Việt Nam", "Bóng đá"),
    "tuyen nu vn": ("Đội tuyển nữ Việt Nam", "Bóng đá"),
    "nhung co gai kim cuong": ("Đội tuyển nữ Việt Nam", "Bóng đá"),
    "u23 viet nam": ("U23 Việt Nam", "Bóng đá"),
    "u23 vn": ("U23 Việt Nam", "Bóng đá"),
    "u22 viet nam": ("U22 Việt Nam", "Bóng đá"),
    "u22 vn": ("U22 Việt Nam", "Bóng đá"),
    # Basketball clubs (NBA / VBA)
    "lakers": ("Los Angeles Lakers", "Bóng rổ"),
    "la lakers": ("Los Angeles Lakers", "Bóng rổ"),
    "los angeles lakers": ("Los Angeles Lakers", "Bóng rổ"),
    "warriors": ("Golden State Warriors", "Bóng rổ"),
    "golden state warriors": ("Golden State Warriors", "Bóng rổ"),
    "gsw": ("Golden State Warriors", "Bóng rổ"),
    "celtics": ("Boston Celtics", "Bóng rổ"),
    "boston celtics": ("Boston Celtics", "Bóng rổ"),
    "nuggets": ("Denver Nuggets", "Bóng rổ"),
    "denver nuggets": ("Denver Nuggets", "Bóng rổ"),
    "bucks": ("Milwaukee Bucks", "Bóng rổ"),
    "milwaukee bucks": ("Milwaukee Bucks", "Bóng rổ"),
    "miami heat": ("Miami Heat", "Bóng rổ"),
    "saigon heat": ("Saigon Heat", "Bóng rổ"),
    "hanoi buffaloes": ("Hanoi Buffaloes", "Bóng rổ"),
}

# Competitions with canonical name, Vietnamese SEO label, and sport
# Keys are folded aliases
_COMPETITION_ALIAS_MAP: Dict[str, Tuple[str, str]] = {
    "premier league": ("Premier League", "Bóng đá"),
    "ngoai hang anh": ("Premier League", "Bóng đá"),
    "giai ngoai hang anh": ("Premier League", "Bóng đá"),
    "ngoai hang": ("Premier League", "Bóng đá"),
    "epl": ("Premier League", "Bóng đá"),
    "nha": ("Premier League", "Bóng đá"),
    "champions league": ("Champions League", "Bóng đá"),
    "uefa champions league": ("Champions League", "Bóng đá"),
    "cup c1": ("Champions League", "Bóng đá"),
    "c1": ("Champions League", "Bóng đá"),
    "ucl": ("Champions League", "Bóng đá"),
    "europa league": ("Europa League", "Bóng đá"),
    "uefa europa league": ("Europa League", "Bóng đá"),
    "cup c2": ("Europa League", "Bóng đá"),
    "c2": ("Europa League", "Bóng đá"),
    "uel": ("Europa League", "Bóng đá"),
    "la liga": ("La Liga", "Bóng đá"),
    "laliga": ("La Liga", "Bóng đá"),
    "vdqg tay ban nha": ("La Liga", "Bóng đá"),
    "serie a": ("Serie A", "Bóng đá"),
    "seriea": ("Serie A", "Bóng đá"),
    "vdqg y": ("Serie A", "Bóng đá"),
    "vdqg italia": ("Serie A", "Bóng đá"),
    "bundesliga": ("Bundesliga", "Bóng đá"),
    "vdqg duc": ("Bundesliga", "Bóng đá"),
    "ligue 1": ("Ligue 1", "Bóng đá"),
    "ligue1": ("Ligue 1", "Bóng đá"),
    "vdqg phap": ("Ligue 1", "Bóng đá"),
    "v-league 1": ("V-League 1", "Bóng đá"),
    "v-league": ("V-League 1", "Bóng đá"),
    "v.league 1": ("V-League 1", "Bóng đá"),
    "v.league": ("V-League 1", "Bóng đá"),
    "vleague": ("V-League 1", "Bóng đá"),
    "v league": ("V-League 1", "Bóng đá"),
    "v league 1": ("V-League 1", "Bóng đá"),
    "vdqg viet nam": ("V-League 1", "Bóng đá"),
    "asean cup": ("ASEAN Cup", "Bóng đá"),
    "aff cup": ("ASEAN Cup", "Bóng đá"),
    "asian cup": ("Asian Cup", "Bóng đá"),
    "sea games": ("SEA Games", "Bóng đá"),
    "fa cup": ("FA Cup", "Bóng đá"),
    "carabao cup": ("Carabao Cup", "Bóng đá"),
    "world cup": ("World Cup", "Bóng đá"),
    "euro": ("Euro", "Bóng đá"),
    "nba": ("NBA", "Bóng rổ"),
    "vba": ("VBA", "Bóng rổ"),
    "atp": ("ATP", "Tennis"),
    "atp tour": ("ATP", "Tennis"),
    "wta": ("WTA", "Tennis"),
    "grand slam": ("Grand Slam", "Tennis"),
    "wimbledon": ("Wimbledon", "Tennis"),
    "roland garros": ("Roland Garros", "Tennis"),
    "us open": ("US Open", "Tennis"),
    "australian open": ("Australian Open", "Tennis"),
    "bwf": ("BWF", "Cầu lông"),
    "bwf world tour": ("BWF", "Cầu lông"),
    "all england": ("All England", "Cầu lông"),
    "ppa tour": ("PPA Tour", "Pickleball"),
}

_COMPETITION_SEO_VI: Dict[str, str] = {
    "Premier League": "Ngoại hạng Anh",
    "Champions League": "Champions League",
    "Europa League": "Europa League",
    "La Liga": "La Liga",
    "Serie A": "Serie A",
    "Bundesliga": "Bundesliga",
    "Ligue 1": "Ligue 1",
    "V-League 1": "V-League",
    "V-League": "V-League",
    "ASEAN Cup": "ASEAN Cup",
    "Asian Cup": "Asian Cup",
    "SEA Games": "SEA Games",
    "FA Cup": "FA Cup",
    "NBA": "NBA",
    "VBA": "VBA",
    "ATP": "ATP",
    "WTA": "WTA",
    "Grand Slam": "Grand Slam",
    "Wimbledon": "Wimbledon",
    "Roland Garros": "Roland Garros",
    "US Open": "US Open",
    "Australian Open": "Australian Open",
    "BWF": "BWF",
    "PPA Tour": "PPA Tour",
}

# Domestic league fallback when admin asks standings for a club without naming a league
_CLUB_DEFAULT_COMPETITION: Dict[str, str] = {
    "Liverpool": "Premier League",
    "Chelsea": "Premier League",
    "Arsenal": "Premier League",
    "Manchester United": "Premier League",
    "Manchester City": "Premier League",
    "Tottenham Hotspur": "Premier League",
    "Newcastle United": "Premier League",
    "Aston Villa": "Premier League",
    "Brighton": "Premier League",
    "West Ham": "Premier League",
    "Everton": "Premier League",
    "Fulham": "Premier League",
    "Brentford": "Premier League",
    "Crystal Palace": "Premier League",
    "Wolverhampton": "Premier League",
    "Nottingham Forest": "Premier League",
    "Bournemouth": "Premier League",
    "Leicester City": "Premier League",
    "Real Madrid": "La Liga",
    "Barcelona": "La Liga",
    "Atletico Madrid": "La Liga",
    "Sevilla": "La Liga",
    "Real Sociedad": "La Liga",
    "Real Betis": "La Liga",
    "Villarreal": "La Liga",
    "Bayern Munich": "Bundesliga",
    "Borussia Dortmund": "Bundesliga",
    "Bayer Leverkusen": "Bundesliga",
    "RB Leipzig": "Bundesliga",
    "Inter Milan": "Serie A",
    "AC Milan": "Serie A",
    "Juventus": "Serie A",
    "Napoli": "Serie A",
    "AS Roma": "Serie A",
    "Lazio": "Serie A",
    "Atalanta": "Serie A",
    "Fiorentina": "Serie A",
    "Paris Saint-Germain": "Ligue 1",
    "Marseille": "Ligue 1",
    "Lyon": "Ligue 1",
    "AS Monaco": "Ligue 1",
    "Hà Nội FC": "V-League 1",
    "Công An Hà Nội": "V-League 1",
    "Thép Xanh Nam Định": "V-League 1",
    "Hoàng Anh Gia Lai": "V-League 1",
    "Thể Công Viettel": "V-League 1",
    "Becamex Bình Dương": "V-League 1",
    "Đông Á Thanh Hóa": "V-League 1",
    "Hải Phòng FC": "V-League 1",
    "Los Angeles Lakers": "NBA",
    "Golden State Warriors": "NBA",
    "Boston Celtics": "NBA",
    "Denver Nuggets": "NBA",
    "Milwaukee Bucks": "NBA",
    "Miami Heat": "NBA",
    "Saigon Heat": "VBA",
    "Hanoi Buffaloes": "VBA",
}

# Well-known players/athletes across 5 sports -> (canonical_name, default_club_or_None, sport_type)
_KNOWN_PLAYERS: Dict[str, Tuple[str, Optional[str], str]] = {
    "mohamed salah": ("Mohamed Salah", "Liverpool", "Bóng đá"),
    "salah": ("Salah", "Liverpool", "Bóng đá"),
    "van dijk": ("Virgil van Dijk", "Liverpool", "Bóng đá"),
    "virgil van dijk": ("Virgil van Dijk", "Liverpool", "Bóng đá"),
    "trent alexander-arnold": ("Trent Alexander-Arnold", "Liverpool", "Bóng đá"),
    "alisson": ("Alisson Becker", "Liverpool", "Bóng đá"),
    "mac allister": ("Alexis Mac Allister", "Liverpool", "Bóng đá"),
    "luis diaz": ("Luis Diaz", "Liverpool", "Bóng đá"),
    "diogo jota": ("Diogo Jota", "Liverpool", "Bóng đá"),
    "cole palmer": ("Cole Palmer", "Chelsea", "Bóng đá"),
    "palmer": ("Cole Palmer", "Chelsea", "Bóng đá"),
    "nicolas jackson": ("Nicolas Jackson", "Chelsea", "Bóng đá"),
    "bukayo saka": ("Bukayo Saka", "Arsenal", "Bóng đá"),
    "saka": ("Bukayo Saka", "Arsenal", "Bóng đá"),
    "martin odegaard": ("Martin Odegaard", "Arsenal", "Bóng đá"),
    "odegaard": ("Martin Odegaard", "Arsenal", "Bóng đá"),
    "declan rice": ("Declan Rice", "Arsenal", "Bóng đá"),
    "saliba": ("William Saliba", "Arsenal", "Bóng đá"),
    "erling haaland": ("Erling Haaland", "Manchester City", "Bóng đá"),
    "haaland": ("Erling Haaland", "Manchester City", "Bóng đá"),
    "kevin de bruyne": ("Kevin De Bruyne", "Manchester City", "Bóng đá"),
    "de bruyne": ("Kevin De Bruyne", "Manchester City", "Bóng đá"),
    "rodri": ("Rodri", "Manchester City", "Bóng đá"),
    "phil foden": ("Phil Foden", "Manchester City", "Bóng đá"),
    "foden": ("Phil Foden", "Manchester City", "Bóng đá"),
    "bruno fernandes": ("Bruno Fernandes", "Manchester United", "Bóng đá"),
    "marcus rashford": ("Marcus Rashford", "Manchester United", "Bóng đá"),
    "rashford": ("Marcus Rashford", "Manchester United", "Bóng đá"),
    "garnacho": ("Alejandro Garnacho", "Manchester United", "Bóng đá"),
    "hojlund": ("Rasmus Hojlund", "Manchester United", "Bóng đá"),
    "son heung-min": ("Son Heung-min", "Tottenham Hotspur", "Bóng đá"),
    "son heung min": ("Son Heung-min", "Tottenham Hotspur", "Bóng đá"),
    "alexander isak": ("Alexander Isak", "Newcastle United", "Bóng đá"),
    "isak": ("Alexander Isak", "Newcastle United", "Bóng đá"),
    "kylian mbappe": ("Kylian Mbappe", "Real Madrid", "Bóng đá"),
    "mbappe": ("Kylian Mbappe", "Real Madrid", "Bóng đá"),
    "vinicius": ("Vinicius Junior", "Real Madrid", "Bóng đá"),
    "vinicius jr": ("Vinicius Junior", "Real Madrid", "Bóng đá"),
    "vinicius junior": ("Vinicius Junior", "Real Madrid", "Bóng đá"),
    "jude bellingham": ("Jude Bellingham", "Real Madrid", "Bóng đá"),
    "bellingham": ("Jude Bellingham", "Real Madrid", "Bóng đá"),
    "lamine yamal": ("Lamine Yamal", "Barcelona", "Bóng đá"),
    "yamal": ("Lamine Yamal", "Barcelona", "Bóng đá"),
    "pedri": ("Pedri", "Barcelona", "Bóng đá"),
    "lewandowski": ("Robert Lewandowski", "Barcelona", "Bóng đá"),
    "raphinha": ("Raphinha", "Barcelona", "Bóng đá"),
    "harry kane": ("Harry Kane", "Bayern Munich", "Bóng đá"),
    "jamal musiala": ("Jamal Musiala", "Bayern Munich", "Bóng đá"),
    "musiala": ("Jamal Musiala", "Bayern Munich", "Bóng đá"),
    "florian wirtz": ("Florian Wirtz", "Bayer Leverkusen", "Bóng đá"),
    "wirtz": ("Florian Wirtz", "Bayer Leverkusen", "Bóng đá"),
    "lautaro martinez": ("Lautaro Martinez", "Inter Milan", "Bóng đá"),
    "lionel messi": ("Lionel Messi", None, "Bóng đá"),
    "messi": ("Lionel Messi", None, "Bóng đá"),
    "cristiano ronaldo": ("Cristiano Ronaldo", None, "Bóng đá"),
    "ronaldo": ("Cristiano Ronaldo", None, "Bóng đá"),
    "quang hai": ("Nguyễn Quang Hải", "Công An Hà Nội", "Bóng đá"),
    "nguyen quang hai": ("Nguyễn Quang Hải", "Công An Hà Nội", "Bóng đá"),
    "tien linh": ("Nguyễn Tiến Linh", "Becamex Bình Dương", "Bóng đá"),
    "nguyen tien linh": ("Nguyễn Tiến Linh", "Becamex Bình Dương", "Bóng đá"),
    "xuan son": ("Nguyễn Xuân Son", "Thép Xanh Nam Định", "Bóng đá"),
    "nguyen xuan son": ("Nguyễn Xuân Son", "Thép Xanh Nam Định", "Bóng đá"),
    "hoang duc": ("Nguyễn Hoàng Đức", None, "Bóng đá"),
    # Tennis
    "djokovic": ("Novak Djokovic", None, "Tennis"),
    "novak djokovic": ("Novak Djokovic", None, "Tennis"),
    "alcaraz": ("Carlos Alcaraz", None, "Tennis"),
    "carlos alcaraz": ("Carlos Alcaraz", None, "Tennis"),
    "sinner": ("Jannik Sinner", None, "Tennis"),
    "jannik sinner": ("Jannik Sinner", None, "Tennis"),
    "nadal": ("Rafael Nadal", None, "Tennis"),
    "swiatek": ("Iga Swiatek", None, "Tennis"),
    # Badminton
    "viktor axelsen": ("Viktor Axelsen", None, "Cầu lông"),
    "axelsen": ("Viktor Axelsen", None, "Cầu lông"),
    "nguyen thuy linh": ("Nguyễn Thùy Linh", None, "Cầu lông"),
    "thuy linh": ("Nguyễn Thùy Linh", None, "Cầu lông"),
    "le duc phat": ("Lê Đức Phát", None, "Cầu lông"),
    # Basketball
    "lebron james": ("LeBron James", "Los Angeles Lakers", "Bóng rổ"),
    "lebron": ("LeBron James", "Los Angeles Lakers", "Bóng rổ"),
    "stephen curry": ("Stephen Curry", "Golden State Warriors", "Bóng rổ"),
    "steph curry": ("Stephen Curry", "Golden State Warriors", "Bóng rổ"),
    "curry": ("Stephen Curry", "Golden State Warriors", "Bóng rổ"),
    "nikola jokic": ("Nikola Jokic", "Denver Nuggets", "Bóng rổ"),
    "jokic": ("Nikola Jokic", "Denver Nuggets", "Bóng rổ"),
    "jayson tatum": ("Jayson Tatum", "Boston Celtics", "Bóng rổ"),
    # Pickleball
    "ben johns": ("Ben Johns", None, "Pickleball"),
    "anna leigh waters": ("Anna Leigh Waters", None, "Pickleball"),
    "ly hoang nam": ("Lý Hoàng Nam", None, "Pickleball"),
}

# Cached compiled lookup structures
_ENTITY_SLOT_INDEX: Optional[Dict[str, Any]] = None


def _build_slot_index() -> Dict[str, Any]:
    global _ENTITY_SLOT_INDEX
    if _ENTITY_SLOT_INDEX is not None:
        return _ENTITY_SLOT_INDEX

    from app.extensions.sports_entity_normalizer import load_sports_entities_kb

    team_alias_map: Dict[str, Tuple[str, str]] = dict(_EXTRA_TEAM_ALIASES)
    comp_alias_map: Dict[str, Tuple[str, str]] = dict(_COMPETITION_ALIAS_MAP)

    for ent in load_sports_entities_kb():
        etype = str(ent.get("entity_type") or "").upper()
        canon = _clean_text(ent.get("canonical_name"))
        sp = normalize_sport_type(ent.get("sport_type"))
        if not canon:
            continue
        all_keys: List[str] = [canon]
        for field in ("valid_aliases", "aliases_and_typos", "typo_variants", "strict_typos"):
            for x in (ent.get(field) or []):
                xs = _clean_text(x)
                if xs:
                    all_keys.append(xs)

        if etype == "CLUB":
            for k in all_keys:
                kf = _fold_vn(k)
                if kf and len(kf) >= 2 and kf not in ("mu", "m.u", "m.u.", "mc"):
                    team_alias_map.setdefault(kf, (canon, sp))
        elif etype == "LEAGUE":
            # Skip generic rating / rule systems like DUPR or FIBA 3x3 as "competition"
            if canon in ("DUPR", "FIBA 3x3"):
                continue
            target_canon = "V-League 1" if canon == "V-League" else canon
            for k in all_keys:
                kf = _fold_vn(k)
                if kf and len(kf) >= 2:
                    comp_alias_map.setdefault(kf, (target_canon, sp))

    def _compile_keys(keys: Sequence[str]) -> re.Pattern[str]:
        ordered = sorted(set(keys), key=lambda s: (-len(s), s))
        parts = [re.escape(k).replace(r"\ ", r"\s+") for k in ordered]
        return re.compile(rf"(?<![a-z0-9])(?:{'|'.join(parts)})(?![a-z0-9])", re.IGNORECASE)

    _ENTITY_SLOT_INDEX = {
        "team_map": team_alias_map,
        "team_re": _compile_keys(list(team_alias_map.keys())),
        "comp_map": comp_alias_map,
        "comp_re": _compile_keys(list(comp_alias_map.keys())),
        "player_map": _KNOWN_PLAYERS,
        "player_re": _compile_keys(list(_KNOWN_PLAYERS.keys())),
    }
    return _ENTITY_SLOT_INDEX


# ---------------------------------------------------------------------------
# Compiled intent & question detection regexes (folded lowercase Vietnamese)
# ---------------------------------------------------------------------------

# Special short team tokens handled with context guards in sports_entity_normalizer
_MU_SHORT_RE = re.compile(r"(?<![A-Za-zÀ-ỹ0-9])(?:m\.u|mu)(?![A-Za-zÀ-ỹ0-9])", re.IGNORECASE)
_MC_SHORT_RE = re.compile(r"(?<![A-Za-zÀ-ỹ0-9])mc(?![A-Za-zÀ-ỹ0-9])", re.IGNORECASE)

# Ambiguous "real" guard (don't match "real time")
_REAL_NON_CLUB_RE = re.compile(r"\breal\s+(?:time|estate|life)\b", re.IGNORECASE)
# Ambiguous "nha" guard (Vietnamese "nhà" in "sân nhà", "chủ nhà", "tại nhà", "nhà nghề", "ở nhà")
_NHA_NON_LEAGUE_RE = re.compile(r"(?:\b(?:san|chu|tai|o|trong|ve|cua|doi|nha\s+nghe)\s+nha\b|\bnha\s+(?:nghe|vo\s+dich|cai|tai\s+tro|bao|thi\s+dau)\b)", re.IGNORECASE)
# Ambiguous "villa" guard
_VILLA_NON_CLUB_RE = re.compile(r"\b(?:biet\s+thu|resort|khach\s+san)\s+villa\b", re.IGNORECASE)

# Matchup pattern ("A vs B", "A đấu với B", "A đối đầu B", "A gặp B")
_MATCHUP_RE = re.compile(
    r"\b([A-Za-zÀ-ỹ][A-Za-zÀ-ỹ0-9.\- ]{1,26}?)\s+(?:vs\.?|v\.s\.?|đấu\s+với|đối\s+đầu|chạm\s+trán)\s+([A-Za-zÀ-ỹ][A-Za-zÀ-ỹ0-9.\- ]{1,26})\b",
    re.IGNORECASE,
)

# Question cues (accent-folded Vietnamese)
_QUESTION_STRONG_RE = re.compile(
    r"(?<![a-z0-9])(?:"
    r"gap\s+ai|da\s+voi\s+ai|dau\s+voi\s+ai|tranh\s+tai\s+voi\s+ai|"
    r"doi\s+thu\s+(?:tiep\s+theo|sap\s+toi|ke\s+tiep|vong\s+toi|cua\s+\S+\s+)?la\s+ai|"
    r"gap\s+doi\s+(?:bong\s+)?nao|gap\s+doi\s+thu\s+nao|da\s+voi\s+doi\s+nao|"
    r"khi\s+nao|may\s+gio|luc\s+nao|bao\s+gio|ngay\s+nao|ngay\s+may|thu\s+may|"
    r"xep\s+thu\s+may|dung\s+thu\s+may|hang\s+may|vi\s+tri\s+thu\s+may|top\s+may|"
    r"bao\s+nhieu\s+diem|duoc\s+may\s+diem|ghi\s+bao\s+nhieu|ghi\s+may\s+ban|bao\s+nhieu\s+(?:ban|kg|lbs|gam|gram|mm|phut|tien|diem)|"
    r"thang\s+hay\s+thua|ket\s+qua\s+(?:the\s+nao|ra\s+sao|sao\s+roi|bao\s+nhieu)|"
    r"ti\s+so\s+(?:bao\s+nhieu|the\s+nao|ra\s+sao|may\s+may)|ty\s+so\s+(?:bao\s+nhieu|the\s+nao|ra\s+sao|may\s+may)|"
    r"ai\s+thang\s+nhieu\s+hon|gap\s+nhau\s+may\s+lan|"
    r"la\s+ai|la\s+gi|o\s+dau|tai\s+sao|vi\s+sao|lam\s+sao\s+de|lam\s+the\s+nao|"
    r"the\s+nao|ra\s+sao|sao\s+roi|nhu\s+the\s+nao|"
    r"nghi\s+bao\s+lau|vang\s+mat\s+bao\s+lau|vang\s+ai|ai\s+vang\s+mat|ai\s+chan\s+thuong|"
    r"mua\s+ai|ban\s+ai|chieu\s+mo\s+ai|sang\s+doi\s+nao|ve\s+doi\s+nao|di\s+dau|ve\s+dau|sang\s+dau|"
    r"nen\s+chon\s+.{1,35}\s+nao|chon\s+.{1,25}\s+nao|loai\s+nao\s+(?:tot|phu\s+hop)|co\s+nen\b|"
    r"co\s+nhung\s+tran\s+nao|co\s+tran\s+nao|da\s+voi\s+nhung\s+ai"
    r")(?![a-z0-9])",
    re.IGNORECASE,
)

_QUESTION_YESNO_RE = re.compile(
    r"(?:"
    r"\bco\s+(?:bi\s+|kip\s+|duoc\s+|phai\s+|the\s+|chuyen\s+|gia\s+nhap\s+|roi\s+|mua\s+|ban\s+|da\s+|ra\s+san\s+|thi\s+dau\s+|thang\s+|thua\s+|chan\s+thuong\s+|vang\s+mat\s+)?[a-z0-9 ]{2,45}\s+khong\s*$|"
    r"\b(?:thang|thua|hoa|chan\s+thuong|ra\s+san|kip\s+da|kip\s+tro\s+lai|tro\s+lai|chuyen\s+nhuong|gia\s+nhap|duoc|chua)\s+(?:khong|chua)\s*$"
    r")",
    re.IGNORECASE,
)

# Time scope cues
_TIME_UPCOMING_RE = re.compile(
    r"(?<![a-z0-9])(?:tiep\s+theo|sap\s+toi|ke\s+tiep|vong\s+toi|tuan\s+toi|thang\s+toi|tran\s+toi|"
    r"ngay\s+mai|cuoi\s+tuan\s+toi|cuoi\s+tuan\s+nay|sap\s+da|sap\s+gap|se\s+gap|se\s+da|se\s+dau|"
    r"lich\s+thi\s+dau|lich\s+dau|lich\s+da|lich\s+trinh|5\s+tran\s+toi|3\s+tran\s+toi|mua\s+he\s+toi|ky\s+chuyen\s+nhuong\s+toi)(?![a-z0-9])",
    re.IGNORECASE,
)
_TIME_PAST_RE = re.compile(
    r"(?<![a-z0-9])(?:vua\s+roi|hom\s+qua|dem\s+qua|toi\s+qua|sang\s+nay\s+vua|gan\s+nhat|vong\s+truoc|"
    r"tran\s+truoc|moi\s+nhat|moi\s+day|tuan\s+truoc|da\s+ket\s+thuc|chung\s+cuoc|lich\s+su\s+doi\s+dau|"
    r"thanh\s+tich\s+doi\s+dau|5\s+tran\s+gan\s+nhat|5\s+lan\s+gap)(?![a-z0-9])",
    re.IGNORECASE,
)
_TIME_TODAY_RE = re.compile(
    r"(?<![a-z0-9])(?:hom\s+nay|toi\s+nay|dem\s+nay|sang\s+nay|chieu\s+nay|trua\s+nay|ngay\s+hom\s+nay|hien\s+tai)(?![a-z0-9])",
    re.IGNORECASE,
)

# ---------------------------------------------------------------------------
# Intent-specific cue patterns
# ---------------------------------------------------------------------------

# 1. INJURY_NEWS vs GEAR_AND_HEALTH prevention guard
_INJURY_NEWS_RE = re.compile(
    r"(?<![a-z0-9])(?:"
    r"tin\s+chan\s+thuong|tinh\s+hinh\s+chan\s+thuong|danh\s+sach\s+chan\s+thuong|cap\s+nhat\s+chan\s+thuong|"
    r"co\s+(?:bi\s+)?chan\s+thuong|bi\s+chan\s+thuong|chan\s+thuong\s+(?:nang\s+khong|bao\s+lau|ra\s+sao|the\s+nao|moi\s+nhat|cua)|"
    r"vang\s+mat|vang\s+ai|ai\s+vang|nghi\s+thi\s+dau|nghi\s+bao\s+lau|treo\s+gio|"
    r"khi\s+nao\s+(?:\S+\s+){0,3}(?:tro\s+lai|binh\s+phuc|tai\s+xuat)|"
    r"co\s+kip\s+(?:ra\s+san|da|thi\s+dau|tro\s+lai|binh\s+phuc)|"
    r"co\s+ra\s+san\s+(?:tran\s+\S+\s+)?khong|co\s+da\s+duoc\s+khong|tinh\s+hinh\s+luc\s+luong\s+(?:chan\s+thuong|cua)"
    r")(?![a-z0-9])",
    re.IGNORECASE,
)
_HEALTH_PREVENTION_RE = re.compile(
    r"(?<![a-z0-9])(?:"
    r"phong\s+(?:tranh|ngua)|giam\s+(?:nguy\s+co|chan\s+thuong)|chong\s+(?:dau|moi|lat|chuot\s+rut)|"
    r"khoi\s+dong|gian\s+co|phuc\s+hoi\s+sau\s+(?:khi\s+choi|tran|tap)|fifa\s*11|"
    r"chon\s+(?:giay|vot|day\s+vot|phu\s+kien)|meo\s+|cach\s+(?:tri|xu\s+ly|phong|giam)|"
    r"bai\s+tap|dinh\s+duong|dien\s+giai|bu\s+nuoc|tennis\s+elbow|do\s+moi\s+co\s+tay|bao\s+ve\s+(?:khop|day\s+chang|acl)"
    r")(?![a-z0-9])",
    re.IGNORECASE,
)

# 2. TRANSFER_NEWS
_TRANSFER_NEWS_RE = re.compile(
    r"(?<![a-z0-9])(?:"
    r"chuyen\s+nhuong|tin\s+don\s+chuyen\s+nhuong|thi\s+truong\s+chuyen\s+nhuong|bom\s+tan|"
    r"gia\s+nhap|chieu\s+mo|ky\s+hop\s+dong|gia\s+han\s+hop\s+dong|thanh\s+ly\s+hop\s+dong|"
    r"cho\s+muon\s+cau\s+thu|mua\s+(?:cau\s+thu|tien\s+dao|tien\s+ve|hau\s+ve|thu\s+mon|trung\s+ve|ai)|"
    r"ban\s+(?:cau\s+thu|ai)|roi\s+(?:clb|doi|anfield|old\s+trafford|emirates|bernabeu|san|liverpool|chelsea|arsenal|mu|manchester\s+united|manchester\s+city|man\s+city|real\s+madrid|real|barcelona|barca|paris\s+saint-germain|psg|bayern\s+munich|bayern|tottenham|newcastle|inter\s+milan|ac\s+milan|juventus|dortmund|doi\s+tuyen\s+viet\s+nam|dtvn|mc)|"
    r"co\s+(?:sang|den|gia\s+nhap|roi|mua|ban|chieu\s+mo)|cap\s+ben|ben\s+do\s+moi|"
    r"phi\s+chuyen\s+nhuong|muc\s+tieu\s+(?:mua\s+sam|chuyen\s+nhuong)|di\s+dau\s+mua\s+toi|ve\s+doi\s+nao|sang\s+doi\s+nao"
    r")(?![a-z0-9])",
    re.IGNORECASE,
)

# 3. PLAYER_FORM
_PLAYER_FORM_RE = re.compile(
    r"(?<![a-z0-9])(?:"
    r"phong\s+do\s+(?:\S+\s+){0,4}(?:gan\s+day|hien\s+tai|mua\s+nay|cua|ra\s+sao|the\s+nao)|"
    r"ghi\s+(?:bao\s+nhieu|may)\s+ban|bao\s+nhieu\s+(?:ban\s+thang|kien\s+tao|diem\s+trung\s+binh)|"
    r"hieu\s+suat\s+(?:ghi\s+ban|thi\s+dau)|thong\s+ke\s+(?:mua\s+nay|gan\s+day|ghi\s+ban|cua)|"
    r"dao\s+nay\s+(?:da|choi|danh|thi\s+dau)\s+(?:the\s+nao|ra\s+sao|tot\s+khong)|"
    r"mua\s+nay\s+(?:da|choi|ghi|thi\s+dau)\s+(?:the\s+nao|ra\s+sao|bao\s+nhieu|may)|"
    r"vua\s+pha\s+luoi|so\s+ban\s+thang\s+cua|so\s+kien\s+tao\s+cua"
    r")(?![a-z0-9])",
    re.IGNORECASE,
)
_PLAYER_ROLE_WORD_RE = re.compile(
    r"(?<![a-z0-9])(?:cau\s+thu|tien\s+dao|tien\s+ve|hau\s+ve|thu\s+mon|ngoi\s+sao|tay\s+vot|vdv|van\s+dong\s+vien|chan\s+sut)(?![a-z0-9])",
    re.IGNORECASE,
)

# 4. STANDINGS
_STANDINGS_RE = re.compile(
    r"(?<![a-z0-9])(?:"
    r"bang\s+xep\s+hang|bxh|standings|ranking|"
    r"xep\s+thu\s+may|dung\s+thu\s+may|hang\s+may|vi\s+tri\s+(?:thu\s+may|hien\s+tai|cua|tren\s+bxh)|"
    r"dang\s+(?:dung|xep)\s+(?:thu|hang|vi\s+tri)|"
    r"top\s+(?:4|5|6|8|10|dau|may)|nhom\s+(?:dau\s+bang|xuong\s+hang|du\s+c1)|"
    r"(?:duoc|co)\s+(?:bao\s+nhieu|may)\s+diem|kem\s+doi\s+dau\s+bang|cuoc\s+dua\s+diem\s+so"
    r")(?![a-z0-9])",
    re.IGNORECASE,
)
_RANKING_SYSTEM_GUIDE_RE = re.compile(
    r"(?<![a-z0-9])(?:he\s+thong\s+xep\s+hang\s+dupr|cach\s+tinh\s+diem\s+dupr|dupr\s+la\s+gi|luat\s+tinh\s+diem)(?![a-z0-9])",
    re.IGNORECASE,
)

# 5. HEAD_TO_HEAD
_H2H_RE = re.compile(
    r"(?<![a-z0-9])(?:"
    r"lich\s+su\s+doi\s+dau|thanh\s+tich\s+doi\s+dau|thong\s+ke\s+doi\s+dau|"
    r"head\s+to\s+head|h2h|doi\s+dau\s+gan\s+day|thanh\s+tich\s+gap\s+nhau|"
    r"ai\s+thang\s+nhieu\s+hon|gap\s+nhau\s+may\s+lan|"
    r"(?:5|10)\s+(?:tran|lan)\s+(?:doi\s+dau|gap\s+nhau)\s*(?:gan\s+nhat)?|"
    r"ty\s+le\s+thang\s+(?:giua|khi\s+gap)|doi\s+dau\s+(?:the\s+nao|ra\s+sao)"
    r")(?![a-z0-9])",
    re.IGNORECASE,
)

# 6. NEXT_FIXTURE
_NEXT_FIXTURE_OPPONENT_RE = re.compile(
    r"(?<![a-z0-9])(?:"
    r"(?:se\s+|sap\s+)?gap\s+ai|da\s+voi\s+ai|dau\s+voi\s+ai|tranh\s+tai\s+voi\s+ai|"
    r"gap\s+doi\s+(?:bong\s+)?nao|gap\s+doi\s+thu\s+nao|da\s+voi\s+doi\s+nao|"
    r"doi\s+thu\s+(?:tiep\s+theo|sap\s+toi|ke\s+tiep|vong\s+toi|tuan\s+toi|toi\s+cua)"
    r")(?![a-z0-9])",
    re.IGNORECASE,
)
_NEXT_FIXTURE_KICKOFF_RE = re.compile(
    r"(?<![a-z0-9])(?:"
    r"(?:khi\s+nao|may\s+gio|luc\s+nao|bao\s+gio|ngay\s+nao)\s+(?:\S+\s+){0,4}(?:da|thi\s+dau|ra\s+san|gap|khai\s+cuoc)|"
    r"(?:da|thi\s+dau|ra\s+san|tran\s+(?:tiep\s+theo|sap\s+toi|toi|ke\s+tiep))\s+(?:khi\s+nao|may\s+gio|luc\s+nao|bao\s+gio|ngay\s+nao|ngay\s+may)|"
    r"(?<!\d\s)tran\s+(?:tiep\s+theo|sap\s+toi|ke\s+tiep|toi)\s+cua\b|"
    r"lich\s+(?:da|thi\s+dau)\s+tran\s+(?:tiep\s+theo|toi|sap\s+toi)\s+cua\b"
    r")(?![a-z0-9])",
    re.IGNORECASE,
)
_PLURAL_FIXTURES_RE = re.compile(
    r"(?<![a-z0-9])(?:[2-9]|1\d)\s+tran\s+(?:toi|sap\s+toi|tiep\s+theo|ke\s+tiep)(?![a-z0-9])",
    re.IGNORECASE,
)

# 7. LAST_RESULT
_LAST_RESULT_RE = re.compile(
    r"(?<![a-z0-9])(?:"
    r"ket\s+qua\s+(?:tran\s+)?(?:gan\s+nhat|vua\s+roi|moi\s+nhat|hom\s+qua|dem\s+qua|vong\s+truoc)|"
    r"(?:tran|vong)\s+(?:vua\s+roi|gan\s+nhat|hom\s+qua|dem\s+qua|truoc)\s+(?:\S+\s+){0,4}(?:thang|thua|hoa|ket\s+qua|ti\s+so|ty\s+so|da\s+sao|the\s+nao|ra\s+sao)|"
    r"(?:thang\s+hay\s+thua|thang\s+khong|co\s+thang\s+khong|thua\s+khong|hoa\s+khong)|"
    r"(?:ti\s+so|ty\s+so)\s+(?:\S+\s+){0,5}(?:bao\s+nhieu|the\s+nao|ra\s+sao|may\s+may|vua\s+roi|gan\s+nhat|hom\s+qua|dem\s+qua)|"
    r"(?:hom\s+qua|dem\s+qua|toi\s+qua|vua\s+roi)\s+(?:\S+\s+){1,4}(?:da\s+(?:the\s+nao|ra\s+sao|sao\s+roi)|ket\s+qua|ti\s+so|ty\s+so|thang|thua|hoa)|"
    r"ket\s+qua\s+(?:cua\s+)?(?:\S+\s+){1,4}(?:the\s+nao|ra\s+sao|sao\s+roi|hom\s+qua|dem\s+qua|vua\s+roi|gan\s+nhat|moi\s+nhat)"
    r")(?![a-z0-9])",
    re.IGNORECASE,
)

# 8. FIXTURE_LIST
_FIXTURE_LIST_RE = re.compile(
    r"(?<![a-z0-9])(?:"
    r"lich\s+thi\s+dau|lich\s+dau\b|lich\s+trinh\s+(?:thi\s+dau|cac\s+tran)|"
    r"lich\s+da\s+(?:thang|tuan|vong|cua|cac\s+tran|ngoai\s+hang|premier|champions|c1|la\s+liga|serie|bundesliga|ligue|v-league|nba)|"
    r"cac\s+tran\s+(?:\S+\s+){0,4}(?:sap\s+toi|vong\s+toi|tuan\s+toi|tuan\s+nay|cuoi\s+tuan|hom\s+nay|toi\s+nay|dang\s+chu\s+y)|"
    r"danh\s+sach\s+(?:tran\s+dau|lich\s+dau)|"
    r"(?:co\s+nhung\s+tran\s+nao|co\s+tran\s+nao)\b|"
    r"(?:[2-9]|1\d)\s+tran\s+(?:toi|sap\s+toi|tiep\s+theo)\s+cua\b|"
    r"lich\s+phat\s+song\s+(?:bong\s+da|ngoai\s+hang|c1|champions|v-league)"
    r")(?![a-z0-9])",
    re.IGNORECASE,
)

# 9. Existing 6 EDITORIAL intent patterns (compatible with Stage 1–3)
_RECAP_CUE_RE = re.compile(
    r"(?<![a-z0-9])(?:tom\s+tat\s+dien\s+bien|dien\s+bien\s+tran|ket\s+qua\s+tran|tuong\s+thuat|"
    r"nguoc\s+dong|chien\s+thang|vuot\s+qua|danh\s+bai|ha\s+guc|sau\s+tran\s+dau|ban\s+thang\s+phut|review\s+tran)(?![a-z0-9])",
    re.IGNORECASE,
)
_PREVIEW_CUE_RE = re.compile(
    r"(?<![a-z0-9])(?:nhan\s+dinh|du\s+doan|truoc\s+tran|dai\s+chien|so\s+tai|doi\s+dau|cham\s+tran|"
    r"phan\s+tich\s+(?:tran|chien\s+thuat)|soi\s+keo|vs\.?|dau\s+voi)(?![a-z0-9])",
    re.IGNORECASE,
)
_CLUB_STORY_CUE_RE = re.compile(
    r"(?<![a-z0-9])(?:"
    r"doi\s+bong\s+(?:toi|minh|chung\s+ta)\s+yeu|doi\s+bong\s+yeu\s+thich|"
    r"(?:toi|minh|chung\s+ta)\s+yeu|tinh\s+yeu\s+(?:voi|danh\s+cho)|"
    r"chan\s+dung|cau\s+chuyen|hanh\s+trinh|cam\s+nhan|ky\s+niem|ky\s+uc|"
    r"truyen\s+thong|di\s+san|bieu\s+tuong|huyen\s+thoai|tu\s+hao|niem\s+tu\s+hao|"
    r"truyen\s+cam\s+hung|cam\s+hung|vuot\s+kho|co\s+gai\s+kim\s+cuong|khat\s+vong|"
    r"trai\s+tim|gan\s+bo|mai\s+yeu|dong\s+hanh|co\s+vu|ham\s+mo|yeu\s+men|"
    r"lich\s+su\s+(?:hinh\s+thanh|phat\s+trien|clb|doi\s+bong|cua)|"
    r"ban\s+sac\s+(?:cua|clb|doi\s+bong|rieng|van\s+hoa)|"
    r"triet\s+ly\s+(?:cua|clb|doi\s+bong)|"
    r"(?:vi\s+sao|tai\s+sao)\s+(?:toi|minh|fan|nhieu\s+nguoi)\s+(?:yeu|thich|co\s+vu|chon)"
    r")(?![a-z0-9])",
    re.IGNORECASE,
)
_EDITORIAL_ANGLE_STORY_RE = re.compile(
    r"(?<![a-z0-9])(?:hanh\s+trinh|ky\s+vong|dinh\s+huong|muc\s+tieu|cam\s+hung|"
    r"ban\s+sac|cau\s+chuyen|cong\s+dong|di\s+san|tu\s+hao|cam\s+nhan)(?![a-z0-9])",
    re.IGNORECASE,
)
_FLEX_VN_TEAM_RE = re.compile(
    r"(?<![a-z0-9])(?:(?:doi\s+tuyen|tuyen|dt|u23|u22)\s+(?:bong\s+da\s+)?(?:nu\s+)?(?:bong\s+da\s+)?(?:vn|viet\s+nam))(?![a-z0-9])",
    re.IGNORECASE,
)
_DAILY_CUE_RE = re.compile(
    r"(?<![a-z0-9])(?:hom\s+nay|toi\s+nay|dem\s+nay|sang\s+nay|chieu\s+nay|lich\s+(?:thi\s+dau|da|san)\s+hom\s+nay|"
    r"keo\s+hom\s+nay|cap\s+keo\s+hom\s+nay|nhip\s+dap\s+.*hom\s+nay|cuoi\s+tuan\s+nay)(?![a-z0-9])",
    re.IGNORECASE,
)
_SPORTY_INTERNAL_DAILY_RE = re.compile(
    r"(?<![a-z0-9])(?:sporty|san\s+bong|san\s+cau\s+long|san\s+pickleball|san\s+tennis|san\s+bong\s+ro|"
    r"lich\s+san|cap\s+keo|keo\s+san|nhip\s+dap|diem\s+tin\s+the\s+thao)(?![a-z0-9])",
    re.IGNORECASE,
)
_EVENT_PROMO_RE = re.compile(
    r"(?<![a-z0-9])(?:giai\s+dau\s+phong\s+trao|giai\s+phong\s+trao|khai\s+truong|uu\s+dai|khuyen\s+mai|voucher|giam\s+gia|"
    r"su\s+kien|dang\s+ky|le\s+phi|giai\s+thuong|cup\s+sporty|sporty\s+open|open\s+20\d{2}|mo\s+san|combo\s+dat\s+san)(?![a-z0-9])",
    re.IGNORECASE,
)
_EVENT_GENERIC_TOURNAMENT_RE = re.compile(
    r"(?<![a-z0-9])(?:giai\s+dau|to\s+chuc\s+giai|giai\s+mo\s+rong|giai\s+tu\s+hung)(?![a-z0-9])",
    re.IGNORECASE,
)
_GEAR_HEALTH_RE = re.compile(
    r"(?<![a-z0-9])(?:chon\s+vot|vot\s+(?:pickleball|cau\s+long|tennis)|day\s+vot|cang\s+cuoc|muc\s+cang|"
    r"giay\s+(?:dinh|bong|cau|tennis|pickleball|chay)|dinh\s+tf|dinh\s+ag|multifilament|polyester|"
    r"moi\s+co\s+tay|dau\s+khuyu\s+tay|tennis\s+elbow|chan\s+thuong|khoi\s+dong|gian\s+co|"
    r"dien\s+giai|dinh\s+duong|the\s+luc|phuc\s+hoi|achilles|day\s+chang|acl|dung\s+cu|16mm|215g|"
    r"4u|5u|chuot\s+rut|lat\s+co\s+chan|boc\s+ong\s+dong|size\s+5|size\s+4|phu\s+kien\s+ra\s+san|tham\s+pvc)(?![a-z0-9])",
    re.IGNORECASE,
)
_TECH_RULE_RE = re.compile(
    r"(?<![a-z0-9])(?:ky\s+thuat|chien\s+thuat|thoat\s+pressing|luat\s+|fiba\s+3x3|3x3|5x5|"
    r"dink|kitchen|two-bounce|two\s+bounce|third\s+shot|bo\s+phap|chasse|smash|topspin|serve\s*&\s*volley|serve\s+and\s+volley|"
    r"tie-break|tiebreak|pick\s+and\s+roll|pick\s*&\s*roll|zone\s+defense|cam\s+nang|huong\s+dan|cach\s+(?:danh|choi|tap|nem|sut|do\s+bong)|"
    r"cai\s+thien|trai\s+tay|thuan\s+tay|cu\s+danh|nang\s+cao\s+ky\s+nang|sua\s+loi|khac\s+phuc\s+loi|giu\s+thang\s+bang|bat\s+nhay|"
    r"san\s+7|san\s+5|drop\s+shot|bo\s+nho|dap\s+cau|phong\s+cau|xoay\s+vong|danh\s+doi|half-space|counter-press|"
    r"viet\s+vi|dupr|nem\s+3\s+diem|layup|rebound|buoc\s+mot|scanning|thu\s+mon|cat\s+cau)(?![a-z0-9])",
    re.IGNORECASE,
)

_CLUB_STORY_YEAR_RE = re.compile(
    r"(?<![a-z0-9])(?:202[6-9]|2030|mua\s+(?:giai\s+)?(?:nay|moi|toi|hien\s+tai|20\d{2})|huong\s+toi|chu\s+ky|lo\s+trinh|tuong\s+lai|the\s+he\s+ke\s+can|sea\s+games)(?![a-z0-9])",
    re.IGNORECASE,
)
_EXPLICIT_YEAR_SEASON_RE = re.compile(
    r"\b(?:(?:asian\s+cup|world\s+cup|asean\s+cup|aff\s+cup|sea\s+games|euro|v-league|champions\s+league|premier\s+league)\s+20[2-3]\d(?:/\d{2,4})?|20[2-3]\d(?:\s*[-/]\s*(?:20)?[2-3]\d)?)\b",
    re.IGNORECASE,
)
_TEMPORAL_EVENT_RE = re.compile(
    r"(?<![a-z0-9])("
    r"(?:asian\s+cup|world\s+cup|asean\s+cup|aff\s+cup|sea\s+games|euro|olympic)\s+20[2-3]\d"
    r"|sea\s+games|asian\s+cup|world\s+cup"
    r")(?![a-z0-9])",
    re.IGNORECASE,
)
_TEMPORAL_SEASON_RE = re.compile(
    r"(?<![a-z0-9])(?:mua\s+giai\s+)?(20[2-3]\d\s*[-/]\s*(?:20)?[2-3]\d)(?![a-z0-9])",
    re.IGNORECASE,
)
_TEMPORAL_THIS_SEASON_RE = re.compile(
    r"(?<![a-z0-9])(?:mua\s+giai\s+hien\s+tai|mua\s+giai\s+nay|mua\s+nay)(?![a-z0-9])",
    re.IGNORECASE,
)
_TEMPORAL_NEW_SEASON_RE = re.compile(
    r"(?<![a-z0-9])(?:mua\s+giai\s+moi|mua\s+giai\s+toi|mua\s+toi)(?![a-z0-9])",
    re.IGNORECASE,
)
_TEMPORAL_YEAR_ONLY_RE = re.compile(r"\b(202[6-9]|2030)\b")


def _extract_temporal_focus(
    core_norm: str,
    core_folded: str,
    *,
    team: Optional[str],
    competition: Optional[str],
    player_name: Optional[str],
) -> str:
    """Trích xuất trọng tâm thời gian / chiến dịch / mùa giải cụ thể (thuần CPU < 0.1ms)."""
    subject = _clean_text(team or player_name or "")

    # 1. Explicit Vietnam National Team 2027 cycle ("ĐTVN 2027")
    if team == "Đội tuyển Việt Nam" and re.search(r"\b2027\b", core_folded) and "sea games" not in core_folded:
        return "Chu kỳ chuẩn bị hướng tới mục tiêu năm 2027 (Asian Cup 2027 & đấu trường khu vực)"

    # 2. Explicit tournament (+ optional year), e.g. "U23 Việt Nam SEA Games", "World Cup 2026"
    m_ev = _TEMPORAL_EVENT_RE.search(core_folded)
    if m_ev:
        ev_raw = _clean_text(m_ev.group(1))
        ev_disp = re.sub(r"\bsea\s+games\b", "SEA Games", ev_raw, flags=re.IGNORECASE)
        ev_disp = re.sub(r"\basian\s+cup\b", "Asian Cup", ev_disp, flags=re.IGNORECASE)
        ev_disp = re.sub(r"\bworld\s+cup\b", "World Cup", ev_disp, flags=re.IGNORECASE)
        ev_disp = re.sub(r"\basean\s+cup\b", "ASEAN Cup", ev_disp, flags=re.IGNORECASE)
        ev_disp = re.sub(r"\baff\s+cup\b", "AFF Cup", ev_disp, flags=re.IGNORECASE)
        ev_disp = re.sub(r"\beuro\b", "Euro", ev_disp, flags=re.IGNORECASE)
        ev_disp = re.sub(r"\bolympic\b", "Olympic", ev_disp, flags=re.IGNORECASE)
        return f"Chiến dịch {ev_disp} của {subject}" if subject else f"Chiến dịch {ev_disp}"

    # 3. Explicit multi-year season (e.g. "mùa giải 2026/27", "2026-27")
    m_sea = _TEMPORAL_SEASON_RE.search(core_folded)
    if m_sea:
        season_disp = re.sub(r"\s+", "", m_sea.group(1))
        return f"Mùa giải {season_disp} của {subject}" if subject else f"Mùa giải {season_disp}"

    # 4. Current season ("Arsenal mùa này")
    if _TEMPORAL_THIS_SEASON_RE.search(core_folded):
        return f"Hành trình mùa giải hiện tại của {subject}" if subject else "Hành trình mùa giải hiện tại"

    # 5. Upcoming/new season ("mùa giải mới", "mùa giải tới")
    if _TEMPORAL_NEW_SEASON_RE.search(core_folded):
        return f"Chu kỳ chuẩn bị mùa giải mới của {subject}" if subject else "Chu kỳ chuẩn bị mùa giải mới"

    # 6. Explicit future year (e.g. "MU 2027")
    m_yr = _TEMPORAL_YEAR_ONLY_RE.search(core_folded)
    if m_yr:
        yr = m_yr.group(1)
        if subject:
            return f"Chu kỳ chuẩn bị hướng tới mục tiêu năm {yr} của {subject}"
        return f"Định hướng giai đoạn năm {yr}"

    return ""

# Sport fallback indicators for quick sport detection when no KB entity matched
_SPORT_HINTS_RE: Tuple[Tuple[str, re.Pattern[str]], ...] = (
    ("Pickleball", re.compile(r"(?<![a-z0-9])(?:pickleball|picklebal|pickeball|dink|kitchen|non-volley|two-bounce|third\s+shot|paddle|dupr|ppa\s+tour)(?![a-z0-9])")),
    ("Cầu lông", re.compile(r"(?<![a-z0-9])(?:cau\s+long|badminton|badmiton|bwf|cang\s+cuoc|dap\s+cau|phong\s+cau|bo\s+phap|tham\s+pvc|4u|5u|axelsen|thuy\s+linh)(?![a-z0-9])")),
    ("Tennis", re.compile(r"(?<![a-z0-9])(?:tennis|tenis|quan\s+vot|topspin|grand\s+slam|wimbledon|roland\s+garros|us\s+open|australian\s+open|serve\s*&\s*volley|tie-break|tiebreak|multifilament|atp|wta|djokovic|alcaraz|sinner|nadal)(?![a-z0-9])")),
    ("Bóng rổ", re.compile(r"(?<![a-z0-9])(?:bong\s+ro|basketball|basketbal|fiba|nba|vba|3x3|5x5|pick\s+and\s+roll|zone\s+defense|rebound|layup|nem\s+3\s+diem|lakers|warriors|celtics|nuggets|bucks|lebron|curry|jokic)(?![a-z0-9])")),
    ("Bóng đá", re.compile(r"(?<![a-z0-9])(?:bong\s+da|da\s+bong|da\s+banh|bong\s+phui|da\s+phui|san\s+co\s+nhan\s+tao|football|soccer|futsal|san\s+7|san\s+5|san\s+phui|pressing|viet\s+vi|dinh\s+tf|dinh\s+ag|premier\s+league|ngoai\s+hang|champions\s+league|cup\s+c1|la\s+liga|serie\s+a|bundesliga|ligue\s+1|v-league|vleague|asean\s+cup|fa\s+cup)(?![a-z0-9])")),
)


# ---------------------------------------------------------------------------
# Core helpers
# ---------------------------------------------------------------------------

def _split_core_and_directives(text: str) -> Tuple[str, str]:
    """Tách phần yêu cầu chính trước dấu `|` (hoặc `- nhấn mạnh`) để phần lưu ý phụ không làm lệch intent."""
    s = _clean_text(text)
    if "|" in s:
        core, rest = s.split("|", 1)
        return core.strip(), rest.strip()
    m = re.search(r"\s+[-–—]\s+(?:nhấn\s+mạnh|lưu\s+ý|yêu\s+cầu|tập\s+trung)\b", s, flags=re.IGNORECASE)
    if m and m.start() >= 6:
        return s[:m.start()].strip(), s[m.start():].strip()
    return s, ""


def detect_vietnamese_question(raw_text: str) -> bool:
    """Nhận diện câu hỏi tiếng Việt (cả có dấu lẫn không dấu, có hoặc không có dấu `?`)."""
    text = _clean_text(raw_text)
    if not text:
        return False
    if "?" in text:
        return True
    folded = _fold_vn(text)
    if _QUESTION_STRONG_RE.search(folded):
        return True
    if _QUESTION_YESNO_RE.search(folded):
        return True
    return False


def _extract_entities_and_slots(
    core_norm: str,
    full_norm: str,
    sport_hint: Optional[str],
) -> Tuple[List[Tuple[int, str, str]], List[Tuple[int, str, str]], Optional[Tuple[str, Optional[str], str]]]:
    """
    Trích xuất (teams, competitions, player) giữ nguyên thứ tự xuất hiện.
    Trả về:
    - teams: list of (pos, canonical_team, sport_type)
    - competitions: list of (pos, canonical_competition, sport_type)
    - player: Optional[(canonical_player, default_club, sport_type)]
    """
    idx = _build_slot_index()
    cf = _fold_vn(core_norm)
    ff = _fold_vn(full_norm)
    target_folded = cf if cf else ff
    target_raw = core_norm if core_norm else full_norm

    teams: List[Tuple[int, str, str]] = []
    seen_teams: Set[str] = set()
    claimed_team_spans: List[Tuple[int, int]] = []

    def _overlaps_claimed(s: int, e: int) -> bool:
        return any(not (e <= cs or s >= ce) for cs, ce in claimed_team_spans)

    def _add_team(pos: int, cname: str, sp: str, span: Optional[Tuple[int, int]] = None) -> None:
        if cname and cname not in seen_teams:
            seen_teams.add(cname)
            teams.append((pos, cname, sp))
            if span is not None:
                claimed_team_spans.append(span)

    # 0. Flexible Vietnam national / women's / youth team pattern matcher
    for m_vn in _FLEX_VN_TEAM_RE.finditer(target_folded):
        seg = m_vn.group(0).lower()
        if "u23" in seg:
            _add_team(m_vn.start(), "U23 Việt Nam", "Bóng đá", (m_vn.start(), m_vn.end()))
        elif "u22" in seg:
            _add_team(m_vn.start(), "U22 Việt Nam", "Bóng đá", (m_vn.start(), m_vn.end()))
        elif re.search(r"\bnu\b", seg):
            _add_team(m_vn.start(), "Đội tuyển nữ Việt Nam", "Bóng đá", (m_vn.start(), m_vn.end()))
        else:
            _add_team(m_vn.start(), "Đội tuyển Việt Nam", "Bóng đá", (m_vn.start(), m_vn.end()))

    # 1. Exact team/club regex over KB + extra aliases
    for m in idx["team_re"].finditer(target_folded):
        if _overlaps_claimed(m.start(), m.end()):
            continue
        key = re.sub(r"\s+", " ", m.group(0).lower()).strip()
        if key == "real" and _REAL_NON_CLUB_RE.search(target_folded[max(0, m.start() - 2):m.end() + 10]):
            continue
        if key == "villa" and _VILLA_NON_CLUB_RE.search(target_folded[max(0, m.start() - 14):m.end() + 4]):
            continue
        # Avoid matching "milan" separately when already inside "inter milan" or "ac milan"
        hit = idx["team_map"].get(key)
        if hit:
            _add_team(m.start(), hit[0], hit[1], (m.start(), m.end()))

    # 2. Short club shorthands with context safety ("MU"/"Mu"/"mu" -> Manchester United, "MC" -> Manchester City)
    from app.extensions.sports_entity_normalizer import is_mc_club_context, is_mu_club_context

    if "Manchester United" not in seen_teams:
        for m_mu in _MU_SHORT_RE.finditer(target_raw):
            if is_mu_club_context(target_raw, m_mu.start(), m_mu.end(), sport_type=sport_hint):
                _add_team(m_mu.start(), "Manchester United", "Bóng đá")
                break

    if "Manchester City" not in seen_teams:
        for m_mc in _MC_SHORT_RE.finditer(target_raw):
            if is_mc_club_context(target_raw, m_mc.start(), m_mc.end(), sport_type=sport_hint):
                _add_team(m_mc.start(), "Manchester City", "Bóng đá")
                break

    # Sort teams by appearance position in prompt
    teams.sort(key=lambda x: x[0])

    # 3. Competitions
    competitions: List[Tuple[int, str, str]] = []
    seen_comps: Set[str] = set()
    for m in idx["comp_re"].finditer(target_folded):
        key = re.sub(r"\s+", " ", m.group(0).lower()).strip()
        if key == "nha":
            # Only treat "NHA" as Premier League when uppercase in raw text OR preceded by bxh/lich/vong/giai
            span_raw = target_raw[max(0, m.start() - 2):min(len(target_raw), m.end() + 2)]
            if _NHA_NON_LEAGUE_RE.search(target_folded[max(0, m.start() - 16):m.end() + 16]):
                continue
            if "NHA" not in target_raw and not any(k in target_folded for k in ("bxh nha", "lich thi dau nha", "vong ", "top 4 nha", "xep hang nha")):
                continue
        if key in ("c1", "c2") and not any(k in target_folded for k in ("cup c1", "cup c2", "lich", "bxh", "bang xep hang", "vong", "tran", "da", "gap", "ket qua", "nhan dinh", "bong da", "champions", "europa")):
            continue
        hit = idx["comp_map"].get(key)
        if hit and hit[0] not in seen_comps:
            seen_comps.add(hit[0])
            competitions.append((m.start(), hit[0], hit[1]))
    competitions.sort(key=lambda x: x[0])

    # 4. Players / Athletes
    player: Optional[Tuple[str, Optional[str], str]] = None
    m_pl = idx["player_re"].search(target_folded)
    if m_pl:
        pk = re.sub(r"\s+", " ", m_pl.group(0).lower()).strip()
        player = idx["player_map"].get(pk)

    return teams, competitions, player


def _infer_time_scope(core_folded: str, intent: str) -> str:
    if intent in ("NEXT_FIXTURE", "FIXTURE_LIST"):
        return "UPCOMING"
    if intent in ("LAST_RESULT", "HEAD_TO_HEAD", "MATCH_RECAP"):
        return "PAST"
    if intent == "DAILY_MATCHDAY":
        return "TODAY"
    if _TIME_UPCOMING_RE.search(core_folded):
        return "UPCOMING"
    if _TIME_PAST_RE.search(core_folded):
        return "PAST"
    if _TIME_TODAY_RE.search(core_folded):
        return "TODAY"
    return "ANY"


def _infer_asked_field(core_folded: str, intent: str) -> Optional[str]:
    if intent == "NEXT_FIXTURE":
        if re.search(r"\b(?:khi\s+nao|may\s+gio|luc\s+nao|bao\s+gio|ngay\s+nao|ngay\s+may)\b", core_folded):
            return "kickoff"
        return "opponent"
    if intent == "LAST_RESULT":
        return "score"
    if intent == "FIXTURE_LIST":
        return "fixtures"
    if intent == "STANDINGS":
        return "rank"
    if intent == "HEAD_TO_HEAD":
        return "h2h"
    if intent == "INJURY_NEWS":
        return "injury"
    if intent == "TRANSFER_NEWS":
        return "transfer"
    if intent == "PLAYER_FORM":
        return "form"
    return None


def _comp_display_vi(comp: Optional[str]) -> str:
    if not comp:
        return ""
    return _COMPETITION_SEO_VI.get(comp, comp)


def _rewrite_editorial_question_to_noun_phrase(core_norm: str, sport_type: str) -> str:
    """Chuyển câu hỏi biên tập (kỹ thuật/dụng cụ/luật chơi) thành cụm danh từ SEO 3–6 từ, không còn từ nghi vấn."""
    s = _clean_text(core_norm).strip(" ?!.,;:-–—\"'“”")
    if not s:
        return sport_type

    # Strip leading conversational/question starters
    lead_pats = (
        r"^(?:cho\s+(?:tôi|mình)\s+hỏi\s+|hỏi\s+về\s+|xin\s+hỏi\s+)",
        r"^(?:làm\s+sao\s+(?:để\s+)?|làm\s+thế\s+nào\s+(?:để\s+)?|bằng\s+cách\s+nào\s+(?:để\s+)?)",
        r"^(?:có\s+nên\s+|nên\s+|cần\s+)",
        r"^(?:tại\s+sao\s+|vì\s+sao\s+)",
    )
    had_how = bool(re.match(r"^(?:làm\s+sao|làm\s+thế\s+nào|lam\s+sao|lam\s+the\s+nao)\b", s, flags=re.IGNORECASE))
    for pat in lead_pats:
        s = re.sub(pat, "", s, flags=re.IGNORECASE).strip()

    # Strip trailing/embedded Vietnamese question words
    tail_pats = (
        r"\s+(?:là\s+gì|la\s+gi|như\s+thế\s+nào|nhu\s+the\s+nao|thế\s+nào|the\s+nao|ra\s+sao|sao\s+vậy|vậy|nhỉ)\s*$",
        r"\s+(?:bao\s+nhiêu\s+(?:kg|lbs|gam|gram|mm|phút|phut|tiền|tien|điểm|diem)?|mấy\s+(?:kg|phút|phut|điểm|diem)?)\s*$",
        r"\s+(?:có\s+tốt\s+không|có\s+được\s+không|được\s+không|tốt\s+không|không|chưa)\s*$",
    )
    for pat in tail_pats:
        s = re.sub(pat, "", s, flags=re.IGNORECASE).strip()

    # Remove inline interrogative "nào" / "nao", "bao nhiêu <unit>", "là gì", "ở đâu"
    s = re.sub(r"\s+(?:bao\s+nhiêu|bao\s+nhieu)\s+(?:kg|lbs|gam|gram|mm|cm|phút|phut|tiền|tien|điểm|diem)\b", "", s, flags=re.IGNORECASE)
    s = re.sub(r"\s+(?:nào|nao)\b", "", s, flags=re.IGNORECASE)
    s = re.sub(r"\s+(?:là\s+gì|la\s+gi)\b", "", s, flags=re.IGNORECASE)
    s = re.sub(r"\s+(?:bao\s+nhiêu|bao\s+nhieu)\b", "", s, flags=re.IGNORECASE)
    s = re.sub(r"\s+(?:ở\s+đâu|o\s+dau)\b", "", s, flags=re.IGNORECASE)
    s = _clean_text(s).strip(" ?!.,;:-–—")

    # Add natural Vietnamese noun-phrase prefix when "căng cước cầu lông" / "thoát pressing" came from "làm sao" / "bao nhiêu"
    sf = _fold_vn(s)
    if had_how and not sf.startswith(("cach ", "ky thuat ", "huong dan ", "meo ")):
        s_low_first = s[0].lower() + s[1:] if s and s[0].isupper() and not s.split()[0].isupper() else s
        s = f"cách {s_low_first}"
    elif re.search(r"\b(?:cang\s+cuoc|muc\s+cang)\b", sf) and not sf.startswith(("muc ", "cach ")):
        s_low_first = s[0].lower() + s[1:] if s and s[0].isupper() and not s.split()[0].isupper() else s
        s = f"mức {s_low_first}"

    words = s.split()
    if len(words) > 7:
        words = words[:6]
        while len(words) > 3 and _fold_vn(words[-1]) in ("cho", "cua", "voi", "ve", "va", "trong", "tai", "o", "khong"):
            words.pop()
        s = " ".join(words)

    if had_how and 3 <= len(s.split()) <= 8 and _fold_vn(s).startswith("cach ") and any(
        k in _fold_vn(s) for k in ("cai thien", "nang cao", "sua loi", "khac phuc", "trai tay", "thuan tay")
    ):
        s_body = re.sub(r"^(?:cách|cach)\s+", "", s, flags=re.IGNORECASE).strip()
        if s_body and len(s_body.split()) >= 3:
            s = s_body

    return s or sport_type


def _build_seo_rewrite(
    *,
    intent: str,
    slots: QuerySlots,
    player_name: Optional[str],
    core_norm: str,
    sport_type: str,
    fallback_focus_kw: str,
) -> Tuple[str, List[str]]:
    """Viết lại từ khóa SEO thành cụm danh từ sạch + sinh danh sách LSI keywords."""
    team = slots.team
    opp = slots.opponent
    comp = slots.competition
    comp_vi = _comp_display_vi(comp)
    sp_label = sport_type if sport_type and sport_type != "Thể thao chung" else "thể thao"

    lsi: List[str] = []

    if intent == "NEXT_FIXTURE":
        if team:
            kw = f"lịch thi đấu {team}"
            lsi = [f"{team} trận tiếp theo", f"đối thủ của {team}", f"giờ đá {team}"]
            if comp_vi:
                lsi.append(f"{team} {comp_vi}")
        elif comp_vi:
            kw = f"lịch thi đấu {comp_vi}"
            lsi = [f"lịch đá {comp_vi} vòng tới", f"các trận {comp_vi} sắp tới"]
        else:
            kw = f"lịch thi đấu {sp_label}"
            lsi = [f"lịch thi đấu {sp_label} sắp tới"]
        return kw, lsi

    if intent == "LAST_RESULT":
        if team and opp:
            kw = f"kết quả {team} vs {opp}"
            lsi = [f"tỷ số {team} vs {opp}", f"kết quả trận {team} gần nhất"]
        elif team:
            kw = f"kết quả trận {team}"
            lsi = [f"tỷ số {team} gần nhất", f"kết quả {team} mới nhất", f"{team} trận vừa rồi"]
        elif comp_vi:
            kw = f"kết quả {comp_vi}"
            lsi = [f"tỷ số {comp_vi} mới nhất", f"kết quả vòng đấu {comp_vi}"]
        else:
            kw = f"kết quả {sp_label} mới nhất"
            lsi = [f"tỷ số {sp_label} hôm qua"]
        return kw, lsi

    if intent == "FIXTURE_LIST":
        if comp_vi and team:
            kw = f"lịch thi đấu {team} {comp_vi}"
            lsi = [f"lịch thi đấu {team}", f"lịch đá {comp_vi} sắp tới"]
        elif comp_vi:
            kw = f"lịch thi đấu {comp_vi}"
            lsi = [f"lịch đá {comp_vi} mới nhất", f"các trận {comp_vi} sắp tới"]
        elif team:
            kw = f"lịch thi đấu {team}"
            lsi = [f"lịch đấu sắp tới của {team}", f"lịch đá {team} tháng này"]
        else:
            kw = f"lịch thi đấu {sp_label}"
            lsi = [f"lịch thi đấu {sp_label} tuần này"]
        return kw, lsi

    if intent == "STANDINGS":
        if comp_vi:
            kw = f"bảng xếp hạng {comp_vi}"
            if team:
                lsi.append(f"vị trí {team}")
                lsi.append(f"điểm số {team}")
            lsi.extend([f"BXH {comp_vi} mới nhất", f"top đầu {comp_vi}"])
        elif team:
            kw = f"bảng xếp hạng {team}"
            lsi = [f"vị trí {team}", f"điểm số {team} hiện tại"]
        else:
            kw = f"bảng xếp hạng {sp_label}"
            lsi = [f"BXH {sp_label} mới nhất"]
        return kw, lsi

    if intent == "HEAD_TO_HEAD":
        if team and opp:
            kw = f"lịch sử đối đầu {team} vs {opp}"
            lsi = [f"thành tích đối đầu {team} và {opp}", f"H2H {team} vs {opp}"]
        elif team:
            kw = f"thành tích đối đầu {team}"
            lsi = [f"lịch sử đối đầu {team}"]
        else:
            kw = f"lịch sử đối đầu {sp_label}"
            lsi = [f"thành tích đối đầu {sp_label}"]
        return kw, lsi

    if intent == "INJURY_NEWS":
        if player_name:
            kw = f"tình hình chấn thương {player_name}"
            lsi = [f"chấn thương {player_name} mới nhất", f"khi nào {player_name} trở lại"]
            if team:
                lsi.append(f"lực lượng {team}")
        elif team:
            kw = f"tình hình chấn thương {team}"
            lsi = [f"danh sách chấn thương {team}", f"lực lượng {team} mới nhất"]
        else:
            kw = f"tin chấn thương {sp_label}"
            lsi = [f"tình hình lực lượng {sp_label}"]
        return kw, lsi

    if intent == "TRANSFER_NEWS":
        if player_name and team:
            kw = f"tin chuyển nhượng {player_name} {team}"
            lsi = [f"chuyển nhượng {team}", f"tương lai {player_name}"]
        elif player_name:
            kw = f"tin chuyển nhượng {player_name}"
            lsi = [f"tương lai {player_name}", f"bến đỗ mới của {player_name}"]
        elif team:
            kw = f"tin chuyển nhượng {team}"
            lsi = [f"chuyển nhượng {team} mới nhất", f"mục tiêu mua sắm {team}"]
        else:
            kw = f"tin chuyển nhượng {sp_label}"
            lsi = [f"thị trường chuyển nhượng {sp_label}"]
        return kw, lsi

    if intent == "PLAYER_FORM":
        if player_name:
            kw = f"phong độ {player_name}"
            lsi = [f"thống kê {player_name} gần đây", f"hiệu suất thi đấu {player_name}"]
            if team:
                lsi.append(f"phong độ {team}")
        elif team:
            kw = f"phong độ cầu thủ {team}"
            lsi = [f"thống kê ghi bàn {team}"]
        else:
            kw = f"phong độ cầu thủ {sp_label}"
            lsi = [f"thống kê phong độ {sp_label}"]
        return kw, lsi

    # EDITORIAL intents
    if slots.is_question:
        kw = _rewrite_editorial_question_to_noun_phrase(core_norm, sp_label)
        if intent in ("TACTICAL_PREVIEW", "CLUB_STORY") and team and _fold_vn(team) not in _fold_vn(kw):
            kw = f"{team} {kw}".strip()
        lsi = [f"{kw} {sp_label}".strip()] if _fold_vn(sp_label) not in _fold_vn(kw) else [f"hướng dẫn {kw}"]
        return kw, lsi

    kw_out = fallback_focus_kw or _clean_text(core_norm)
    if intent in ("TACTICAL_PREVIEW", "CLUB_STORY") and team:
        from app.extensions.sports_entity_normalizer import (
            expand_contextual_club_shorthands,
            strip_subjective_fan_story_filler,
        )
        if _fold_vn(team) not in _fold_vn(kw_out):
            expanded_kw = expand_contextual_club_shorthands(kw_out, sport_type=sport_type, intent=intent, entities=[team])
            if _fold_vn(team) in _fold_vn(expanded_kw):
                kw_out = expanded_kw
            else:
                kw_out = f"bản sắc {team}" if intent == "CLUB_STORY" else f"bản sắc chiến thuật {team}"
        kw_out = strip_subjective_fan_story_filler(kw_out, anchor_entity=team)
        m_yr = _EXPLICIT_YEAR_SEASON_RE.search(core_norm)
        if m_yr:
            yr_tok = _clean_text(m_yr.group(0))
            if yr_tok and (
                _fold_vn(yr_tok) not in _fold_vn(kw_out)
                or (not fallback_focus_kw and len(kw_out.split()) > 6 and len(f"{team} {yr_tok}".split()) <= 7)
            ):
                kw_out = f"{team} {yr_tok}".strip()
        elif intent == "CLUB_STORY" and not fallback_focus_kw and len(kw_out.split()) > 6 and _fold_vn(team) in _fold_vn(kw_out):
            kw_out = team
    elif intent == "GENERAL_EDITORIAL":
        kw_out = fallback_focus_kw or _clean_text(core_norm)
    return kw_out, []


def _classify_intent_rules(
    *,
    core_norm: str,
    core_folded: str,
    teams: List[Tuple[int, str, str]],
    competitions: List[Tuple[int, str, str]],
    player: Optional[Tuple[str, Optional[str], str]],
    is_question: bool,
    sport_type: str,
    inline_match: Optional[Dict[str, Any]],
    editorial_angle: Optional[str] = None,
) -> Tuple[str, float]:
    """
    Phân loại 14 ý định theo thứ tự ưu tiên rõ ràng, chạy thuần CPU < 1ms.
    Trả về `(intent, confidence)`.
    """
    # 0. Tier A inline match scoreline/timeline ALWAYS routes to MATCH_RECAP
    if inline_match is not None:
        return "MATCH_RECAP", 0.98

    has_team = len(teams) >= 1
    has_two_teams = len(teams) >= 2
    has_comp = len(competitions) >= 1
    has_player = player is not None
    has_matchup = bool(_MATCHUP_RE.search(core_norm))

    # 1. TRANSFER_NEWS (check early — distinct cues like chuyển nhượng / gia nhập / chiêu mộ)
    if _TRANSFER_NEWS_RE.search(core_folded) and not re.search(r"\b(?:chon\s+mua|mua\s+vot|mua\s+giay|mua\s+bong|mua\s+phu\s+kien)\b", core_folded):
        return "TRANSFER_NEWS", 0.95

    # 2. INJURY_NEWS (distinguish from amateur prevention/health guides!)
    if _INJURY_NEWS_RE.search(core_folded) and not _HEALTH_PREVENTION_RE.search(core_folded):
        if has_player or has_team or has_comp or _PLAYER_ROLE_WORD_RE.search(core_folded):
            return "INJURY_NEWS", 0.94

    # 3. HEAD_TO_HEAD (historical record between 2 teams or explicit H2H query)
    if _H2H_RE.search(core_folded):
        return "HEAD_TO_HEAD", 0.95

    # 4. STANDINGS (rankings / points table — excluding DUPR rule guides)
    if _STANDINGS_RE.search(core_folded) and not _RANKING_SYSTEM_GUIDE_RE.search(core_folded):
        return "STANDINGS", 0.95

    # 5. NEXT_FIXTURE (asking who a specific team plays next or when/what time they play next)
    if _NEXT_FIXTURE_OPPONENT_RE.search(core_folded):
        return "NEXT_FIXTURE", 0.96
    if _NEXT_FIXTURE_KICKOFF_RE.search(core_folded) and not _PLURAL_FIXTURES_RE.search(core_folded) and (has_team or has_player):
        return "NEXT_FIXTURE", 0.94
    # E.g. "Liverpool cuối tuần này gặp ai", "Arsenal vòng tới đá sao/gặp đội nào"
    if has_team and not has_two_teams and _TIME_UPCOMING_RE.search(core_folded) and is_question and not _FIXTURE_LIST_RE.search(core_folded) and not _PLURAL_FIXTURES_RE.search(core_folded):
        if not _PLAYER_FORM_RE.search(core_folded):
            return "NEXT_FIXTURE", 0.90

    # 6. PLAYER_FORM (individual player/athlete form, goals, assists, stats)
    if _PLAYER_FORM_RE.search(core_folded):
        if has_player or _PLAYER_ROLE_WORD_RE.search(core_folded) or re.search(r"\b(?:ghi\s+(?:bao\s+nhieu|may)\s+ban|vua\s+pha\s+luoi|so\s+ban\s+thang|so\s+kien\s+tao)\b", core_folded):
            return "PLAYER_FORM", 0.93
        # If asking "phong độ <team> gần đây thế nào" without player & not preview/matchup -> still PLAYER_FORM only if player/role mentioned;
        # Wait: if a user writes "phong độ Salah gần đây" -> has_player is True. If unknown player name (capitalized non-team) + "ghi bao nhiêu bàn" / "phong độ":
        if not has_team and not has_comp and not has_matchup:
            return "PLAYER_FORM", 0.88

    # 7. LAST_RESULT (asking about a team's recent/previous match result without giving inline score)
    if _LAST_RESULT_RE.search(core_folded):
        # Do NOT hijack explicit recap editorial requests ("tóm tắt diễn biến Liverpool vs Chelsea")
        if not re.search(r"\b(?:tom\s+tat\s+dien\s+bien|tuong\s+thuat|phan\s+tich\s+dien\s+bien)\b", core_folded):
            return "LAST_RESULT", 0.93

    # 8. FIXTURE_LIST (schedule / list of multiple upcoming fixtures for a league, round, or team's upcoming calendar)
    if _FIXTURE_LIST_RE.search(core_folded):
        # Preserve Stage 1-3 DAILY_MATCHDAY for SPORTY internal court/matchday digest ("lịch sân hôm nay", "bóng đá hôm nay")
        is_sporty_daily_only = (
            _SPORTY_INTERNAL_DAILY_RE.search(core_folded)
            and not has_comp
            and not has_team
        )
        if not is_sporty_daily_only:
            # If user says "lịch thi đấu bóng đá hôm nay" without specific pro league/club and not a question,
            # check if they asked a question or named a league/club/future window (tuần này/cuối tuần/vòng tới/tháng này/sắp tới)
            if has_comp or has_team or is_question or _TIME_UPCOMING_RE.search(core_folded) or re.search(r"\b(?:vong\s+\d+|tuan\s+nay|thang\s+nay|cuoi\s+tuan)\b", core_folded):
                return "FIXTURE_LIST", 0.93
            # Plain "lịch thi đấu bóng đá hôm nay" -> FIXTURE_LIST if "lich thi dau" explicitly stated
            if "lich thi dau" in core_folded or "lich dau" in core_folded:
                return "FIXTURE_LIST", 0.88

    # --- Existing 6 EDITORIAL intents (100% parity with Stage 1–3) ---

    # 9. MATCH_RECAP
    if _RECAP_CUE_RE.search(core_folded) and (has_matchup or has_two_teams or has_team or sport_type == "Bóng đá"):
        return "MATCH_RECAP", 0.92

    # 10. EVENT_PROMO (check before DAILY_MATCHDAY so "ưu đãi đặt sân cuối tuần này" -> EVENT_PROMO!)
    if _EVENT_PROMO_RE.search(core_folded):
        return "EVENT_PROMO", 0.93
    if _EVENT_GENERIC_TOURNAMENT_RE.search(core_folded) and not has_comp and not has_team:
        return "EVENT_PROMO", 0.87

    # 11. DAILY_MATCHDAY
    if _DAILY_CUE_RE.search(core_folded):
        return "DAILY_MATCHDAY", 0.91

    # 12. CLUB_STORY & TACTICAL_PREVIEW
    if has_matchup or has_two_teams:
        return "TACTICAL_PREVIEW", 0.92
    if (has_team or has_comp) and _PREVIEW_CUE_RE.search(core_folded):
        return "TACTICAL_PREVIEW", 0.90

    has_technique_scope = bool(re.search(
        r"(?<![a-z0-9])(?:ky\s+thuat|luat\s+|cho\s+nguoi\s+moi|nguoi\s+moi|phong\s+trao|"
        r"san\s+7|san\s+5|futsal|huong\s+dan|cach\s+(?:danh|choi|tap|nem|sut|do\s+bong)|"
        r"sut\s+mu|mu\s+ban\s+chan|mu\s+chinh\s+dien|xuong\s+mu|long\s+mu)(?![a-z0-9])",
        core_folded,
    ))
    has_club_tactical_cue = bool(re.search(
        r"(?<![a-z0-9])(?:chien\s+thuat|loi\s+choi|ban\s+sac|doi\s+hinh|so\s+do|pressing|chuyen\s+trang\s+thai|phan\s+cong)(?![a-z0-9])",
        core_folded,
    ))
    if (
        (has_team or has_player or re.search(r"(?<![a-z0-9])(?:chan\s+dung|cau\s+chuyen|hanh\s+trinh|cam\s+nhan|ky\s+niem|tinh\s+yeu)(?![a-z0-9])", core_folded))
        and _CLUB_STORY_CUE_RE.search(core_folded)
        and not _GEAR_HEALTH_RE.search(core_folded)
        and not has_technique_scope
    ):
        return "CLUB_STORY", 0.90

    if (
        (has_team or has_player)
        and not has_matchup
        and not has_two_teams
        and _CLUB_STORY_YEAR_RE.search(core_folded)
        and not _GEAR_HEALTH_RE.search(core_folded)
        and not has_technique_scope
        and not has_club_tactical_cue
    ):
        return "CLUB_STORY", 0.88

    if (has_team or has_comp) and not _GEAR_HEALTH_RE.search(core_folded):
        if has_club_tactical_cue and not has_technique_scope:
            return "TACTICAL_PREVIEW", 0.88

    # 13. GEAR_AND_HEALTH
    if _GEAR_HEALTH_RE.search(core_folded):
        return "GEAR_AND_HEALTH", 0.92

    # 14. TECHNIQUE_GUIDE
    if _TECH_RULE_RE.search(core_folded):
        return "TECHNIQUE_GUIDE", 0.91

    # 14b. Editorial angle story hint (e.g. "Hành trình & Kỳ vọng", "Định hướng & Mục tiêu")
    angle_folded = _fold_vn(editorial_angle or "")
    if angle_folded and _EDITORIAL_ANGLE_STORY_RE.search(angle_folded) and not has_technique_scope:
        if (has_team or has_player) and not has_two_teams and not has_matchup:
            return "CLUB_STORY", 0.90
        if not has_two_teams and not has_matchup:
            return "GENERAL_EDITORIAL", 0.85

    # Fallback: NEVER blindly force generic open prompts into TECHNIQUE_GUIDE
    if has_team or has_comp:
        return "TACTICAL_PREVIEW", 0.78

    return "GENERAL_EDITORIAL", 0.72


def understand_query(
    raw_prompt: str,
    sport_type: Optional[str] = None,
    *,
    inline_match: Optional[Dict[str, Any]] = None,
    fallback_focus_keyword: str = "",
    skip_inline_check: bool = False,
    editorial_angle: Optional[str] = None,
) -> Dict[str, Any]:
    """
    Phân tích toàn diện câu lệnh / câu hỏi của Admin 100% CPU (< 5ms, 0 MiB VRAM):
    Trả về dict:
    {
      intent, intent_group, intent_label_vi,
      slots: {team, opponent, competition, time_scope, asked_field, is_question},
      seo_keyword, lsi_keywords, required_facts, confidence,
      normalized_prompt, sport_type, player, elapsed_ms
    }
    """
    t0 = time.perf_counter()
    raw_str = unicodedata.normalize("NFC", str(raw_prompt or "")).strip()

    from app.extensions.sports_entity_normalizer import (
        _apply_entity_corrections,
        _infer_sport_from_prompt,
        _match_kb_entities,
        is_valid_quan_vot_tennis_context,
    )

    norm_full, _ = _apply_entity_corrections(raw_str, include_shorthands=True)
    core_norm, _directives = _split_core_and_directives(norm_full)
    core_folded = _fold_vn(core_norm)

    # Check Tier A inline match facts if caller didn't pass one
    eff_inline = inline_match
    if eff_inline is None and not skip_inline_check and raw_str:
        # Fast pre-check: only invoke full inline extractor if prompt contains a score-like pattern `d-d`
        if re.search(r"\b\d{1,2}\s*[-–]\s*\d{1,2}\b", norm_full):
            if not re.search(r"\b(?:zone\s+defense|phong\s+thu\s+khu\s+vuc|so\s+do|doi\s+hinh)\s+\d\s*[-–]\s*\d\b", core_folded):
                try:
                    from app.extensions.live_match_stats_adapter import extract_inline_match_facts_from_text
                    cand_inline = extract_inline_match_facts_from_text(norm_full)
                    if cand_inline is not None:
                        ht_f = _fold_vn(cand_inline.get("home_team") or "")
                        at_f = _fold_vn(cand_inline.get("away_team") or "")
                        if not any(bad in ht_f or bad in at_f for bad in ("zone defense", "trong bong", "bong ro", "so do", "ky thuat", "chien thuat")):
                            eff_inline = cand_inline
                except Exception:
                    eff_inline = None

    teams, competitions, player = _extract_entities_and_slots(core_norm, norm_full, sport_type)
    matched_kb = _match_kb_entities(norm_full)

    # Infer sport_type
    inferred_sport, sport_detected = _infer_sport_from_prompt(
        norm_full,
        matched_kb,
        fallback_sport_type=sport_type,
    )
    if not sport_detected:
        if teams:
            inferred_sport = teams[0][2]
            sport_detected = True
        elif competitions:
            inferred_sport = competitions[0][2]
            sport_detected = True
        elif player is not None:
            inferred_sport = player[2]
            sport_detected = True
        else:
            for sp_name, sp_re in _SPORT_HINTS_RE:
                hit_sp = False
                for m_sp in sp_re.finditer(core_folded):
                    if sp_name == "Tennis" and m_sp.group(0).replace("  ", " ") == "quan vot" and not is_valid_quan_vot_tennis_context(core_norm, m_sp.start(), m_sp.end()):
                        continue
                    hit_sp = True
                    break
                if hit_sp:
                    inferred_sport = sp_name
                    sport_detected = True
                    break

    if sport_detected and inferred_sport != "Thể thao chung":
        resolved_sport = inferred_sport
    elif sport_type and str(sport_type).strip():
        resolved_sport = normalize_sport_type(sport_type)
    else:
        resolved_sport = inferred_sport

    is_question = detect_vietnamese_question(core_norm)

    intent, confidence = _classify_intent_rules(
        core_norm=core_norm,
        core_folded=core_folded,
        teams=teams,
        competitions=competitions,
        player=player,
        is_question=is_question,
        sport_type=resolved_sport,
        inline_match=eff_inline,
        editorial_angle=editorial_angle,
    )
    intent_group = INTENT_GROUP_LOOKUP if intent in LOOKUP_INTENTS else INTENT_GROUP_EDITORIAL

    # Populate slots
    team: Optional[str] = teams[0][1] if len(teams) >= 1 else None
    opponent: Optional[str] = teams[1][1] if len(teams) >= 2 else None
    competition: Optional[str] = competitions[0][1] if competitions else None
    player_name: Optional[str] = player[0] if player else None

    # If inline_match found home/away teams, fill team/opponent when missing
    if eff_inline is not None:
        if not team and eff_inline.get("home_team"):
            team = str(eff_inline["home_team"])
        if not opponent and eff_inline.get("away_team"):
            opponent = str(eff_inline["away_team"])

    # If a known player was mentioned without explicit club, infer their club ONLY for club-context intents
    if not team and player is not None and player[1] and intent in ("NEXT_FIXTURE", "LAST_RESULT", "STANDINGS", "INJURY_NEWS", "TRANSFER_NEWS"):
        team = player[1]

    # For STANDINGS (e.g. "MU xếp thứ mấy"), infer default domestic league when competition wasn't stated
    if intent == "STANDINGS" and not competition and team:
        competition = _CLUB_DEFAULT_COMPETITION.get(team)

    time_scope = _infer_time_scope(core_folded, intent)
    asked_field = _infer_asked_field(core_folded, intent)
    temporal_focus = _extract_temporal_focus(
        core_norm,
        core_folded,
        team=team,
        competition=competition,
        player_name=player_name,
    )

    slots = QuerySlots(
        team=team,
        opponent=opponent,
        competition=competition,
        time_scope=time_scope,
        asked_field=asked_field,
        is_question=is_question,
    )

    seo_keyword, lsi_keywords = _build_seo_rewrite(
        intent=intent,
        slots=slots,
        player_name=player_name,
        core_norm=core_norm,
        sport_type=resolved_sport,
        fallback_focus_kw=fallback_focus_keyword,
    )

    low_confidence = bool(confidence < 0.80 or (intent == "GENERAL_EDITORIAL" and confidence < 0.84))
    needs_llm_nlu = bool(low_confidence and intent in ("GENERAL_EDITORIAL", "TACTICAL_PREVIEW") and not team)

    elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 2)
    return {
        "intent": intent,
        "intent_group": intent_group,
        "intent_label_vi": INTENT_VI_LABELS.get(intent, intent),
        "slots": slots.to_dict(),
        "seo_keyword": seo_keyword,
        "lsi_keywords": lsi_keywords,
        "temporal_focus": temporal_focus,
        "required_facts": list(REQUIRED_FACTS.get(intent, [])),
        "confidence": round(confidence, 3),
        "low_confidence": low_confidence,
        "needs_llm_nlu": needs_llm_nlu,
        "normalized_prompt": norm_full,
        "sport_type": resolved_sport,
        "player": player_name,
        "elapsed_ms": elapsed_ms,
    }


def rewrite_prompt_keyword_if_question(
    normalized_prompt: str,
    sport_type: Optional[str] = None,
    fallback_focus_keyword: str = "",
) -> Tuple[str, List[str], bool]:
    """
    Helper nhẹ cho `sports_entity_normalizer.py`:
    Nếu prompt là câu hỏi tiếng Việt hoặc ý định tra cứu (LOOKUP), trả về `(seo_keyword, lsi_keywords, True)`.
    Ngược lại trả về `(fallback_focus_keyword, [], False)` để giữ nguyên hành vi Stage 1.
    """
    qu = understand_query(
        raw_prompt=normalized_prompt,
        sport_type=sport_type,
        fallback_focus_keyword=fallback_focus_keyword,
    )
    if qu["intent_group"] == INTENT_GROUP_LOOKUP or qu["slots"]["is_question"]:
        return str(qu["seo_keyword"]), list(qu["lsi_keywords"]), True
    return fallback_focus_keyword, [], False


__all__ = [
    "LOOKUP_INTENTS",
    "EDITORIAL_INTENTS",
    "ALL_INTENTS",
    "INTENT_GROUP_LOOKUP",
    "INTENT_GROUP_EDITORIAL",
    "REQUIRED_FACTS",
    "INTENT_VI_LABELS",
    "QuerySlots",
    "detect_vietnamese_question",
    "understand_query",
    "rewrite_prompt_keyword_if_question",
]
