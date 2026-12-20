"""Offline SFT dataset builder and validator for `sporty-editorial-writer` QLoRA training.

Builds 140+ clean, unique chat-format JSONL training/validation examples grounded
strictly in `data/sports_entities_kb.json` and `data/editorial_knowledge_5sports.json`
across all 7 editorial coverages (`80/20` split = 112 train / 28 validation):
- MATCH_RECAP (verified inline scorelines & timelines)
- CLUB_STORY (heritage, stadium, cultural & youth-cycle stories — 0 drills / 0 booking copy)
- GENERAL_EDITORIAL (open history, running, school sports, fair-play — 0 drills / 0 booking copy)
- TECHNIQUE_GUIDE (paddle/racket care, evening nutrition, backhand, 5-sport specs)
- EVENT_PROMO (tournaments, club openings, vouchers with exact numbers & CTA)
- H2_REWRITE (natural editorial instruction following across prose & JSON rewrites)
- FREEFORM_MODE (0 background RAG prompt-faithful outlines, prose & NLU)
"""

from __future__ import annotations

import argparse
import hashlib
import json
import random
import re
from collections import Counter
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

HERE = Path(__file__).resolve().parent
SERVICE_ROOT = HERE.parent
DATA_DIR = SERVICE_ROOT / "data"
SPORTS_ENTITIES_KB_PATH = DATA_DIR / "sports_entities_kb.json"
EDITORIAL_KB_5SPORTS_PATH = DATA_DIR / "editorial_knowledge_5sports.json"
MODELFILE_EDITORIAL_QLORA_PATH = HERE / "Modelfile.sporty-editorial-qlora"
DEFAULT_OUT_DIR = HERE / "editorial_sft_v1"

DATASET_VERSION = "sporty-editorial-v2"
DEFAULT_SEED = 20261213
DEFAULT_CLI_MIN_SAMPLES = 120
SPLITS: Tuple[str, str] = ("train", "validation")

REQUIRED_INTENT_COVERAGES: Tuple[str, ...] = (
    "MATCH_RECAP",
    "CLUB_STORY",
    "GENERAL_EDITORIAL",
    "TECHNIQUE_GUIDE",
    "EVENT_PROMO",
    "H2_REWRITE",
    "FREEFORM_MODE",
)

FORBIDDEN_MARKERS_RE = re.compile(
    r"</?(?:thought|think|tool_call)\b|<\|im_(?:start|end)\|>",
    re.IGNORECASE,
)
TACTICAL_DRILL_LEAK_RE = re.compile(
    r"(?:thoát\s+pressing|sân\s+7\s+người|third\s+shot\s+drop|non-volley\s+zone|\b2-3-1\b)",
    re.IGNORECASE,
)
SPORTY_BOOKING_LEAK_RE = re.compile(
    r"(?:\bsporty\b|đặt\s+sân|đặt\s+lịch\s+sân|vietqr|mã\s+ưu\s+đãi|voucher|giảm\s+giá)",
    re.IGNORECASE,
)
CHATBOT_OR_BAD_TEXT_RE = re.compile(
    r"(?:dạ\s+(?:anh|chị)|inbox\s+shop|em\s+tư\s+vấn|vui\s+lòng\s+cung\s+cấp\s+số\s+điện\s+thoại|"
    r"https?://|kịch\s+trạng|đáng\s+ngưỡng\s+chấp|ngưỡng\s+chấp|cuộc\s+so\s+đấu|"
    r"vị\s+trí\s+không\s+thường\s+trực|[\u4e00-\u9fff\u0400-\u04ff])",
    re.IGNORECASE,
)
FAKE_SCORELINE_RE = re.compile(r"\b\d{1,2}\s*[-–]\s*\d{1,2}\b")
FAKE_MINUTE_RE = re.compile(r"(?:\bphút\s+\d{1,3}\b|\b\d{1,3}')", re.IGNORECASE)

UNIT_RANGE_RE = re.compile(
    r"(?:\b\d{1,3}(?:[.,]\d{1,2})?\s*[-–]\s*\d{1,3}(?:[.,]\d{1,2})?\s*"
    r"(?:phút|giờ|giây|tuần|tháng|năm|buổi|ngày|lần|hiệp|ván|set|km|mm|cm|m|kg|g|lb|lbs|oz|inch|ft|feet|sq\.in|%|tuổi|điểm|suất|người|ký\s+tự|vòng|trận)\b"
    r"|\b\d{1,2}\s*[-–]\s*\d{1,2}/10\b"
    r"|\b20\d{2}\s*[-–/]\s*(?:20)?\d{2}\b)",
    re.IGNORECASE,
)
ALLOWED_NON_SCORE_TOKENS: Tuple[str, ...] = (
    "2-3-1",
    "3-4-2-1",
    "3-5-2",
    "4-3-3",
    "4-2-3-1",
    "4-4-2",
    "1-2-1",
    "2-1-2",
    "5-0",  # handled safely when unit attached; kept explicit only if needed
)
ALLOWED_FORMATIONS: Tuple[str, ...] = (
    "2-3-1",
    "3-4-2-1",
    "3-5-2",
    "4-3-3",
    "4-2-3-1",
    "4-4-2",
    "1-2-1",
    "2-1-2",
    "6-6",
)

DEFAULT_NEUTRAL_SYSTEM_PROMPT = (
    "Bạn là Cây bút bình luận và Tổng Biên Tập thể thao giàu kinh nghiệm của Tạp chí Thể thao SPORTY "
    "(Ban Biên Tập SPORTY AI).\n"
    "Viết tiếng Việt chuẩn xác, đúng thể loại bài viết (tường thuật trận đấu, câu chuyện CLB/đội tuyển, "
    "bài tổng hợp chuyên đề tự do, cẩm nang kỹ thuật, sự kiện cộng đồng).\n"
    "Chỉ sử dụng đúng dữ kiện, tỷ số, mốc phút, thông số kỹ thuật và mốc thời gian từ GROUNDING FACTS; "
    "tuyệt đối không bịa tỷ số hoặc mốc phút khi không có dữ kiện thật.\n"
    "Tuyệt đối không dùng văn phong chatbot CSKH và khi được yêu cầu xuất JSON, chỉ xuất DUY NHẤT "
    "một khối JSON hợp lệ, không kèm khối suy luận nội bộ hoặc markdown giải thích ngoài JSON."
)


def load_system_prompt() -> str:
    """Read SYSTEM prompt from Modelfile.sporty-editorial-qlora with deterministic fallback."""
    if MODELFILE_EDITORIAL_QLORA_PATH.is_file():
        raw = MODELFILE_EDITORIAL_QLORA_PATH.read_text(encoding="utf-8")
        m = re.search(r'SYSTEM\s+"""\s*(.*?)\s*"""', raw, re.DOTALL)
        if m and m.group(1).strip():
            return m.group(1).strip()
    return DEFAULT_NEUTRAL_SYSTEM_PROMPT


def sha256_file(path: Path) -> str:
    """Compute SHA-256 hex digest of a file offline."""
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def _load_json_entities() -> Dict[str, Dict[str, Any]]:
    """Index sports_entities_kb.json entities by canonical_name without modifying data files."""
    if not SPORTS_ENTITIES_KB_PATH.is_file():
        return {}
    raw = json.loads(SPORTS_ENTITIES_KB_PATH.read_text(encoding="utf-8"))
    entries = raw.get("entities") if isinstance(raw, dict) else raw
    return {
        str(e["canonical_name"]): e
        for e in (entries or [])
        if isinstance(e, dict) and e.get("canonical_name")
    }


def _load_5sports_chunks() -> Dict[str, Dict[str, Any]]:
    """Index editorial_knowledge_5sports.json chunks by chunk_id without modifying data files."""
    if not EDITORIAL_KB_5SPORTS_PATH.is_file():
        return {}
    raw = json.loads(EDITORIAL_KB_5SPORTS_PATH.read_text(encoding="utf-8"))
    chunks = raw.get("chunks") if isinstance(raw, dict) else raw
    return {
        str(c["chunk_id"]): c
        for c in (chunks or [])
        if isinstance(c, dict) and c.get("chunk_id")
    }


def _format_facts_block(facts: Sequence[str]) -> str:
    return "\n".join(f"- {f}" for f in facts if str(f).strip())


def _make_sample(
    *,
    sample_id: str,
    split: str,
    category_tag: str,
    task_kind: str,
    output_format: str,
    user_prompt: str,
    assistant_content: str,
    system_prompt: str,
    allow_score_claims: bool = False,
    freeform_mode: bool = False,
) -> Dict[str, Any]:
    return {
        "messages": [
            {"role": "system", "content": system_prompt},
            {"role": "user", "content": user_prompt.strip()},
            {"role": "assistant", "content": assistant_content.strip()},
        ],
        "metadata": {
            "id": sample_id,
            "split": split,
            "category": category_tag,
            "task_kind": task_kind,
            "output_format": output_format,
            "allow_score_claims": allow_score_claims,
            "freeform_mode": freeform_mode,
        },
    }


def _make_outline_user_prompt(
    *,
    intent: str,
    category_vi: str,
    seo_kw: str,
    raw_prompt: str,
    facts: Sequence[str],
    sport: Optional[str] = None,
    temporal_focus: str = "",
    editorial_angle: str = "",
    length_preset: str = "standard",
    must_include: Optional[Sequence[str]] = None,
    avoid_points: Optional[Sequence[str]] = None,
    instruction_note: str = "",
    allow_score_claims: bool = False,
    freeform_mode: bool = False,
) -> str:
    hdr_parts = [f"Thể loại: {intent}"]
    if sport:
        hdr_parts.append(f"Môn: {sport}")
    hdr_parts.append(f"Danh mục: {category_vi}")
    hdr_parts.append(f"Từ khóa SEO: {seo_kw}")
    hdr_parts.append(f"Độ dài: {length_preset}")
    if freeform_mode:
        hdr_parts.insert(0, "Chế độ: FREEFORM_MODE (0 background RAG)")
    lines = [" | ".join(hdr_parts), f"Yêu cầu bài viết: {raw_prompt}"]
    if temporal_focus:
        lines.append(f"Trọng tâm thời gian (temporal_focus): {temporal_focus}")
    if editorial_angle:
        lines.append(f"Góc viết (editorial_angle): {editorial_angle}")
    if must_include:
        lines.append(f"Bắt buộc đề cập (must_include): {'; '.join(must_include)}")
    if avoid_points:
        lines.append(f"Tránh đề cập (avoid_points): {'; '.join(avoid_points)}")
    if freeform_mode:
        lines.append("GROUNDING FACTS: Không nhồi dữ kiện nền ngoài chủ đề; bám sát trực tiếp prompt.")
    else:
        tag = "GROUNDING FACTS (allow_score_claims=True):" if allow_score_claims else "GROUNDING FACTS:"
        fact_txt = _format_facts_block(facts) or "(Không dùng dữ kiện kỹ thuật rời rạc ngoài chủ đề)"
        lines.append(f"{tag}\n{fact_txt}")
    lines.append(
        instruction_note
        or "Hãy trả về JSON dàn ý bài báo chuẩn biên tập (title, summary_bullets, outline, court_tip)."
    )
    return "\n".join(lines)


def _make_nlu_user_prompt(raw_prompt: str, sport_hint: str, angle_hint: str = "") -> str:
    angle_part = f" | Editorial angle: {angle_hint}" if angle_hint else ""
    return (
        "Phân loại ý định biên tập thể thao và chuẩn hóa từ khóa SEO thành DUY NHẤT một JSON object "
        '{"intent_style","clean_focus_keyword","suggested_category","topic_angle"} cho prompt:\n'
        f'"{raw_prompt}" (Sport hint: {sport_hint}{angle_part})'
    )


def _build_club_story_samples(
    entities: Dict[str, Dict[str, Any]],
    system_prompt: str,
) -> List[Dict[str, Any]]:
    """Build 20 CLUB_STORY samples (16 train / 4 val) strictly grounded in KB heritage facts."""
    outline_specs = [
        (
            "club-story-01",
            "train",
            "Đội tuyển Việt Nam",
            "đội tuyển vn 2027 sẽ vươn lên",
            "Đội tuyển Việt Nam 2027",
            "Chu kỳ chuẩn bị hướng tới mục tiêu năm 2027 (Asian Cup 2027 & đấu trường khu vực)",
            "Hành trình & Kỳ vọng",
            "standard",
            "Đội tuyển Việt Nam 2027: Chu kỳ trẻ hóa hướng tới đấu trường châu lục",
            [
                "Những chiến binh Sao Vàng bước vào chu kỳ 2026–2027 với mục tiêu kết hợp kinh nghiệm trụ cột và sức trẻ kế cận.",
                "Quá trình trẻ hóa đội hình gia tăng chiều sâu lực lượng và động lực cạnh tranh hướng tới mục tiêu năm 2027.",
                "Sự đồng hành của người hâm mộ trên khắp cả nước tiếp tục là điểm tựa tinh thần vững chắc cho toàn đội.",
            ],
            [
                "Bối cảnh và mục tiêu trọng tâm của Đội tuyển Việt Nam trong giai đoạn 2027",
                "Lực lượng kế cận, bản sắc lối chơi và điểm tựa tinh thần của Đội tuyển Việt Nam",
                "Sự chuẩn bị, khát vọng bứt phá và kỳ vọng hướng tới đấu trường châu lục 2027",
                "Niềm tin cộng đồng và sức lan tỏa của Đội tuyển Việt Nam trong lòng người hâm mộ",
            ],
            "Hãy tiếp tục theo dõi và cổ vũ hành trình của Đội tuyển Việt Nam hướng tới các đấu trường khu vực và châu lục giai đoạn 2026–2027.",
        ),
        (
            "club-story-02",
            "train",
            "Manchester United",
            "Mu đội bóng tôi yêu",
            "Manchester United",
            "",
            "Ký ức & Di sản sân cỏ",
            "standard",
            "Manchester United: Di sản Old Trafford và tinh thần Quỷ đỏ bất diệt",
            [
                "Sân nhà huyền thoại Old Trafford được mệnh danh là Nhà hát của những giấc mơ với truyền thống tấn công biên giàu cảm xúc.",
                "Biệt danh Quỷ đỏ gắn liền tinh thần không bỏ cuộc và truyền thống đào tạo cầu thủ trẻ từ học viện Carrington.",
                "Bản sắc lịch sử và sự gắn bó của người hâm mộ tạo nên sức sống bền bỉ qua nhiều thế hệ tại bóng đá Anh.",
            ],
            [
                "Khởi nguồn, truyền thống và di sản đặc trưng của Manchester United",
                "Bản sắc thi đấu, niềm tự hào sân nhà và những dấu ấn tạo nên Manchester United",
                "Thế hệ biểu tượng từ học viện Carrington và ký ức gắn bó cùng Manchester United",
                "Giá trị tinh thần và sức sống bền bỉ của Manchester United trong lòng người hâm mộ",
            ],
            "Tình yêu dành cho Manchester United bắt nguồn từ bầu không khí cuồng nhiệt tại Old Trafford và niềm tự hào về tinh thần không bỏ cuộc qua mọi thử thách.",
        ),
        (
            "club-story-03",
            "train",
            "Đội tuyển nữ Việt Nam",
            "tuyển nữ bóng đá việt nam truyền cảm hứng",
            "Đội tuyển nữ Việt Nam",
            "",
            "Ý chí vượt khó & Niềm tự hào",
            "standard",
            "Đội tuyển nữ Việt Nam: Ý chí kim cương truyền cảm hứng vượt giới hạn",
            [
                "Những cô gái kim cương chinh phục người hâm mộ bằng ý chí kiên cường và hành trình lịch sử góp mặt tại World Cup nữ.",
                "Đội tuyển nữ Việt Nam khẳng định vị thế hàng đầu Đông Nam Á với bản lĩnh bền bỉ qua nhiều giải đấu khu vực.",
                "Hình ảnh nỗ lực không ngừng của các tuyển thủ nữ lan tỏa động lực mạnh mẽ cho thế hệ trẻ yêu bóng đá.",
            ],
            [
                "Khởi nguồn bản lĩnh và dấu ấn mang tên Những cô gái kim cương",
                "Hành trình chinh phục đấu trường khu vực và cột mốc lịch sử World Cup nữ",
                "Sự đoàn kết tập thể và khát vọng vươn lên của các tuyển thủ nữ Việt Nam",
                "Nguồn cảm hứng bền bỉ mà Đội tuyển nữ Việt Nam gửi gắm tới cộng đồng",
            ],
            "Sự đồng hành của khán giả quê nhà luôn là nguồn cổ vũ lớn lao giúp Đội tuyển nữ Việt Nam vững bước tại sân chơi khu vực và châu lục.",
        ),
        (
            "club-story-04",
            "train",
            "Liverpool",
            "Liverpool truyền thống Anfield",
            "Liverpool",
            "",
            "Bản sắc & Khán đài The Kop",
            "standard",
            "Liverpool và thánh địa Anfield: Niềm tự hào bất diệt vùng Merseyside",
            [
                "Sân nhà Anfield nổi tiếng với khán đài The Kop cuồng nhiệt cùng bài ca truyền thống You'll Never Walk Alone.",
                "Liverpool là biểu tượng giàu truyền thống của bóng đá Anh và châu Âu nhờ tinh thần đoàn kết vượt khó.",
                "Bản sắc gắn kết giữa cầu thủ và cổ động viên tạo nên bầu không khí đặc trưng khó nhầm lẫn mỗi dịp ra sân.",
            ],
            [
                "Khởi nguồn, truyền thống và di sản đặc trưng của Liverpool tại vùng Merseyside",
                "Sức mạnh tinh thần từ khán đài The Kop và bài ca bất hủ trên sân Anfield",
                "Những chương sử rực rỡ và bản lĩnh tập thể gắn liền tên tuổi Liverpool",
                "Giá trị kết nối giữa câu lạc bộ và cộng đồng cổ động viên trung thành",
            ],
            "Khán đài The Kop tại Anfield luôn nhắc nhớ giá trị cốt lõi về sự đồng lòng và niềm tin bền bỉ của cộng đồng người hâm mộ Liverpool.",
        ),
        (
            "club-story-05",
            "validation",
            "Arsenal",
            "Arsenal và hành trình vô địch Ngoại hạng Anh mùa giải 2026/27",
            "Arsenal 2026/27",
            "Mùa giải 2026/27 của Arsenal",
            "Hành trình & Kỳ vọng",
            "standard",
            "Arsenal 2026/27: Kế thừa bản sắc Highbury và khát vọng tại Emirates",
            [
                "Arsenal lấy sân nhà Emirates tại Bắc London làm đại bản doanh, kế thừa lối chơi thanh thoát từ kỷ nguyên Highbury.",
                "Biệt danh Pháo thủ gắn liền truyền thống phát triển cầu thủ kỹ thuật và tư duy phối hợp nhóm tinh tế.",
                "Bước vào mùa giải 2026/27, sự ổn định đội hình và niềm tin từ cổ động viên tiếp thêm động lực cho Arsenal.",
            ],
            [
                "Di sản từ kỷ nguyên Highbury tới bản sắc đương đại của Arsenal tại sân Emirates",
                "Nền tảng đào tạo cầu thủ kỹ thuật và tinh thần tập thể của Pháo thủ",
                "Kỳ vọng và mục tiêu cạnh tranh của Arsenal trong mùa giải 2026/27",
                "Sự gắn bó bền chặt của người hâm mộ Bắc London trên chặng đường phía trước",
            ],
            "Sự kiên định với triết lý bóng đá đẹp và tinh thần đồng đội tại Emirates giúp Arsenal giữ vững niềm tin nơi người hâm mộ bước vào mùa giải 2026/27.",
        ),
        (
            "club-story-06",
            "train",
            "U23 Việt Nam",
            "U23 Việt Nam và khát vọng khẳng định thế hệ kế cận",
            "U23 Việt Nam",
            "Chu kỳ thi đấu giải trẻ châu lục",
            "Sức trẻ & Cống hiến",
            "standard",
            "U23 Việt Nam: Sức trẻ và khát vọng tiếp nối truyền thống bóng đá nước nhà",
            [
                "U23 Việt Nam là nòng cốt thế hệ kế cận của bóng đá Việt Nam tại các chiến dịch trẻ khu vực và châu Á.",
                "Tinh thần máu lửa, khát vọng khẳng định bản thân và sự ăn ý giữa các tuyến tạo nên sức hút đặc biệt.",
                "Người hâm mộ luôn đặt niềm tin vào bản lĩnh vượt khó của tập thể trẻ qua từng giải đấu lớn.",
            ],
            [
                "Vai trò bản lề của U23 Việt Nam trong dòng chảy phát triển bóng đá nước nhà",
                "Tinh thần thi đấu máu lửa và sự gắn kết tập thể của lứa cầu thủ trẻ",
                "Những thử thách cọ xát quý giá giúp thế hệ U23 trưởng thành vững vàng",
                "Kỳ vọng của người hâm mộ dành cho chặng đường kế tiếp của U23 Việt Nam",
            ],
            "Mỗi giải đấu khu vực và châu lục là cơ hội quý giá để thế hệ U23 Việt Nam tích lũy bản lĩnh và lan tỏa tinh thần thi đấu hết mình vì màu cờ sắc áo.",
        ),
        (
            "club-story-07",
            "train",
            "Real Madrid",
            "Real Madrid đội bóng tôi yêu",
            "Real Madrid",
            "",
            "Lịch sử & Bản lĩnh Hoàng gia",
            "deep",
            "Real Madrid và thánh địa Santiago Bernabeu: Bản lĩnh Hoàng gia bền bỉ",
            [
                "Sân vận động Santiago Bernabeu tại thủ đô Madrid là biểu tượng lịch sử gắn liền truyền thống chinh phục của Real Madrid.",
                "Văn hóa câu lạc bộ đề cao bản lĩnh vượt nghịch cảnh và khát vọng giữ vững tiêu chuẩn đỉnh cao qua nhiều thế hệ.",
                "Di sản danh giá cùng sức hút toàn cầu tạo nên vị thế đặc biệt của Real Madrid trong lòng người hâm mộ.",
            ],
            [
                "Khởi nguồn và vị thế biểu tượng của Real Madrid tại thủ đô Tây Ban Nha",
                "Thánh địa Santiago Bernabeu: Nơi hội tụ ký ức và cảm xúc của người hâm mộ",
                "Bản lĩnh vượt khó trong thời khắc quyết định làm nên DNA Hoàng gia",
                "Di sản kết nối nhiều thế hệ cổ động viên yêu mến sắc trắng Real Madrid",
            ],
            "Bản lĩnh vững vàng trong thời khắc khó khăn là giá trị truyền thống giúp Real Madrid luôn giữ được niềm tự hào qua từng thế hệ cầu thủ và cổ động viên.",
        ),
        (
            "club-story-08",
            "train",
            "Barcelona",
            "Barcelona bản sắc La Masia và Camp Nou",
            "Barcelona",
            "",
            "Học viện & Triết lý bóng đá đẹp",
            "standard",
            "Barcelona: Sợi chỉ đỏ La Masia và nhịp đập văn hóa tại Camp Nou",
            [
                "Barcelona gắn liền với sân nhà Camp Nou và bản sắc văn hóa bóng đá đề cao lối chơi tấn công giàu thẩm mỹ.",
                "Học viện La Masia là cái nôi nuôi dưỡng nhiều thế hệ cầu thủ thấm nhuần tư duy phối hợp kiểm soát không gian.",
                "Mối liên kết đặc biệt với cộng đồng địa phương giúp Barcelona trở thành biểu tượng vượt ra ngoài khuôn khổ sân cỏ.",
            ],
            [
                "Bản sắc văn hóa cộng đồng gắn liền tên tuổi câu lạc bộ Barcelona",
                "Học viện La Masia và hành trình nuôi dưỡng những thế hệ cầu thủ đồng điệu",
                "Sân nhà Camp Nou trong ký ức lịch sử của các cổ động viên Blaugrana",
                "Sức sống của triết lý bóng đá đẹp trước dòng chảy thời đại mới",
            ],
            "Giá trị từ học viện La Masia nhắc nhớ rằng niềm tin vào bản sắc đào tạo trẻ luôn mang lại sức sống lâu bền cho mọi câu lạc bộ.",
        ),
        (
            "club-story-09",
            "train",
            "Chelsea",
            "Chelsea niềm tự hào Tây London và Stamford Bridge",
            "Chelsea",
            "",
            "Bản sắc tập thể & Dấu ấn giải đấu cúp",
            "short",
            "Chelsea và Stamford Bridge: Bản sắc kiên cường giữa lòng Tây London",
            [
                "Sân nhà Stamford Bridge tại Tây London gắn liền với biệt danh The Blues và bản lĩnh thi đấu lì lợm.",
                "Truyền thống của Chelsea nổi bật bởi sự gắn kết tập thể và khả năng vượt thử thách ở các giải đấu cúp.",
                "Sự đồng hành của cổ động viên trung thành giữ vững bản sắc riêng của đội bóng áo xanh qua nhiều giai đoạn.",
            ],
            [
                "Dấu ấn lịch sử của Chelsea tại khu vực Tây London và sân Stamford Bridge",
                "Tinh thần kiên cường ở đấu trường cúp và niềm tự hào của người hâm mộ The Blues",
                "Sự chuyển giao thế hệ và kỳ vọng giữ vững bản sắc đội bóng áo xanh",
            ],
            "Sự lì lợm và tinh thần gắn kết tập thể tại Stamford Bridge luôn là điểm tựa giúp người hâm mộ Chelsea tự hào đồng hành cùng câu lạc bộ.",
        ),
        (
            "club-story-10",
            "train",
            "Bayern Munich",
            "Bayern Munich và niềm tự hào sân Allianz Arena",
            "Bayern Munich",
            "",
            "Kỷ luật & Chuẩn mực truyền thống",
            "standard",
            "Bayern Munich: Chuẩn mực truyền thống và bản sắc Hùm xám tại Allianz Arena",
            [
                "Sân nhà Allianz Arena tại Munich là biểu tượng hiện đại cho truyền thống giàu thành tích bậc nhất bóng đá Đức.",
                "Tinh thần kỷ luật tập thể và khát vọng duy trì tiêu chuẩn thi đấu cao tạo nên bản sắc Hùm xám xứ Bavaria.",
                "Mối liên kết giữa bề dày lịch sử và văn hóa cổ động viên văn minh giúp đội bóng luôn giữ sức hút bền vững.",
            ],
            [
                "Truyền thống lâu đời của Bayern Munich trong dòng chảy bóng đá Đức",
                "Allianz Arena và không khí đặc trưng của người hâm mộ xứ Bavaria",
                "Chuẩn mực kỷ luật và tâm thế không ngừng hướng tới đỉnh cao mới",
                "Giá trị truyền cảm hứng về tính chuyên nghiệp cho thế hệ cầu thủ trẻ",
            ],
            "Sự kiên định với chuẩn mực chuyên nghiệp và tinh thần tập thể là nền tảng làm nên sức mạnh truyền thống của Bayern Munich qua nhiều thập kỷ.",
        ),
        (
            "club-story-11",
            "validation",
            "Paris Saint-Germain",
            "PSG và dấu ấn Công viên các Hoàng tử giữa lòng Paris",
            "Paris Saint-Germain",
            "",
            "Phong cách & Khát vọng châu Âu",
            "standard",
            "Paris Saint-Germain: Sức hút Parc des Princes và bản sắc thủ đô ánh sáng",
            [
                "Sân Công viên các Hoàng tử (Parc des Princes) là ngôi nhà truyền thống của Les Parisiens giữa lòng thủ đô Paris.",
                "Paris Saint-Germain đại diện cho phong cách bóng đá hiện đại kết hợp tốc độ, kỹ thuật sáng tạo và khát vọng vươn tầm.",
                "Sự đồng hành cuồng nhiệt từ các khán đài Paris tạo nên sắc thái riêng biệt trên bản đồ bóng đá châu Âu.",
            ],
            [
                "Parc des Princes và mối duyên gắn kết giữa đội bóng với thành phố Paris",
                "Phong cách bóng đá giàu tính sáng tạo làm nên diện mạo Paris Saint-Germain",
                "Khát vọng khẳng định dấu ấn trên đấu trường châu lục của tập thể trẻ",
                "Văn hóa cổ vũ nồng nhiệt góp phần tạo nên bầu không khí đặc trưng tại Paris",
            ],
            "Sự hòa quyện giữa văn hóa thủ đô Paris và tinh thần sáng tạo trên sân cỏ tạo nên nét hấp dẫn riêng của Paris Saint-Germain.",
        ),
        (
            "club-story-12",
            "train",
            "Manchester City",
            "Manchester City hành trình khẳng định bản sắc tại Etihad",
            "Manchester City",
            "",
            "Kỷ luật & Dấu ấn đương đại",
            "short",
            "Manchester City: Hành trình dựng xây bản sắc hiện đại tại sân Etihad",
            [
                "Sân nhà Etihad tại thành phố Manchester là biểu tượng cho giai đoạn phát triển hiện đại của The Citizens.",
                "Bản sắc của Manchester City được xây dựng từ kỷ luật tập thể, tình yêu lối chơi kiểm soát không gian và sự nhịp nhàng.",
                "Quá trình phát triển bền bỉ qua từng mùa giải đưa đội bóng nửa xanh thành Manchester trở thành dấu ấn lớn.",
            ],
            [
                "Bước chuyển mình của Manchester City gắn với sân nhà Etihad",
                "Kỷ luật tập thể và sự tỉ mỉ trong văn hóa bóng đá hiện đại",
                "Sự gắn bó giữa người hâm mộ thành phố Manchester và sắc áo xanh da trời",
            ],
            "Thành công bền vững luôn đòi hỏi sự kiên nhẫn xây dựng nền tảng từ văn hóa tập thể đến từng chi tiết nhỏ trong sinh hoạt đội bóng.",
        ),
    ]

    samples: List[Dict[str, Any]] = []
    for sid, split, canon, raw_p, seo_kw, tf, angle, length, h1, bullets, outline, tip in outline_specs:
        ent = entities.get(canon, {})
        facts = list(ent.get("verified_tactical_facts") or [])[:3] or bullets
        user_msg = _make_outline_user_prompt(
            intent="CLUB_STORY",
            category_vi="Nhịp đập cộng đồng",
            seo_kw=seo_kw,
            raw_prompt=raw_p,
            facts=facts,
            sport="Bóng đá",
            temporal_focus=tf,
            editorial_angle=angle,
            length_preset=length,
            instruction_note="Hãy trả về JSON dàn ý bài báo chân dung CLB/đội tuyển (title, summary_bullets, outline, court_tip) — tuyệt đối không bịa tỷ số, không nhồi bài tập chiến thuật phong trào hay quảng cáo đặt sân.",
        )
        samples.append(
            _make_sample(
                sample_id=sid,
                split=split,
                category_tag="CLUB_STORY",
                task_kind="outline_json",
                output_format="json",
                user_prompt=user_msg,
                assistant_content=json.dumps(
                    {
                        "title": h1,
                        "summary_bullets": bullets,
                        "outline": outline,
                        "court_tip": tip,
                    },
                    ensure_ascii=False,
                ),
                system_prompt=system_prompt,
                allow_score_claims=False,
            )
        )

    prose_specs = [
        (
            "club-story-13",
            "train",
            "Đội tuyển Việt Nam",
            "Đội tuyển Việt Nam 2027",
            "Khát vọng bứt phá và điểm tựa tinh thần hướng tới giai đoạn 2027",
            "Hành trình & Kỳ vọng",
            (
                "Bước vào chu kỳ hướng tới năm 2027, Đội tuyển Việt Nam đứng trước cơ hội làm mới mình bằng sự kết hợp "
                "hài hòa giữa các trụ cột giàu kinh nghiệm và lớp cầu thủ trẻ kế cận. Quá trình trao cơ hội cho những gương "
                "mặt mới không chỉ giúp gia tăng chiều sâu lực lượng mà còn tạo ra bầu không khí cạnh tranh tích cực trong "
                "từng đợt tập trung.\n\n"
                "Trên hành trình ấy, niềm tin từ hàng triệu người hâm mộ quê nhà luôn là nguồn động lực tinh thần lớn lao "
                "nhất. Mỗi trận đấu trước sự cổ vũ cuồng nhiệt của khán giả đều nhắc nhớ các tuyển thủ về trách nhiệm "
                "cống hiến hết mình vì màu cờ sắc áo, từng bước nuôi dưỡng khát vọng vươn tầm châu lục."
            ),
            None,
            None,
        ),
        (
            "club-story-14",
            "train",
            "Đội tuyển nữ Việt Nam",
            "Đội tuyển nữ Việt Nam",
            "Dấu ấn bản lĩnh Những cô gái kim cương từ khu vực tới sân chơi thế giới",
            "Ý chí vượt khó & Truyền cảm hứng",
            (
                "Trong dòng chảy thể thao nước nhà, Đội tuyển nữ Việt Nam luôn chiếm một vị trí đặc biệt trong trái tim "
                "người hâm mộ nhờ ý chí thi đấu kiên cường và tinh thần không lùi bước. Dấu ấn lịch sử tại đấu trường World "
                "Cup nữ cùng bản lĩnh bền bỉ qua các giải đấu Đông Nam Á đã khắc họa trọn vẹn hình ảnh Những cô gái kim "
                "cương giàu nghị lực.\n\n"
                "Giá trị lớn nhất mà tập thể nữ cầu thủ mang lại không chỉ nằm ở những tấm huy chương mà còn ở sức lan tỏa "
                "cảm hứng tới thế hệ trẻ. Nhìn cách các chị thi đấu hết mình vì tập thể, nhiều em nhỏ thêm dũng cảm theo "
                "đuổi niềm đam mê sân cỏ và nuôi dưỡng lối sống tự tin, bản lĩnh."
            ),
            None,
            None,
        ),
        (
            "club-story-15",
            "train",
            "Arsenal",
            "Arsenal 2026/27",
            "Từ di sản Highbury đến kỳ vọng bứt phá tại sân Emirates mùa giải 2026/27",
            "Hành trình & Kỳ vọng",
            (
                "Sân Emirates hôm nay không chỉ là điểm hẹn cuối tuần của người hâm mộ Bắc London mà còn là nơi tiếp nối "
                "tâm huyết bóng đá đẹp từ kỷ nguyên Highbury xưa. Truyền thống phát triển cầu thủ giàu kỹ thuật và tinh thần "
                "phối hợp ăn ý từ lò đào tạo trẻ tiếp tục đóng vai trò nền tảng trong bản sắc của Pháo thủ.\n\n"
                "Hướng về mùa giải 2026/27, sự trưởng thành đồng đều của tập thể cầu thủ gắn bó nhiều năm mang tới tâm "
                "thế tự tin đáng kể. Người hâm mộ Arsenal kỳ vọng đội bóng con cưng giữ vững sự ổn định qua từng chặng "
                "đường dài để chuyển hóa khát vọng lâu năm thành dấu ấn đáng nhớ."
            ),
            ["sân Emirates", "lò đào tạo trẻ"],
            ["tỷ số giả định"],
        ),
        (
            "club-story-16",
            "validation",
            "Manchester United",
            "Manchester United",
            "Ký ức Old Trafford và vai trò truyền lửa của học viện Carrington",
            "Di sản CLB & Cộng đồng fan",
            (
                "Nhắc đến Manchester United là nhắc tới Nhà hát của những giấc mơ Old Trafford, nơi từng chứng kiến biết "
                "bao khoảnh khắc ngược dòng giàu cảm xúc trong lịch sử bóng đá Anh. Bầu không khí sôi động từ khán đài luôn "
                "thôi thúc các cầu thủ thi đấu với tinh thần cống hiến đến những giây cuối cùng.\n\n"
                "Song hành cùng ánh đèn rực rỡ của sân vận động là nhịp làm việc bền bỉ tại học viện Carrington. Truyền "
                "thống tin tưởng và trao cơ hội cho tài năng trưởng thành từ tuyến trẻ đã tạo nên bản sắc gia đình đặc "
                "trưng, giúp sợi dây tình cảm giữa đội bóng với cổ động viên toàn cầu luôn bền chặt."
            ),
            ["Old Trafford", "Carrington"],
            None,
        ),
    ]

    for sid, split, canon, seo_kw, h2, angle, body, must_inc, avoid_pts in prose_specs:
        ent = entities.get(canon, {})
        facts = list(ent.get("verified_tactical_facts") or [])[:3]
        lines = [
            f"Thể loại: CLUB_STORY | Chủ đề: {canon} | Từ khóa SEO: {seo_kw}",
            f"Mục H2 cần viết: {h2}",
            f"Góc viết (editorial_angle): {angle}",
        ]
        if must_inc:
            lines.append(f"Bắt buộc đề cập: {', '.join(must_inc)}")
        if avoid_pts:
            lines.append(f"Tránh đề cập: {', '.join(avoid_pts)}")
        lines.append(f"GROUNDING FACTS:\n{_format_facts_block(facts)}")
        lines.append("Viết mục nội dung báo chí tự nhiên (~120-160 từ), không bịa tỷ số, không nhồi thuật ngữ chiến thuật phong trào hay lời mời đặt sân.")
        samples.append(
            _make_sample(
                sample_id=sid,
                split=split,
                category_tag="CLUB_STORY",
                task_kind="section_prose",
                output_format="prose",
                user_prompt="\n".join(lines),
                assistant_content=body,
                system_prompt=system_prompt,
                allow_score_claims=False,
            )
        )

    nlu_specs = [
        (
            "club-story-17",
            "train",
            "đội tuyển vn 2027 sẽ vươn lên",
            "Bóng đá",
            "Hành trình & Kỳ vọng",
            {
                "intent_style": "CLUB_STORY",
                "clean_focus_keyword": "Đội tuyển Việt Nam 2027",
                "suggested_category": "Nhịp đập cộng đồng",
                "topic_angle": "Chu kỳ chuẩn bị trẻ hóa và khát vọng vươn tầm năm 2027",
            },
        ),
        (
            "club-story-18",
            "train",
            "Arsenal và hành trình vô địch Ngoại hạng Anh mùa giải 2026/27",
            "Bóng đá",
            "Hành trình & Kỳ vọng",
            {
                "intent_style": "CLUB_STORY",
                "clean_focus_keyword": "Arsenal 2026/27",
                "suggested_category": "Nhịp đập cộng đồng",
                "topic_angle": "Bản sắc Emirates và kỳ vọng cạnh tranh của Arsenal mùa giải 2026/27",
            },
        ),
        (
            "club-story-19",
            "train",
            "tuyển nữ bóng đá việt nam truyền cảm hứng",
            "Bóng đá",
            "",
            {
                "intent_style": "CLUB_STORY",
                "clean_focus_keyword": "Đội tuyển nữ Việt Nam",
                "suggested_category": "Nhịp đập cộng đồng",
                "topic_angle": "Ý chí kim cương và sức lan tỏa truyền cảm hứng của Đội tuyển nữ Việt Nam",
            },
        ),
        (
            "club-story-20",
            "validation",
            "Bayern Munich niềm tự hào sân Allianz Arena",
            "Bóng đá",
            "",
            {
                "intent_style": "CLUB_STORY",
                "clean_focus_keyword": "Bayern Munich",
                "suggested_category": "Nhịp đập cộng đồng",
                "topic_angle": "Truyền thống kỷ luật và di sản sân Allianz Arena của Bayern Munich",
            },
        ),
    ]
    for sid, split, raw_p, sp, ang, out_obj in nlu_specs:
        samples.append(
            _make_sample(
                sample_id=sid,
                split=split,
                category_tag="CLUB_STORY",
                task_kind="nlu_classification_json",
                output_format="json",
                user_prompt=_make_nlu_user_prompt(raw_p, sp, ang),
                assistant_content=json.dumps(out_obj, ensure_ascii=False),
                system_prompt=system_prompt,
                allow_score_claims=False,
            )
        )

    return samples


def _build_general_editorial_samples(
    entities: Dict[str, Dict[str, Any]],
    chunks: Dict[str, Dict[str, Any]],
    system_prompt: str,
) -> List[Dict[str, Any]]:
    """Build 20 GENERAL_EDITORIAL samples (16 train / 4 val) with 0 drills & 0 booking promo."""
    samples: List[Dict[str, Any]] = []

    run_ch = chunks.get("general_running_morning_endurance", {})
    school_ch = chunks.get("general_school_sports_movement", {})
    fair_ch = chunks.get("general_fan_culture_fair_play", {})
    rec_ch = chunks.get("general_active_recovery_mobility", {})
    habit_ch = chunks.get("general_recreational_exercise_habit", {})
    gs_ent = entities.get("Grand Slam", {})

    run_facts = list(run_ch.get("verified_facts") or [
        "Trước khi chạy bộ buổi sáng cần đi bộ nhanh 5–7 phút và xoay kỹ cổ chân, đầu gối để bôi trơn ổ khớp.",
        "Nhịp thở đều đặn theo bước chạy vừa sức giúp duy trì sức bền ổn định.",
    ])
    school_facts = list(school_ch.get("verified_facts") or [
        "Các giải thể thao học đường tạo môi trường rèn luyện thể chất lành mạnh và nuôi dưỡng tinh thần đồng đội.",
    ])
    fair_facts = list(fair_ch.get("verified_facts") or [
        "Tinh thần Fair-Play đề cao sự tôn trọng đối thủ, trọng tài và luật chơi công bằng.",
    ])
    rec_facts = list(rec_ch.get("verified_facts") or [
        "Giấc ngủ sâu đủ 7–8 giờ mỗi đêm giúp tái tạo mô cơ và phục hồi năng lượng tự nhiên.",
    ])
    habit_facts = list(habit_ch.get("verified_facts") or [
        "Duy trì đều đặn 2–3 buổi chơi thể thao vừa sức mỗi tuần mang lại lợi ích sức khỏe tim mạch rõ rệt.",
    ])
    gs_facts = list(gs_ent.get("verified_tactical_facts") or [
        "Hệ thống 4 giải Grand Slam gồm Australian Open, Roland Garros, Wimbledon và US Open trên mặt sân cứng, đất nện và cỏ.",
    ])

    outline_specs = [
        (
            "gen-ed-01",
            "train",
            "Cầu lông",
            "lịch sử môn cầu lông thế giới",
            "lịch sử môn cầu lông thế giới",
            "Chuyên đề lịch sử",
            "standard",
            [],
            "Lịch sử môn cầu lông thế giới từ trò chơi cổ đến Olympic",
            [
                "Lịch sử môn cầu lông thế giới bắt nguồn từ trò chơi battledore và shuttlecock cùng tiền thân Poona tại Ấn Độ.",
                "Những cột mốc chuẩn hóa luật chơi thế kỷ 19 đưa cầu lông từ thú vui quý tộc thành môn thi đấu quốc tế.",
                "Sự ra đời của liên đoàn thế giới BWF và đấu trường Olympic giúp cầu lông lan tỏa mạnh mẽ tại châu Á và châu Âu.",
            ],
            [
                "Tổng quan bối cảnh và nguồn gốc hình thành của lịch sử môn cầu lông thế giới",
                "Quá trình chuẩn hóa luật chơi tại Anh và thành lập liên đoàn quốc tế BWF",
                "Cột mốc Olympic 1992 cùng sự bùng nổ của các cường quốc cầu lông châu Á",
                "Giá trị văn hóa và sức lan tỏa bền bỉ của bộ môn cầu lông hiện đại",
            ],
            "Tìm hiểu nguồn gốc phát triển qua từng thời kỳ giúp người yêu cầu lông thêm trân trọng nét đẹp tinh tế và truyền thống văn hóa của bộ môn tốc độ này.",
        ),
        (
            "gen-ed-02",
            "train",
            "Thể thao chung",
            "chạy bộ buổi sáng",
            "chạy bộ buổi sáng",
            "Thói quen & Sức khỏe",
            "standard",
            run_facts,
            "Chạy bộ buổi sáng đúng cách để khỏe bền và tràn đầy năng lượng",
            [
                "Dành 5–7 phút đi bộ nhanh và xoay kỹ cổ chân giúp cơ khớp thích nghi êm ái sau giấc ngủ dài.",
                "Giữ nhịp thở đều đặn ở tốc độ vừa phải giúp chạy bộ buổi sáng đạt hiệu quả tim mạch bền vững.",
                "Đi bộ thả lỏng 3–5 phút và bổ sung nước sau buổi chạy giúp cơ bắp phục hồi nhẹ nhàng.",
            ],
            [
                "Tổng quan bối cảnh và lợi ích cốt lõi của chạy bộ buổi sáng",
                "Cách khởi động khớp, điều tiết nhịp thở và chọn guồng chạy vừa sức",
                "Tác động tích cực đến sức bền thể chất và tinh thần suốt ngày làm việc",
                "Thói quen hạ nhiệt, bù nước và duy trì lịch chạy bộ buổi sáng đều đặn",
            ],
            str(run_ch.get("practical_court_tip") or "Khi chạy bộ buổi sáng, hãy dành 5 phút đi bộ nhanh khởi động khớp cổ chân và chọn pace thoải mái để cơ thể thích nghi tự nhiên."),
        ),
        (
            "gen-ed-06",
            "train",
            "Thể thao chung",
            "phục hồi chủ động và giấc ngủ vận động",
            "phục hồi chủ động sau vận động",
            "Khoa học phục hồi",
            "standard",
            rec_facts,
            "Phục hồi chủ động và giấc ngủ chất lượng sau vận động thể thao",
            [
                "Hoạt động nhẹ nhàng như đi bộ thả lỏng và giãn cơ giúp tăng tuần hoàn máu giữa các buổi tập.",
                "Giấc ngủ sâu đủ 7–8 giờ mỗi đêm đóng vai trò then chốt trong tái tạo mô cơ và phục hồi hệ thần kinh.",
                "Lắng nghe tín hiệu quá tải từ khớp và gân giúp duy trì niềm vui vận động an toàn quanh năm.",
            ],
            [
                "Tổng quan vai trò của phục hồi chủ động trong lịch sinh hoạt thể thao",
                "Cơ chế tái tạo mô cơ qua giấc ngủ sâu và vận động cường độ nhẹ",
                "Tác động thực tiễn giúp cải thiện biên độ linh hoạt khớp và phòng quá tải",
                "Xây dựng nhịp nghỉ ngơi khoa học song hành cùng tập luyện đều đặn",
            ],
            str(rec_ch.get("practical_court_tip") or "Hãy xen kẽ ít nhất 1–2 ngày phục hồi chủ động bằng đi bộ thả lỏng và giãn cơ nhẹ nhàng mỗi tuần."),
        ),
        (
            "gen-ed-08",
            "train",
            "Thể thao chung",
            "phong trào thể thao học đường tại việt nam",
            "phong trào thể thao học đường",
            "Góc nhìn giáo dục & Cộng đồng",
            "standard",
            school_facts,
            "Phong trào thể thao học đường tại Việt Nam: Sân chơi rèn thể chất",
            [
                "Các giải thể thao học đường từ bậc phổ thông đến đại học tạo môi trường rèn luyện lành mạnh cho giới trẻ.",
                "Hoạt động đội nhóm giúp học sinh, sinh viên bồi dưỡng tinh thần đồng đội, kỷ luật và ý chí vượt khó.",
                "Sự đồng hành của nhà trường và phụ huynh góp phần hình thành thói quen vận động suốt đời.",
            ],
            [
                "Bức tranh phát triển của phong trào thể thao học đường tại Việt Nam",
                "Vai trò của các giải hội khỏe và câu lạc bộ trường học với thanh thiếu niên",
                "Giải pháp cân bằng lịch học tập với 2–3 buổi vận động mỗi tuần",
                "Triển vọng nhân rộng văn hóa rèn luyện thể chất trong môi trường giáo dục",
            ],
            str(school_ch.get("practical_court_tip") or "Các đội thể thao học sinh, sinh viên nên duy trì 2–3 buổi tập mỗi tuần với thời lượng vừa sức để cân bằng học tập và sức khỏe."),
        ),
        (
            "gen-ed-09",
            "train",
            "Thể thao chung",
            "văn hóa cổ vũ văn minh và tinh thần fair play",
            "văn hóa cổ vũ văn minh Fair-Play",
            "Giá trị nhân văn thể thao",
            "standard",
            fair_facts,
            "Văn hóa cổ vũ văn minh và tinh thần Fair-Play gắn kết cộng đồng",
            [
                "Tinh thần Fair-Play đề cao sự tôn trọng đối thủ, trọng tài và luật chơi công bằng trên mọi sân đấu.",
                "Khán đài cổ vũ văn minh lan tỏa nguồn năng lượng tích cực giúp vận động viên cống hiến trọn vẹn.",
                "Những hành động đẹp sau tiếng còi mãn cuộc tạo nên sức hấp dẫn lâu bền cho thể thao cộng đồng.",
            ],
            [
                "Ý nghĩa cốt lõi của tinh thần Fair-Play đằng sau kết quả thắng thua",
                "Hình ảnh khán đài cổ vũ văn minh tại các giải phong trào và chuyên nghiệp",
                "Cách xây dựng quy tắc ứng xử đẹp trong câu lạc bộ thể thao địa phương",
                "Lan tỏa thái độ tôn trọng đối thủ tới thế hệ vận động viên trẻ tuổi",
            ],
            str(fair_ch.get("practical_court_tip") or "Dù cuộc tranh tài căng thẳng đến đâu, hãy luôn giữ thái độ tôn trọng đồng đội, đối thủ và trọng tài để nuôi dưỡng nét đẹp Fair-Play."),
        ),
        (
            "gen-ed-10",
            "train",
            "Thể thao chung",
            "xây dựng thói quen đi bộ và chạy bộ cuối tuần cùng gia đình",
            "chạy bộ cuối tuần cùng gia đình",
            "Lối sống năng động",
            "standard",
            habit_facts + run_facts[:1],
            "Chạy bộ cuối tuần cùng gia đình: Thói quen nhỏ cho sức khỏe bền lâu",
            [
                "Duy trì 2–3 buổi vận động vừa sức mỗi tuần giúp cả gia đình cải thiện tim mạch và giải tỏa căng thẳng.",
                "Khung giờ buổi sáng cuối tuần kết hợp đi bộ nhanh và chạy bộ nhẹ phù hợp nhiều lứa tuổi.",
                "Sự cổ vũ qua lại giữa cha mẹ và con cái giúp thói quen rèn thể lực trở nên hào hứng tự nhiên.",
            ],
            [
                "Vì sao vận động cuối tuần dễ trở thành nếp sinh hoạt gia đình bền vững",
                "Gợi ý lựa chọn quãng đường và cường độ nhẹ nhàng cho nhiều thế hệ",
                "Cách biến buổi chạy bộ sáng thứ Bảy thành khoảng thời gian kết nối chất lượng",
                "Những lưu ý an toàn giúp duy trì niềm vui vận động suốt cả năm",
            ],
            "Hãy chọn một cung đường công viên thoáng mát vào sáng cuối tuần và đặt mục tiêu vận động nhẹ nhàng 30 phút để cả nhà cùng tận hưởng niềm vui khỏe mạnh.",
        ),
        (
            "gen-ed-11",
            "train",
            "Tennis",
            "lịch sử bốn giải Grand Slam quần vợt thế giới",
            "lịch sử bốn giải Grand Slam",
            "Chuyên đề lịch sử",
            "deep",
            gs_facts,
            "Lịch sử bốn giải Grand Slam: Di sản vượt thời gian của làng quần vợt",
            [
                "Hệ thống Grand Slam gồm Australian Open, Roland Garros, Wimbledon và US Open mang bản sắc mặt sân riêng biệt.",
                "Mỗi giải đấu lưu giữ truyền thống tổ chức lâu đời từ mặt sân cỏ cổ điển đến sân đất nện và sân cứng hiện đại.",
                "Sức hút của Grand Slam không chỉ nằm ở danh hiệu mà còn ở hành trình chinh phục bền bỉ qua nhiều thập kỷ.",
            ],
            [
                "Nguồn gốc hình thành bộ tứ giải đấu danh giá nhất làng quần vợt thế giới",
                "Dấu ấn Wimbledon và Roland Garros với mặt sân cỏ cùng đất nện kinh điển",
                "Bản sắc cởi mở hiện đại tại Australian Open và US Open",
                "Giá trị văn hóa đưa hệ thống Grand Slam trở thành biểu tượng thể thao toàn cầu",
            ],
            "Theo dõi trọn vẹn cả bốn giải Grand Slam trong năm giúp người yêu quần vợt cảm nhận sâu sắc vẻ đẹp truyền thống qua từng loại mặt sân.",
        ),
        (
            "gen-ed-12",
            "validation",
            "Thể thao chung",
            "thể thao cộng đồng giúp cân bằng nhịp sống đô thị",
            "thể thao cộng đồng đô thị",
            "Sức khỏe & Cân bằng",
            "short",
            habit_facts,
            "Thể thao cộng đồng: Liều thuốc cân bằng nhịp sống bận rộn nơi đô thị",
            [
                "Duy trì 2–3 buổi vận động vừa sức mỗi tuần giúp người làm việc văn phòng giải tỏa căng thẳng hiệu quả.",
                "Hoạt động nhóm cuối ngày mở rộng kết nối bạn bè lành mạnh ngoài màn hình công việc.",
                "Thói quen ngủ sâu và tinh thần sảng khoái trở lại khi cơ thể được giải phóng năng lượng đúng cách.",
            ],
            [
                "Áp lực ít vận động của nhịp sống đô thị và nhu cầu giải tỏa tự nhiên",
                "Giá trị gắn kết và cải thiện giấc ngủ từ thói quen vận động định kỳ",
                "Bí quyết chọn môn chơi phù hợp để duy trì bền bỉ quanh năm",
            ],
            "Chỉ cần cố định 2 buổi tối mỗi tuần cho hoạt động thể thao yêu thích cùng nhóm bạn, bạn sẽ sớm cảm nhận sự thay đổi tích cực về giấc ngủ và năng lượng.",
        ),
    ]

    for sid, split, sp, raw_p, seo_kw, angle, length, facts, h1, bullets, outline, tip in outline_specs:
        samples.append(
            _make_sample(
                sample_id=sid,
                split=split,
                category_tag="GENERAL_EDITORIAL",
                task_kind="outline_json",
                output_format="json",
                user_prompt=_make_outline_user_prompt(
                    intent="GENERAL_EDITORIAL",
                    category_vi="Nhịp đập cộng đồng",
                    seo_kw=seo_kw,
                    raw_prompt=raw_p,
                    facts=facts,
                    sport=sp,
                    editorial_angle=angle,
                    length_preset=length,
                    instruction_note="Hãy xuất JSON dàn ý bài tổng hợp khoa học, tự nhiên theo đúng chủ đề — không chèn thuật ngữ chiến thuật rời rạc, không bịa tỷ số và không quảng cáo đặt sân.",
                ),
                assistant_content=json.dumps(
                    {
                        "title": h1,
                        "summary_bullets": bullets,
                        "outline": outline,
                        "court_tip": tip,
                    },
                    ensure_ascii=False,
                ),
                system_prompt=system_prompt,
            )
        )

    prose_specs = [
        (
            "gen-ed-03",
            "train",
            "GENERAL_EDITORIAL",
            "phong trào bóng rổ học đường tại việt nam",
            "Tác động thực tiễn và giá trị lan tỏa từ phong trào bóng rổ học đường",
            school_facts,
            (
                "Phong trào bóng rổ học đường không chỉ mang lại những trận đấu hào hứng sau giờ tan trường mà còn "
                "xây dựng nếp sinh hoạt năng động cho học sinh, sinh viên. Trên sân tập, mỗi thành viên học cách phối "
                "hợp ăn ý, lắng nghe đồng đội và tôn trọng kỷ luật chung của cả tập thể.\n\n"
                "Song song với việc rèn luyện sức bền thể chất và phản xạ nhanh nhẹn, lịch tập luyện khoa học giúp "
                "các bạn trẻ giải tỏa căng thẳng học tập và nâng cao khả năng tập trung trong lớp học. Chính bầu không "
                "khí cổ vũ sôi nổi từ khán đài học sinh đã biến các giải đấu trường lớp thành ký ức đẹp, nuôi dưỡng "
                "niềm đam mê vận động lâu dài cho nhiều thế hệ."
            ),
        ),
        (
            "gen-ed-05",
            "train",
            "GENERAL_EDITORIAL",
            "Văn hóa cổ vũ văn minh và tinh thần Fair-Play",
            "Vẻ đẹp nhân văn vượt lên trên bảng điểm trong thể thao cộng đồng",
            fair_facts,
            (
                "Sức hút lâu bền của thể thao không chỉ được đo bằng bảng điểm mà còn tỏa sáng qua tinh thần "
                "Fair-Play trên từng pha bóng. Khi vận động viên tôn trọng đối thủ, trọng tài và luật chơi công bằng, "
                "mọi cuộc tranh tài đều giữ được nét đẹp cao thượng.\n\n"
                "Ở phía khán đài, thái độ cổ vũ văn minh giúp lan tỏa năng lượng tích cực xuống mặt sân và biến "
                "mỗi sự kiện thể thao thành điểm hẹn gắn kết cộng đồng. Những cái bắt tay động viên sau giờ thi đấu "
                "chính là giá trị nhân văn giúp thể thao kết nối mọi lứa tuổi."
            ),
        ),
        (
            "gen-ed-07",
            "validation",
            "GENERAL_EDITORIAL",
            "xây dựng thói quen vận động bền vững",
            "Duy trì nhịp vận động 2–3 buổi mỗi tuần để bảo vệ sức khỏe lâu dài",
            habit_facts,
            (
                "Thói quen vận động bền vững được hình thành từ sự đều đặn vừa sức thay vì những buổi tập dồn dập quá "
                "tải. Khi duy trì 2–3 buổi rèn luyện nhẹ nhàng mỗi tuần, hệ tim mạch và tinh thần đều có thời gian thích "
                "nghi êm ái, mang lại giấc ngủ sâu và sự tỉnh táo rõ rệt.\n\n"
                "Lựa chọn khung giờ cố định cùng bạn bè hoặc câu lạc bộ cộng đồng còn biến việc vận động thành khoảng "
                "thời gian thư giãn đáng mong đợi. Đặt mục tiêu nhỏ vừa tầm giúp hành trình giữ sức khỏe diễn ra nhẹ "
                "nhàng và bền bỉ."
            ),
        ),
        (
            "gen-ed-13",
            "train",
            "GENERAL_EDITORIAL",
            "chạy bộ buổi sáng",
            "Khởi động 5–7 phút và điều tiết nhịp thở êm ái sau giấc ngủ dài",
            run_facts,
            (
                "Sau một đêm nghỉ ngơi, hệ cơ khớp cần khoảng thời gian chuyển tiếp nhẹ nhàng trước khi bước vào guồng "
                "chạy bộ buổi sáng. Dành 5–7 phút đi bộ nhanh kết hợp xoay kỹ cổ chân, đầu gối và khớp hông giúp tuần hoàn "
                "máu tăng dần, giảm hẳn cảm giác cứng mỏi ở những bước đầu tiên.\n\n"
                "Trong suốt quãng đường chạy, người tập nên chọn tốc độ thoải mái đủ để giữ nhịp thở đều đặn và tránh hụt "
                "hơi sớm. Kết thúc bằng 3–5 phút đi bộ thả lỏng cùng các động tác giãn nhẹ bắp chân sẽ giúp cơ thể tràn "
                "đầy sinh lực cho ngày mới."
            ),
        ),
        (
            "gen-ed-14",
            "train",
            "GENERAL_EDITORIAL",
            "lịch sử môn cầu lông thế giới",
            "Từ dinh thự Badminton House đến cột mốc Olympic hiện đại",
            ["Lịch sử môn cầu lông gắn với tiền thân battledore-shuttlecock ở châu Âu, Poona ở Ấn Độ và sự kiện Olympic 1992."],
            (
                "Lịch sử môn cầu lông thế giới ghi dấu sự giao thoa văn hóa thú vị từ trò chơi battledore và shuttlecock tại "
                "châu Âu cho đến hình thức Poona phổ biến tại Ấn Độ thế kỷ XIX. Khi luật chơi được hệ thống hóa ở Anh gắn "
                "với tên gọi Badminton House, bộ môn nhanh chóng thu hút sự chú ý và có bộ quy tắc thống nhất đầu tiên.\n\n"
                "Bước sang thế kỷ XX, việc thành lập tổ chức quản lý quốc tế BWF cùng những sân chơi đồng đội danh giá đã "
                "nâng tầm cầu lông thành môn thi đấu toàn cầu. Đặc biệt từ kỳ Olympic năm 1992, cầu lông chính thức tỏa "
                "sáng với vị thế môn thể thao đỉnh cao được yêu mến rộng khắp."
            ),
        ),
        (
            "gen-ed-15",
            "train",
            "GENERAL_EDITORIAL",
            "phục hồi chủ động và giấc ngủ vận động",
            "Giấc ngủ 7–8 giờ và vai trò tái tạo năng lượng giữa các buổi tập",
            rec_facts,
            (
                "Nhiều người mới tập luyện thường chỉ chú ý đến thời gian trên sân mà quên mất rằng cơ bắp thực sự phục "
                "hồi và khỏe hơn trong lúc nghỉ ngơi. Giấc ngủ sâu kéo dài 7–8 giờ mỗi đêm giúp cơ thể cân bằng hormone, "
                "tái tạo mô cơ và làm dịu hệ thần kinh sau vận động.\n\n"
                "Vào những ngày xen kẽ giữa lịch chơi thể thao, các hoạt động phục hồi chủ động như đi bộ chậm hoặc giãn "
                "cơ nhẹ nhàng giúp tăng lưu thông máu mà không gây áp lực lên khớp. Nhịp sinh hoạt hài hòa giữa vận động "
                "và nghỉ ngơi chính là bí quyết duy trì phong độ ổn định quanh năm."
            ),
        ),
    ]
    for sid, split, intent, topic, h2, facts, body in prose_specs:
        samples.append(
            _make_sample(
                sample_id=sid,
                split=split,
                category_tag="GENERAL_EDITORIAL",
                task_kind="section_prose",
                output_format="prose",
                user_prompt=(
                    f"Thể loại: {intent} | Chủ đề: {topic}\n"
                    f"Mục H2 cần viết: {h2}\n"
                    f"GROUNDING FACTS:\n{_format_facts_block(facts)}\n"
                    "Viết mục nội dung mạch lạc (~120-160 từ), chuẩn tiếng Việt, không bịa tỷ số, không quảng cáo đặt sân."
                ),
                assistant_content=body,
                system_prompt=system_prompt,
            )
        )

    nlu_specs = [
        (
            "gen-ed-04",
            "validation",
            "lịch sử môn cầu lông thế giới",
            "Cầu lông",
            {
                "intent_style": "GENERAL_EDITORIAL",
                "clean_focus_keyword": "lịch sử môn cầu lông thế giới",
                "suggested_category": "Nhịp đập cộng đồng",
                "topic_angle": "Chặng đường hình thành và phát triển cầu lông toàn cầu",
            },
        ),
        (
            "gen-ed-16",
            "train",
            "chạy bộ buổi sáng",
            "Thể thao chung",
            {
                "intent_style": "GENERAL_EDITORIAL",
                "clean_focus_keyword": "chạy bộ buổi sáng",
                "suggested_category": "Nhịp đập cộng đồng",
                "topic_angle": "Thói quen chạy bộ buổi sáng nhẹ nhàng, đúng nhịp và bền sức",
            },
        ),
        (
            "gen-ed-17",
            "train",
            "phong trào bóng rổ học đường tại việt nam",
            "Bóng rổ",
            {
                "intent_style": "GENERAL_EDITORIAL",
                "clean_focus_keyword": "phong trào bóng rổ học đường",
                "suggested_category": "Nhịp đập cộng đồng",
                "topic_angle": "Sự phát triển và ý nghĩa gắn kết của bóng rổ học đường tại Việt Nam",
            },
        ),
        (
            "gen-ed-18",
            "train",
            "văn hóa cổ vũ văn minh trên sân cỏ phong trào",
            "Bóng đá",
            {
                "intent_style": "GENERAL_EDITORIAL",
                "clean_focus_keyword": "văn hóa cổ vũ văn minh",
                "suggested_category": "Nhịp đập cộng đồng",
                "topic_angle": "Lan tỏa tinh thần Fair-Play và thái độ cổ vũ tích cực trong cộng đồng",
            },
        ),
        (
            "gen-ed-20",
            "validation",
            "lịch sử môn tennis qua bốn giải Grand Slam",
            "Tennis",
            {
                "intent_style": "GENERAL_EDITORIAL",
                "clean_focus_keyword": "lịch sử môn tennis",
                "suggested_category": "Nhịp đập cộng đồng",
                "topic_angle": "Hành trình di sản và nét riêng của bốn giải Grand Slam quần vợt",
            },
        ),
    ]
    for sid, split, raw_p, sp, out_obj in nlu_specs:
        samples.append(
            _make_sample(
                sample_id=sid,
                split=split,
                category_tag="GENERAL_EDITORIAL",
                task_kind="nlu_classification_json",
                output_format="json",
                user_prompt=_make_nlu_user_prompt(raw_p, sp),
                assistant_content=json.dumps(out_obj, ensure_ascii=False),
                system_prompt=system_prompt,
            )
        )

    # Full short article JSON sample
    samples.append(
        _make_sample(
            sample_id="gen-ed-19",
            split="train",
            category_tag="GENERAL_EDITORIAL",
            task_kind="full_article_json",
            output_format="json",
            user_prompt=(
                "Thể loại: GENERAL_EDITORIAL | Danh mục: Nhịp đập cộng đồng | Độ dài: short | Từ khóa SEO: lợi ích chạy bộ buổi sáng\n"
                "Yêu cầu bài viết: Lợi ích chạy bộ buổi sáng nhẹ nhàng cho người bận rộn\n"
                f"GROUNDING FACTS:\n{_format_facts_block(run_facts)}\n"
                "Trả về JSON bài viết hoàn chỉnh gồm `title`, `summary_bullets` (3 ý), `sections` (2 mục heading+body), `court_tip`."
            ),
            assistant_content=json.dumps(
                {
                    "title": "Lợi ích chạy bộ buổi sáng nhẹ nhàng cho người bận rộn",
                    "summary_bullets": [
                        "Chạy bộ buổi sáng nhẹ nhàng giúp đánh thức hệ tuần hoàn và cải thiện sự tỉnh táo suốt ngày dài.",
                        "Chỉ cần 5–7 phút đi bộ nhanh khởi động khớp cổ chân trước khi vào nhịp chạy vừa sức.",
                        "Đi bộ thả lỏng 3–5 phút cuối buổi giúp cơ bắp thư giãn êm ái và duy trì lịch tập bền bỉ.",
                    ],
                    "sections": [
                        {
                            "heading": "Lợi ích chạy bộ buổi sáng cho sức khỏe và tinh thần",
                            "body": (
                                "Trong nhịp sống bận rộn, chạy bộ buổi sáng nhẹ nhàng là lựa chọn tiết kiệm thời gian nhưng "
                                "mang lại nhiều giá trị cho thể chất lẫn tinh thần. Vận động ngoài trời lúc bình minh giúp "
                                "cơ thể tiếp nhận ánh sáng tự nhiên, đánh thức sự minh mẫn trước giờ làm việc.\n\n"
                                "Duy trì nhịp chạy vừa phải giúp tim mạch thích nghi êm ái mà không tạo cảm giác quá sức. "
                                "Sau vài tuần đều đặn, nhiều người nhận thấy chất lượng giấc ngủ và sức bền sinh hoạt hằng "
                                "ngày được cải thiện rõ rệt."
                            ),
                        },
                        {
                            "heading": "Cách bắt đầu an toàn từ khởi động đến hạ nhiệt",
                            "body": (
                                "Trước khi tăng tốc, người mới chạy nên dành 5–7 phút đi bộ nhanh và xoay kỹ cổ chân, đầu "
                                "gối cùng khớp hông để làm ấm ổ khớp. Giữ sải chân ngắn tự nhiên kết hợp nhịp thở sâu sẽ "
                                "giúp duy trì quãng đường đều đặn.\n\n"
                                "Khi gần hoàn thành buổi chạy, hãy giảm dần tốc độ về đi bộ thả lỏng trong 3–5 phút và "
                                "giãn nhẹ bắp chân, gân kheo. Thói quen lắng nghe cơ thể giúp bạn gắn bó lâu dài với chạy "
                                "bộ buổi sáng."
                            ),
                        },
                    ],
                    "court_tip": "Luôn dành 5 phút đi bộ nhanh khởi động cổ chân và chọn nhịp chạy thoải mái đủ để trò chuyện tự nhiên khi bắt đầu chạy bộ buổi sáng.",
                },
                ensure_ascii=False,
            ),
            system_prompt=system_prompt,
        )
    )

    return samples


def _build_match_recap_samples(
    entities: Dict[str, Dict[str, Any]],
    system_prompt: str,
) -> List[Dict[str, Any]]:
    """Build 20 MATCH_RECAP samples (16 train / 4 val) strictly faithful to inline scorelines."""
    liv_facts = list((entities.get("Liverpool") or {}).get("verified_tactical_facts") or [])[:2]
    che_facts = list((entities.get("Chelsea") or {}).get("verified_tactical_facts") or [])[:2]

    outline_specs = [
        (
            "recap-01",
            "train",
            "Bóng đá",
            "Liverpool 2-1 Chelsea",
            "Liverpool 2-1 Chelsea: Salah 29', Jackson 48', Jones 51', Chelsea cầm bóng 57% | nhấn mạnh khả năng thoát pressing",
            [
                "Tỷ số chung cuộc: Liverpool 2-1 Chelsea.",
                "Diễn biến bàn thắng: Salah 29', Jackson 48', Jones 51'.",
                "Chelsea cầm bóng 57%.",
            ] + liv_facts + che_facts,
            "Thoát pressing",
            "standard",
            "Liverpool 2-1 Chelsea: Thoát pressing định đoạt chiến thắng",
            [
                "Liverpool đánh bại Chelsea 2-1 khi Salah mở tỷ số phút 29' và Jones ấn định chiến thắng phút 51'.",
                "Dù Chelsea cầm bóng 57% và gỡ hòa nhờ Jackson phút 48', đội chủ nhà giữ vững nhịp chuyển trạng thái.",
                "Khả năng thoát pressing ở tuyến giữa giúp Liverpool bảo toàn cách biệt quan trọng trước sức ép cuối trận.",
            ],
            [
                "Diễn biến chính và bước ngoặt trận Liverpool 2-1 Chelsea",
                "Phân tích chiến thuật: Khả năng thoát pressing",
                "Điểm nhấn nhân sự, thông số chuyên môn và hiệu suất dứt điểm trận Liverpool vs Chelsea",
                "Ý nghĩa cục diện và chặng đường tiếp theo của Liverpool và Chelsea",
            ],
            "Trong các trận cầu căng thẳng, khả năng quan sát trước khi nhận bóng và phối hợp một chạm giúp tuyến giữa thoát áp lực pressing hiệu quả.",
        ),
        (
            "recap-03",
            "validation",
            "Bóng đá",
            "FC Thủ Đức thắng FC Bình Thạnh",
            "FC Thủ Đức thắng FC Bình Thạnh 3-2",
            [
                "Tỷ số chung cuộc: FC Thủ Đức 3-2 FC Bình Thạnh (giải phong trào sân 7).",
                "FC Thủ Đức ghi bàn quyết định ở cuối trận sau khi bị gỡ hòa.",
            ],
            "Bản lĩnh sân 7",
            "standard",
            "FC Thủ Đức 3-2 FC Bình Thạnh: Kịch tính tới phút cuối cùng",
            [
                "FC Thủ Đức giành chiến thắng 3-2 trước FC Bình Thạnh trong màn rượt đuổi tỷ số hấp dẫn.",
                "Pha lập công quyết định cuối trận giúp FC Thủ Đức vượt qua áp lực sau khi bị gỡ hòa.",
                "Sự tỉnh táo trong cự ly đội hình là chìa khóa tạo nên kết quả tích cực trên sân phủi.",
            ],
            [
                "Diễn biến chính và bước ngoặt trận FC Thủ Đức 3-2 FC Bình Thạnh",
                "Giải mã chiến thuật: Chuyển đổi trạng thái và kiểm soát không gian trận FC Thủ Đức vs FC Bình Thạnh",
                "Điểm nhấn nhân sự, thông số chuyên môn và hiệu suất dứt điểm trận FC Thủ Đức vs FC Bình Thạnh",
                "Bài học thực chiến cho người chơi Bóng đá phong trào tại SPORTY",
            ],
            "Khi thi đấu sân 7 có nhịp độ cao, hãy giữ liên lạc giữa trung vệ và tiền vệ trung tâm để kịp thời bọc lót những pha chuyển trạng thái cuối trận.",
        ),
        (
            "recap-04",
            "train",
            "Bóng đá",
            "Manchester City 2-2 Arsenal",
            "Manchester City 2-2 Arsenal: Haaland 9', Calafiori 22', Gabriel 45+1', Stones 90+8'",
            [
                "Tỷ số chung cuộc: Manchester City 2-2 Arsenal.",
                "Diễn biến bàn thắng: Haaland 9', Calafiori 22', Gabriel 45+1', Stones 90+8'.",
            ],
            "Bản lĩnh bù giờ",
            "standard",
            "Manchester City 2-2 Arsenal: Kịch tính đến phút bù giờ tại Etihad",
            [
                "Manchester City và Arsenal chia điểm 2-2 sau màn giằng co căng thẳng tại sân Etihad.",
                "Haaland mở tỷ số ở phút 9', trước khi Calafiori (22') và Gabriel (45+1') đưa Arsenal vươn lên trong hiệp một.",
                "Pha lập công của Stones ở phút 90+8' giúp đội chủ nhà giữ lại 1 điểm quý giá.",
            ],
            [
                "Nhịp độ hiệp một bùng nổ trận Manchester City 2-2 Arsenal",
                "Tổ chức phòng ngự khu vực và chống tình huống cố định trong hiệp hai",
                "Điểm nhấn nhân sự: Haaland, Gabriel và khoảnh khắc phút 90+8' của Stones",
                "Ý nghĩa điểm số chia đều cho tham vọng của hai đội",
            ],
            "Giữ vững sự tập trung ở các tình huống cố định cuối trận luôn đóng vai trò quyết định trước những đối thủ có thể hình tốt.",
        ),
        (
            "recap-05",
            "train",
            "Bóng đá",
            "Real Madrid 3-2 Barcelona",
            "Real Madrid 3-2 Barcelona: Christensen 6', Vinicius 18', Fermin Lopez 69', Lucas Vazquez 73', Bellingham 90+1'",
            [
                "Tỷ số chung cuộc: Real Madrid 3-2 Barcelona.",
                "Diễn biến bàn thắng: Christensen 6', Vinicius 18', Fermin Lopez 69', Lucas Vazquez 73', Bellingham 90+1'.",
            ],
            "Ngược dòng tại Bernabeu",
            "standard",
            "Real Madrid 3-2 Barcelona: Bellingham ấn định màn rượt đuổi phút 90+1'",
            [
                "Real Madrid vượt qua Barcelona 3-2 trên sân Santiago Bernabeu sau hai lần bị dẫn trước.",
                "Christensen (6') và Fermin Lopez (69') lập công cho Barcelona, nhưng Vinicius (18') và Lucas Vazquez (73') kịp gỡ hòa.",
                "Bàn thắng của Bellingham ở phút 90+1' khép lại trận El Clasico giàu kịch tính cho đội chủ nhà.",
            ],
            [
                "Diễn biến rượt đuổi tỷ số nghẹt thở Real Madrid 3-2 Barcelona",
                "Khả năng phản ứng nhanh bên hành lang cánh của Lucas Vazquez và Vinicius",
                "Bản lĩnh thời khắc quyết định với dấu ấn phút 90+1' của Bellingham",
                "Thông điệp rút ra từ nhịp độ chuyển trạng thái tốc độ cao của El Clasico",
            ],
            "Tâm lý vững vàng sau khi nhận bàn thua giúp toàn đội duy trì cấu trúc phối hợp để nhanh chóng tìm lại nhịp tấn công.",
        ),
        (
            "recap-06",
            "train",
            "Bóng đá",
            "Bayer Leverkusen 3-0 Bayern Munich",
            "Bayer Leverkusen 3-0 Bayern Munich: Stanisic 18', Grimaldo 50', Frimpong 90+5'",
            [
                "Tỷ số chung cuộc: Bayer Leverkusen 3-0 Bayern Munich.",
                "Diễn biến bàn thắng: Stanisic 18', Grimaldo 50', Frimpong 90+5'.",
            ],
            "Chuyển trạng thái hai biên",
            "standard",
            "Bayer Leverkusen 3-0 Bayern Munich: Sức mạnh hai hành lang biên",
            [
                "Bayer Leverkusen giành chiến thắng thuyết phục 3-0 trước Bayern Munich với đấu pháp kỷ luật.",
                "Hai cầu thủ chạy cánh là Grimaldo (50') và Frimpong (90+5') cùng Stanisic (18') trực tiếp điền tên lên bảng tỷ số.",
                "Hệ thống 3-4-2-1 giúp đội chủ nhà khóa chặt trung lộ và phản công sắc nét.",
            ],
            [
                "Diễn biến trận Bayer Leverkusen 3-0 Bayern Munich qua các cột mốc 18', 50', 90+5'",
                "Vai trò của hai wing-back trong hệ thống 3-4-2-1 của Bayer Leverkusen",
                "Kỷ luật cự ly đội hình giúp vô hiệu hóa mũi nhọn tuyến trên đối phương",
                "Bài học di chuyển không bóng cho người chơi bóng đá phong trào",
            ],
            "Sự cơ động của hai cầu thủ chạy biên mở rộng đáng kể phương án tấn công lẫn tốc độ bọc lót phòng ngự cho toàn hệ thống.",
        ),
        (
            "recap-07",
            "validation",
            "Bóng đá",
            "Inter Milan 2-1 AC Milan",
            "Inter Milan 2-1 AC Milan: Acerbi 18', Thuram 49', Tomori 80'",
            [
                "Tỷ số chung cuộc: Inter Milan 2-1 AC Milan.",
                "Diễn biến bàn thắng: Acerbi 18', Thuram 49', Tomori 80'.",
            ],
            "Derby thành Milan",
            "standard",
            "Inter Milan 2-1 AC Milan: Sự chắc chắn định đoạt trận Derby",
            [
                "Inter Milan đánh bại AC Milan 2-1 nhờ lợi thế dẫn trước từ những tình huống triển khai mạch lạc.",
                "Acerbi mở tỷ số phút 18' trước khi Thuram nhân đôi cách biệt ở phút 49'.",
                "Dù Tomori rút ngắn tỷ số ở phút 80', Inter Milan vẫn bảo vệ thành công chiến thắng chung cuộc.",
            ],
            [
                "Bước ngoặt hiệp một và hiệp hai trận Inter Milan 2-1 AC Milan",
                "Cách vận hành sơ đồ 3-5-2 giúp Inter Milan làm chủ nhịp trận Derby",
                "Nỗ lực vùng lên cuối trận với bàn rút ngắn ở phút 80' của Tomori",
                "Sự điềm tĩnh phòng ngự trong 10 phút cuối quyết định kết quả trận đấu",
            ],
            "Khi bảo vệ lợi thế dẫn bàn ở 15 phút cuối, việc giữ cự ly ba trung vệ và tuyến tiền vệ chặt chẽ giúp hạn chế tối đa khoảng trống trung lộ.",
        ),
        (
            "recap-13",
            "train",
            "Bóng đá",
            "Newcastle United 4-1 PSG",
            "Newcastle United 4-1 PSG: Almiron 17', Burn 39', Longstaff 50', Hernandez 56', Schar 90+1'",
            [
                "Tỷ số chung cuộc: Newcastle United 4-1 Paris Saint-Germain.",
                "Diễn biến bàn thắng: Almiron 17', Burn 39', Longstaff 50', Hernandez 56', Schar 90+1'.",
            ],
            "Cường độ pressing St James' Park",
            "standard",
            "Newcastle 4-1 PSG: Cường độ pressing rực lửa tại St James' Park",
            [
                "Newcastle United giành chiến thắng 4-1 trước Paris Saint-Germain trong bầu không khí cuồng nhiệt tại St James' Park.",
                "Almiron (17'), Burn (39'), Longstaff (50') và Schar (90+1') thay nhau lập công trước sự cổ vũ khán giả nhà.",
                "Bàn rút ngắn ở phút 56' của Hernandez không đủ giúp đại diện nước Pháp đảo ngược thế trận.",
            ],
            [
                "Diễn biến bùng nổ trận Newcastle United 4-1 PSG qua từng mốc bàn thắng",
                "Lối chơi giàu thể lực và áp sát đồng bộ tuyến giữa của đội chủ nhà",
                "Hiệu suất dứt điểm ấn tượng từ các tuyến của Newcastle United",
                "Giá trị kỷ luật tập thể trước đối thủ giàu kỹ thuật cá nhân",
            ],
            "Áp sát đồng bộ ở hai đường biên giúp đội bóng không có ưu thế cầm bóng vẫn tạo được sức ép lớn từ những pha đoạt bóng tầm cao.",
        ),
        (
            "recap-14",
            "train",
            "Bóng đá",
            "Atletico Madrid 3-1 Real Madrid",
            "Atletico Madrid 3-1 Real Madrid: Morata 4', Griezmann 18', Kroos 35', Morata 46'",
            [
                "Tỷ số chung cuộc: Atletico Madrid 3-1 Real Madrid.",
                "Diễn biến bàn thắng: Morata 4', Griezmann 18', Kroos 35', Morata 46'.",
            ],
            "Kỷ luật khối phòng ngự & Chuyển đổi",
            "standard",
            "Atletico Madrid 3-1 Real Madrid: Đòn phủ đầu quyết đoán",
            [
                "Atletico Madrid đánh bại Real Madrid 3-1 nhờ nhập cuộc chủ động ngay từ những phút đầu tiên.",
                "Morata lập cú đúp (4', 46') xen kẽ pha ghi bàn của Griezmann phút 18' và cú sút xa rút ngắn của Kroos phút 35'.",
                "Khối phòng ngự trung bình kỷ luật giúp Atletico khóa chặt không gian trước vòng cấm địa.",
            ],
            [
                "Khởi đầu tốc độ với hai bàn thắng sớm trận Atletico Madrid 3-1 Real Madrid",
                "Cấu trúc khối trung bình thu hẹp trung lộ của Atletico Madrid",
                "Khoảnh khắc tỏa sáng đầu hiệp hai phút 46' của Morata dập tắt nỗ lực gỡ hòa",
                "Bài học về giữ tập trung ngay sau tiếng còi giao bóng mỗi hiệp",
            ],
            "Khả năng giữ cự ly đội hình chặt chẽ ở trung lộ kết hợp các pha tạt sớm cho tiền đạo làm tường mang lại hiệu quả cao trước đối thủ cầm bóng nhiều.",
        ),
        (
            "recap-15",
            "train",
            "Bóng đá",
            "Juventus 2-0 Napoli",
            "Juventus 2-0 Napoli: Gatti 51', Vlahovic 72'",
            [
                "Tỷ số chung cuộc: Juventus 2-0 Napoli.",
                "Diễn biến bàn thắng: Gatti 51', Vlahovic 72'.",
            ],
            "Thực dụng & Quản trị nhịp độ",
            "short",
            "Juventus 2-0 Napoli: Kỷ luật phòng ngự và khoảnh khắc hiệp hai",
            [
                "Juventus giành thắng lợi 2-0 trước Napoli sau hiệp một giằng co chiến thuật chặt chẽ.",
                "Gatti mở tỷ số ở phút 51' trước khi Vlahovic ấn định kết quả ở phút 72'.",
                "Kỷ luật bọc lót khu vực giúp đội chủ nhà giữ sạch lưới trọn vẹn trước sức ép đối phương.",
            ],
            [
                "Thế trận giằng co và bước ngoặt phút 51' trận Juventus 2-0 Napoli",
                "Tổ chức phòng ngự khu vực hẹp và khả năng tận dụng cơ hội của Vlahovic",
                "Nhịp quản trị thế trận an toàn sau khi dẫn trước 2 bàn",
            ],
            "Quản trị nhịp độ bình tĩnh và kiên nhẫn chờ khoảnh khắc sơ hở trong hiệp hai giúp đội bóng thực dụng tối đa hóa hiệu quả trên sân.",
        ),
        (
            "recap-19",
            "train",
            "Tennis",
            "CLB Tennis Thủ Đức thắng 2-1 CLB Phú Nhuận",
            "Chung kết đồng đội CLB Tennis Thủ Đức thắng 2-1 CLB Phú Nhuận (6-4, 4-6, 10-8 tie-break)",
            [
                "Kết quả chung cuộc: CLB Tennis Thủ Đức thắng 2-1 CLB Phú Nhuận.",
                "Tỷ số các ván quyết định: 6-4, 4-6, 10-8 trong loạt super tie-break.",
            ],
            "Loạt tie-break bản lĩnh",
            "short",
            "Tennis Thủ Đức thắng 2-1 Phú Nhuận: Bản lĩnh loạt tie-break 10-8",
            [
                "CLB Tennis Thủ Đức vượt qua CLB Phú Nhuận 2-1 sau ba ván đấu căng thẳng trên sân cứng Acrylic.",
                "Hai đội hòa nhau qua hai set đầu với tỷ số 6-4 và 4-6 trước khi bước vào loạt tie-break chạm 10.",
                "Tỷ lệ giao bóng một vào sân ổn định giúp đại diện Thủ Đức khép lại loạt tie-break với phần thắng 10-8.",
            ],
            [
                "Diễn biến giằng co qua hai set đầu tiên trên sân cứng Acrylic",
                "Bước ngoặt loạt tie-break 10-8: Bản lĩnh giao bóng một an toàn",
                "Tinh thần thi đấu Fair-Play gắn kết cộng đồng Tennis tại SPORTY",
            ],
            "Trong loạt tie-break quyết định, hãy ưu tiên giao bóng một có tỷ lệ vào ô cao và giữ bóng sâu chéo sân thay vì mạo hiểm đánh dọc dây.",
        ),
    ]

    samples: List[Dict[str, Any]] = []
    for sid, split, sp, seo_kw, raw_p, facts, angle, length, h1, bullets, outline, tip in outline_specs:
        samples.append(
            _make_sample(
                sample_id=sid,
                split=split,
                category_tag="MATCH_RECAP",
                task_kind="outline_json",
                output_format="json",
                allow_score_claims=True,
                user_prompt=_make_outline_user_prompt(
                    intent="MATCH_RECAP",
                    category_vi="Chiến thuật & Luật chơi",
                    seo_kw=seo_kw,
                    raw_prompt=raw_p,
                    facts=facts,
                    sport=sp,
                    editorial_angle=angle,
                    length_preset=length,
                    allow_score_claims=True,
                    instruction_note="Trả về JSON dàn ý đúng tỷ số và mốc phút từ nguồn, dùng thì quá khứ hoàn thành, tuyệt đối không bịa thêm cầu thủ hay bàn thắng ngoài nguồn.",
                ),
                assistant_content=json.dumps(
                    {
                        "title": h1,
                        "summary_bullets": bullets,
                        "outline": outline,
                        "court_tip": tip,
                    },
                    ensure_ascii=False,
                ),
                system_prompt=system_prompt,
            )
        )

    prose_specs = [
        (
            "recap-02",
            "train",
            "Diễn biến chính và bước ngoặt trận Arsenal 3-1 Manchester United",
            ["Tỷ số chung cuộc: Arsenal 3-1 Manchester United.", "Mốc bàn thắng: Rashford 27', Odegaard 28', Rice 90+6', Jesus 90+11'."],
            (
                "Trận cầu tại Emirates diễn ra kịch tính ngay từ hiệp một khi Manchester United mở tỷ số ở phút 27' nhờ "
                "pha bứt tốc và dứt điểm gọn gàng của Rashford. Tuy nhiên, Arsenal chỉ cần đúng một phút sau để lập lại "
                "thế cân bằng khi Odegaard tung cú dứt điểm chuẩn xác ở phút 28'.\n\n"
                "Thế trận giằng co kéo dài đến tận thời gian bù giờ trước khi sự kiên trì của đội chủ nhà được đền đáp. "
                "Phút 90+6', Rice sút tung lưới giúp Arsenal vươn lên, và đến phút 90+11' Jesus hoàn tất chiến thắng 3-1 "
                "bằng pha phản công sắc bén."
            ),
        ),
        (
            "recap-08",
            "train",
            "Phân tích chiến thuật: Khả năng thoát pressing trong trận Liverpool 2-1 Chelsea",
            [
                "Tỷ số chung cuộc: Liverpool 2-1 Chelsea.",
                "Mốc ghi bàn: Salah 29', Jackson 48', Jones 51'. Chelsea cầm bóng 57%.",
            ],
            (
                "Dù Chelsea kiểm soát bóng tới 57% thời lượng trận đấu, Liverpool vẫn tạo ra sự khác biệt nhờ khả năng thoát "
                "pressing mạch lạc từ phần sân nhà. Khi tiền vệ tuyến giữa chủ động quan sát vai trước lúc nhận bóng, các "
                "đường chuyền một chạm lập tức mở ra không gian cho mũi nhọn phía trên sau bàn thắng phút 29' của Salah.\n\n"
                "Ngay sau khi Jackson đưa trận đấu trở lại thế cân bằng ở phút 48', sự điềm tĩnh trong luân chuyển bóng "
                "giúp đội chủ nhà không rơi vào trạng thái bị động. Phút 51', pha xâm nhập hợp lý của Jones ấn định "
                "chiến thắng 2-1 trọn vẹn cho Liverpool."
            ),
        ),
        (
            "recap-09",
            "train",
            "Nhịp rượt đuổi kịch tính tại Bernabeu trận Real Madrid 3-2 Barcelona",
            ["Tỷ số chung cuộc: Real Madrid 3-2 Barcelona.", "Christensen 6', Vinicius 18', Fermin Lopez 69', Lucas Vazquez 73', Bellingham 90+1'."],
            (
                "Cuộc đối đầu giữa Real Madrid và Barcelona sớm bùng nổ ngay phút thứ 6' khi Christensen đánh đầu mở tỷ số "
                "cho đội khách. Đội chủ nhà giữ nhịp bình tĩnh để gỡ hòa 1-1 ở phút 18' nhờ pha dứt điểm chuẩn xác của "
                "Vinicius từ chấm phạt đền.\n\n"
                "Sang hiệp hai, Fermin Lopez tái lập lợi thế cho Barcelona ở phút 69', nhưng chỉ 4 phút sau Lucas Vazquez "
                "đã kịp quân bình 2-2 ở phút 73'. Đúng vào phút 90+1', Bellingham xuất hiện đúng lúc dứt điểm tung lưới "
                "ấn định màn ngược dòng 3-2 cho Real Madrid."
            ),
        ),
        (
            "recap-10",
            "train",
            "Vận hành 3-4-2-1 và sức mạnh hai biên trận Bayer Leverkusen 3-0 Bayern Munich",
            ["Tỷ số chung cuộc: Bayer Leverkusen 3-0 Bayern Munich.", "Stanisic 18', Grimaldo 50', Frimpong 90+5'."],
            (
                "Bayer Leverkusen trình diễn khối 3-4-2-1 chặt chẽ ngay từ tiếng còi khai cuộc, khiến hàng công Bayern "
                "Munich gặp nhiều bế tắc ở khu vực trung lộ. Khả năng giữ cự ly đồng bộ mở ra bước ngoặt ở phút 18' khi "
                "Stanisic chọn vị trí chính xác đưa đội chủ nhà vượt lên dẫn trước.\n\n"
                "Bước sang hiệp hai, hai wing-back cơ động liên tiếp tung đòn quyết định với pha lập công nhân đôi cách "
                "biệt của Grimaldo ở phút 50'. Đến phút bù giờ 90+5', Frimpong hoàn tất thắng lợi 3-0 bằng tình huống "
                "chuyển trạng thái tốc độ cao."
            ),
        ),
        (
            "recap-11",
            "train",
            "Diễn biến trận sân 7 FC Bình Định 4-2 FC Quận 7 tại giải phong trào",
            ["Tỷ số chung cuộc: FC Bình Định 4-2 FC Quận 7 (sân 7).", "Bàn thắng FC Bình Định: 14', 29', 41', 55'."],
            (
                "Trận tranh tài trên mặt sân cỏ nhân tạo 7 người chứng kiến màn rượt đuổi tốc độ ngay sau giờ bóng lăn. "
                "FC Bình Định tận dụng tốt sơ đồ 2-3-1 giàu cự ly phối hợp để sớm mở điểm ở phút 14' rồi nhân đôi lợi "
                "thế ở phút 29' bằng những pha đập nhả ít chạm.\n\n"
                "Dù FC Quận 7 rút ngắn cách biệt hai lần trong hiệp hai, bản lĩnh kiểm soát khu trung tuyến giúp FC "
                "Bình Định tiếp tục ghi bàn ở các phút 41' và 55'. Kết quả 4-2 phản ánh đúng sự hiệu quả ở khâu dứt điểm "
                "cận thành của đội thắng cuộc."
            ),
        ),
        (
            "recap-12",
            "validation",
            "Bước ngoặt và tinh thần tập thể trận Đội tuyển Việt Nam 3-1 Indonesia",
            ["Tỷ số chung cuộc: Đội tuyển Việt Nam 3-1 Indonesia.", "Ghi bàn: Duy Mạnh 26', Tiến Linh 55', Văn Thanh 84', Baggott 89'."],
            (
                "Trước sức ép từ lối chơi giàu thể lực của Indonesia, Đội tuyển Việt Nam chọn cách nhập cuộc kỷ luật và "
                "tận dụng tối đa các pha bóng cố định. Phút 26', Duy Mạnh tận dụng tình huống lộn xộn trong vòng cấm để "
                "khai thông thế bế tắc cho đội bóng áo đỏ.\n\n"
                "Lợi thế được nhân đôi ở phút 55' khi Tiến Linh sút bóng chuẩn xác, trước khi Văn Thanh nâng tỷ số lên 3-0 "
                "ở phút 84'. Bàn gỡ danh dự ở phút 89' của Baggott không làm thay đổi cục diện thắng lợi 3-1 đầy thuyết "
                "phục cho Đội tuyển Việt Nam."
            ),
        ),
        (
            "recap-16",
            "train",
            "Kiểm soát thế trận hiệp hai trận Arsenal 2-0 Chelsea",
            ["Tỷ số chung cuộc: Arsenal 2-0 Chelsea.", "Mốc ghi bàn: Trossard 4', Havertz 57'."],
            (
                "Arsenal sớm tạo lợi thế tâm lý ngay ở phút thứ 4' nhờ cú dứt điểm chéo góc nhanh gọn của Trossard. Bàn "
                "thắng sớm giúp đội chủ sân Emirates chủ động điều tiết nhịp độ và giữ chắc khối trung lộ trước những đợt "
                "lên bóng của Chelsea.\n\n"
                "Bước sang hiệp hai, sức ép bền bỉ được cụ thể hóa bằng pha lập công của Havertz ở phút 57' sau tình "
                "huống thoát xuống thông minh. Khoảng cách 2-0 được Arsenal duy trì an toàn đến khi trọng tài thổi còi "
                "kết thúc trận đấu."
            ),
        ),
        (
            "recap-18",
            "train",
            "Thế trận rượt đuổi cân bằng trận Tottenham Hotspur 2-2 Chelsea",
            ["Tỷ số chung cuộc: Tottenham Hotspur 2-2 Chelsea (hòa 2-2).", "Diễn biến: Richarlison 19', Palmer 41', Son Heung-min 68', Jackson 82'."],
            (
                "Trận derby London diễn ra cởi mở với tốc độ chuyển trạng thái liên tục ngay từ hiệp một. Richarlison đưa "
                "Tottenham Hotspur vươn lên ở phút 19', trước khi Palmer thực hiện thành công pha dứt điểm gỡ hòa 1-1 "
                "cho Chelsea vào phút 41'.\n\n"
                "Trong hiệp hai, Son Heung-min giúp đội chủ nhà tái lập thế dẫn bàn ở phút 68', nhưng kịch bản rượt đuổi "
                "tiếp tục lặp lại khi Jackson ấn định tỷ số hòa 2-2 vào phút 82'. Cả hai đội khép lại 90 phút đầy kịch "
                "tính với 1 điểm chia đều xứng đáng."
            ),
        ),
    ]
    for sid, split, h2, facts, body in prose_specs:
        samples.append(
            _make_sample(
                sample_id=sid,
                split=split,
                category_tag="MATCH_RECAP",
                task_kind="section_prose",
                output_format="prose",
                allow_score_claims=True,
                user_prompt=(
                    f"Thể loại: MATCH_RECAP | Mục H2: {h2}\n"
                    f"GROUNDING FACTS (allow_score_claims=True):\n{_format_facts_block(facts)}\n"
                    "Viết đoạn tường thuật thì quá khứ hoàn thành sắc nét (~120-160 từ), giữ đúng 100% tỷ số, đội thắng/hòa và mốc phút."
                ),
                assistant_content=body,
                system_prompt=system_prompt,
            )
        )

    # Full short article JSON match recaps (recap-17 train, recap-20 validation)
    samples.append(
        _make_sample(
            sample_id="recap-17",
            split="train",
            category_tag="MATCH_RECAP",
            task_kind="full_article_json",
            output_format="json",
            allow_score_claims=True,
            user_prompt=(
                "Thể loại: MATCH_RECAP | Môn: Bóng đá | Danh mục: Chiến thuật & Luật chơi | Độ dài: short | Từ khóa SEO: CLB Sao Mai 2-1 CLB Sông Hồng\n"
                "GROUNDING FACTS (allow_score_claims=True):\n"
                "- Tỷ số chung cuộc: CLB Sao Mai 2-1 CLB Sông Hồng (giải sân 7 cộng đồng SPORTY).\n"
                "- Mốc ghi bàn: Minh Tuấn 19', Hoàng Nam 38', Quốc Bảo 58'.\n"
                "Trả về JSON bài tường thuật hoàn chỉnh (`title`, `summary_bullets`, `sections` gồm 2 mục, `court_tip`), giữ đúng tỷ số 2-1 và mốc phút."
            ),
            assistant_content=json.dumps(
                {
                    "title": "CLB Sao Mai 2-1 CLB Sông Hồng: Chiến thắng ở phút 58'",
                    "summary_bullets": [
                        "CLB Sao Mai vượt qua CLB Sông Hồng 2-1 trong trận cầu giàu nhịp độ trên mặt sân 7 người.",
                        "Sau khi Minh Tuấn (19') và Hoàng Nam (38') chia đều hai bàn thắng, Quốc Bảo ghi bàn quyết định phút 58'.",
                        "Sự tỉnh táo trong giữ cự ly 8–12m giúp CLB Sao Mai hóa giải sức ép cuối trận.",
                    ],
                    "sections": [
                        {
                            "heading": "Diễn biến chính trận CLB Sao Mai 2-1 CLB Sông Hồng",
                            "body": (
                                "Cuộc đối đầu trên mặt sân cỏ nhân tạo 7 người khởi đầu sôi nổi với thế trận ăn miếng trả "
                                "miếng giữa hai câu lạc bộ. Phút 19', Minh Tuấn tận dụng pha phối hợp tam giác gọn gàng để "
                                "mở tỷ số cho CLB Sao Mai.\n\n"
                                "CLB Sông Hồng kiên trì tổ chức áp sát và tìm được bàn gỡ hòa 1-1 do công của Hoàng Nam "
                                "ở phút 38'. Tưởng chừng trận đấu khép lại với tỷ số chia điểm thì đúng phút 58', Quốc Bảo "
                                "băng vào dứt điểm chuẩn xác ấn định thắng lợi 2-1."
                            ),
                        },
                        {
                            "heading": "Chìa khóa chiến thuật trên sân 7 người",
                            "body": (
                                "Điểm sáng giúp CLB Sao Mai đứng vững là sự gắn kết trong sơ đồ 2-3-1 với cự ly giữ đều "
                                "khoảng 8–12m giữa các tuyến. Nhờ luôn có ít nhất hai góc chuyền an toàn, hàng tiền vệ dễ "
                                "dàng thoát vây ráp trước khi mở bóng ra biên.\n\n"
                                "Thất bại sát nút mang lại bài học thực tế cho CLB Sông Hồng về việc duy trì bọc lót tập "
                                "trung ở hai phút cuối trận. Tinh thần thi đấu đẹp của cả hai tập thể nhận được nhiều tràng "
                                "pháo tay từ khán giả tại sân."
                            ),
                        },
                    ],
                    "court_tip": "Ở những phút cuối trận sân 7 khi thể lực giảm sút, các tiền vệ cần thu hẹp cự ly bọc lót với hậu vệ biên để tránh lộ khoảng trống trước vòng cấm.",
                },
                ensure_ascii=False,
            ),
            system_prompt=system_prompt,
        )
    )
    samples.append(
        _make_sample(
            sample_id="recap-20",
            split="validation",
            category_tag="MATCH_RECAP",
            task_kind="full_article_json",
            output_format="json",
            allow_score_claims=True,
            user_prompt=(
                "Thể loại: MATCH_RECAP | Môn: Cầu lông | Danh mục: Chiến thuật & Luật chơi | Độ dài: short | Từ khóa SEO: CLB Cầu Lông Bình Thạnh 2-0 CLB Tân Bình\n"
                "GROUNDING FACTS (allow_score_claims=True):\n"
                "- Kết quả chung cuộc: CLB Cầu Lông Bình Thạnh thắng 2-0 CLB Tân Bình (tỷ số 21-17, 21-19).\n"
                "- Hình thức: Đôi nam giải phong trào theo luật BWF 21 điểm.\n"
                "Trả về JSON bài tường thuật hoàn chỉnh (`title`, `summary_bullets`, `sections` gồm 2 mục, `court_tip`), giữ đúng tỷ số 2-0 (21-17, 21-19)."
            ),
            assistant_content=json.dumps(
                {
                    "title": "CLB Bình Thạnh thắng 2-0 CLB Tân Bình ở trận cầu đôi nam",
                    "summary_bullets": [
                        "CLB Cầu Lông Bình Thạnh vượt qua CLB Tân Bình với tỷ số 2-0 (21-17, 21-19) trên sân thảm PVC.",
                        "Khả năng chuyển đổi nhịp nhàng giữa đội hình trước–sau và phòng thủ ngang giúp đôi Bình Thạnh làm chủ lưới.",
                        "Loạt điểm cuối set hai 21-19 khép lại trận tranh tài hấp dẫn giàu tinh thần Fair-Play.",
                    ],
                    "sections": [
                        {
                            "heading": "Diễn biến hai ván đấu 21-17 và 21-19",
                            "body": (
                                "Trận đôi nam diễn ra sôi nổi ngay từ những pha giao cầu ngắn đầu tiên theo thể thức chuẩn "
                                "BWF 21 điểm. Nhờ nhập cuộc chủ động và gài lưới chính xác, CLB Cầu Lông Bình Thạnh nắm "
                                "lợi thế điểm số để khép lại ván một với phần thắng 21-17.\n\n"
                                "Sang ván hai, CLB Tân Bình tăng tốc phản tạt ngang khiến cách biệt liên tục được rút ngắn. "
                                "Tuy nhiên, bản lĩnh ở ba điểm cầu quyết định giúp đôi Bình Thạnh giữ vững lợi thế thắng "
                                "21-19 và hoàn tất chiến thắng 2-0 chung cuộc."
                            ),
                        },
                        {
                            "heading": "Điểm nhấn luân chuyển đội hình đánh đôi",
                            "body": (
                                "Sự ăn ý trong việc chuyển đội hình trước–sau mỗi khi đồng đội phông sâu hoặc đập cầu tạo "
                                "nền tảng giúp CLB Bình Thạnh chiếm lĩnh khu vực trên lưới. Khi bị ép thủ, cả hai lập tức "
                                "lùi về thế đứng song song trái–phải để che chắn hiệu quả.\n\n"
                                "Những pha cứu cầu bền bỉ từ CLB Tân Bình cũng góp phần tạo nên chất lượng chuyên môn cao "
                                "cho buổi giao lưu. Hai đội bắt tay chúc mừng nhau sau trận đấu đầy cảm xúc."
                            ),
                        },
                    ],
                    "court_tip": "Trong đánh đôi cầu lông chạm 21 điểm, giữ bình tĩnh ở các pha trả giao cầu ngắn tại vạch lưới giúp đôi bạn nắm ngay lợi thế ở 3 chạm đầu tiên.",
                },
                ensure_ascii=False,
            ),
            system_prompt=system_prompt,
        )
    )

    return samples


def _build_technique_guide_samples(
    chunks: Dict[str, Dict[str, Any]],
    system_prompt: str,
) -> List[Dict[str, Any]]:
    """Build 20 TECHNIQUE_GUIDE samples (16 train / 4 val) grounded in 5-sport KB + Round 8 prompts."""
    outline_specs = [
        (
            "tech-01",
            "train",
            "football_tech_instep_finishing",
            "Bóng đá",
            "Kỹ thuật sút mu bàn chân cho người mới",
            "Kỹ thuật sút mu bàn chân",
            "Cẩm nang kỹ thuật",
            "Kỹ thuật sút mu bàn chân: Hướng dẫn chuẩn xác cho người mới",
            [
                "Đặt chân trụ ngang tâm bóng và cách bóng khoảng 15–20cm để tạo trụ thăng bằng vững chắc.",
                "Khóa chặt cổ chân, hướng mũi chân trụ về mục tiêu và tiếp xúc bằng vùng mu chính diện.",
                "Tập mô phỏng từng bước ở tốc độ chậm giúp người mới ổn định lực sút và hạn chế chấn thương.",
            ],
            [
                "Nguyên lý cốt lõi và thông số chuẩn của Kỹ thuật sút mu bàn chân",
                "Các lỗi thường gặp của người chơi Bóng đá phong trào và cách khắc phục",
                "Bài tập mô phỏng từng bước giúp tạo phản xạ ổn định trong Bóng đá",
                "Lộ trình áp dụng ngay trên sân để nâng trình Bóng đá cùng cộng đồng SPORTY",
            ],
        ),
        (
            "tech-02",
            "train",
            "pickleball_tactic_crosscourt_dink",
            "Pickleball",
            "kỹ thuật đánh Dink Pickleball không rúc lưới",
            "kỹ thuật đánh Dink Pickleball",
            "Cẩm nang kỹ thuật",
            "Kỹ thuật đánh Dink Pickleball ổn định giúp hạn chế rúc lưới",
            [
                "Đánh Dink chéo sân đi qua phần giữa lưới thấp hơn (86,36cm) và có quỹ đạo rơi an toàn hơn.",
                "Ưu tiên cảm giác đẩy bóng êm từ khớp vai trong khu vực Kitchen 2,13m thay vì gập cổ tay quá mạnh.",
                "Giữ trọng tâm thấp và mở mặt vợt nhẹ giúp kiểm soát độ cao bóng vượt lưới ổn định.",
            ],
            [
                "Nguyên lý cốt lõi và thông số chuẩn của kỹ thuật đánh Dink Pickleball",
                "Các lỗi thường gặp của người chơi Pickleball phong trào và cách khắc phục",
                "Bài tập mô phỏng từng bước giúp tạo phản xạ ổn định trong Pickleball",
                "Lộ trình áp dụng ngay trên sân để nâng trình Pickleball cùng cộng đồng SPORTY",
            ],
        ),
        (
            "tech-03",
            "train",
            "badminton_gear_string_tension_racket",
            "Cầu lông",
            "mức căng cước cầu lông phong trào",
            "mức căng cước cầu lông phong trào",
            "Dụng cụ & Sân bãi",
            "Mức căng cước cầu lông phong trào chuẩn cho người mới và trung cấp",
            [
                "Người mới chơi cầu lông phong trào phù hợp mức căng cước khoảng 9.0–10.0 kg để trợ lực tốt.",
                "Người chơi trình độ trung cấp với lực cổ tay ổn định có thể chọn mức căng 10.5–11.5 kg.",
                "Chọn trọng lượng vợt 4U hoặc 5U cân đối giúp đánh bền và giảm mỏi cổ tay khi thi đấu dài.",
            ],
            [
                "Thông số kỹ thuật chuẩn cho chủ đề mức căng cước cầu lông phong trào",
                "Những sai lầm phổ biến gây quá tải khớp và cách phòng tránh trong Cầu lông",
                "Cách đối chiếu thông số với thể trạng và trình độ người chơi Cầu lông",
                "Quy trình khởi động và lựa chọn trang bị an toàn khi ra sân Cầu lông tại SPORTY",
            ],
        ),
        (
            "tech-04",
            "validation",
            "basketball_rule_fiba_3x3_specs",
            "Bóng rổ",
            "luật bóng rổ 3x3 FIBA",
            "luật bóng rổ 3x3 FIBA",
            "Chiến thuật & Luật chơi",
            "Luật bóng rổ 3x3 FIBA: Thời gian 12 giây và cách tính điểm chuẩn",
            [
                "Luật bóng rổ 3x3 FIBA áp dụng đồng hồ tấn công 12 giây, thúc đẩy tốc độ luân chuyển bóng liên tục.",
                "Trận đấu kết thúc khi một đội chạm mốc 21 điểm trước hết giờ hoặc dẫn điểm sau 10 phút thi đấu.",
                "Nắm rõ quy tắc check bóng và dọn bóng ra sau vạch 2 điểm giúp người chơi tránh mất lượt đáng tiếc.",
            ],
            [
                "Nguyên lý cốt lõi và thông số chuẩn của luật bóng rổ 3x3 FIBA",
                "Các lỗi thường gặp của người chơi Bóng rổ phong trào và cách khắc phục",
                "Bài tập mô phỏng từng bước giúp tạo phản xạ ổn định trong Bóng rổ",
                "Lộ trình áp dụng ngay trên sân để nâng trình Bóng rổ cùng cộng đồng SPORTY",
            ],
        ),
        (
            "tech-05",
            "train",
            "tennis_tech_low_to_high_topspin",
            "Tennis",
            "Kỹ thuật đánh Topspin Tennis ổn định từ cuối sân baseline",
            "Kỹ thuật đánh Topspin Tennis",
            "Cẩm nang kỹ thuật",
            "Kỹ thuật đánh Topspin Tennis ổn định từ cuối sân baseline",
            [
                "Quỹ đạo vung vợt từ thấp lên cao (low-to-high) hạ đầu vợt thấp hơn bóng 20–30cm trước khi chải bóng tạo xoáy.",
                "Độ xoáy Topspin giúp bóng vòng cao qua lưới rồi chúi nhanh xuống trong giới hạn vạch cuối sân.",
                "Điểm tiếp xúc phía trước thân người kết hợp xoay vai sớm giúp kiểm soát hướng đánh ổn định.",
            ],
            [
                "Nguyên lý cốt lõi và thông số chuẩn của Kỹ thuật đánh Topspin Tennis",
                "Các lỗi thường gặp của người chơi Tennis phong trào và cách khắc phục",
                "Bài tập mô phỏng từng bước giúp tạo phản xạ ổn định trong Tennis",
                "Lộ trình áp dụng ngay trên sân để nâng trình Tennis cùng cộng đồng SPORTY",
            ],
        ),
        (
            "tech-07",
            "train",
            "pickleball_gear_balls_carbon_shoes",
            "Pickleball",
            "bảo quản vợt pickleball đúng cách",
            "bảo quản vợt pickleball đúng cách",
            "Dụng cụ & Sân bãi",
            "Bảo quản vợt Pickleball đúng cách: Giữ bền mặt Carbon T700 và lõi 16mm",
            [
                "Vệ sinh nhẹ nhàng bề mặt vợt sợi Carbon thô T700 sau mỗi buổi đánh giúp giữ độ nhám bám bóng tạo xoáy.",
                "Tránh để vợt Pickleball lõi Polymer Honeycomb 16mm trong cốp xe nóng gắt để không làm biến dạng keo dán.",
                "Thay quấn cán overgrip định kỳ và cất vợt trong bao bảo vệ giúp chống trầy xước viền vợt khi di chuyển.",
            ],
            [
                "Cấu tạo mặt vợt Carbon T700 và lõi tổ ong 16mm ảnh hưởng thế nào tới cách bảo quản",
                "Những thói quen sai lầm khiến vợt Pickleball nhanh xuống cấp độ nảy và độ xoáy",
                "Quy trình lau bề mặt vợt, kiểm tra viền bảo vệ và thay overgrip chuẩn",
                "Mẹo cất giữ vợt an toàn khi di chuyển giữa các buổi chơi tại SPORTY",
            ],
        ),
        (
            "tech-08",
            "train",
            "badminton_gear_string_tension_racket",
            "Cầu lông",
            "bảo quản vợt cầu lông đúng cách",
            "bảo quản vợt cầu lông đúng cách",
            "Dụng cụ & Sân bãi",
            "Bảo quản vợt cầu lông đúng cách giữ bền khung 4U và mức căng cước chuẩn",
            [
                "Cất vợt cầu lông trọng lượng 4U hoặc 5U trong túi có lớp cách nhiệt để tránh khung carbon giòn gãy dưới nắng.",
                "Cắt đứt phần cước theo trình tự đối xứng ngay khi dây bị đứt để tránh lệch lực kéo làm méo khung vợt.",
                "Duy trì mức căng cước phù hợp 9.0–11.5 kg (20–25 lbs) và thay gen lót định kỳ bảo vệ mặt khung.",
            ],
            [
                "Vì sao nhiệt độ và lực kéo cước 9.0–11.5 kg quyết định tuổi thọ khung vợt cầu lông",
                "Cách xử lý đúng ngay lập tức khi đứt dây cước trên sân thảm PVC",
                "Kiểm tra gen vợt, thay quấn cán và chọn túi đựng chống ẩm mốc",
                "Thói quen chăm sóc trang bị giúp tối ưu cảm giác cầu lâu dài tại SPORTY",
            ],
        ),
        (
            "tech-09",
            "train",
            "football_health_nutrition_and_hiit",
            "Bóng đá",
            "dinh dưỡng trước và sau khi đá bóng phủi buổi tối",
            "dinh dưỡng trước và sau khi đá bóng phủi",
            "Dinh dưỡng & Thể lực",
            "Dinh dưỡng trước và sau khi đá bóng phủi buổi tối tránh hụt sức",
            [
                "Ăn nhẹ trước giờ bóng lăn 60–90 phút bằng tinh bột hấp thu vừa như chuối hoặc bánh mì nguyên cám.",
                "Bổ sung 150–200ml nước lọc hoặc nước điện giải mỗi 15–20 phút để bù natri, kali và phòng chuột rút.",
                "Sau trận đá bóng phủi buổi tối, ưu tiên bữa phục hồi nhẹ dễ tiêu để không ảnh hưởng giấc ngủ ban đêm.",
            ],
            [
                "Nguyên tắc ăn nhẹ 60–90 phút trước khi đá bóng phủi buổi tối tránh xóc hông",
                "Chiến lược bù 150–200ml nước và điện giải chống chuột rút trên sân cỏ nhân tạo",
                "Gợi ý thực đơn phục hồi nhẹ sau trận muộn giúp tái tạo cơ và ngủ sâu",
                "Những sai lầm ăn no hoặc dùng đồ dầu mỡ sát giờ ra sân tại SPORTY",
            ],
        ),
        (
            "tech-10",
            "validation",
            "badminton_tech_defense_clear_lift",
            "Cầu lông",
            "làm sao cải thiện cú đánh trái tay trong cầu lông",
            "cải thiện cú đánh trái tay cầu lông",
            "Cẩm nang kỹ thuật",
            "Làm sao cải thiện cú đánh trái tay trong cầu lông ổn định và thoát lực",
            [
                "Áp dụng kiểu cầm vợt trái tay (thumb grip) đặt ngón cái tựa lên mặt vát rộng cán vợt để tạo lực bẩy gọn.",
                "Phối hợp xoay cẳng tay kết hợp bước đệm chasse và split step giúp tiếp xúc cầu phía trước thân người.",
                "Tập phông cầu trái tay và gài lưới với nhịp thả lỏng tay cầm trước khoảnh khắc vung vợt tiếp cầu.",
            ],
            [
                "Nguyên lý cầm vợt Thumb Grip và điểm tiếp xúc chuẩn cho cú đánh trái tay cầu lông",
                "Những lỗi gồng cứng vai hoặc đánh cầu muộn sau lưng thường gặp và cách sửa",
                "Bài tập bổ trợ bộ chân Chasse và xoay cẳng tay nâng lực cú đánh trái tay",
                "Lộ trình luyện tập thực tế khi ra sân thảm PVC cùng cộng đồng SPORTY",
            ],
        ),
        (
            "tech-17",
            "train",
            "football_health_fifa11_warmup",
            "Bóng đá",
            "quy trình khởi động FIFA 11+ trước trận sân 7",
            "khởi động FIFA 11+ bóng đá",
            "Dinh dưỡng & Thể lực",
            "Khởi động FIFA 11+ rút gọn 10 phút giảm chấn thương bóng đá sân 7",
            [
                "Chương trình khởi động động chuẩn FIFA 11+ giúp giảm 30%–50% nguy cơ chấn thương chi dưới phong trào.",
                "Dành 8–12 phút chạy chậm, mở hông và đá lăng chân động trước giờ thi đấu để tăng dần nhịp tim.",
                "Tránh giãn cơ tĩnh giữ lâu trước trận; hãy chuyển phần giãn cơ tĩnh 5–10 phút sang sau khi kết thúc trận.",
            ],
            [
                "Vì sao quy trình FIFA 11+ giảm tới 30%–50% chấn thương khớp gối và cổ chân",
                "Chuỗi bài chạy nhẹ, mở hông và tăng tốc 70%–80% trong 10 phút trước trận",
                "Phân biệt thời điểm dùng giãn cơ động trước trận và giãn cơ tĩnh sau trận",
                "Thói quen làm nóng an toàn dù đến sân sát giờ thi đấu tại SPORTY",
            ],
        ),
        (
            "tech-18",
            "train",
            "tennis_tech_serve_mechanics",
            "Tennis",
            "kỹ thuật giao bóng Tennis kiểu cầm Continental",
            "kỹ thuật giao bóng Tennis Continental",
            "Cẩm nang kỹ thuật",
            "Kỹ thuật giao bóng Tennis kiểu cầm Continental chuẩn xác và bền vai",
            [
                "Kiểu cầm số 2 (Continental grip — cầm búa) là nền tảng bắt buộc để xoay sấp cẳng tay tự nhiên khi giao bóng.",
                "Tung bóng ổn định hơi chếch về phía trước mặt sân giúp truyền trọn lực từ chân, hông lên vai.",
                "Làm chủ giao bóng một kiểm soát nhịp và giao bóng hai xoáy Kick Serve giúp hạn chế lỗi kép đáng tiếc.",
            ],
            [
                "Vì sao Continental grip là chìa khóa cho cả giao bóng một và Kick Serve",
                "Khắc phục lỗi tung bóng lệch tâm và đổi kiểu cầm khi vào giao bóng hai",
                "Bài tập tung bóng đồng bộ với động tác nhún gối và xoay cẳng tay",
                "Cách giữ nhịp giao bóng ổn định dưới áp lực điểm quyết định trên sân Tennis",
            ],
        ),
    ]

    samples: List[Dict[str, Any]] = []
    for sid, split, cid, sp, raw_p, seo_kw, cat, h1, bullets, outline in outline_specs:
        ch = chunks.get(cid, {})
        facts = list(ch.get("verified_facts") or bullets)[:4]
        tip = str(ch.get("practical_court_tip") or "Hãy khởi động kỹ cổ chân và cổ tay 10 phút trước khi ra sân tại SPORTY để thực hành kỹ thuật an toàn.")
        samples.append(
            _make_sample(
                sample_id=sid,
                split=split,
                category_tag="TECHNIQUE_GUIDE",
                task_kind="outline_json",
                output_format="json",
                user_prompt=_make_outline_user_prompt(
                    intent="TECHNIQUE_GUIDE",
                    category_vi=cat,
                    seo_kw=seo_kw,
                    raw_prompt=raw_p,
                    facts=facts,
                    sport=sp,
                    instruction_note="Trả về JSON dàn ý (title, summary_bullets, outline, court_tip) giữ chính xác mọi thông số kỹ thuật, kích thước và số liệu từ nguồn.",
                ),
                assistant_content=json.dumps(
                    {
                        "title": h1,
                        "summary_bullets": bullets,
                        "outline": outline,
                        "court_tip": tip,
                    },
                    ensure_ascii=False,
                ),
                system_prompt=system_prompt,
            )
        )

    prose_specs = [
        (
            "tech-11",
            "train",
            "football_gear_tf_vs_ag_boots",
            "Bóng đá",
            "Chọn giày đinh TF vs AG/IC bảo vệ khớp gối trên sân cỏ nhân tạo",
            (
                "Việc lựa chọn sai loại đế giày là nguyên nhân hàng đầu dẫn tới lật cổ chân và đau khớp gối khi đá bóng "
                "trên mặt cỏ nhân tạo tại Việt Nam. Giày đế TF (Turf) sử dụng hệ thống đinh dăm cao su thấp phân bổ dày "
                "đặc, giúp phân tán áp lực tiếp đất đều hơn và hạn chế lực xoắn đột ngột lên đầu gối.\n\n"
                "Ngược lại, đinh AG chỉ phát huy hiệu quả trên mặt cỏ nhân tạo dày đạt chuẩn mới, còn giày IC chuyên dùng "
                "cho mặt sân Futsal bằng phẳng. Đầu tư đôi giày đinh TF vừa ôm chân ngay từ đầu giúp cầu thủ phong trào "
                "tự tin đổi hướng an toàn suốt trận đấu."
            ),
        ),
        (
            "tech-12",
            "train",
            "football_health_nutrition_and_hiit",
            "Bóng đá",
            "Thực đơn trước giờ bóng lăn 60–90 phút và bù điện giải khi đá tối",
            (
                "Với lịch đá bóng phủi buổi tối sau giờ làm việc, người chơi cần tránh ăn bữa quá no hoặc nhiều dầu mỡ "
                "ngay sát giờ ra sân vì dễ gây xóc hông và nặng bụng. Bữa ăn nhẹ lý tưởng trước trận 60–90 phút nên ưu "
                "tiên tinh bột hấp thu vừa như chuối chín, bánh mì nguyên cám hoặc yến mạch.\n\n"
                "Trong suốt trận đấu, đừng chờ đến lúc khát khô mới uống nước mà hãy bổ sung 150–200ml nước lọc hoặc dung "
                "dịch điện giải sau mỗi 15–20 phút. Duy trì lượng natri và kali ổn định giúp cơ bắp tránh chuột rút ở giai "
                "đoạn cuối trận và hồi phục nhanh sau giờ thi đấu."
            ),
        ),
        (
            "tech-13",
            "train",
            "pickleball_rule_kitchen_two_bounce",
            "Pickleball",
            "Hiểu đúng vùng Non-Volley Zone 2.13m và quy tắc hai nhịp nảy",
            (
                "Luật đặc trưng tạo nên bản sắc chiến thuật của Pickleball nằm ở vùng Non-Volley Zone (Kitchen) kéo dài "
                "đúng 2,13m tính từ lưới về mỗi phía sân. Người chơi không được phép đánh bóng trên không (volley) khi "
                "chân chạm vạch ranh giới hoặc còn đà bước theo sau vào trong khu vực này.\n\n"
                "Song hành cùng đó là quy tắc hai nhịp nảy (Two-Bounce Rule): bóng bắt buộc phải nảy một lần ở sân nhận "
                "giao và thêm một lần ở sân giao bóng trước khi hai bên được lên lưới đánh volley. Nắm vững hai quy tắc "
                "này giúp người mới phối hợp vị trí nhịp nhàng và tránh mất điểm oan."
            ),
        ),
        (
            "tech-14",
            "train",
            "badminton_tech_chasse_footwork",
            "Cầu lông",
            "Bộ pháp 6 điểm Cầu lông với bước tách chân Split Step và Chasse",
            (
                "Sức mạnh bền bỉ trên sân cầu lông không chỉ đến từ lực cổ tay mà bắt nguồn từ bộ pháp 6 điểm chuẩn BWF "
                "giúp di chuyển mượt tới hai góc lưới, hai biên ngang và hai góc cuối sân. Bước tách chân (split step) "
                "nhún nhẹ đúng khoảnh khắc đối thủ chạm cầu giúp đôi chân bật xuất phát tức thì.\n\n"
                "Khi vươn tới biên hoặc góc sau, tổ hợp bước đệm Chasse và bước chéo Cross-Step giúp giữ thăng bằng trọng "
                "tâm mà không chéo chân mất đà. Sau mỗi cú đánh, thói quen thu bộ về tâm sân giúp người chơi chủ động đón "
                "những pha cầu kế tiếp."
            ),
        ),
        (
            "tech-15",
            "train",
            "tennis_gear_multifilament_vs_poly_elbow",
            "Tennis",
            "Chọn dây Multifilament êm tay giảm nguy cơ Tennis Elbow trên sân cứng",
            (
                "Hội chứng đau mặt ngoài khuỷu tay (Tennis Elbow) thường xuất hiện ở người chơi phong trào trên sân cứng "
                "Acrylic khi dùng dây Polyester quá cứng với lực căng cao. Dây Multifilament được bện từ hàng trăm sợi tổng "
                "hợp đàn hồi mang lại độ êm tay vượt trội nhờ khả năng hấp thụ rung chấn tốt.\n\n"
                "Kết hợp dây Multifilament cùng khung vợt trọng lượng vừa phải 270–295g, mặt vợt 100 sq.in và tiếp xúc "
                "bóng phía trước thân người giúp giảm đáng kể áp lực dội ngược lên gân duỗi cổ tay. Đây là lựa chọn thông "
                "minh cho người mới và trung cấp muốn chơi bền sức lâu dài."
            ),
        ),
        (
            "tech-16",
            "validation",
            "basketball_health_landing_ankle_knee",
            "Bóng rổ",
            "Kỹ thuật tiếp đất hai chân mềm mại bảo vệ cổ chân và khớp gối",
            (
                "Mỗi pha bật nhảy tranh rebound hoặc ném rổ tạo phản lực dội xuống khớp gấp 3 đến 5 lần trọng lượng cơ "
                "thể. Để tránh chấn thương lật cổ chân và viêm gân bánh chè (Jumper's Knee), người chơi cần tập phản xạ "
                "tiếp đất cân bằng trên cả hai mũi bàn chân.\n\n"
                "Ngay khi mũi giày chạm mặt sân, hãy nhanh chóng hạ gót kèm chùng nhẹ đầu gối và đẩy hông về phía sau để "
                "nhóm cơ đùi, mông hấp thụ lực xung chấn. Tuyệt đối tránh tiếp đất một chân trong trạng thái khóa cứng khớp "
                "gối giữa khu vực tranh chấp đông người."
            ),
        ),
    ]
    for sid, split, cid, sp, h2, body in prose_specs:
        ch = chunks.get(cid, {})
        facts = list(ch.get("verified_facts") or [])[:3]
        samples.append(
            _make_sample(
                sample_id=sid,
                split=split,
                category_tag="TECHNIQUE_GUIDE",
                task_kind="section_prose",
                output_format="prose",
                user_prompt=(
                    f"Thể loại: TECHNIQUE_GUIDE | Môn: {sp} | Mục H2: {h2}\n"
                    f"GROUNDING FACTS:\n{_format_facts_block(facts)}\n"
                    "Viết mục hướng dẫn kỹ thuật/dụng cụ/dinh dưỡng mạch lạc (~120-160 từ), giữ đúng các con số từ nguồn."
                ),
                assistant_content=body,
                system_prompt=system_prompt,
            )
        )

    nlu_specs = [
        (
            "tech-06",
            "train",
            "Kỹ thuật sút mu bàn chân cho người mới",
            "Bóng đá",
            {
                "intent_style": "TECHNIQUE_GUIDE",
                "clean_focus_keyword": "Kỹ thuật sút mu bàn chân",
                "suggested_category": "Cẩm nang kỹ thuật",
                "topic_angle": "Hướng dẫn đặt chân trụ, khóa cổ chân và tiếp xúc mu chính diện cho người mới",
            },
        ),
        (
            "tech-19",
            "train",
            "làm sao cải thiện cú đánh trái tay trong cầu lông",
            "Cầu lông",
            {
                "intent_style": "TECHNIQUE_GUIDE",
                "clean_focus_keyword": "cải thiện cú đánh trái tay cầu lông",
                "suggested_category": "Cẩm nang kỹ thuật",
                "topic_angle": "Hướng dẫn cầm vợt thumb grip, xoay cẳng tay và bước đệm cho cú đánh trái tay",
            },
        ),
        (
            "tech-20",
            "validation",
            "bảo quản vợt pickleball đúng cách",
            "Pickleball",
            {
                "intent_style": "GEAR_AND_HEALTH",
                "clean_focus_keyword": "bảo quản vợt pickleball",
                "suggested_category": "Dụng cụ & Sân bãi",
                "topic_angle": "Cách vệ sinh mặt vợt Carbon T700, bảo vệ lõi 16mm và thay overgrip bền lâu",
            },
        ),
    ]
    for sid, split, raw_p, sp, out_obj in nlu_specs:
        samples.append(
            _make_sample(
                sample_id=sid,
                split=split,
                category_tag="TECHNIQUE_GUIDE",
                task_kind="nlu_classification_json",
                output_format="json",
                user_prompt=_make_nlu_user_prompt(raw_p, sp),
                assistant_content=json.dumps(out_obj, ensure_ascii=False),
                system_prompt=system_prompt,
            )
        )

    return samples


def _build_event_promo_samples(system_prompt: str) -> List[Dict[str, Any]]:
    """Build 20 EVENT_PROMO samples (16 train / 4 val) preserving exact prices/codes/CTAs."""
    outline_specs = [
        (
            "event-01",
            "train",
            "Pickleball",
            "Giải đấu Pickleball SPORTY Open 2026 mở đăng ký với tổng giải thưởng 15 triệu đồng",
            "Giải đấu Pickleball SPORTY Open",
            ["Giải đấu: Pickleball SPORTY Open 2026.", "Tổng giá trị giải thưởng: 15 triệu đồng.", "Trạng thái: Đang mở đăng ký cho cộng đồng phong trào."],
            "Pickleball SPORTY Open 2026: Mở đăng ký giải thưởng 15 triệu",
            [
                "Giải đấu Pickleball SPORTY Open 2026 chính thức mở cổng đăng ký cho người chơi phong trào toàn khu vực.",
                "Ban tổ chức công bố tổng giá trị giải thưởng 15 triệu đồng cùng cơ cấu thi đấu công bằng, sôi nổi.",
                "Người tham gia có cơ hội giao lưu cọ xát và trải nghiệm hệ thống sân Pickleball đạt chuẩn tại SPORTY.",
            ],
            [
                "Toàn cảnh 5W1H sự kiện và điểm nhấn nổi bật: Giải đấu Pickleball SPORTY Open 2026",
                "Thể thức thi đấu, tổng giải thưởng 15 triệu đồng và quy trình đăng ký",
                "Tiêu chuẩn sân bãi và quyền lợi kết nối cộng đồng dành cho người tham dự",
                "Chuẩn bị phong độ trước ngày khai mạc cùng hệ thống đặt sân SPORTY",
            ],
            "Hãy rủ bạn đánh đôi kiểm tra thể lực và đặt sân tập làm quen mặt sân Pickleball SPORTY ngay hôm nay để sẵn sàng cho ngày khai mạc.",
        ),
        (
            "event-02",
            "validation",
            "Cầu lông",
            "Khai trương cụm sân cầu lông thảm PVC mới tại Thủ Đức ưu đãi giảm giá 20%",
            "Khai trương cụm sân cầu lông Thủ Đức",
            ["Địa điểm: cụm sân cầu lông thảm PVC mới tại Thủ Đức.", "Ưu đãi khai trương: giảm giá 20%."],
            "Khai trương sân cầu lông thảm PVC Thủ Đức giảm giá 20%",
            [
                "Cụm sân cầu lông thảm PVC mới tại Thủ Đức chính thức đi vào hoạt động phục vụ cộng đồng lông thủ.",
                "Nhân dịp khai trương, người chơi đặt sân được hưởng ưu đãi giảm giá 20% trực tiếp trên khung giờ trải nghiệm.",
                "Mặt thảm PVC tiêu chuẩn giúp tăng độ bám sàn và giảm chấn động khớp gối khi di chuyển tốc độ cao.",
            ],
            [
                "Thông tin khai trương cụm sân cầu lông thảm PVC mới tại Thủ Đức",
                "Chi tiết ưu đãi giảm giá 20% và hướng dẫn giữ khung giờ đẹp",
                "Chất lượng mặt thảm PVC chống trượt và hệ thống chiếu sáng chuẩn BWF",
                "Đặt lịch nhanh cùng hội bạn qua hệ thống SPORTY ngay tuần này",
            ],
            "Hãy đặt lịch sớm cùng nhóm bạn tại SPORTY để trải nghiệm mặt sân thảm PVC mới êm chân và tận hưởng ưu đãi giảm giá 20% dịp khai trương.",
        ),
        (
            "event-03",
            "train",
            "Bóng đá",
            "Voucher giảm giá đặt sân bóng đá khung giờ vàng cuối tuần SPORTY20",
            "Voucher giảm giá đặt sân SPORTY20",
            ["Mã ưu đãi: SPORTY20.", "Áp dụng: đặt sân bóng đá khung giờ vàng cuối tuần."],
            "Ưu đãi SPORTY20: Đặt sân bóng đá khung giờ vàng cuối tuần",
            [
                "Cộng đồng phủi có thể nhập mã SPORTY20 khi đặt sân bóng đá khung giờ vàng cuối tuần tại SPORTY.",
                "Chương trình giúp các đội bóng phong trào tiết kiệm chi phí duy trì lịch giao hữu đều đặn.",
                "Đặt lịch trực tuyến sớm đảm bảo giữ được mặt sân cỏ nhân tạo chất lượng cao theo đúng khung giờ mong muốn.",
            ],
            [
                "Cách áp dụng mã ưu đãi SPORTY20 cho khung giờ vàng cuối tuần",
                "Lợi ích tiết kiệm chi phí cho các đội bóng phong trào duy trì lịch giao hữu",
                "Chất lượng mặt cỏ nhân tạo, đèn chiếu sáng và tiện ích đi kèm tại SPORTY",
                "Hướng dẫn thanh toán nhanh và giữ sân cố định cùng đồng đội",
            ],
            "Hãy chốt lịch cùng đồng đội và áp dụng mã SPORTY20 ngay trên hệ thống đặt sân SPORTY để giữ khung giờ vàng cuối tuần yêu thích.",
        ),
        (
            "event-04",
            "train",
            "Bóng rổ",
            "Giải Bóng rổ 3x3 Cộng Đồng SPORTY Cup TP.HCM lệ phí 500.000đ/đội tổng thưởng 10 triệu đồng",
            "Giải Bóng rổ 3x3 SPORTY Cup",
            ["Tên giải: Giải Bóng rổ 3x3 Cộng Đồng SPORTY Cup TP.HCM.", "Lệ phí: 500.000đ/đội.", "Tổng giải thưởng: 10 triệu đồng."],
            "Giải Bóng rổ 3x3 SPORTY Cup TP.HCM: Tổng thưởng 10 triệu đồng",
            [
                "Giải Bóng rổ 3x3 Cộng Đồng SPORTY Cup TP.HCM mở đăng ký cho các đội phong trào với lệ phí 500.000đ/đội.",
                "Ban tổ chức trao tổng giá trị giải thưởng 10 triệu đồng theo luật thi đấu chuẩn FIBA 3x3 tốc độ cao.",
                "Sự kiện là dịp để các tay ném trẻ giao lưu, cọ xát và kết nối cùng cộng đồng yêu bóng rổ thành phố.",
            ],
            [
                "Tổng quan Giải Bóng rổ 3x3 Cộng Đồng SPORTY Cup tại TP.HCM",
                "Thể thức FIBA 3x3, mức lệ phí 500.000đ/đội và cơ cấu thưởng 10 triệu đồng",
                "Tiêu chuẩn mặt sân Acrylic ngoài trời và công tác trọng tài chuyên nghiệp",
                "Cách đăng ký giữ suất thi đấu sớm cho đội bóng của bạn trên SPORTY",
            ],
            "Hãy tập hợp đủ đội hình 4 người và đăng ký sớm suất thi đấu Giải Bóng rổ 3x3 SPORTY Cup để sẵn sàng tranh tài vào cuối tuần.",
        ),
        (
            "event-05",
            "train",
            "Pickleball",
            "Ưu đãi đặt sân Pickleball giờ thấp điểm sáng thứ Hai đến thứ Sáu chỉ từ 120.000đ/giờ với mã MORNING15",
            "Đặt sân Pickleball giờ thấp điểm MORNING15",
            ["Giá khung giờ thấp điểm: từ 120.000đ/giờ.", "Áp dụng: sáng thứ Hai đến thứ Sáu.", "Mã ưu đãi: MORNING15."],
            "Ưu đãi MORNING15: Đặt sân Pickleball buổi sáng từ 120.000đ/giờ",
            [
                "Người chơi Pickleball có thể đặt sân khung giờ thấp điểm từ sáng thứ Hai đến thứ Sáu với giá từ 120.000đ/giờ.",
                "Khi nhập mã MORNING15 lúc thanh toán trực tuyến, hội viên tiết kiệm thêm chi phí tập luyện đều đặn.",
                "Không gian buổi sáng thoáng mát mang lại trải nghiệm tập Dink và giao bóng thoải mái nhất trong ngày.",
            ],
            [
                "Chi tiết khung giờ thấp điểm từ thứ Hai đến thứ Sáu giá từ 120.000đ/giờ",
                "Hướng dẫn nhập mã MORNING15 trên ứng dụng đặt sân SPORTY",
                "Lợi thế tập kỹ thuật buổi sáng ít đông đúc cho người mới làm quen Pickleball",
                "Gợi ý lên lịch luyện tập định kỳ hai buổi mỗi tuần cùng bạn đánh đôi",
            ],
            "Đừng bỏ lỡ khung giờ buổi sáng thứ Hai đến thứ Sáu với mã MORNING15 trên SPORTY để duy trì thói quen chơi Pickleball tiết kiệm và hiệu quả.",
        ),
        (
            "event-06",
            "train",
            "Tennis",
            "Workshop kỹ thuật Tennis cơ bản cuối tuần miễn phí 100% giới hạn 24 suất tại sân cứng Acrylic Quận 7",
            "Workshop Tennis cơ bản Quận 7",
            ["Địa điểm: sân cứng Acrylic Quận 7.", "Chi phí: miễn phí 100%.", "Quy mô giới hạn: 24 suất đăng ký sớm."],
            "Workshop Tennis cơ bản Quận 7: Miễn phí 100% cho 24 suất đầu tiên",
            [
                "Workshop hướng dẫn kỹ thuật Tennis cơ bản diễn ra vào cuối tuần tại cụm sân cứng Acrylic Quận 7.",
                "Chương trình hoàn toàn miễn phí 100% nhưng giới hạn tối đa 24 suất để bảo đảm chất lượng hướng dẫn.",
                "Người tham dự được làm quen kiểu cầm vợt, bộ pháp split step và giao lưu thực hành ngay trên sân.",
            ],
            [
                "Nội dung thực hành nổi bật tại Workshop Tennis cơ bản Quận 7",
                "Thông tin đăng ký miễn phí 100% với quy mô giới hạn 24 suất tham dự",
                "Trải nghiệm mặt sân cứng Acrylic tiêu chuẩn và dụng cụ tập luyện đi kèm",
                "Cách giữ chỗ nhanh trên SPORTY trước khi danh sách 24 suất đóng lại",
            ],
            "Hãy đăng ký giữ một trong 24 suất miễn phí sớm qua SPORTY và chuẩn bị đôi giày sân cứng để có buổi cuối tuần làm quen Tennis thật trọn vẹn.",
        ),
        (
            "event-07",
            "validation",
            "Bóng đá",
            "Combo thuê sân Bóng đá 7 người kèm nước điện giải giảm 15% với mã TEAM7PRO cho công ty",
            "Combo sân 7 người TEAM7PRO",
            ["Đối tượng: câu lạc bộ bóng đá công ty/văn phòng.", "Ưu đãi: giảm 15% combo sân 7 người + nước điện giải.", "Mã: TEAM7PRO."],
            "Combo sân 7 người TEAM7PRO: Giảm 15% kèm nước điện giải cho đội công ty",
            [
                "Các đội bóng văn phòng được hưởng ưu đãi giảm 15% khi đặt combo sân bóng đá 7 người kèm thùng nước điện giải.",
                "Nhập mã TEAM7PRO giúp trưởng nhóm tối ưu ngân sách sinh hoạt thể thao định kỳ cho cả phòng ban.",
                "Tiện ích nước uống chuẩn bị sẵn bên sân giúp cầu thủ bổ sung điện giải kịp thời sau mỗi hiệp đấu.",
            ],
            [
                "Quyền lợi trọn gói trong combo sân 7 người và nước điện giải mã TEAM7PRO",
                "Cách tính ưu đãi giảm 15% giúp tối ưu quỹ đội bóng doanh nghiệp",
                "Tiện ích bãi đỗ xe, phòng thay đồ và mặt cỏ nhân tạo giảm chấn tại SPORTY",
                "Hướng dẫn đặt sân định kỳ theo tháng cho các đội bóng công ty",
            ],
            "Trưởng nhóm bóng đá văn phòng hãy chọn gói combo TEAM7PRO trên hệ thống SPORTY để cả đội ra sân thuận tiện với đầy đủ nước điện giải đi kèm.",
        ),
        (
            "event-08",
            "train",
            "Cầu lông",
            "Giải Cầu lông Đôi Nam Nữ SPORTY Badminton Challenge 2026 tổng thưởng 12 triệu đồng hạn đăng ký 25/05",
            "Giải Cầu lông Đôi Nam Nữ SPORTY 2026",
            ["Tên giải: SPORTY Badminton Challenge 2026 (nội dung Đôi Nam Nữ).", "Tổng giải thưởng: 12 triệu đồng.", "Hạn đăng ký: 25/05."],
            "SPORTY Badminton Challenge 2026: Đôi Nam Nữ tổng thưởng 12 triệu",
            [
                "Giải Cầu lông Đôi Nam Nữ SPORTY Badminton Challenge 2026 công bố tổng giải thưởng 12 triệu đồng.",
                "Các cặp đôi phong trào có thể hoàn tất hồ sơ đăng ký trực tuyến trước hạn chót ngày 25/05.",
                "Giải đấu thi đấu trên hệ thống sân thảm PVC đạt chuẩn nhằm mang lại trải nghiệm công bằng và hứng khởi.",
            ],
            [
                "Sức hút nội dung Đôi Nam Nữ tại SPORTY Badminton Challenge 2026",
                "Tổng thưởng 12 triệu đồng và cột mốc hạn đăng ký trước ngày 25/05",
                "Tiêu chuẩn mặt sân thảm PVC, cầu thi đấu và điều lệ ghép bảng công bằng",
                "Đăng ký cặp đôi và đặt lịch ghép kèo tập dượt ngay trên SPORTY",
            ],
            "Hãy rủ bạn đánh cặp hoàn tất đăng ký trước ngày 25/05 và đặt vài buổi giao hữu trên sân thảm PVC SPORTY để đạt phong độ ăn ý nhất.",
        ),
        (
            "event-18",
            "train",
            "Thể thao chung",
            "Giải Giao hữu Chạy tiếp sức Cộng đồng SPORTY Run cự ly 5km miễn phí bib thành viên",
            "Giải Giao hữu Chạy tiếp sức 5km SPORTY Run",
            ["Tên sự kiện: SPORTY Run cự ly 5km tiếp sức cộng đồng.", "Chi phí: Miễn phí bib chạy dành cho thành viên SPORTY."],
            "SPORTY Run 5km tiếp sức: Miễn phí bib gắn kết cộng đồng cuối tuần",
            [
                "Sự kiện chạy tiếp sức cộng đồng SPORTY Run cự ly 5km dành tặng bib tham dự miễn phí cho thành viên.",
                "Cự ly 5km vừa sức giúp người mới chạy bộ lẫn các nhóm bạn văn phòng cùng nhau hoàn thành đường chạy.",
                "Khu vực khởi động chung và trạm tiếp nước chuẩn bị chu đáo mang tới trải nghiệm cuối tuần an toàn.",
            ],
            [
                "Tinh thần đồng đội trên đường chạy tiếp sức cự ly 5km SPORTY Run",
                "Hướng dẫn nhận bib miễn phí cho thành viên SPORTY trước ngày xuất phát",
                "Lưu ý khởi động 8 phút và bù nước hợp lý dọc đường chạy sáng sớm",
                "Hoạt động giao lưu và giãn cơ phục hồi sau khi cả nhóm chạm vạch đích",
            ],
            "Hãy rủ thêm đồng nghiệp đăng ký nhận bib miễn phí và khởi động kỹ cổ chân 8 phút trước giờ xuất phát để hoàn thành cự ly 5km thật vui khỏe.",
        ),
    ]

    samples: List[Dict[str, Any]] = []
    for sid, split, sp, raw_p, seo_kw, facts, h1, bullets, outline, tip in outline_specs:
        samples.append(
            _make_sample(
                sample_id=sid,
                split=split,
                category_tag="EVENT_PROMO",
                task_kind="outline_json",
                output_format="json",
                user_prompt=_make_outline_user_prompt(
                    intent="EVENT_PROMO",
                    category_vi="Sự kiện SPORTY",
                    seo_kw=seo_kw,
                    raw_prompt=raw_p,
                    facts=facts,
                    sport=sp,
                    instruction_note="Trả về JSON dàn ý sự kiện chính xác 100% số tiền, phần trăm, ngày hạn, mã ưu đãi từ nguồn.",
                ),
                assistant_content=json.dumps(
                    {
                        "title": h1,
                        "summary_bullets": bullets,
                        "outline": outline,
                        "court_tip": tip,
                    },
                    ensure_ascii=False,
                ),
                system_prompt=system_prompt,
            )
        )

    prose_specs = [
        (
            "event-09",
            "train",
            "Pickleball",
            "Giải đấu Pickleball SPORTY Open 2026: Điểm hẹn 15 triệu đồng cho cộng đồng",
            ["Giải đấu: Pickleball SPORTY Open 2026.", "Tổng giải thưởng: 15 triệu đồng."],
            (
                "Pickleball SPORTY Open 2026 hứa hẹn mang đến ngày hội tranh tài sôi động với tổng giải thưởng 15 triệu "
                "đồng dành cho các cặp đôi phong trào. Cơ cấu chia trình độ minh bạch theo thang đánh giá giúp người chơi "
                "ở nhiều mức kỹ năng đều có cơ hội cọ xát công bằng.\n\n"
                "Hệ thống mặt sân Acrylic ngoài trời kẻ chuẩn kích thước Kitchen 2,13m tạo điều kiện tối ưu cho những "
                "pha đôi công Dink kỹ thuật. Bạn hãy hoàn tất đăng ký sớm trên nền tảng SPORTY để giữ suất thi đấu và "
                "nhận lịch tập làm quen sân trước ngày khai mạc."
            ),
        ),
        (
            "event-10",
            "train",
            "Cầu lông",
            "Trải nghiệm thảm PVC Thủ Đức cùng ưu đãi khai trương giảm giá 20%",
            ["Địa điểm: Thủ Đức.", "Ưu đãi khai trương: giảm giá 20%.", "Mặt sân: thảm PVC đạt chuẩn."],
            (
                "Cụm sân cầu lông mới tại khu vực Thủ Đức được đầu tư đồng bộ thảm PVC độ bám cao kết hợp hệ thống đèn "
                "chống chói hai bên biên dọc. Độ đàn hồi của thảm giúp giảm rõ rệt áp lực lên khớp gối và cổ chân trong "
                "những pha bật nhảy đập cầu liên tục.\n\n"
                "Nhân dịp khai trương, cộng đồng lông thủ được áp dụng mức giảm giá 20% cho các lượt đặt sân trải nghiệm "
                "trực tuyến trên SPORTY. Đây là dịp thuận lợi để các hội nhóm cố định khung giờ sinh hoạt tuần mới với chi "
                "phí tiết kiệm."
            ),
        ),
        (
            "event-11",
            "train",
            "Bóng đá",
            "Áp mã SPORTY20 nhanh gọn khi đặt sân bóng đá khung giờ vàng",
            ["Mã ưu đãi: SPORTY20.", "Áp dụng: đặt sân bóng đá khung giờ vàng cuối tuần."],
            (
                "Khung giờ vàng cuối tuần luôn là thời điểm được các đội bóng phong trào ưu tiên săn đón cho những trận "
                "giao hữu rèn sức khỏe. Khi đặt sân trực tuyến qua ứng dụng SPORTY và nhập mã SPORTY20, đội trưởng dễ "
                "dàng hoàn tất giữ sân trong chưa đầy một phút.\n\n"
                "Hệ thống hiển thị minh bạch lịch sân trống theo từng khung giờ giúp cả đội chủ động sắp xếp nhân sự mà "
                "không mất công liên hệ nhiều nơi. Bạn hãy lưu mã SPORTY20 để sử dụng cho lịch bóng đá cuối tuần sắp tới."
            ),
        ),
        (
            "event-12",
            "validation",
            "Thể thao chung",
            "Ngày hội Thể thao Gia đình SPORTY Weekend hoàn toàn miễn phí trải nghiệm",
            ["Sự kiện: Ngày hội Thể thao Gia đình SPORTY Weekend.", "Hoạt động: Bóng rổ 3x3, Pickleball và chạy tiếp sức miễn phí."],
            (
                "Ngày hội Thể thao Gia đình SPORTY Weekend được tổ chức nhằm tạo điểm hẹn vận động cuối tuần cho cả cha "
                "mẹ và trẻ nhỏ. Người tham dự có thể trải nghiệm hoàn toàn miễn phí các khu vực thử thách nhẹ nhàng như "
                "ném rổ 3x3, làm quen vợt Pickleball và chạy tiếp sức ngắn.\n\n"
                "Bầu không khí cởi mở giúp các gia đình tạm rời xa thiết bị điện tử để cùng nhau chia sẻ tiếng cười khỏe "
                "khoắn ngoài trời. Hãy đăng ký trước suất tham dự trên SPORTY để ban tổ chức chuẩn bị chu đáo nước uống "
                "và dụng cụ cho mọi lứa tuổi."
            ),
        ),
        (
            "event-13",
            "train",
            "Cầu lông",
            "Gói Hội viên Định kỳ tiết kiệm 18% cho câu lạc bộ cầu lông tuần 2 buổi",
            ["Ưu đãi hội viên định kỳ: tiết kiệm 18%.", "Lịch gợi ý: cố định 2 buổi tối mỗi tuần."],
            (
                "Duy trì sinh hoạt cố định 2 buổi tối mỗi tuần là cách hiệu quả nhất giúp câu lạc bộ cầu lông giữ vững "
                "quân số và nâng trình đồng đều. Với gói Hội viên Định kỳ trên hệ thống SPORTY, trưởng nhóm được hưởng "
                "mức tiết kiệm 18% chi phí thuê sân so với đặt lẻ từng ngày.\n\n"
                "Lịch sân ưu tiên theo tháng giúp các thành viên an tâm sắp xếp công việc mà không lo mất giờ quen. Đăng "
                "ký trực tuyến một lần cho cả chu kỳ mang lại sự chủ động và tiết kiệm rõ rệt cho toàn hội."
            ),
        ),
        (
            "event-19",
            "train",
            "Tennis",
            "Ưu đãi NIGHT25 giảm 25% khi đặt sân Tennis tối muộn sau 20h00",
            ["Mã ưu đãi: NIGHT25.", "Mức giảm: 25% khung giờ tối muộn sau 20h00 trên sân Tennis Acrylic."],
            (
                "Khung giờ tối muộn sau 20h00 mang lại không khí mát mẻ lý tưởng cho những trận đánh đơn hoặc đánh đôi "
                "Tennis dài trên sân cứng Acrylic ngoài trời. Nhập mã NIGHT25 khi đặt sân trực tuyến trên SPORTY giúp người "
                "chơi nhận ngay mức giảm 25% chi phí khung giờ tối.\n\n"
                "Hệ thống đèn LED phủ sáng đều toàn mặt sân đảm bảo tầm nhìn rõ nét theo từng quỹ đạo bóng topspin. Hãy "
                "chốt khung giờ sau 20h00 cùng bạn đánh cặp để tận hưởng buổi tập nhẹ nhàng, tiết kiệm chi phí."
            ),
        ),
    ]
    for sid, split, sp, h2, facts, body in prose_specs:
        samples.append(
            _make_sample(
                sample_id=sid,
                split=split,
                category_tag="EVENT_PROMO",
                task_kind="section_prose",
                output_format="prose",
                user_prompt=(
                    f"Thể loại: EVENT_PROMO | Môn: {sp} | Mục H2: {h2}\n"
                    f"GROUNDING FACTS:\n{_format_facts_block(facts)}\n"
                    "Viết đoạn giới thiệu sự kiện/ưu đãi mạch lạc (~115-150 từ), giữ chính xác số liệu, phần trăm và mã ưu đãi."
                ),
                assistant_content=body,
                system_prompt=system_prompt,
            )
        )

    nlu_specs = [
        (
            "event-14",
            "train",
            "Giải đấu Pickleball SPORTY Open 2026 mở đăng ký",
            "Pickleball",
            {
                "intent_style": "EVENT_PROMO",
                "clean_focus_keyword": "Giải đấu Pickleball SPORTY Open 2026",
                "suggested_category": "Sự kiện SPORTY",
                "topic_angle": "Thông tin mở đăng ký và điểm nhấn giải Pickleball cộng đồng 2026",
            },
        ),
        (
            "event-15",
            "train",
            "Khai trương cụm sân cầu lông Thủ Đức ưu đãi 20%",
            "Cầu lông",
            {
                "intent_style": "EVENT_PROMO",
                "clean_focus_keyword": "khai trương sân cầu lông Thủ Đức",
                "suggested_category": "Sự kiện SPORTY",
                "topic_angle": "Ưu đãi khai trương giảm giá 20% cụm sân thảm PVC mới tại Thủ Đức",
            },
        ),
        (
            "event-16",
            "train",
            "Nhập mã SPORTY20 giảm giá đặt sân bóng đá cuối tuần",
            "Bóng đá",
            {
                "intent_style": "EVENT_PROMO",
                "clean_focus_keyword": "mã ưu đãi SPORTY20 đặt sân",
                "suggested_category": "Sự kiện SPORTY",
                "topic_angle": "Hướng dẫn dùng voucher SPORTY20 đặt sân bóng đá khung giờ vàng",
            },
        ),
    ]
    for sid, split, raw_p, sp, out_obj in nlu_specs:
        samples.append(
            _make_sample(
                sample_id=sid,
                split=split,
                category_tag="EVENT_PROMO",
                task_kind="nlu_classification_json",
                output_format="json",
                user_prompt=_make_nlu_user_prompt(raw_p, sp),
                assistant_content=json.dumps(out_obj, ensure_ascii=False),
                system_prompt=system_prompt,
            )
        )

    # Full short article JSON promos (event-17 train, event-20 validation)
    samples.append(
        _make_sample(
            sample_id="event-17",
            split="train",
            category_tag="EVENT_PROMO",
            task_kind="full_article_json",
            output_format="json",
            user_prompt=(
                "Thể loại: EVENT_PROMO | Môn: Pickleball | Danh mục: Sự kiện SPORTY | Độ dài: short | Từ khóa SEO: sân Pickleball Quận 2 PKLOPEN20\n"
                "GROUNDING FACTS:\n"
                "- Địa điểm: 4 sân Pickleball ngoài trời có mái che tại Quận 2.\n"
                "- Mã ưu đãi: PKLOPEN20 giảm 20% trong tuần lễ khai trương.\n"
                "Trả về JSON bài viết sự kiện hoàn chỉnh (`title`, `summary_bullets`, `sections` 2 mục, `court_tip`), giữ chuẩn mã PKLOPEN20 và 20%."
            ),
            assistant_content=json.dumps(
                {
                    "title": "Khai trương 4 sân Pickleball mái che Quận 2 ưu đãi mã PKLOPEN20",
                    "summary_bullets": [
                        "Cụm 4 sân Pickleball ngoài trời có mái che tại Quận 2 chính thức đón người chơi từ tuần này.",
                        "Thành viên đặt lịch qua SPORTY được giảm 20% phí thuê sân khi áp dụng mã PKLOPEN20.",
                        "Thiết kế mái che thoáng gió giúp các trận đánh đôi diễn ra trọn vẹn bất chấp nắng mưa thất thường.",
                    ],
                    "sections": [
                        {
                            "heading": "Điểm cộng từ 4 sân Pickleball mái che tại Quận 2",
                            "body": (
                                "Khu vực Quận 2 vừa đón thêm cụm 4 sân Pickleball tiêu chuẩn được trang bị hệ thống mái "
                                "che cao thoáng giúp che nắng gắt ban ngày lẫn cơn mưa chiều bất chợt. Mặt sân Acrylic sơn "
                                "nhám nhiều lớp tạo độ nảy ổn định và bám chân an toàn cho bước chạy ngang.\n\n"
                                "Khoảng cách rộng giữa hai biên sân mang lại không gian di chuyển thoải mái cho cả đánh "
                                "đơn lẫn đánh đôi. Người chơi cũng dễ dàng sử dụng khu vực ghế nghỉ, tủ đồ và nước mát "
                                "ngay cạnh cụm sân."
                            ),
                        },
                        {
                            "heading": "Cách áp dụng mã PKLOPEN20 nhận ưu đãi 20%",
                            "body": (
                                "Trong tuần lễ khai trương, bạn chỉ cần chọn cụm sân Pickleball Quận 2 trên nền tảng "
                                "SPORTY, chọn khung giờ phù hợp và nhập mã PKLOPEN20 để nhận mức giảm 20% trực tiếp. Quy "
                                "trình xác nhận nhanh gọn giúp hội nhóm tiết kiệm đáng kể thời gian.\n\n"
                                "Hãy rủ ngay bạn đánh cặp chốt lịch thử sân mới tuần này để vừa trải nghiệm mặt sân chuẩn "
                                "vừa tận dụng trọn vẹn ưu đãi khai trương."
                            ),
                        },
                    ],
                    "court_tip": "Đừng quên mang theo kính bảo hộ và giày sân cứng có gờ chống lật ngang khi trải nghiệm 4 sân Pickleball mới với mã PKLOPEN20 tại Quận 2.",
                },
                ensure_ascii=False,
            ),
            system_prompt=system_prompt,
        )
    )
    samples.append(
        _make_sample(
            sample_id="event-20",
            split="validation",
            category_tag="EVENT_PROMO",
            task_kind="full_article_json",
            output_format="json",
            user_prompt=(
                "Thể loại: EVENT_PROMO | Môn: Bóng rổ | Danh mục: Sự kiện SPORTY | Độ dài: short | Từ khóa SEO: giao lưu FIBA 3x3 U20HOOPS\n"
                "GROUNDING FACTS:\n"
                "- Sự kiện: Đêm giao lưu Bóng rổ FIBA 3x3 học sinh sinh viên.\n"
                "- Mã ưu đãi đặt sân tập: U20HOOPS giảm 15%.\n"
                "Trả về JSON bài viết hoàn chỉnh (`title`, `summary_bullets`, `sections` 2 mục, `court_tip`), giữ chính xác mã U20HOOPS và 15%."
            ),
            assistant_content=json.dumps(
                {
                    "title": "Đêm giao lưu Bóng rổ FIBA 3x3 sinh viên: Nhập mã U20HOOPS giảm 15%",
                    "summary_bullets": [
                        "Đêm giao lưu Bóng rổ FIBA 3x3 dành riêng cho học sinh, sinh viên tạo sân chơi tốc độ cao cuối tuần.",
                        "Các đội trẻ đặt sân tập dượt trước sự kiện được áp dụng mã U20HOOPS giảm ngay 15% phí sân.",
                        "Mặt sân chuẩn cùng bảng rổ thi đấu giúp bạn trẻ trải nghiệm nhịp trận 12 giây chuyên nghiệp.",
                    ],
                    "sections": [
                        {
                            "heading": "Sức hút nhịp độ nhanh tại Đêm giao lưu FIBA 3x3",
                            "body": (
                                "Đêm giao lưu Bóng rổ FIBA 3x3 thu hút đông đảo đội bóng học sinh, sinh viên nhờ thể thức "
                                "nửa sân gọn gàng và đồng hồ tấn công 12 giây đầy kịch tính. Mỗi pha phối hợp Pick and Roll "
                                "hay tình huống đột phá đều mang lại tiếng reo hò sôi động quanh khán đài.\n\n"
                                "Sự kiện đề cao tinh thần giao lưu học hỏi lành mạnh và cơ hội kết nối giữa các câu lạc bộ "
                                "trường học trong khu vực. Đây là bước đệm quý giá cho những cầu thủ trẻ yêu thích bóng "
                                "rổ hiện đại."
                            ),
                        },
                        {
                            "heading": "Ưu đãi 15% với mã U20HOOPS khi đặt sân tập dượt",
                            "body": (
                                "Nhằm tiếp sức cho các đội chuẩn bị ăn ý trước giờ G, hệ thống SPORTY áp dụng mã U20HOOPS "
                                "giảm 15% phí thuê sân bóng rổ cho nhóm học sinh, sinh viên. Chỉ vài thao tác đặt lịch "
                                "trực tuyến, cả đội đã có ngay khung giờ tập luyện chất lượng.\n\n"
                                "Hãy thống nhất chiến thuật chia đội 3x3 và nhập mã U20HOOPS ngay hôm nay để không bỏ lỡ "
                                "buổi giao hữu cuối tuần đáng nhớ."
                            ),
                        },
                    ],
                    "court_tip": "Trước đêm giao lưu FIBA 3x3, hãy khởi động động cổ chân 10 phút và sử dụng mã U20HOOPS đặt một buổi tập làm quen đồng hồ 12 giây trên SPORTY.",
                },
                ensure_ascii=False,
            ),
            system_prompt=system_prompt,
        )
    )

    return samples


def _build_rewrite_samples(
    entities: Dict[str, Dict[str, Any]],
    chunks: Dict[str, Dict[str, Any]],
    system_prompt: str,
) -> List[Dict[str, Any]]:
    """Build 20 H2_REWRITE samples (16 train / 4 val) across prose & JSON {heading, body} tasks."""
    vn_w_facts = list((entities.get("Đội tuyển nữ Việt Nam") or {}).get("verified_tactical_facts") or [])[:3]
    mu_facts = list((entities.get("Manchester United") or {}).get("verified_tactical_facts") or [])[:3]
    ars_facts = list((entities.get("Arsenal") or {}).get("verified_tactical_facts") or [])[:3]
    dtvn_facts = list((entities.get("Đội tuyển Việt Nam") or {}).get("verified_tactical_facts") or [])[:3]
    u23_facts = list((entities.get("U23 Việt Nam") or {}).get("verified_tactical_facts") or [])[:3]

    pkl_facts = list((chunks.get("pickleball_gear_beginner_paddle_specs") or {}).get("verified_facts") or [])[:2] + list((chunks.get("pickleball_gear_balls_carbon_shoes") or {}).get("verified_facts") or [])[:1]
    nut_facts = list((chunks.get("football_health_nutrition_and_hiit") or {}).get("verified_facts") or [])[:3]
    bad_def_facts = list((chunks.get("badminton_tech_defense_clear_lift") or {}).get("verified_facts") or [])[:2]
    bad_str_facts = list((chunks.get("badminton_gear_string_tension_racket") or {}).get("verified_facts") or [])[:2]
    run_facts = list((chunks.get("general_running_morning_endurance") or {}).get("verified_facts") or [])[:3]
    fair_facts = list((chunks.get("general_fan_culture_fair_play") or {}).get("verified_facts") or [])[:2]
    instep_facts = list((chunks.get("football_tech_instep_finishing") or {}).get("verified_facts") or [])[:2]
    fiba_facts = list((chunks.get("basketball_rule_fiba_3x3_specs") or {}).get("verified_facts") or [])[:2]
    dink_facts = list((chunks.get("pickleball_dink") or entities.get("Dink") or {}).get("verified_tactical_facts") or [])[:2] or ["Đánh Dink trong Pickleball dùng chuyển động đẩy êm từ khớp vai gần vạch Kitchen 2,13m."]
    rec_facts = list((chunks.get("general_active_recovery_mobility") or {}).get("verified_facts") or [])[:2]
    topspin_facts = list((chunks.get("tennis_tech_low_to_high_topspin") or {}).get("verified_facts") or [])[:2]

    specs = [
        (
            "rewrite-01",
            "train",
            "section_rewrite",
            "prose",
            False,
            "Đội tuyển nữ Việt Nam",
            "Bản sắc thi đấu và dấu ấn tạo nên Đội tuyển nữ Việt Nam",
            "Viết giàu cảm xúc và nhấn mạnh tinh thần vượt khó",
            vn_w_facts,
            (
                "Ẩn sau danh xưng Những cô gái kim cương là hành trình bền bỉ vượt qua muôn vàn thử thách về thể hình "
                "lẫn điều kiện thi đấu của Đội tuyển nữ Việt Nam. Mỗi lần bước ra sân chơi lớn từ khu vực đến đấu trường "
                "World Cup nữ, các tuyển thủ luôn chứng tỏ bản lĩnh không chịu khuất phục và ý chí tiến lên bằng tất cả "
                "niềm tự hào màu cờ sắc áo.\n\n"
                "Chính tinh thần vượt khó ấy đã biến sự gắn kết tập thể thành nguồn sức mạnh đặc biệt. Không chỉ chinh "
                "phục trái tim khán giả quê nhà, nghị lực kiên cường của đội tuyển còn thắp sáng ước mơ sân cỏ cho biết "
                "bao nữ cầu thủ trẻ trên khắp mọi miền đất nước."
            ),
        ),
        (
            "rewrite-02",
            "train",
            "section_rewrite",
            "prose",
            False,
            "Manchester United",
            "Khởi nguồn, truyền thống và di sản đặc trưng của Manchester United",
            "Rút gọn súc tích dưới 110 từ, giữ đúng Old Trafford và học viện Carrington",
            mu_facts,
            (
                "Sân nhà huyền thoại Old Trafford từ lâu đã trở thành biểu tượng cho bản sắc tấn công giàu cảm xúc "
                "của Manchester United. Giữa bầu không khí cuồng nhiệt tại Nhà hát của những giấc mơ, biệt danh Quỷ đỏ "
                "được tôi luyện qua tinh thần chiến đấu bền bỉ đến phút cuối.\n\n"
                "Song hành cùng di sản ấy là học viện Carrington, cái nôi gìn giữ niềm tin vào lớp cầu thủ kế cận và "
                "tạo nên sợi dây gắn kết bền chặt giữa câu lạc bộ với hàng triệu người hâm mộ."
            ),
        ),
        (
            "rewrite-03",
            "validation",
            "section_rewrite",
            "prose",
            False,
            "Phong trào thể thao học đường tại Việt Nam hiện nay (freeform_mode=True)",
            "Động lực phát triển từ môi trường học đường",
            "Bổ sung ví dụ gần gũi về giải giao hữu liên lớp và tránh thuật ngữ pressing",
            ["Bám sát trực tiếp yêu cầu bài viết, giữ giọng văn tự nhiên."],
            (
                "Sức sống của thể thao học đường hiện nay dễ dàng bắt gặp qua những giải giao hữu bóng rổ, bóng đá "
                "hay cầu lông liên lớp sôi nổi vào mỗi dịp cuối tuần. Dù quy mô giản dị ngay trong khuôn viên trường, "
                "tiếng reo hò từ bạn bè cùng khối luôn tiếp thêm động lực lớn lao cho các vận động viên trẻ.\n\n"
                "Chính những sân chơi gần gũi này giúp học sinh rèn sự tự tin, học cách chia sẻ trách nhiệm tập thể "
                "và duy trì thói quen vận động lành mạnh song hành cùng việc học."
            ),
        ),
        (
            "rewrite-04",
            "train",
            "rewrite_json",
            "json",
            False,
            "Bảo quản vợt Pickleball đúng cách",
            "Cách giữ độ bền bề mặt vợt và lõi tổ ong",
            "Phân tích chuyên sâu cơ chế bảo vệ mặt sợi carbon thô T700 và lõi 16mm",
            pkl_facts,
            json.dumps(
                {
                    "heading": "Bảo vệ mặt sợi Carbon T700 và lõi tổ ong 16mm đúng kỹ thuật",
                    "body": (
                        "Bề mặt sợi Carbon thô T700 tạo xoáy hiệu quả nhờ cấu trúc nhám tự nhiên trên lớp sợi bề mặt. Sau "
                        "mỗi buổi đánh ngoài trời, người chơi nên dùng khăn sợi mềm lau khô nhẹ bụi sân bám ở vùng điểm ngọt "
                        "thay vì dùng hóa chất tẩy mạnh dễ làm trơ độ nhám.\n\n"
                        "Đối với phần lõi tổ ong Polymer Honeycomb dày 16mm, nhiệt độ cao trong cốp xe đóng kín có thể làm "
                        "suy giảm độ liên kết keo viền và thay đổi độ nảy pop ổn định. Cất vợt trong bao cách nhiệt ở nơi "
                        "thoáng mát giúp giữ nguyên cảm giác bóng êm tay lâu dài."
                    ),
                },
                ensure_ascii=False,
            ),
        ),
        (
            "rewrite-05",
            "train",
            "rewrite_json",
            "json",
            False,
            "Dinh dưỡng trước và sau khi đá bóng phủi buổi tối",
            "Chế độ ăn nhẹ và bù nước khi chơi bóng tối",
            "Thêm ví dụ thực tế món ăn nhẹ dễ mua trước 19h và cách uống điện giải",
            nut_facts,
            json.dumps(
                {
                    "heading": "Thực đơn ăn nhẹ trước 19h và cách bù điện giải trên sân tối",
                    "body": (
                        "Nếu trận đá bóng phủi bắt đầu lúc 19h30, bạn có thể ăn nhẹ vào khoảng 18h00 một quả chuối chín, "
                        "hộp yến mạch nhỏ hoặc lát bánh mì nguyên cám ít dầu mỡ. Lượng tinh bột hấp thu vừa này giúp dạ "
                        "dày tiêu hóa êm trước giờ chạy chỗ mà không gây xóc hông.\n\n"
                        "Bên đường biên, hãy chuẩn bị chai nước điện giải pha sẵn và nhấp từng ngụm 150–200ml sau mỗi "
                        "15–20 phút ra sân. Bổ sung đều natri cùng kali giúp đôi chân giữ nhịp bền bỉ tới hết trận đấu tối."
                    ),
                },
                ensure_ascii=False,
            ),
        ),
        (
            "rewrite-06",
            "train",
            "rewrite_json",
            "json",
            False,
            "Làm sao cải thiện cú đánh trái tay trong cầu lông",
            "Kỹ thuật xử lý cầu trái tay ổn định",
            "Rút gọn súc tích dưới 110 từ, nhấn mạnh kiểu cầm thumb grip và bước đệm chasse",
            bad_def_facts,
            json.dumps(
                {
                    "heading": "Cải thiện cú đánh trái tay với kiểu cầm Thumb Grip và bước Chasse",
                    "body": (
                        "Để cú đánh trái tay thoát lực gọn gàng, hãy xoay sẵn sang kiểu cầm thumb grip với ngón cái tỳ "
                        "vào cạnh vát rộng cán vợt. Điểm tựa này tạo đòn bẩy cổ tay tự nhiên ngay khi cần đẩy cầu sâu.\n\n"
                        "Kết hợp bước đệm chasse giữ thăng bằng để kịp đón cầu hơi chếch trước thân người, tránh với đánh "
                        "muộn sau lưng làm hỏng quỹ đạo cầu."
                    ),
                },
                ensure_ascii=False,
            ),
        ),
        (
            "rewrite-07",
            "validation",
            "rewrite_json",
            "json",
            False,
            "Arsenal mùa giải 2026/27",
            "Kỳ vọng hướng tới mùa giải mới",
            "Viết giàu cảm xúc hơn về bản sắc Highbury - Emirates và kỳ vọng mùa giải 2026/27",
            ars_facts,
            json.dumps(
                {
                    "heading": "Từ ký ức Highbury tới khát vọng Emirates mùa giải 2026/27",
                    "body": (
                        "Mỗi cuối tuần dưới ánh đèn sân Emirates, tinh thần bóng đá đẹp từ mái nhà Highbury xưa lại ngân "
                        "vang qua từng pha ban bật mượt mà của các Pháo thủ. Niềm tin vào lớp cầu thủ kỹ thuật và tinh thần "
                        "đồng đội luôn khiến người hâm mộ Bắc London tự hào.\n\n"
                        "Hướng về mùa giải 2026/27, khát khao chinh phục hòa cùng bản lĩnh tích lũy qua nhiều mùa cạnh tranh "
                        "đỉnh cao tiếp thêm sức mạnh cho Arsenal. Cổ động viên chờ đợi một chặng đường quả cảm và giàu "
                        "cảm xúc từ tập thể áo đỏ trắng."
                    ),
                },
                ensure_ascii=False,
            ),
        ),
        (
            "rewrite-08",
            "train",
            "section_rewrite",
            "prose",
            False,
            "Lịch sử môn cầu lông thế giới",
            "Những cột mốc hình thành cầu lông hiện đại",
            "Thêm ví dụ cụ thể về hai bước ngoặt Poona và Olympic Barcelona 1992",
            ["Cầu lông có tiền thân Poona tại Ấn Độ thế kỷ 19 và trở thành môn Olympic chính thức năm 1992."],
            (
                "Hành trình định hình bộ môn cầu lông hiện đại ghi dấu rõ nét qua bước ngoặt Poona tại Ấn Độ vào thế kỷ "
                "XIX, nơi thể thức đánh qua lưới được các sĩ quan Anh tiếp thu rồi đưa về quê hương hệ thống hóa luật "
                "chơi. Từ một trò chơi giải trí trong khuôn viên quý tộc, các quy chuẩn kích thước sân và tính điểm dần "
                "thống nhất để mở rộng sang châu Âu lẫn châu Á.\n\n"
                "Đỉnh cao lan tỏa toàn cầu được khẳng định tại kỳ Olympic Barcelona năm 1992 khi cầu lông lần đầu góp "
                "mặt chính thức với đầy đủ bộ huy chương. Khoảnh khắc ấy mở ra kỷ nguyên phát triển bùng nổ cho nhiều "
                "giải đấu truyền thống của BWF trên toàn thế giới."
            ),
        ),
        (
            "rewrite-09",
            "train",
            "section_rewrite",
            "prose",
            False,
            "Chạy bộ buổi sáng",
            "Duy trì thói quen dậy sớm chạy bộ",
            "Viết gần gũi, dễ đọc cho người mới bắt đầu tập thói quen dậy sớm",
            run_facts,
            (
                "Với người mới làm quen việc dậy sớm, bí quyết nằm ở sự nhẹ nhàng ngay từ tối hôm trước khi đặt sẵn "
                "giày chạy cạnh cửa và chọn mục tiêu khiêm tốn. Chỉ cần 5–7 phút đi bộ nhanh khởi động cổ chân và đầu "
                "gối lúc bình minh, cơ thể sẽ từ từ tỉnh táo theo nhịp bước tự nhiên.\n\n"
                "Đừng ép bản thân chạy quá nhanh trong tuần đầu tiên; hãy giữ nhịp thở êm để vừa chạy vừa cảm nhận không "
                "khí trong lành buổi sáng. Khi buổi tập kết thúc bằng 3–5 phút đi bộ thả lỏng, cảm giác sảng khoái sẽ "
                "khiến bạn háo hức xỏ giày vào ngày hôm sau."
            ),
        ),
        (
            "rewrite-10",
            "train",
            "rewrite_json",
            "json",
            False,
            "Đội tuyển Việt Nam 2027",
            "Triển vọng chu kỳ hướng tới năm 2027",
            "Giữ nguyên tên Đội tuyển Việt Nam 2027, bỏ cụm rập khuôn và tăng nhịp văn trang trọng",
            dtvn_facts,
            json.dumps(
                {
                    "heading": "Đội tuyển Việt Nam 2027 trước vận hội làm mới lực lượng",
                    "body": (
                        "Chu kỳ hướng tới năm 2027 mở ra giai đoạn chuyển giao giàu ý nghĩa cho Đội tuyển Việt Nam trong mục "
                        "tiêu khẳng định vị thế khu vực và châu lục. Sự giao thoa giữa kinh nghiệm điềm tĩnh của nhóm cầu thủ "
                        "trụ cột cùng nguồn năng lượng mới từ lớp tuyển thủ kế cận tạo nên điểm tựa vững chắc.\n\n"
                        "Mỗi đợt hội quân là bước chuẩn bị nghiêm túc nhằm rèn giũa bản sắc tập thể và khát vọng cống hiến. "
                        "Đằng sau hành trình ấy luôn có sự dõi theo và đồng hành bền bỉ của hàng triệu người hâm mộ cả nước."
                    ),
                },
                ensure_ascii=False,
            ),
        ),
        (
            "rewrite-11",
            "train",
            "section_rewrite",
            "prose",
            False,
            "Bảo quản vợt cầu lông đúng cách",
            "Bảo vệ khung vợt trước thời tiết và cước đứt",
            "Thêm lưu ý thực tế khi trời nồm ẩm và cách giữ mức căng 9.0–11.5 kg",
            bad_str_facts,
            (
                "Vào những ngày thời tiết nồm ẩm hoặc mưa nhiều, hơi ẩm dễ thấm vào phần cán gỗ và khiến quấn cán nhanh "
                "trơn trượt khi cầm vợt cầu lông. Người chơi nên đặt một gói hút ẩm nhỏ trong ngăn túi đựng vợt và tháo "
                "thay lớp quấn cán định kỳ để bảo vệ độ khô ráo tự nhiên.\n\n"
                "Bên cạnh đó, việc giữ mức căng cước phù hợp thể trạng khoảng 9.0–11.5 kg giúp khung vợt 4U phân bổ áp lực "
                "cân bằng khi thực hiện các pha đập cầu mạnh. Nếu không may đứt dây giữa buổi tập, hãy cắt cước đối xứng "
                "ngay thay vì giữ dây lệch lực quá lâu."
            ),
        ),
        (
            "rewrite-12",
            "validation",
            "rewrite_json",
            "json",
            True,
            "Liverpool 2-1 Chelsea",
            "Diễn biến bàn thắng trận Liverpool vs Chelsea",
            "Chuyển toàn bộ sang thì quá khứ hoàn thành, lồng mượt mốc 29', 48', 51' không liệt kê khô khan",
            ["Tỷ số chung cuộc: Liverpool 2-1 Chelsea.", "Mốc bàn thắng: Salah 29', Jackson 48', Jones 51'.", "Chelsea cầm bóng 57%."],
            json.dumps(
                {
                    "heading": "Khoảnh khắc định đoạt tại Anfield qua các mốc phút 29', 48' và 51'",
                    "body": (
                        "Dù Chelsea nhập cuộc với tỷ lệ kiểm soát bóng 57%, Liverpool vẫn biết cách tạo khác biệt từ tốc độ "
                        "tấn công trực diện. Bước ngoặt mở ra ở phút 29' khi Salah tận dụng thành công cơ hội để đưa đội "
                        "chủ nhà vượt lên dẫn trước 1-0.\n\n"
                        "Ngay đầu hiệp hai, Chelsea nỗ lực vùng lên và kịp san bằng cách biệt nhờ pha lập công của Jackson "
                        "ở phút 48'. Tuy nhiên, niềm vui của đội khách chỉ kéo dài ngắn ngủi trước khi Jones dứt điểm chuẩn "
                        "xác ở phút 51', ấn định thắng lợi 2-1 cho Liverpool."
                    ),
                },
                ensure_ascii=False,
            ),
        ),
        (
            "rewrite-13",
            "train",
            "section_rewrite",
            "prose",
            False,
            "Văn hóa Fair-Play",
            "Giá trị ứng xử đẹp trong thể thao phong trào",
            "Nhấn mạnh tinh thần tôn trọng trọng tài và nụ cười sau trận đấu phong trào",
            fair_facts,
            (
                "Ở những giải phong trào cuối tuần, vẻ đẹp lớn nhất không chỉ nằm ở bàn thắng đẹp mắt mà còn hiện hữu "
                "qua thái độ tôn trọng các quyết định của trọng tài trên sân. Một lời nhắc đồng đội giữ bình tĩnh hay "
                "cái gật đầu thừa nhận lỗi hợp lệ giúp bầu không khí tranh tài luôn văn minh.\n\n"
                "Khi tiếng còi kết thúc vang lên, nụ cười bắt tay thân thiện giữa hai đội biến mọi căng thẳng trước đó "
                "thành kỷ niệm đáng mến. Chính nét văn hóa Fair-Play dung dị ấy giữ chân người chơi gắn bó dài lâu cùng "
                "cộng đồng."
            ),
        ),
        (
            "rewrite-14",
            "train",
            "rewrite_json",
            "json",
            False,
            "Kỹ thuật sút mu bàn chân",
            "Đặt chân trụ và khóa cổ chân chuẩn",
            "Phân tích chuyên sâu vị trí chân trụ 15–20cm và khóa cổ chân khi tiếp xúc bóng",
            instep_facts,
            json.dumps(
                {
                    "heading": "Điểm tựa chân trụ 15–20cm và kỹ thuật khóa chặt cổ chân",
                    "body": (
                        "Chất lượng cú sút mu bàn chân phụ thuộc trước hết vào khoảng cách chân trụ ngang tâm bóng, lý tưởng "
                        "khoảng 15–20cm. Đặt quá sát sẽ khiến hông bị kẹt góc vung chân, còn đặt quá xa làm thân người ngả "
                        "lệch và giảm lực truyền thẳng về mục tiêu.\n\n"
                        "Song song với mũi chân trụ hướng chuẩn đích, người tập cần duỗi mu và khóa cứng khớp cổ chân ngay "
                        "trước khoảnh khắc va chạm bóng. Cổ chân vững tạo mặt tiếp xúc ổn định để bóng đi căng và chuẩn xác."
                    ),
                },
                ensure_ascii=False,
            ),
        ),
        (
            "rewrite-15",
            "train",
            "section_rewrite",
            "prose",
            False,
            "Luật bóng rổ 3x3 FIBA",
            "Quy tắc thời gian và cách phân định thắng thua 3x3",
            "Rút gọn súc tích dưới 95 từ tập trung vào shot clock 12 giây và mốc 21 điểm",
            fiba_facts,
            (
                "Chuẩn FIBA 3x3 áp dụng thể thức một hiệp đấu duy nhất kéo dài 10 phút trên nửa sân, hoặc kết thúc ngay "
                "nếu có đội chạm mốc 21 điểm trước hết giờ. Quy tắc mỗi lượt tấn công chỉ có 12 giây shot clock khiến "
                "nhịp luân chuyển bóng diễn ra dồn dập liên tục.\n\n"
                "Sau mỗi pha đổi quyền, đội tấn công phải đưa bóng ra ngoài vạch 2 điểm trước khi triển khai bài đánh "
                "mới để bảo đảm tính hợp lệ."
            ),
        ),
        (
            "rewrite-16",
            "train",
            "rewrite_json",
            "json",
            False,
            "Kỹ thuật đánh Dink Pickleball",
            "Làm chủ động tác đẩy bóng gần lưới",
            "Sửa tiêu đề H2 gọn dưới 55 ký tự và nhấn mạnh chuyển động đẩy từ khớp vai",
            dink_facts,
            json.dumps(
                {
                    "heading": "Đẩy Dink mượt từ khớp vai sát vạch Kitchen 2,13m",
                    "body": (
                        "Khi đứng đối đầu sát vạch Non-Volley Zone 2,13m, lỗi phổ biến khiến bóng rúc lưới hoặc văng bổng là "
                        "thói quen vẩy cổ tay quá đột ngột. Người chơi cần cố định mặt vợt nhẹ nhàng và tạo lực đẩy êm hoàn "
                        "toàn từ khớp vai.\n\n"
                        "Hạ thấp trọng tâm bằng cách khuỵu nhẹ hai gối giúp bạn đọc điểm nảy của bóng ổn định hơn và giữ "
                        "cú Dink đi sát mép lưới an toàn."
                    ),
                },
                ensure_ascii=False,
            ),
        ),
        (
            "rewrite-17",
            "train",
            "section_rewrite",
            "prose",
            False,
            "Phục hồi chủ động",
            "Lịch nghỉ ngơi xen kẽ buổi tập cường độ cao",
            "Bổ sung gợi ý thực tế 15 phút đi bộ thả lỏng và ngủ 7–8 giờ mỗi đêm",
            rec_facts,
            (
                "Thay vì tập nặng liên tiếp suốt cả tuần khiến gân cơ dễ quá tải, bạn nên bố trí xen kẽ các buổi phục "
                "hồi chủ động nhẹ nhàng. Chỉ khoảng 15 phút đi bộ thả lỏng ở công viên kết hợp giãn cơ cổ chân, đùi sau "
                "đã giúp tăng tuần hoàn máu và xua tan cảm giác căng cứng.\n\n"
                "Kết hợp thói quen đi ngủ đúng giờ để đạt đủ 7–8 giờ ngủ sâu mỗi đêm sẽ hỗ trợ quá trình tái tạo mô cơ "
                "tự nhiên. Sự cân bằng ấy giúp cơ thể bước vào buổi chơi kế tiếp với trạng thái sung sức và minh mẫn."
            ),
        ),
        (
            "rewrite-18",
            "validation",
            "section_rewrite",
            "prose",
            False,
            "U23 Việt Nam",
            "Khát vọng và bản lĩnh của lứa tuyển thủ U23",
            "Viết sôi nổi, tự hào về sức trẻ và tránh lặp từ SEA Games quá 2 lần",
            u23_facts,
            (
                "Sức hấp dẫn lớn nhất mỗi khi U23 Việt Nam ra sân nằm ở tinh thần thi đấu máu lửa và khát khao chứng tỏ "
                "giá trị của lớp cầu thủ trẻ. Không ngần ngại thử thách, từng gương mặt mới luôn bước vào cuộc đua với "
                "nguồn năng lượng dồi dào và sự gắn kết đáng khen giữa các tuyến.\n\n"
                "Qua những chiến dịch khu vực như SEA Games hay các sân chơi trẻ châu lục, bản lĩnh trận mạc của thế hệ "
                "kế cận ngày càng được tôi luyện vững vàng. Sự cổ vũ cuồng nhiệt từ người hâm mộ quê nhà tiếp thêm niềm "
                "tin để lứa trẻ tự tin vươn xa."
            ),
        ),
        (
            "rewrite-19",
            "train",
            "rewrite_json",
            "json",
            False,
            "Giải đấu Pickleball SPORTY Open 2026",
            "Thông tin giải thưởng và đăng ký tham dự",
            "Nhấn mạnh rõ tổng giải thưởng 15 triệu đồng và lời mời đăng ký lịch sự, không clickbait",
            ["Giải đấu: Pickleball SPORTY Open 2026.", "Tổng giải thưởng: 15 triệu đồng."],
            json.dumps(
                {
                    "heading": "Cơ cấu giải thưởng 15 triệu đồng và cách đăng ký tham dự",
                    "body": (
                        "Ban tổ chức Pickleball SPORTY Open 2026 công bố tổng giá trị giải thưởng 15 triệu đồng dành cho các "
                        "cặp đôi xuất sắc ở từng hạng đấu phong trào. Cách phân bảng minh bạch tạo cơ hội cọ xát công bằng "
                        "và giàu hào hứng cho mọi thành viên tham gia.\n\n"
                        "Người chơi có thể rủ bạn đánh cặp hoàn tất đăng ký trực tuyến trên ứng dụng SPORTY ngay trong tuần "
                        "này để giữ suất sớm và chủ động lên lịch tập làm quen mặt sân."
                    ),
                },
                ensure_ascii=False,
            ),
        ),
        (
            "rewrite-20",
            "train",
            "section_rewrite",
            "prose",
            False,
            "Tennis Topspin baseline",
            "Quỹ đạo vung vợt tạo xoáy thuận ổn định",
            "Rút gọn thành 2 đoạn súc tích giải thích quỹ đạo từ thấp lên cao",
            topspin_facts,
            (
                "Kỹ thuật Topspin hiện đại tạo độ xoáy thuận nhờ quỹ đạo vung vợt từ thấp lên cao, hạ đầu vợt thấp hơn "
                "bóng khoảng 20–30cm rồi chải mượt qua vai đối diện. Độ xoáy giúp bóng vượt lưới có biên độ an toàn "
                "rồi chúi nhanh xuống sát vạch baseline đối phương.\n\n"
                "Để đường bóng ổn định suốt trận đấu, người chơi cần xoay vai chuẩn bị sớm và giữ điểm tiếp xúc nằm phía "
                "trước thân người."
            ),
        ),
    ]

    samples: List[Dict[str, Any]] = []
    for sid, split, tkind, fmt, allow_sc, topic, h2, instr, facts, out in specs:
        sc_note = "allow_score_claims=True" if allow_sc else "allow_score_claims=False"
        no_fab = (
            "Giữ chuẩn tỷ số và mốc phút từ nguồn."
            if allow_sc
            else "Không bịa tỷ số hoặc năm giả định."
        )
        out_hint = (
            'Chỉ trả về DUY NHẤT JSON {"heading", "body"} hoàn chỉnh.'
            if fmt == "json"
            else "Chỉ xuất đoạn văn đã chỉnh sửa (~100-160 từ), không thêm tiêu đề H2."
        )
        user_msg = (
            "Chỉnh sửa một mục H2 theo YÊU CẦU CHỈNH SỬA TRỰC TIẾP TỪ BIÊN TẬP VIÊN:\n"
            f"- Chủ đề: {topic} | Mục H2: {h2}\n"
            f"- YÊU CẦU CHỈNH SỬA TRỰC TIẾP TỪ BIÊN TẬP VIÊN: {instr}\n"
            f"- GROUNDING FACTS ({sc_note}):\n{_format_facts_block(facts)}\n"
            f"{out_hint} {no_fab}"
        )
        samples.append(
            _make_sample(
                sample_id=sid,
                split=split,
                category_tag="H2_REWRITE",
                task_kind=tkind,
                output_format=fmt,
                allow_score_claims=allow_sc,
                user_prompt=user_msg,
                assistant_content=out,
                system_prompt=system_prompt,
            )
        )
    return samples


def _build_freeform_samples(system_prompt: str) -> List[Dict[str, Any]]:
    """Build 20 FREEFORM_MODE samples (16 train / 4 val) with 0 background RAG & 0 promo/drills."""
    outline_specs = [
        (
            "freeform-01",
            "train",
            "Phong trào thể thao học đường tại Việt Nam hiện nay",
            "Phong trào thể thao học đường",
            "Góc nhìn giáo dục & Tuổi trẻ",
            "standard",
            "Phong trào thể thao học đường tại Việt Nam hiện nay: Sức bật mới",
            [
                "Phong trào thể thao học đường tại Việt Nam đang phát triển sôi nổi qua nhiều giải đấu liên trường giàu tính gắn kết.",
                "Các hoạt động rèn luyện thể chất giúp học sinh, sinh viên cân bằng áp lực học tập và bồi dưỡng tinh thần đồng đội.",
                "Sự đầu tư sân chơi lành mạnh và đồng hành từ nhà trường tạo nền tảng bền vững cho thế hệ trẻ năng động.",
            ],
            [
                "Bức tranh phong trào thể thao học đường tại Việt Nam trong nhịp sống hiện đại",
                "Vai trò của giải đấu học sinh, sinh viên trong việc bồi dưỡng tinh thần tập thể",
                "Bài toán cân bằng thời khóa biểu học tập và thói quen vận động khoa học",
                "Triển vọng lan tỏa văn hóa thể thao lành mạnh từ giảng đường ra cộng đồng",
            ],
            "Học sinh, sinh viên nên duy trì tối thiểu 2–3 buổi vận động vừa sức mỗi tuần và khởi động đầy đủ trước giờ thi đấu để phát triển thể chất an toàn.",
        ),
        (
            "freeform-04",
            "train",
            "Vì sao các môn thể thao dùng vợt như cầu lông và pickleball thu hút dân văn phòng",
            "thể thao dùng vợt cho dân văn phòng",
            "Xu hướng cộng đồng",
            "standard",
            "Vì sao cầu lông và pickleball thu hút giới văn phòng hiện đại",
            [
                "Nhịp chơi linh hoạt theo nhóm 2–4 người giúp các môn thể thao dùng vợt dễ sắp xếp sau giờ làm việc.",
                "Khả năng rèn phản xạ nhanh, tiêu hao năng lượng hiệu quả nhưng vẫn đảm bảo tính giao tiếp vui vẻ.",
                "Chi phí làm quen vừa phải cùng sự đa dạng trình độ giúp dân văn phòng nhanh chóng tìm được bạn đồng hành.",
            ],
            [
                "Sức hút từ mô hình nhóm nhỏ dễ ghép kèo sau giờ tan sở",
                "Lợi ích giải tỏa mỏi vai gáy và cải thiện phản xạ cho người ngồi văn phòng",
                "Tính thân thiện giúp người mới sớm hòa nhập cùng đồng nghiệp trên sân",
                "Bí quyết sắp xếp lịch chơi đều đặn giữ sức khỏe bền vững suốt tuần",
            ],
            "Dành 10 phút khởi động cổ tay, khớp vai và lưng dưới trước khi cầm vợt sau cả ngày ngồi máy tính sẽ giúp dân văn phòng chơi thể thao êm ái hơn.",
        ),
        (
            "freeform-05",
            "train",
            "Văn hóa xem bóng đá cuối tuần của cộng đồng người hâm mộ Việt Nam",
            "văn hóa xem bóng đá cuối tuần",
            "Câu chuyện cộng đồng",
            "standard",
            "Văn hóa xem bóng đá cuối tuần: Điểm hẹn cảm xúc của người hâm mộ Việt",
            [
                "Không khí cổ vũ bóng đá cuối tuần từ quán cà phê tới góc phố tạo nên bản sắc gắn kết đặc trưng.",
                "Niềm vui bàn luận chuyên môn nhẹ nhàng giúp bạn bè xích lại gần nhau sau một tuần làm việc bận rộn.",
                "Lứa khán giả trẻ mang tới góc nhìn hiện đại, văn minh và tình yêu bóng đá đầy trách nhiệm.",
            ],
            [
                "Nhịp cảm xúc quen thuộc mỗi tối thứ Bảy và Chủ nhật của tín đồ túc cầu",
                "Khi trái bóng tròn kết nối nhiều thế hệ từ cha con tới nhóm bạn thân",
                "Sự lên ngôi của thái độ cổ vũ văn minh, tôn trọng cái đẹp trên sân cỏ",
                "Giữ lửa đam mê bóng đá song hành cùng nhịp sinh hoạt điều độ",
            ],
            "Dù theo dõi trận cầu muộn cuối tuần, hãy sắp xếp nghỉ ngơi hợp lý và giữ sự tôn trọng lẫn nhau trong mọi cuộc bình luận cùng bạn bè.",
        ),
        (
            "freeform-06",
            "train",
            "Vai trò của thể thao cộng đồng trong việc xây dựng lối sống cân bằng cho người trẻ",
            "thể thao cộng đồng và lối sống cân bằng",
            "Góc nhìn lối sống",
            "standard",
            "Thể thao cộng đồng: Chìa khóa cân bằng cuộc sống cho người trẻ",
            [
                "Tham gia câu lạc bộ thể thao địa phương giúp người trẻ xây dựng mạng lưới bạn bè lành mạnh ngoài mạng xã hội.",
                "Lịch sinh hoạt vận động cố định rèn thói quen kỷ luật và quản lý thời gian khoa học hơn.",
                "Năng lượng tích cực từ vận động giúp giảm cảm giác cô lập và nuôi dưỡng tinh thần lạc quan.",
            ],
            [
                "Khi thể thao cộng đồng trở thành cầu nối giao tiếp chân thực ngoài đời thực",
                "Tác động của thói quen vận động tới năng suất học tập và tinh thần làm việc",
                "Văn hóa sẻ chia, khích lệ lẫn nhau trong các nhóm chạy và đội bóng phong trào",
                "Cách duy trì niềm vui giản dị mà bền lâu từ mỗi buổi gặp gỡ trên sân",
            ],
            "Hãy bắt đầu bằng việc tham gia một nhóm vận động nhỏ gần nhà để biến thể thao thành thói quen thư giãn tự nhiên mỗi tuần.",
        ),
        (
            "freeform-07",
            "validation",
            "Những thay đổi tích cực khi duy trì thói quen chạy bộ buổi sáng 30 ngày",
            "thói quen chạy bộ buổi sáng 30 ngày",
            "Trải nghiệm & Sức bền",
            "standard",
            "30 ngày chạy bộ buổi sáng: Những thay đổi tích cực dễ cảm nhận nhất",
            [
                "Tuần đầu tập trung làm quen nhịp dậy sớm và đi bộ xen chạy nhẹ giúp cơ khớp thích nghi êm ái.",
                "Từ tuần thứ hai trở đi, giấc ngủ sâu hơn và tinh thần buổi sáng trở nên minh mẫn rõ rệt.",
                "Hoàn thành cột mốc 30 ngày tạo ra sự tự tin lớn để mở rộng sang những thói quen sống khỏe khác.",
            ],
            [
                "Giai đoạn vượt qua sức ỳ buổi sáng trong bảy ngày đầu tiên",
                "Sự chuyển biến tích cực của nhịp thở, tim mạch và chất lượng giấc ngủ",
                "Bài học về tính kiên trì và lắng nghe tín hiệu cơ thể qua từng bước chạy",
                "Duy trì động lực lâu dài sau khi chạm cột mốc 30 ngày đầu tiên",
            ],
            "Trong hành trình 30 ngày chạy bộ buổi sáng, đừng đặt nặng tốc độ; hãy ưu tiên sự đều đặn và nghỉ xen kẽ 1–2 ngày phục hồi mỗi tuần.",
        ),
        (
            "freeform-08",
            "train",
            "Nghệ thuật phối hợp đồng đội và sự ăn ý trong thể thao tập thể",
            "phối hợp đồng đội trong thể thao",
            "Tinh thần tập thể",
            "standard",
            "Nghệ thuật phối hợp đồng đội: Sức mạnh từ sự thấu hiểu trên sân",
            [
                "Một tập thể mạnh không chỉ sở hữu cá nhân nổi trội mà cần khả năng lắng nghe và hỗ trợ đúng lúc.",
                "Giao tiếp ngắn gọn bằng ánh mắt, cử chỉ và lời động viên tích cực giúp giữ nhịp ăn ý ổn định.",
                "Tinh thần sẵn sàng bọc lót cho đồng đội khi mắc sai sót tạo nên niềm tin vững chắc suốt cuộc chơi.",
            ],
            [
                "Vì sao sự ăn ý giữa các thành viên quan trọng hơn nỗ lực đơn lẻ",
                "Vai trò của giao tiếp tích cực và lắng nghe trên sân đấu",
                "Cách sẻ chia trách nhiệm giúp tập thể vượt qua thời khắc khó khăn",
                "Bài học tinh thần đồng đội ứng dụng tự nhiên vào công việc và cuộc sống",
            ],
            "Sự khích lệ đúng lúc khi đồng đội vừa xử lý hỏng một pha bóng sẽ giúp cả tập thể nhanh chóng lấy lại tâm lý tự tin.",
        ),
        (
            "freeform-09",
            "train",
            "Cách giữ lửa đam mê thể thao khi lịch học tập và làm việc bận rộn",
            "giữ lửa đam mê thể thao khi bận rộn",
            "Cân bằng thời gian",
            "short",
            "Cách giữ lửa đam mê thể thao giữa lịch làm việc bận rộn",
            [
                "Chia nhỏ mục tiêu vận động thành 30–45 phút chất lượng giúp bạn dễ duy trì trong ngày cao điểm.",
                "Chuẩn bị sẵn túi đồ thể thao từ tối hôm trước giảm bớt rào cản trì hoãn khi vừa tan làm.",
                "Ghi nhận niềm vui sau mỗi buổi tập giữ động lực tự nhiên thay vì áp lực thành tích.",
            ],
            [
                "Vượt qua tâm lý cầu toàn khi quỹ thời gian trong ngày hạn hẹp",
                "Những mẹo sắp xếp lịch vận động linh hoạt sáng sớm hoặc buổi tối",
                "Nuôi dưỡng cảm hứng bền bỉ từ những chuyển biến nhỏ mỗi tuần",
            ],
            "Duy trì 30 phút vận động đều đặn hai buổi trong tuần bận rộn vẫn tốt hơn nhiều so với việc bỏ hẳn rồi tập dồn quá sức.",
        ),
        (
            "freeform-17",
            "train",
            "Lắng nghe cơ thể để tìm thấy niềm vui vận động lâu dài ở tuổi trung niên",
            "vận động lâu dài ở tuổi trung niên",
            "Sức khỏe bền vững",
            "standard",
            "Vận động ở tuổi trung niên: Chậm rãi, an toàn và tràn đầy niềm vui",
            [
                "Ưu tiên khởi động kỹ và tăng cường độ từng bước giúp hệ khớp tuổi trung niên thích nghi an toàn.",
                "Lựa chọn nhịp chơi vừa sức kết hợp đi bộ, cầu lông nhẹ hoặc giãn cơ duy trì độ dẻo dai bền bỉ.",
                "Tôn trọng tín hiệu nghỉ ngơi giúp niềm vui vận động đồng hành dài lâu qua nhiều năm tháng.",
            ],
            [
                "Vì sao nhịp độ vận động cần thay đổi khôn ngoan theo từng độ tuổi",
                "Thói quen làm nóng khớp và phục hồi giúp bảo vệ gân dây chằng",
                "Niềm vui giao lưu bạn bè giúp tuổi trung niên thêm lạc quan, yêu đời",
                "Xây dựng lịch rèn sức khỏe hài hòa giữa vận động và giấc ngủ sâu",
            ],
            "Ở tuổi trung niên, hãy coi việc khởi động kỹ 10 phút và dừng lại đúng lúc khi thấy khớp nhói là nguyên tắc vàng bảo vệ sức khỏe.",
        ),
        (
            "freeform-18",
            "train",
            "Sức mạnh kết nối thế hệ qua những giải thể thao giao hữu địa phương",
            "giải thể thao giao hữu địa phương",
            "Gắn kết cộng đồng",
            "short",
            "Giải giao hữu địa phương: Nhịp cầu kết nối nhiều thế hệ trên sân",
            [
                "Những giải đấu khu phố hoặc phường xã mang tới bầu không khí thân thiện nơi nhiều lứa tuổi cùng ra sân.",
                "Người lớn tuổi truyền kinh nghiệm điềm tĩnh trong khi lớp trẻ góp sức nhiệt huyết sôi nổi.",
                "Hoạt động giao lưu sau giải góp phần thắt chặt tình làng nghĩa xóm và đời sống văn hóa cơ sở.",
            ],
            [
                "Sức hút dung dị của các giải thể thao giao hữu tại khu dân cư",
                "Khoảnh khắc nhiều thế hệ cùng chia sẻ niềm vui thể thao lành mạnh",
                "Giá trị gắn kết cộng đồng bền chặt từ những sân chơi gần nhà",
            ],
            "Hãy khuyến khích mọi thành viên từ trẻ nhỏ đến ông bà cùng tham gia cổ vũ các giải giao hữu khu phố để lan tỏa năng lượng tích cực.",
        ),
        (
            "freeform-19",
            "validation",
            "Khám phá lịch sử thú vị đằng sau sự phổ biến toàn cầu của môn cầu lông",
            "lịch sử phổ biến của môn cầu lông",
            "Câu chuyện di sản",
            "standard",
            "Hành trình thú vị đưa môn cầu lông trở thành nét văn hóa toàn cầu",
            [
                "Từ trò chơi dân gian giản dị dùng quả cầu lông vũ, cầu lông phát triển thành môn thi đấu tốc độ cao.",
                "Sự tiện lợi về không gian sân tập giúp cầu lông bén rễ sâu trong đời sống gia đình châu Á.",
                "Những giải đấu lớn kết hợp phong trào quần chúng đông đảo tạo nên sức sống trường tồn cho bộ môn.",
            ],
            [
                "Chặng đường chuyển mình từ trò chơi cổ điển tới môn thể thao hiện đại",
                "Lý do cầu lông dễ dàng chinh phục trái tim người dân châu Á và thế giới",
                "Những cột mốc đáng nhớ trên đấu trường quốc tế nâng tầm hình ảnh bộ môn",
                "Nét đẹp văn hóa gắn liền cây vợt và quả cầu lông vũ qua nhiều thế hệ",
            ],
            "Hiểu thêm về hành trình lịch sử lâu đời sẽ khiến mỗi buổi cầm vợt giao lưu cầu lông cùng bạn bè trở nên thú vị và giàu cảm hứng hơn.",
        ),
    ]

    samples: List[Dict[str, Any]] = []
    for sid, split, raw_p, seo_kw, angle, length, h1, bullets, outline, tip in outline_specs:
        samples.append(
            _make_sample(
                sample_id=sid,
                split=split,
                category_tag="FREEFORM_MODE",
                task_kind="outline_json",
                output_format="json",
                freeform_mode=True,
                user_prompt=_make_outline_user_prompt(
                    intent="GENERAL_EDITORIAL",
                    category_vi="Nhịp đập cộng đồng",
                    seo_kw=seo_kw,
                    raw_prompt=raw_p,
                    facts=[],
                    editorial_angle=angle,
                    length_preset=length,
                    freeform_mode=True,
                    instruction_note="Hãy tự do lên JSON dàn ý (title, summary_bullets, outline, court_tip) bám sát đúng prompt gốc, không nhồi dữ kiện rời rạc ngoài chủ đề, không quảng cáo đặt sân hay bịa tỷ số.",
                ),
                assistant_content=json.dumps(
                    {
                        "title": h1,
                        "summary_bullets": bullets,
                        "outline": outline,
                        "court_tip": tip,
                    },
                    ensure_ascii=False,
                ),
                system_prompt=system_prompt,
            )
        )

    prose_specs = [
        (
            "freeform-02",
            "train",
            "Tâm lý thi đấu vững vàng cho vận động viên trẻ",
            (
                "Bản lĩnh tâm lý là yếu tố quyết định khả năng phát huy năng lực của vận động viên trẻ khi bước vào "
                "môi trường thi đấu chính thức. Áp lực từ sự kỳ vọng xung quanh hay một vài tình huống xử lý chưa như ý "
                "rất dễ khiến người chơi trẻ mất bình tĩnh và vội vàng ở các nhịp tiếp theo.\n\n"
                "Rèn thói quen hít thở sâu giữa các pha bóng, tập trung vào từng mục tiêu ngắn trên sân và xem sai sót "
                "như bài học tích lũy kinh nghiệm sẽ giúp vận động viên duy trì sự điềm tĩnh, từng bước trưởng thành "
                "vững vàng hơn qua mỗi giải đấu."
            ),
        ),
        (
            "freeform-10",
            "train",
            "Cảm hứng từ hình ảnh tuyển nữ Việt Nam kiên cường nơi đấu trường quốc tế",
            (
                "Hình ảnh các nữ tuyển thủ Việt Nam thi đấu hết mình trước những đối thủ có ưu thế vượt trội về thể hình "
                "luôn để lại dư âm sâu đậm trong lòng công chúng. Đằng sau mỗi bước chạy bền bỉ là hàng tháng rèn luyện "
                "lặng thầm và tinh thần không bao giờ lùi bước trước khó khăn.\n\n"
                "Câu chuyện của họ vượt lên trên khuôn khổ một trận tranh tài để trở thành biểu tượng cho ý chí phụ nữ "
                "Việt Nam hiện đại. Chính nguồn cảm hứng ấy đã tiếp thêm niềm tin để nhiều bạn trẻ tự tin bước ra khỏi vùng "
                "an toàn và theo đuổi đam mê thể thao."
            ),
        ),
        (
            "freeform-11",
            "train",
            "Ý nghĩa giáo dục nhân cách khi học sinh tham gia câu lạc bộ thể thao học đường",
            (
                "Tham gia câu lạc bộ thể thao ngay từ ghế nhà trường mang đến cho học sinh lớp học thực tế sinh động về "
                "tinh thần trách nhiệm và lòng kiên nhẫn. Để cả nhóm phối hợp nhịp nhàng, từng em phải học cách đến sân "
                "đúng giờ, lắng nghe góp ý và đặt mục tiêu chung lên trên cái tôi cá nhân.\n\n"
                "Không chỉ biết cách đón nhận chiến thắng khiêm nhường, sân chơi học đường còn dạy người trẻ đứng dậy "
                "mạnh mẽ sau mỗi thất bại. Những bài học nhân cách ấy sẽ theo các em trưởng thành vững vàng trên mọi "
                "chặng đường tương lai."
            ),
        ),
        (
            "freeform-12",
            "validation",
            "Vì sao những câu chuyện vượt khó luôn là linh hồn của báo chí thể thao",
            (
                "Bảng thống kê hay thành tích rực rỡ chỉ phản ánh phần nổi trên bề mặt, còn chiều sâu chạm tới trái tim "
                "độc giả chính là hành trình vượt qua nghịch cảnh phía sau mỗi vận động viên. Đó có thể là tháng ngày kiên "
                "trì phục hồi sau chấn thương hay nỗ lực tự rèn luyện trong điều kiện cơ sở vật chất còn nhiều thiếu thốn.\n\n"
                "Khi ngòi bút báo chí kể lại trung thực những giọt mồ hôi lặng lẽ ấy, thể thao hiện lên gần gũi và giàu "
                "tính nhân văn hơn bao giờ hết. Độc giả tìm thấy ở đó động lực cho chính cuộc sống thường nhật của mình."
            ),
        ),
        (
            "freeform-13",
            "train",
            "Lợi ích tinh thần từ việc hít thở không khí trong lành khi chạy bộ sáng sớm",
            (
                "Khoảng thời gian bình minh mang đến sự yên tĩnh hiếm có giữa nhịp sống hối hả của thành phố. Khi xỏ giày "
                "bước ra công viên chạy bộ buổi sáng, từng nhịp hít thở không khí mát lành giúp đầu óc giải phóng bớt "
                "những bận tâm còn vương từ hôm trước.\n\n"
                "Nhịp vận động đều đặn kích thích cơ thể sản sinh năng lượng tích cực một cách tự nhiên, mang lại cảm giác "
                "nhẹ nhõm và tập trung cao độ cho cả ngày dài. Đó là món quà sức khỏe giản dị mà ai cũng có thể tự tặng "
                "cho bản thân."
            ),
        ),
        (
            "freeform-14",
            "train",
            "Vai trò của gia đình trong việc nâng bước những tài năng thể thao trẻ tuổi",
            (
                "Phía sau sự trưởng thành của nhiều vận động viên trẻ luôn in đậm bóng dáng lặng thầm từ gia đình. Không chỉ "
                "là những buổi đưa đón sớm khuya tới sân tập, sự lắng nghe và khích lệ đúng lúc của cha mẹ giúp các em giữ "
                "được tâm lý nhẹ nhàng trước áp lực thành tích.\n\n"
                "Khi gia đình đặt sức khỏe và niềm vui học hỏi của con trẻ lên hàng đầu, hành trình tập luyện sẽ trở nên "
                "bền vững và tràn đầy kỷ niệm đẹp. Tình thân chính là bệ phóng vững chắc nhất nuôi dưỡng ước mơ thể thao."
            ),
        ),
    ]
    for sid, split, prompt_in, body in prose_specs:
        samples.append(
            _make_sample(
                sample_id=sid,
                split=split,
                category_tag="FREEFORM_MODE",
                task_kind="section_prose",
                output_format="prose",
                freeform_mode=True,
                user_prompt=(
                    f"Chế độ: FREEFORM_MODE (0 background RAG) | Prompt gốc: {prompt_in}\n"
                    "Viết một mục phân tích ngắn (~120-150 từ) bám sát trực tiếp prompt, văn phong tự nhiên, không bịa số liệu hay chèn lời mời đặt sân."
                ),
                assistant_content=body,
                system_prompt=system_prompt,
            )
        )

    # Full short freeform article JSONs + NLU samples
    samples.extend([
        _make_sample(
            sample_id="freeform-15",
            split="train",
            category_tag="FREEFORM_MODE",
            task_kind="full_article_json",
            output_format="json",
            freeform_mode=True,
            user_prompt=(
                "Chế độ: FREEFORM_MODE (0 background RAG) | Độ dài: short | Danh mục: Nhịp đập cộng đồng\n"
                "Prompt gốc: Giá trị của sự kiên trì trong thể thao phong trào\n"
                "Trả về JSON bài viết hoàn chỉnh (`title`, `summary_bullets` 3 ý, `sections` 2 mục, `court_tip`), bám sát đúng prompt, không bịa tỷ số hay nhắc đặt sân."
            ),
            assistant_content=json.dumps(
                {
                    "title": "Giá trị của sự kiên trì trong thể thao phong trào hằng tuần",
                    "summary_bullets": [
                        "Kiên trì từng bước nhỏ giúp người chơi phong trào vượt qua giai đoạn nản chí ban đầu.",
                        "Thành quả bền vững đến từ sự đều đặn mỗi tuần thay vì cố gắng quá sức trong một vài buổi.",
                        "Thói quen kiên nhẫn trên sân tập còn bồi dưỡng thái độ sống bình tĩnh trước thử thách công việc.",
                    ],
                    "sections": [
                        {
                            "heading": "Vượt qua giai đoạn khởi đầu bằng nhịp độ vừa sức",
                            "body": (
                                "Hầu hết người mới bắt đầu tập thể thao đều từng trải qua cảm giác nhức mỏi hay hụt hơi "
                                "trong vài tuần đầu. Thay vì bỏ cuộc khi chưa thấy kết quả ngay, việc kiên trì giữ lịch tập "
                                "vừa sức giúp cơ thể từng bước làm quen và thích nghi tự nhiên.\n\n"
                                "Mỗi buổi tập hoàn thành trọn vẹn là một viên gạch củng cố niềm tin vào bản thân. Sau vài "
                                "tuần, nhịp thở ổn định hơn và cảm giác hào hứng tự khắc thay thế sự ngần ngại lúc đầu."
                            ),
                        },
                        {
                            "heading": "Quả ngọt từ tinh thần bền bỉ ngoài đời sống",
                            "body": (
                                "Sự kiên trì rèn luyện trên sân chơi phong trào âm thầm lan tỏa sang cách bạn giải quyết công "
                                "việc và học tập hằng ngày. Người quen vượt qua giới hạn mệt mỏi thường giữ được sự điềm "
                                "tĩnh tốt hơn trước những tình huống căng thẳng.\n\n"
                                "Đừng so sánh tốc độ tiến bộ của mình với người khác; chỉ cần bạn đều đặn hơn chính mình "
                                "của tuần trước đã là một chiến thắng ý nghĩa."
                            ),
                        },
                    ],
                    "court_tip": "Hãy đặt lịch tập cố định vừa sức 2–3 buổi mỗi tuần và ghi chú ngắn cảm nhận tích cực sau mỗi buổi để nuôi dưỡng sự kiên trì tự nhiên.",
                },
                ensure_ascii=False,
            ),
            system_prompt=system_prompt,
        ),
        _make_sample(
            sample_id="freeform-16",
            split="train",
            category_tag="FREEFORM_MODE",
            task_kind="full_article_json",
            output_format="json",
            freeform_mode=True,
            user_prompt=(
                "Chế độ: FREEFORM_MODE (0 background RAG) | Độ dài: short | Danh mục: Nhịp đập cộng đồng\n"
                "Prompt gốc: Ký ức những buổi chiều đá bóng cùng bạn học cũ\n"
                "Trả về JSON bài viết hoàn chỉnh (`title`, `summary_bullets` 3 ý, `sections` 2 mục, `court_tip`) giàu cảm xúc hoài niệm, không bịa tỷ số."
            ),
            assistant_content=json.dumps(
                {
                    "title": "Ký ức những buổi chiều đá bóng cùng bạn học cũ vẫn còn nguyên vẹn",
                    "summary_bullets": [
                        "Những buổi chiều tan trường chạy theo trái bóng để lại ký ức tuổi trẻ giản dị mà khó quên.",
                        "Dù sân bãi xưa còn đơn sơ, tiếng cười rộn rã và tình bạn chân thành làm nên sức hút đặc biệt.",
                        "Khi trưởng thành, mỗi dịp hẹn lại bạn cũ ra sân là cơ hội quý để tìm về năng lượng vô tư.",
                    ],
                    "sections": [
                        {
                            "heading": "Khoảnh khắc tan trường và khoảng sân đầy tiếng cười",
                            "body": (
                                "Trong ký ức của biết bao thế hệ học trò, khoảnh khắc trống tan trường vang lên cũng là lúc "
                                "cả nhóm vội vã hẹn nhau ra khoảng sân quen thuộc. Chiếc ba lô đặt gọn làm cột khung "
                                "thành, đôi giày vải sờn mũi nhưng ánh mắt ai cũng rạng rỡ niềm vui thuần khiết.\n\n"
                                "Chẳng cần bảng điểm cầu kỳ hay khán đài lộng lẫy, những pha phối hợp ngẫu hứng và câu trêu "
                                "đùa sau giờ chơi đã dệt nên sợi dây tình bạn gắn bó suốt nhiều năm tháng."
                            ),
                        },
                        {
                            "heading": "Hẹn lại bạn cũ để giữ ngọn lửa thanh xuân",
                            "body": (
                                "Khi ai cũng bước vào guồng quay công việc và gia đình, việc thu xếp một buổi chiều cuối "
                                "tuần gặp lại nhóm bạn học cũ càng trở nên đáng quý. Chỉ cần đứng cùng nhau trên thảm cỏ "
                                "và hỏi thăm vài câu chuyện cũ, mọi khoảng cách thời gian dường như tan biến.\n\n"
                                "Trái bóng năm nào giờ trở thành nhịp cầu gìn giữ sức khỏe lẫn ký ức thanh xuân tươi đẹp "
                                "của cả một tập thể."
                            ),
                        },
                    ],
                    "court_tip": "Dù bận rộn đến đâu, hãy thử nhắn tin hẹn nhóm bạn học cũ một buổi chơi thể thao nhẹ nhàng cuối tuần và nhớ khởi động 10 phút trước khi chạy nhé.",
                },
                ensure_ascii=False,
            ),
            system_prompt=system_prompt,
        ),
        _make_sample(
            sample_id="freeform-03",
            split="validation",
            category_tag="FREEFORM_MODE",
            task_kind="nlu_classification_json",
            output_format="json",
            freeform_mode=True,
            user_prompt=_make_nlu_user_prompt("đội tuyển vn 2027 sẽ vươn lên", "Bóng đá"),
            assistant_content=json.dumps(
                {
                    "intent_style": "CLUB_STORY",
                    "clean_focus_keyword": "Đội tuyển Việt Nam 2027",
                    "suggested_category": "Nhịp đập cộng đồng",
                    "topic_angle": "Lộ trình chuẩn bị, trẻ hóa lực lượng và khát vọng vươn tầm năm 2027",
                },
                ensure_ascii=False,
            ),
            system_prompt=system_prompt,
        ),
        _make_sample(
            sample_id="freeform-20",
            split="train",
            category_tag="FREEFORM_MODE",
            task_kind="nlu_classification_json",
            output_format="json",
            freeform_mode=True,
            user_prompt=_make_nlu_user_prompt("Tình yêu với thể thao học đường và những giải đấu tuổi học trò", "Thể thao chung"),
            assistant_content=json.dumps(
                {
                    "intent_style": "GENERAL_EDITORIAL",
                    "clean_focus_keyword": "thể thao học đường tuổi học trò",
                    "suggested_category": "Nhịp đập cộng đồng",
                    "topic_angle": "Giá trị nhân văn và ký ức đẹp từ các giải đấu thể thao học đường",
                },
                ensure_ascii=False,
            ),
            system_prompt=system_prompt,
        ),
    ])

    return samples


def assemble_dataset(*, seed: int = DEFAULT_SEED) -> Dict[str, List[Dict[str, Any]]]:
    """Assemble balanced offline SFT train/validation dataset from local SPORTY KBs."""
    entities = _load_json_entities()
    chunks = _load_5sports_chunks()
    system_prompt = load_system_prompt()

    all_samples: List[Dict[str, Any]] = []
    all_samples.extend(_build_club_story_samples(entities, system_prompt))
    all_samples.extend(_build_general_editorial_samples(entities, chunks, system_prompt))
    all_samples.extend(_build_match_recap_samples(entities, system_prompt))
    all_samples.extend(_build_technique_guide_samples(chunks, system_prompt))
    all_samples.extend(_build_event_promo_samples(system_prompt))
    all_samples.extend(_build_rewrite_samples(entities, chunks, system_prompt))
    all_samples.extend(_build_freeform_samples(system_prompt))

    data: Dict[str, List[Dict[str, Any]]] = {split: [] for split in SPLITS}
    for item in all_samples:
        split = item["metadata"]["split"]
        data[split].append(item)

    rng = random.Random(seed)
    for split in SPLITS:
        rng.shuffle(data[split])
    return data


def _strip_allowed_numeric_ranges(text: str) -> str:
    cleaned = UNIT_RANGE_RE.sub(" ", str(text or ""))
    for tok in ALLOWED_FORMATIONS:
        cleaned = cleaned.replace(tok, " ")
    return cleaned


def _validate_json_schema(task_kind: str, parsed: Dict[str, Any], sid: str) -> None:
    if task_kind == "outline_json":
        for req in ("title", "summary_bullets", "outline", "court_tip"):
            if req not in parsed or not parsed[req]:
                raise ValueError(f"outline_json missing {req!r} in {sid}")
    elif task_kind == "full_article_json":
        for req in ("title", "summary_bullets", "sections", "court_tip"):
            if req not in parsed or not parsed[req]:
                raise ValueError(f"full_article_json missing {req!r} in {sid}")
        secs = parsed.get("sections")
        if not isinstance(secs, list) or any(not isinstance(s, dict) or not s.get("heading") or not s.get("body") for s in secs):
            raise ValueError(f"full_article_json invalid sections in {sid}")
    elif task_kind == "rewrite_json":
        if not parsed.get("heading") or not parsed.get("body"):
            raise ValueError(f"rewrite_json missing heading/body in {sid}")
    elif task_kind == "nlu_classification_json":
        for req in ("intent_style", "clean_focus_keyword", "suggested_category", "topic_angle"):
            if not str(parsed.get(req) or "").strip():
                raise ValueError(f"nlu_classification_json missing {req!r} in {sid}")


def validate_dataset(
    data: Dict[str, List[Dict[str, Any]]],
    *,
    min_samples: int = 20,
) -> Dict[str, Any]:
    """Validate zero <think> tags, valid JSON schemas, balanced intents, and anti-leakage."""
    seen_ids: set[str] = set()
    seen_prompts: set[str] = set()
    category_counts: Counter[str] = Counter()
    split_cat_counts: Dict[str, Counter[str]] = {sp: Counter() for sp in SPLITS}
    task_counts: Counter[str] = Counter()
    split_counts: Dict[str, int] = {}

    for split in SPLITS:
        rows = data.get(split) or []
        if not rows:
            raise ValueError(f"Dataset split '{split}' is empty")
        split_counts[split] = len(rows)

        for row in rows:
            meta = row.get("metadata") or {}
            sid = str(meta.get("id") or "").strip()
            if not sid or sid in seen_ids:
                raise ValueError(f"Duplicate or missing sample id: {sid!r}")
            seen_ids.add(sid)

            messages = row.get("messages") or []
            if [m.get("role") for m in messages] != ["system", "user", "assistant"]:
                raise ValueError(f"Invalid chat message roles in {sid}")

            total_chars = 0
            for idx_m, msg in enumerate(messages):
                content = str(msg.get("content") or "")
                total_chars += len(content)
                if not content.strip():
                    raise ValueError(f"Empty message content in {sid}")
                if FORBIDDEN_MARKERS_RE.search(content):
                    raise ValueError(f"Forbidden <think>/template marker in {sid}")
                if idx_m > 0 and CHATBOT_OR_BAD_TEXT_RE.search(content):
                    raise ValueError(f"Forbidden chatbot/foreign/MT calque leak in {sid}")
            if total_chars > 9000:
                raise ValueError(f"Sample {sid} exceeds safe Colab 2048-token budget ({total_chars} chars)")

            user_norm = re.sub(r"\s+", " ", messages[1]["content"].strip().lower())
            if user_norm in seen_prompts:
                raise ValueError(f"Duplicate user prompt across dataset in {sid}")
            seen_prompts.add(user_norm)

            assistant_text = messages[2]["content"].strip()
            task_kind = str(meta.get("task_kind") or "")
            task_counts[task_kind] += 1
            if meta.get("output_format") == "json":
                try:
                    parsed = json.loads(assistant_text)
                except json.JSONDecodeError as exc:
                    raise ValueError(f"Invalid assistant JSON in {sid}: {exc}") from exc
                if not isinstance(parsed, dict) or not parsed:
                    raise ValueError(f"Assistant JSON must be a non-empty object in {sid}")
                _validate_json_schema(task_kind, parsed, sid)

            cat = str(meta.get("category") or "")
            category_counts[cat] += 1
            split_cat_counts[split][cat] += 1

            # Ensure CLUB_STORY, GENERAL_EDITORIAL & FREEFORM_MODE never leak tactical drill or SPORTY promo copy
            if cat in ("CLUB_STORY", "GENERAL_EDITORIAL", "FREEFORM_MODE"):
                if TACTICAL_DRILL_LEAK_RE.search(assistant_text):
                    raise ValueError(f"Tactical drill leakage detected in {cat} sample {sid}")
                if SPORTY_BOOKING_LEAK_RE.search(assistant_text):
                    raise ValueError(f"SPORTY/booking promo leakage detected in {cat} sample {sid}")

            # Ensure samples without real match scores never fabricate scorelines or goal minutes
            if not meta.get("allow_score_claims", False):
                stripped = _strip_allowed_numeric_ranges(assistant_text)
                if FAKE_SCORELINE_RE.search(stripped) or FAKE_MINUTE_RE.search(stripped):
                    raise ValueError(f"Fabricated scoreline or goal minute in {sid}: {stripped[:180]}")

    total_samples = sum(split_counts.values())
    if total_samples < int(min_samples):
        raise ValueError(f"Total sample count {total_samples} < --min-samples {min_samples}")

    missing_cats = [c for c in REQUIRED_INTENT_COVERAGES if category_counts[c] <= 0]
    if missing_cats:
        raise ValueError(f"Missing required intent/mode coverage: {missing_cats}")
    for split in SPLITS:
        missing_in_split = [c for c in REQUIRED_INTENT_COVERAGES if split_cat_counts[split][c] <= 0]
        if missing_in_split:
            raise ValueError(f"Split '{split}' missing categories: {missing_in_split}")

    return {
        "version": DATASET_VERSION,
        "total_samples": total_samples,
        "splits": split_counts,
        "categories": dict(sorted(category_counts.items())),
        "task_kinds": dict(sorted(task_counts.items())),
        "sources": {
            "sports_entities_kb": SPORTS_ENTITIES_KB_PATH.name if SPORTS_ENTITIES_KB_PATH.is_file() else None,
            "editorial_knowledge_5sports": EDITORIAL_KB_5SPORTS_PATH.name if EDITORIAL_KB_5SPORTS_PATH.is_file() else None,
        },
    }


def write_dataset(
    data: Dict[str, List[Dict[str, Any]]],
    summary: Dict[str, Any],
    out_dir: Path,
) -> Dict[str, Any]:
    """Write validated train/validation JSONL splits and manifest.json cleanly to out_dir."""
    out_dir.mkdir(parents=True, exist_ok=True)
    manifest: Dict[str, Any] = {
        **summary,
        "files": {},
    }
    for split, rows in data.items():
        path = out_dir / f"{split}.jsonl"
        payload = "".join(
            json.dumps({"messages": r["messages"], "metadata": r["metadata"]}, ensure_ascii=False, separators=(",", ":")) + "\n"
            for r in rows
        )
        path.write_text(payload, encoding="utf-8", newline="\n")
        manifest["files"][split] = {
            "path": path.name,
            "count": len(rows),
            "sha256": sha256_file(path),
        }
    manifest_path = out_dir / "manifest.json"
    manifest_path.write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8",
        newline="\n",
    )
    return manifest


def build_and_validate(
    *,
    out_dir: Optional[Path] = None,
    dry_run: bool = False,
    min_samples: int = 20,
    seed: int = DEFAULT_SEED,
) -> Tuple[Dict[str, List[Dict[str, Any]]], Dict[str, Any]]:
    """Build + validate the editorial SFT corpus; write JSONL files unless dry_run=True."""
    data = assemble_dataset(seed=seed)
    summary = validate_dataset(data, min_samples=min_samples)
    if not dry_run:
        target = Path(out_dir) if out_dir is not None else DEFAULT_OUT_DIR
        summary = write_dataset(data, summary, target)
    return data, summary


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--out", "--output", dest="out", type=Path, default=DEFAULT_OUT_DIR, help="Output directory for train.jsonl / validation.jsonl / manifest.json")
    parser.add_argument("--dry-run", action="store_true", help="Build and validate in memory without writing files")
    parser.add_argument("--min-samples", type=int, default=DEFAULT_CLI_MIN_SAMPLES, help="Minimum required total validated SFT examples")
    parser.add_argument("--seed", type=int, default=DEFAULT_SEED, help="Shuffle seed")
    args = parser.parse_args()

    _, summary = build_and_validate(
        out_dir=args.out,
        dry_run=bool(args.dry_run),
        min_samples=int(args.min_samples),
        seed=int(args.seed),
    )
    print(json.dumps({"status": "ok", "dry_run": bool(args.dry_run), **summary}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
