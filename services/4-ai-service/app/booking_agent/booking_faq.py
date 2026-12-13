"""Conservative retrieval from the local SPORTY FAQ catalogue."""

import json
import re
import unicodedata
from pathlib import Path

POLICY_DIR = Path(__file__).resolve().parents[1] / "rag_engine" / "knowledge_base"
NO_MATCH = "Tôi chưa tìm thấy chính sách SPORTY trả lời trực tiếp câu hỏi này."
SITE_REFERENCE = re.compile(r"\b(?:quan \d+|thu duc|binh thanh|trung tam|nguyen van linh|le van viet|le loi)\b")
VENUE_HOURS_OR_PARKING = r"mo cua|dong cua|gio hoat dong|bai (?:do|dau|giu) xe|(?:gui|do|dau|giu) (?:xe|o to)"

BRANCH_SITE_MAP = {
    1: ("quan 7", "nguyen van linh"),
    2: ("thu duc", "le van viet"),
    3: ("quan 1", "binh thanh", "trung tam", "le loi"),
}

POLICY_TOPICS = re.compile(
    r"\b(?:chinh sach|noi quy|quy dinh|hoan (?:lai|tien|coc|voucher)|"
    r"huy (?:lich|don|san|sat gio|dat san)|mat phi|tra lai tien|"
    r"giu (?:cho|san).{0,32}(?:bao lau|may phut|bao nhieu phut)|"
    r"(?:cach|huong dan) thanh toan|thanh toan bang|(?:da |bi )tru tien|"
    r"(?:chuyen tien|chuyen khoan).{0,45}(?:chua|loi|xong)|"
    r"hoa don vat|hoa don do|hoa don dien tu|quen (?:do|chia khoa|vi|dien thoai|vot|giay)|that lac|"
    r"thue trong tai|tong dai|hotline|hut thuoc|bia ruou|"
    r"phong tam|thay do|tu locker|den muon|bu gio|(?:may|bao nhieu) ma giam gia|the sinh vien|"
    r"check in|ve dien tu|quet ma qr|da them gio|choi qua gio|hiep phu|"
    r"dat san co dinh|dat co dinh|thue theo thang|dat theo thang|to chuc giai|dat coc giai|"
    r"bien do gia|gia san|gia tran|dynamic pricing|"
    r"rach luoi|vo den|hu hai|boi thuong|camera an ninh|camera giam sat|trich xuat camera|"
    r"tre em|duoi 12 tuoi|duoi 16 tuoi|nguoi giam ho|"
    r"dinh sat|dinh tf|dep le|non marking|giay de den|"
    r"den led|livestream|quay video|can tin|so cuu|xit lanh|"
    r"thue (?:giay|vot|bong)|ao bib|"
    r"diem elo|elo rating|haversine|split bill|fair play|bung keo|bo keo|the do|chu keo|"
    r"bao luc|au da|xo xat|khieu nai ty so|gian lan ty so|bang xep hang elo|keo rieng tu|"
    r"(?:mua lon|ngap san).{0,40}(?:hoan|doi lich|xu ly|huy)|"
    r"(?:doi lich|doi ngay|doi khung gio).{0,30}(?:co duoc|mat phi|bao lau|mien phi)|"
    + VENUE_HOURS_OR_PARKING + r")\b"
)

PARAPHRASES = {
    "POLICY_HOLD_TIME": (
        "giu san bao lau", "giu cho bao lau", "giu san duoc may phut", "giu cho duoc may phut", "chinh sach giu cho",
        "giu cho chua tra tien", "giu cho roi chua tra tien",
    ),
    "POLICY_CANCEL_ADVANCE": ("huy sat gio", "huy lich", "huy don dat san"),
    "POLICY_PAYMENT_FAILED_RETRY": (
        "da chuyen tien nhung chua thay xac nhan", "da chuyen khoan nhung chua xac nhan",
        "chuyen khoan xong chua thay xac nhan",
        "da bi tru tien nhung he thong chua xac nhan thanh toan",
        "bi tru tien ma dat san chua thanh cong",
    ),
    "POLICY_REFUND_TIMELINE": (
        "hoan coc bao lau tien moi ve tai khoan", "hoan tien bao lau", "tien hoan bao lau",
    ),
    "POLICY_CHANGE_TIME_SLOT": ("doi ngay", "doi lich", "doi khung gio"),
    "POLICY_VOUCHER_USAGE_RULE": ("bao nhieu voucher", "ap may ma"),
    "POLICY_CHECKIN_QR_TICKET": ("cach check in", "den san can giay to gi"),
    "POLICY_LOST_ITEMS_RETURN": ("quen chia khoa", "quen dien thoai", "quen vot", "quen vi"),
    "BRANCH_Q7_PARKING": ("gui xe", "ton tien", "ton phi", "dau xe"),
    "BRANCH_THUDUC_PARKING": ("gui xe", "gui xe may", "gui o to", "o to 7 cho", "ton tien", "ton phi", "dau xe"),
    "BRANCH_BINHTHANH_PARKING": ("gui xe", "ton tien", "ton phi", "dau xe"),
    "BRANCH_HOTLINE_SUPPORT": ("so hotline", "tong dai", "so lien he"),
    "BRANCH_SMOKING_ALCOHOL_BAN": ("uong bia", "uong ruou", "uong bia ruou", "hut thuoc"),
}

STOP_WORDS = set((
    "a ai anh bao ban ben bi biet bo cai can cac cau cho chi chu co con cung cua da dang day den de duoc em gi giup "
    "gioi hay hoi hieu khach khong ko la lai lam lan lieu luc ma mai may minh mot nao nay neu ngai ngon "
    "ngay nha nhieu nhung noi nua o oi phai qua quy ra roi sao sau se sporty tai the thi thu tieng "
    "tin toi trong tu tung va vay ve voi xin"
).split())
WEAK_ANCHORS = {
    "an toan", "chinh sach", "gio cao diem", "gio thap diem", "quay le tan", "quy dinh", "thanh toan",
}


def normalize_words(text):
    folded = unicodedata.normalize("NFD", text.lower().replace("đ", "d"))
    folded = "".join(c for c in folded if unicodedata.category(c) != "Mn")
    folded = re.sub(r"\bq\s*\.?\s*(\d+)\b", r"quan \1", folded)
    folded = re.sub(r"\btd\b", "thu duc", folded)
    words = " ".join(re.findall(r"\w+", folded))
    words = re.sub(r"\bbai (?:do|dau) xe\b", "bai giu xe", words)
    return re.sub(r"\bbu thoi gian\b", "bu gio", words)


def infer_branch_id(message: str) -> int | None:
    """Infer SPORTY branch_id (1=Q7, 2=Thu Duc, 3=Q1/Binh Thanh) from query text."""
    query = normalize_words(message or "")
    for bid, markers in BRANCH_SITE_MAP.items():
        if any(re.search(rf"\b{re.escape(m)}\b", query) for m in markers):
            return bid
    return None


def is_policy_question(message):
    query = normalize_words(message or "")
    # Never classify pure live court price or live slot-edit queries as policy
    if re.search(r"\b(?:gia thue san|gia san|tien san)\b", query) and not re.search(
        r"\b(?:bien do|gia dong|gia san|gia tran|dynamic pricing|chinh sach|quy dinh)\b", query
    ):
        return False
    return bool(POLICY_TOPICS.search(query))


def significant_words(text):
    text = SITE_REFERENCE.sub(" ", text)
    text = re.sub(r"\b(?:ho tro|lien quan|cho hoi|chinh sach|ap dung|truoc khi|sau khi)\b", " ", text)
    return set(text.split()) - STOP_WORDS


def load_documents(directory):
    for path in sorted(directory.glob("*.json")):
        try:
            documents = json.loads(path.read_text(encoding="utf-8-sig"))
        except (OSError, ValueError):
            continue
        if not isinstance(documents, list):
            continue
        for doc in documents:
            if isinstance(doc, dict) and all(
                isinstance(doc.get(key), str) and doc[key].strip() for key in ("id", "title", "question", "answer")
            ):
                yield doc


def score_document(query, words, doc):
    question = normalize_words(doc["question"])
    if question == query:
        return 1000
    if doc["id"] == "POLICY_LATE_CHECKIN":
        words = significant_words(re.sub(r"\bden muon \d+ phut\b", "den muon", query))
    question_words = significant_words(question)
    keywords = doc.get("keywords")
    phrases = {normalize_words(keyword) for keyword in keywords if isinstance(keyword, str)} if isinstance(keywords, list) else set()
    aliases = set(PARAPHRASES.get(doc["id"], ()))
    anchors = phrases | aliases
    hits = {
        phrase for phrase in anchors - WEAK_ANCHORS
        if (len(significant_words(phrase)) >= 2 or phrase in {"hotline", "livestream", "tong dai"})
        and f" {phrase} " in f" {query} "
    }
    question_overlap = words & question_words
    title_words = significant_words(normalize_words(doc["title"]))
    # A question or title match must cover substantive terms, not shared fillers or a branch name.
    if not hits and (len(question_overlap | (words & title_words)) < 2 or not words <= question_words | title_words):
        return None
    reference = question_words | title_words | significant_words(normalize_words(doc["answer"]))
    for phrase in anchors:
        reference |= significant_words(phrase)
    uncovered = words - reference
    if uncovered:
        return None
    best_hit = max((len(significant_words(phrase)) for phrase in hits), default=0)
    return best_hit * 3 + len(question_overlap | (words & title_words))


def policy_answer(message, directory=POLICY_DIR):
    query = normalize_words(message)
    sites = set(SITE_REFERENCE.findall(query))
    words = significant_words(query)
    candidates = []
    for doc in load_documents(directory):
        # This entry contains static court inventory and prices. Booking Service owns current quotes.
        if doc["id"] == "BRANCH_TENNIS_BASKETBALL":
            continue
        if doc.get("branch_id"):
            doc_sites = set(SITE_REFERENCE.findall(normalize_words(str(doc.get("branch_name") or ""))))
            if not sites or not sites <= doc_sites:
                continue
        score = score_document(query, words, doc)
        if score is not None:
            candidates.append((score, doc))

    candidates.sort(key=lambda item: item[0], reverse=True)
    if not candidates or (len(candidates) > 1 and candidates[0][0] - candidates[1][0] < 2):
        if not sites and re.search(VENUE_HOURS_OR_PARKING, query):
            return "Bạn muốn hỏi về chi nhánh SPORTY nào?", []
        return NO_MATCH, []
    doc = candidates[0][1]
    citation = {"id": doc["id"], "title": doc["title"], "updated_at": doc.get("updated_at")}
    return doc["answer"], [citation]
