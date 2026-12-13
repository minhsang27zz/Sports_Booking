"""
SPORTY Autonomous AI Newsroom Engine v2.0 (100% Local Ollama + Pure CPU WebP Covers)
File: services/4-ai-service/app/extensions/sports_news_engine.py

Zero external web scraping, zero third-party news copyright risk, 100% original Vietnamese
sports journalism powered locally on RTX 3050 Ti 4GB VRAM:
- 4 Clean Internal Content Pillars:
  1. AI_EVENT: Realtime SPORTY Tournaments, Promotions, Matchmaking, ELO Leaderboard, Weather.
  2. AI_TOPIC: 60-topic Evergreen Sports Bank across 5 sports & 6 magazine categories with verified_facts.
  3. AI_COMMUNITY_DIGEST: Automated weekly SPORTY community digest.
  4. AI_EVENT_BRIEF: Admin-curated fact-sheet briefs grounded strictly in verified facts.
- Off-Peak Threshold-Gated Autopilot (05:30 / 10:30 / 15:30 Asia/Ho_Chi_Minh):
  - Auto-publishes when quality_score >= min_auto_publish_score (default 85), 0 critical warnings,
    and semantic similarity < 0.72; otherwise routes cleanly to NEEDS_REVIEW.
  - 5-minute expiration & scheduled release sweep (SCHEDULED -> PUBLISHED, expired -> ARCHIVED).
  - ROLLING_ARCHIVE cap (default 40 active) preserving HTTP 200 permalinks for ARCHIVED slugs.
- Pure CPU 6-Template 1200x630 WebP Editorial Covers (0% VRAM) + Owned Editorial Backdrops.
- Idempotent v2.0 MSSQL (sporty_ai_db) + SQLite fallback parity migrations.
"""

from __future__ import annotations

import asyncio
import datetime
import hashlib
import html
import json
import logging
import math
import os
import re
import sqlite3
import subprocess
import threading
import time
import unicodedata
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Set, Tuple
from zoneinfo import ZoneInfo

from apscheduler.schedulers.asyncio import AsyncIOScheduler
from apscheduler.triggers.cron import CronTrigger
from apscheduler.triggers.interval import IntervalTrigger

from app.database.connection import get_connection

logger = logging.getLogger("sporty_autonomous_newsroom")

VIETNAM_TZ = ZoneInfo("Asia/Ho_Chi_Minh")
CURRENT_FILE = Path(__file__).resolve()
SERVICE_ROOT = CURRENT_FILE.parents[2]
DATA_DIR = SERVICE_ROOT / "data"
DATA_DIR.mkdir(parents=True, exist_ok=True)
DEFAULT_FALLBACK_SQLITE_PATH = DATA_DIR / "sports_news_fallback.db"
NEWS_COVERS_FALLBACK_DIR = DATA_DIR / "news_covers"
NEWS_COVERS_FALLBACK_DIR.mkdir(parents=True, exist_ok=True)

CANONICAL_SPORTS: Tuple[str, ...] = (
    "Bóng đá",
    "Cầu lông",
    "Pickleball",
    "Tennis",
    "Bóng rổ",
    "Thể thao chung",
)

CORE_FIVE_SPORTS: Tuple[str, ...] = (
    "Bóng đá",
    "Cầu lông",
    "Pickleball",
    "Tennis",
    "Bóng rổ",
)

EDITORIAL_CATEGORIES: Tuple[str, ...] = (
    "Sự kiện SPORTY",
    "Cẩm nang kỹ thuật",
    "Chiến thuật & Luật chơi",
    "Dụng cụ & Sân bãi",
    "Dinh dưỡng & Thể lực",
    "Nhịp đập cộng đồng",
)

SELF_CREATED_ORIGIN_TYPES: Tuple[str, ...] = (
    "ADMIN_MANUAL",
    "AI_EVENT",
    "AI_TOPIC",
    "AI_COMMUNITY_DIGEST",
    "AI_EVENT_BRIEF",
)

VALID_ORIGIN_TYPES: Tuple[str, ...] = SELF_CREATED_ORIGIN_TYPES

VALID_ARTICLE_STATUSES: Tuple[str, ...] = (
    "PUBLISHED",
    "NEEDS_REVIEW",
    "DRAFT",
    "SCHEDULED",
    "HIDDEN",
    "ARCHIVED",
)

VALID_PUBLISH_MODES: Tuple[str, ...] = ("AUTO", "MANUAL", "SCHEDULED")
VALID_PURGE_MODES: Tuple[str, ...] = ("ROLLING_ARCHIVE", "KEEP_ALL")
VALID_TOPIC_STATUSES: Tuple[str, ...] = ("PENDING", "USED", "PAUSED")
VALID_TONES: Tuple[str, ...] = ("magazine", "hype", "beginner")

KNOWN_CRITICAL_ERROR_CODES: Tuple[str, ...] = (
    "MISSING_REQUIRED_STRUCTURE",
    "ENCODING_CORRUPTION",
    "FOREIGN_SCRIPT_LEAKAGE",
    "LOW_VN_DIACRITICS",
    "UNCLOSED_DANGLING_SENTENCE",
    "CHATBOT_PERSONA_LEAKAGE",
    "EXTERNAL_SOURCE_LEAKAGE",
    "SPAM_GAMBLING_BLOCKED",
    "UNGROUNDED_NUMERIC_CLAIM",
    "SEMANTIC_DUPLICATE_DETECTED",
)

DEFAULT_AUTHOR_LABEL = "Ban Biên Tập SPORTY"
DEFAULT_EDITORIAL_MODEL = "sporty-editorial-writer:latest"
MAX_UPLOAD_COVER_BYTES = 5 * 1024 * 1024

SPORT_FALLBACK_COVERS: Dict[str, str] = {
    "Bóng đá": "/soccer_bg.png",
    "Cầu lông": "/badminton_bg.png",
    "Pickleball": "/tennis_bg.png",
    "Tennis": "/tennis_bg.png",
    "Bóng rổ": "/basketball_bg.png",
    "Thể thao chung": "/soccer_bg.png",
}

DEFAULT_SETTINGS: Dict[str, Any] = {
    "id": 1,
    "auto_publish_enabled": True,
    "min_auto_publish_score": 85,
    "publish_hours_csv": "5,10,15",
    "publish_minute": 30,
    "articles_per_run": 1,
    "max_active_articles": 40,
    "purge_mode": "ROLLING_ARCHIVE",
    "article_model": DEFAULT_EDITORIAL_MODEL,
    "balance_five_sports": True,
    "schema_version": 2,
    # Compatibility aliases
    "auto_sync_enabled": True,
    "cron_hours_csv": "5,10,15",
    "cron_minute": 30,
}

ARTICLE_SELECT_COLUMNS = (
    "id, slug, batch_code, sport_type, category, title, summary_bullets_json, "
    "digest_content, thumbnail_url, cover_template, source_name, author_label, "
    "source_url, reading_time_min, view_count, is_pinned, status, publish_mode, "
    "published_at, synced_at, scheduled_publish_at, expires_at, linked_entity_ref, "
    "origin_type, source_event_type, source_event_id, topic_prompt, "
    "fact_brief_json, sections_json, practical_tip, court_tip, cta_url, cta_label, "
    "ai_model_used, quality_score, quality_warnings_json, semantic_fingerprint, "
    "auto_published_at, is_manual, updated_at"
)

SPAM_BLOCKLIST_PHRASES: Tuple[str, ...] = (
    "soi kèo",
    "nhà cái",
    "tỷ lệ kèo",
    "tỷ lệ cược",
    "kèo châu á",
    "kèo nhà cái",
    "tài xỉu",
    "cá độ",
    "cá cược",
    "bán độ",
    "link xem lậu",
    "xôi lạc",
)

# 60 rich Vietnamese editorial topics (12 per sport x 5 sports across all 6 categories),
# each grounded with 3-4 accurate verified_facts to prevent technical/rule hallucinations.
DEFAULT_SEED_TOPICS: List[Dict[str, Any]] = [
    # ======================== BÓNG ĐÁ (12) ========================
    {
        "sport_type": "Bóng đá",
        "category": "Chiến thuật & Luật chơi",
        "topic_title": "Chiến thuật phòng ngự phản công và di chuyển không bóng trên sân phủi 7 người",
        "angle_notes": "Tập trung vào sơ đồ 2-3-1 phổ biến, giữ cự ly đội hình và chuyển trạng thái nhanh cho đội phủi cuối tuần.",
        "target_tone": "magazine",
        "cooldown_days": 30,
        "priority": 10,
        "verified_facts": (
            "- Sân bóng đá 7 người tiêu chuẩn phong trào có chiều dài khoảng 50-60m, rộng 30-40m.\n"
            "- Sơ đồ 2-3-1 gồm 1 thủ môn, 2 hậu vệ, 3 tiền vệ (1 trung tâm, 2 biên) và 1 tiền đạo cắm.\n"
            "- Bóng đá 7 người phong trào không áp dụng luật việt vị giúp các pha phất dài phản công sắc bén.\n"
            "- Thay người linh hoạt theo quy định từng giải phủi giúp duy trì cường độ pressing ổn định."
        ),
    },
    {
        "sport_type": "Bóng đá",
        "category": "Dinh dưỡng & Thể lực",
        "topic_title": "Bài khởi động 10 phút giúp hạn chế lật cổ chân và căng cơ trên sân cỏ nhân tạo",
        "angle_notes": "Trình tự làm nóng động theo nguyên tắc FIFA 11+ tối giản cho người chơi sau giờ làm.",
        "target_tone": "beginner",
        "cooldown_days": 30,
        "priority": 9,
        "verified_facts": (
            "- Thời lượng khởi động động khuyến nghị trước trận bóng đá phong trào là 8-12 phút.\n"
            "- Khởi động động (chạy nâng cao đùi, xoay khớp cổ chân, mở hông) giúp tăng lưu thông máu cơ bắp.\n"
            "- Giãn cơ tĩnh sâu nên để sau trận đấu 5-10 phút để hỗ trợ thả lỏng và giảm đau nhức cơ.\n"
            "- Chấn thương cổ chân và gân kheo là hai nhóm chấn thương phổ biến nhất trên mặt cỏ nhân tạo."
        ),
    },
    {
        "sport_type": "Bóng đá",
        "category": "Dụng cụ & Sân bãi",
        "topic_title": "Kinh nghiệm chọn giày đinh TF, AG hay IC phù hợp mặt sân và vị trí thi đấu",
        "angle_notes": "So sánh độ bám, độ êm khớp gối và cảm giác bóng giữa các loại đế giày phổ biến tại Việt Nam.",
        "target_tone": "beginner",
        "cooldown_days": 30,
        "priority": 9,
        "verified_facts": (
            "- Đế TF (Turf) có nhiều đinh dăm cao su nhỏ, phân tán lực đều và phù hợp nhất với cỏ nhân tạo hạt cao su.\n"
            "- Đế AG (Artificial Ground) có đinh dài hơn TF, phù hợp mặt cỏ nhân tạo mới dày và tiêu chuẩn cao.\n"
            "- Đế IC (Indoor Court) mặt cao su phẳng có rãnh chống trượt dành riêng cho sân futsal mặt gỗ hoặc PVC.\n"
            "- Nên thử giày vào buổi chiều tối khi bàn chân giãn nở tự nhiên và chừa khoảng trống mũi giày khoảng 0,5cm."
        ),
    },
    {
        "sport_type": "Bóng đá",
        "category": "Cẩm nang kỹ thuật",
        "topic_title": "Kỹ thuật đỡ bóng bước một gọn gàng dưới áp lực pressing trên sân mini 5 người",
        "angle_notes": "Cách khống chế bóng bằng gầm giày futsal và mở góc cơ thể quan sát trước khi nhận bóng.",
        "target_tone": "magazine",
        "cooldown_days": 30,
        "priority": 8,
        "verified_facts": (
            "- Bóng futsal tiêu chuẩn size 4 có độ nảy thấp hơn bóng sân cỏ để kiểm soát nhanh trong không gian hẹp.\n"
            "- Khống chế bằng gầm giày giúp ghìm bóng chết tại chỗ và xoay trở linh hoạt trên sân 5 người.\n"
            "- Quan sát vai trước khi nhận bóng (scanning) giúp giảm 1 nhịp xử lý khi bị đối phương áp sát.\n"
            "- Tư thế hạ thấp trọng tâm và giữ trụ vững hỗ trợ che chắn bóng tốt hơn trước hậu vệ."
        ),
    },
    {
        "sport_type": "Bóng đá",
        "category": "Chiến thuật & Luật chơi",
        "topic_title": "Hiểu đúng luật đá biên, phạt góc và lỗi tổng hợp trong bóng đá futsal 5 người",
        "angle_notes": "Cẩm nang ngắn gọn giúp đội phong trào tránh mất bóng oan vì lỗi quá 4 giây hoặc chuyền về thủ môn.",
        "target_tone": "beginner",
        "cooldown_days": 30,
        "priority": 8,
        "verified_facts": (
            "- Trong futsal chuẩn FIFA, đội có tối đa 4 giây để thực hiện đá biên, đá phạt góc hoặc ném phát bóng.\n"
            "- Mỗi hiệp futsal chuẩn thi đấu 20 phút bóng sống; ở giải phong trào thường rút gọn 15-20 phút chạy giờ.\n"
            "- Từ lỗi tổng hợp thứ 6 trở đi trong một hiệp, đối phương được hưởng quả phạt đền không hàng rào cự ly 10m.\n"
            "- Thủ môn chỉ được giữ bóng bên phần sân nhà không quá 4 giây mỗi lần kiểm soát."
        ),
    },
    {
        "sport_type": "Bóng đá",
        "category": "Cẩm nang kỹ thuật",
        "topic_title": "Bí quyết dứt điểm mu bàn chân chuẩn xác và uy lực trong phạm vi cấm địa",
        "angle_notes": "Phân tích vị trí chân trụ, khóa cổ chân và điểm tiếp xúc tâm bóng cho tiền đạo phong trào.",
        "target_tone": "magazine",
        "cooldown_days": 30,
        "priority": 8,
        "verified_facts": (
            "- Đặt chân trụ ngang hàng với bóng, cách bóng khoảng 15-20cm và mũi chân trụ hướng thẳng về mục tiêu.\n"
            "- Khóa chặt cổ chân khi tiếp xúc giữa mu chính diện giúp truyền lực thẳng và hạn chế bóng bay vọt xà.\n"
            "- Nghiêng thân người nhẹ về phía trước giúp giữ quỹ đạo bóng đi chìm và khó cản phá hơn.\n"
            "- Lực vung chân theo đà tự nhiên sau khi chạm bóng giúp tăng độ ổn định và bảo vệ khớp háng."
        ),
    },
    {
        "sport_type": "Bóng đá",
        "category": "Dinh dưỡng & Thể lực",
        "topic_title": "Bổ sung năng lượng và điện giải đúng cách trước, trong và sau trận bóng đá buổi tối",
        "angle_notes": "Gợi ý bữa ăn nhẹ dễ tiêu sau giờ tan tầm giúp không bị nặng bụng hay chuột rút cuối trận.",
        "target_tone": "beginner",
        "cooldown_days": 30,
        "priority": 7,
        "verified_facts": (
            "- Nên ăn bữa nhẹ giàu tinh bột dễ tiêu (chuối, bánh mì nguyên cám, yến mạch) trước giờ bóng lăn 60-90 phút.\n"
            "- Tránh bữa ăn nhiều dầu mỡ hoặc đạm nặng sát giờ thi đấu để hạn chế xóc hông.\n"
            "- Uống từng ngụm nhỏ nước lọc hoặc nước điện giải đều đặn mỗi 15-20 phút thi đấu.\n"
            "- Sau trận trong vòng 30-60 phút nên nạp lại nước, chất điện giải và nguồn đạm nhẹ để phục hồi cơ."
        ),
    },
    {
        "sport_type": "Bóng đá",
        "category": "Chiến thuật & Luật chơi",
        "topic_title": "Nghệ thuật tổ chức đá phạt cố định và phối hợp phạt góc hiệu quả trên sân 7",
        "angle_notes": "Các bài chạy chỗ cắt mặt cột gần và nhả tuyến hai dễ tập cho nhóm bạn đá phủi.",
        "target_tone": "magazine",
        "cooldown_days": 30,
        "priority": 7,
        "verified_facts": (
            "- Trên sân 7 người, cự ly hàng rào đá phạt trực tiếp thường là 6-7m tùy điều lệ giải.\n"
            "- Bài phối hợp 2 chạm (nhả bóng lệch góc sút) giúp mở khoảng trống vượt qua hàng rào thấp.\n"
            "- Cử ít nhất 1-2 cầu thủ giữ tuyến hai gần vòng tròn trung tâm để chống phản công nhanh.\n"
            "- Tín hiệu gọi bài rõ ràng giữa người đá phạt và đồng đội giúp tăng tỷ lệ dứt điểm trúng đích."
        ),
    },
    {
        "sport_type": "Bóng đá",
        "category": "Dụng cụ & Sân bãi",
        "topic_title": "Bảo quản giày bóng đá và găng tay thủ môn luôn bền đẹp qua mùa mưa ẩm",
        "angle_notes": "Quy trình làm khô đúng cách không phơi nắng gắt giúp tránh bung keo và giữ độ dính mặt mút.",
        "target_tone": "beginner",
        "cooldown_days": 30,
        "priority": 6,
        "verified_facts": (
            "- Phơi giày đá bóng trực tiếp dưới nắng gắt hoặc sấy nhiệt cao dễ làm khô cứng da và bong keo đế.\n"
            "- Nhét giấy báo sạch vào lòng giày sau khi lau bùn đất giúp hút ẩm và giữ phom mũi giày hiệu quả.\n"
            "- Găng tay thủ môn mặt mút latex nên giặt nhẹ bằng nước ấm sạch, không vắt xoắn mạnh làm rách mút.\n"
            "- Nên dùng thêm tất chống trượt và bọc ống đồng tiêu chuẩn khi đá sân cỏ nhân tạo ướt."
        ),
    },
    {
        "sport_type": "Bóng đá",
        "category": "Cẩm nang kỹ thuật",
        "topic_title": "Kỹ năng chọn vị trí và phản xạ khép góc cho thủ môn bóng đá phong trào",
        "angle_notes": "Giúp người bắt gôn sân 5 và sân 7 giảm bàn thua từ các cú sút góc gần.",
        "target_tone": "magazine",
        "cooldown_days": 30,
        "priority": 7,
        "verified_facts": (
            "- Tiến lên 1-2 bước khỏi vạch vôi đúng thời điểm giúp thu hẹp đáng kể góc sút của tiền đạo đối phương.\n"
            "- Tư thế chuẩn bị gồm hai chân rộng bằng vai, gối hơi khuỵu và hai bàn tay đặt ngang hông hướng về phía trước.\n"
            "- Thủ môn là người quan sát toàn sân rõ nhất nên cần liên tục hô hào nhắc kèm người cho hàng hậu vệ.\n"
            "- Kỹ năng phát bóng nhanh bằng tay hoặc chân mở ra nhiều tình huống phản công bất ngờ."
        ),
    },
    {
        "sport_type": "Bóng đá",
        "category": "Dinh dưỡng & Thể lực",
        "topic_title": "Lịch tập sức bền tốc độ HIIT 2 buổi mỗi tuần giúp đá trọn 60 phút không hụt hơi",
        "angle_notes": "Bài tập chạy biến tốc phù hợp dân văn phòng đá bóng 1-2 trận mỗi tuần.",
        "target_tone": "magazine",
        "cooldown_days": 30,
        "priority": 7,
        "verified_facts": (
            "- Bóng đá mang tính vận động ngắt quãng: xen kẽ liên tục giữa chạy nước rút ngắn, đi bộ và chạy chậm.\n"
            "- Tập HIIT biến tốc 15-20 phút (ví dụ chạy nhanh 20 giây, đi bộ 40 giây lặp lại 10 hiệp) cải thiện sức bền tim mạch rõ rệt.\n"
            "- Nên sắp xếp buổi tập thể lực cách ngày thi đấu ít nhất 24-48 giờ để cơ bắp kịp hồi phục.\n"
            "- Kết hợp bài tập core (plank, squat không tạ) giúp giữ thăng bằng tốt hơn khi tranh chấp."
        ),
    },
    {
        "sport_type": "Bóng đá",
        "category": "Nhịp đập cộng đồng",
        "topic_title": "Bí quyết duy trì đội bóng phủi văn phòng gắn kết và cáp kèo đều đặn quanh năm",
        "angle_notes": "Kinh nghiệm quản lý quỹ đội, giữ tinh thần fair-play và tìm đối thủ cân trình trên sàn cáp kèo SPORTY.",
        "target_tone": "hype",
        "cooldown_days": 30,
        "priority": 7,
        "verified_facts": (
            "- Cố định 1-2 khung giờ quen thuộc hàng tuần giúp tỷ lệ thành viên đi đủ đội hình luôn ổn định.\n"
            "- Chọn đối thủ ngang trình độ giúp trận giao hữu hào hứng, hạn chế va chạm không đáng có.\n"
            "- Tinh thần fair-play và luân phiên vị trí thi đấu giúp người mới nhanh hòa nhập với tập thể.\n"
            "- Đặt lịch sân cố định trước 3-5 ngày giúp đội luôn giữ được khung giờ đẹp buổi tối."
        ),
    },

    # ======================== CẦU LÔNG (12) ========================
    {
        "sport_type": "Cầu lông",
        "category": "Dụng cụ & Sân bãi",
        "topic_title": "Hướng dẫn chọn mức căng cước và trọng lượng vợt cầu lông chuẩn cho người mới",
        "angle_notes": "Giải thích dễ hiểu về 4U/5U, điểm cân bằng và mức căng 9-11kg để bảo vệ cổ tay và đánh thoát cầu.",
        "target_tone": "beginner",
        "cooldown_days": 30,
        "priority": 10,
        "verified_facts": (
            "- Trọng lượng vợt cầu lông phổ biến cho người chơi phong trào là 4U (80-84g) và 5U (75-79g).\n"
            "- Mức căng cước khuyến nghị cho người mới tập là khoảng 9-10,5kg (20-23 lbs) để có độ trợ lực tốt.\n"
            "- Vợt thân dẻo đến trung bình và cân bằng (even balance) giúp dễ làm quen kỹ thuật phông cầu và bỏ nhỏ.\n"
            "- Căng cước quá cao khi lực cổ tay chưa đủ dễ làm cầu đi cạn và tăng nguy cơ đau khớp cổ tay."
        ),
    },
    {
        "sport_type": "Cầu lông",
        "category": "Cẩm nang kỹ thuật",
        "topic_title": "Kỹ thuật di chuyển bộ pháp 6 điểm trên sân cầu lông giúp tiết kiệm thể lực",
        "angle_notes": "Nhấn mạnh bước tách chân (split step), trở về tâm sân và di chuyển mượt mà trong set đấu dài.",
        "target_tone": "magazine",
        "cooldown_days": 30,
        "priority": 9,
        "verified_facts": (
            "- Sân cầu lông chuẩn BWF dài 13,40m, rộng 6,10m cho đánh đôi và 5,18m cho đánh đơn.\n"
            "- Chiều cao lưới cầu lông tiêu chuẩn là 1,55m ở hai cột biên và 1,524m ở chính giữa sân.\n"
            "- Bộ pháp 6 điểm bao phủ 2 góc lưới trước, 2 biên giữa sân và 2 góc cuối sân.\n"
            "- Nhịp tách chân (split step) đúng thời điểm đối phương chạm cầu giúp rút ngắn phản xạ xuất phát."
        ),
    },
    {
        "sport_type": "Cầu lông",
        "category": "Chiến thuật & Luật chơi",
        "topic_title": "Phối hợp đánh đôi cầu lông: khi nào tấn công trước sau và khi nào lùi thủ ngang",
        "angle_notes": "Chỉ ra lỗi đứng vị trí phổ biến ở các cặp đôi phong trào và cách luân chuyển vị trí ăn ý.",
        "target_tone": "magazine",
        "cooldown_days": 30,
        "priority": 9,
        "verified_facts": (
            "- Nguyên tắc nền tảng đánh đôi cầu lông: tấn công đứng trước-sau, phòng thủ đứng song song trái-phải.\n"
            "- Khi nâng cầu bổng sang cuối sân đối phương, cả hai cần nhanh chóng tách ngang chia đôi mặt sân phòng thủ.\n"
            "- Khi đồng đội đập cầu từ cuối sân, người đứng trên cần ép sát lưới giơ vợt sẵn sàng bắt cầu trả ngắn.\n"
            "- Giao tiếp bằng giọng nói ngắn gọn khi cầu rơi vùng giữa giúp tránh va chạm vợt đáng tiếc."
        ),
    },
    {
        "sport_type": "Cầu lông",
        "category": "Cẩm nang kỹ thuật",
        "topic_title": "Kỹ thuật phông cầu cao sâu và bỏ nhỏ sát lưới hiệu quả cho người chơi phong trào",
        "angle_notes": "Cách dùng xoay cẳng tay (pronation) thay vì gồng vai để đưa cầu bay cuối sân nhẹ nhàng.",
        "target_tone": "beginner",
        "cooldown_days": 30,
        "priority": 8,
        "verified_facts": (
            "- Cầm vợt kiểu bắt tay (forehand grip) thả lỏng ngón tay và siết nhẹ đúng khoảnh khắc chạm cầu giúp phát lực gọn.\n"
            "- Điểm tiếp xúc phông cầu lý tưởng nằm hơi chếch phía trước và cao nhất trên đầu.\n"
            "- Kỹ thuật xoay cẳng tay trong (pronation) tạo tốc độ đầu vợt lớn mà không cần gồng cứng cánh tay.\n"
            "- Giữ động tác vung vợt tương đồng giữa phông cầu và bỏ nhỏ giúp đánh lừa hướng di chuyển đối thủ."
        ),
    },
    {
        "sport_type": "Cầu lông",
        "category": "Chiến thuật & Luật chơi",
        "topic_title": "Nắm chắc luật tính điểm 21 và luật giao cầu chuẩn BWF trong các giải phong trào",
        "angle_notes": "Giải thích rõ điểm số chẵn-lẻ, đổi sân set 3 và quy tắc chiều cao giao cầu tránh lỗi.",
        "target_tone": "beginner",
        "cooldown_days": 30,
        "priority": 8,
        "verified_facts": (
            "- Một trận cầu lông chuẩn thi đấu theo thể thức 3 ván thắng 2, mỗi ván chạm 21 điểm (tính điểm trực tiếp).\n"
            "- Khi hòa 20-20, bên nào dẫn trước 2 điểm sẽ thắng; nếu hòa 29-29, bên ghi điểm thứ 30 giành chiến thắng.\n"
            "- Theo luật BWF hiện hành, toàn bộ quả cầu phải nằm dưới mốc chiều cao 1,15m tính từ mặt sân lúc giao cầu.\n"
            "- Ở ván đấu quyết định (ván 3), hai bên đổi sân ngay khi một bên chạm mốc 11 điểm."
        ),
    },
    {
        "sport_type": "Cầu lông",
        "category": "Dinh dưỡng & Thể lực",
        "topic_title": "Phòng tránh đau vai, khuỷu tay và gối khi chơi cầu lông 3-4 buổi mỗi tuần",
        "angle_notes": "Các bài tăng sức mạnh khớp vai xoay ngoài và cách chọn giày cầu lông giảm chấn.",
        "target_tone": "magazine",
        "cooldown_days": 30,
        "priority": 8,
        "verified_facts": (
            "- Chấn thương gân chóp xoay vai, viêm gân khuỷu tay và đau gối là 3 nhóm thường gặp nhất ở người chơi cầu lông.\n"
            "- Tập dây kháng lực cho nhóm cơ xoay vai (rotator cuff) 10 phút trước khi đánh giúp ổn định khớp vai.\n"
            "- Bước chùng chân lên lưới (lunge) cần hướng mũi bàn chân cùng chiều đầu gối để bảo vệ dây chằng.\n"
            "- Giày cầu lông chuyên dụng có đế cao su sống bám thảm PVC và đệm gót giúp giảm xung lực khi tiếp đất."
        ),
    },
    {
        "sport_type": "Cầu lông",
        "category": "Cẩm nang kỹ thuật",
        "topic_title": "Bí quyết giao cầu trái tay thấp sát lưới và đón giao cầu chủ động trong đánh đôi",
        "angle_notes": "Từng bước cải thiện cú giao cầu đôi để không bị đối thủ chụp cầu ngay nhịp đầu.",
        "target_tone": "magazine",
        "cooldown_days": 30,
        "priority": 7,
        "verified_facts": (
            "- Trong đánh đôi cầu lông, vạch giao cầu sau ngắn hơn sân đơn 0,76m nên giao cầu thấp sát lưới là lựa chọn chủ đạo.\n"
            "- Cầm vợt kiểu ngón cái tựa cạnh rộng (backhand thumb grip) giúp kiểm soát mặt vợt phẳng và ổn định.\n"
            "- Đẩy cầu bằng chuyển động gọn từ cẳng tay và cổ tay giúp quỹ đạo cầu vừa qua mép lưới và rơi sát vạch giao gần.\n"
            "- Người đỡ giao cầu nên đứng sát vạch trước, nâng đầu vợt ngang lưới để sẵn sàng chụp cầu hoặc đẩy sâu hai góc."
        ),
    },
    {
        "sport_type": "Cầu lông",
        "category": "Dụng cụ & Sân bãi",
        "topic_title": "Phân biệt cầu lông vũ tự nhiên và cầu nhựa tổng hợp: chọn loại nào tối ưu chi phí",
        "angle_notes": "So sánh cảm giác bay, độ bền và điều kiện sân phù hợp cho câu lạc bộ cầu lông phong trào.",
        "target_tone": "beginner",
        "cooldown_days": 30,
        "priority": 7,
        "verified_facts": (
            "- Quả cầu lông chuẩn BWF có 16 lông vũ gắn trên đế bần và trọng lượng tiêu chuẩn từ 4,74g đến 5,50g.\n"
            "- Cầu lông vũ cho quỹ đạo rơi dốc tự nhiên, cảm giác chạm sắc nét và được dùng trong mọi giải thi đấu.\n"
            "- Cầu nhựa (nylon) có độ bền cao hơn nhiều lần, phù hợp cho người mới tập làm quen hoặc tập bài căn bản tiết kiệm.\n"
            "- Bảo quản ống cầu nơi thoáng mát, độ ẩm vừa phải giúp lông cầu không bị giòn gãy nhanh."
        ),
    },
    {
        "sport_type": "Cầu lông",
        "category": "Cẩm nang kỹ thuật",
        "topic_title": "Cải thiện cú đập cầu (Smash) uy lực và chọn góc đập thông minh thay vì chỉ dùng sức",
        "angle_notes": "Cách phối hợp xoay hông, vai và điểm rơi vào nách hoặc biên dọc để ghi điểm bền sức.",
        "target_tone": "magazine",
        "cooldown_days": 30,
        "priority": 7,
        "verified_facts": (
            "- Sức mạnh cú đập cầu đến từ chuỗi động lực xoay hông, xoay thân trên, kéo khuỷu tay và bật cẳng tay.\n"
            "- Điểm tiếp xúc cầu nên nằm chếch phía trước đầu để tạo góc cắm sâu xuống mặt sân đối phương.\n"
            "- Trong đánh đôi, đập cầu vào khoảng trống giữa hai đối thủ hoặc hướng thân người gây khó khăn lớn khi thủ.\n"
            "- Kết hợp xen kẽ đập mạnh (full smash) và đập cắt nhẹ (half smash) giúp tiết kiệm thể lực và phá nhịp thủ."
        ),
    },
    {
        "sport_type": "Cầu lông",
        "category": "Dụng cụ & Sân bãi",
        "topic_title": "Cách chọn quấn cán vợt cầu lông PU hay quấn vải và kích thước tay cầm phù hợp",
        "angle_notes": "Gợi ý chọn grip theo mức đổ mồ hôi tay giúp xoay đổi mặt vợt linh hoạt không bị trượt.",
        "target_tone": "beginner",
        "cooldown_days": 30,
        "priority": 6,
        "verified_facts": (
            "- Hai loại quấn cán phổ biến nhất là quấn PU (cao su tổng hợp êm, bám nhẹ) và quấn vải bông (thấm mồ hôi tốt).\n"
            "- Ký hiệu chu vi cán vợt như G4, G5 (số càng lớn chu vi càng nhỏ); người chơi châu Á thường hợp cỡ G5.\n"
            "- Quấn cán quá dày giảm độ linh hoạt các ngón tay khi xoay từ forehand sang backhand.\n"
            "- Thay quấn cán định kỳ 2-4 tuần tùy tần suất chơi giúp giữ vệ sinh và độ bám chắc tay."
        ),
    },
    {
        "sport_type": "Cầu lông",
        "category": "Dinh dưỡng & Thể lực",
        "topic_title": "Bài tập cổ tay, cẳng tay và nhảy dây 15 phút tại nhà giúp đánh cầu lông nhanh và bền hơn",
        "angle_notes": "Lộ trình tập bổ trợ đơn giản không cần máy móc phức tạp cho người bận rộn.",
        "target_tone": "magazine",
        "cooldown_days": 30,
        "priority": 7,
        "verified_facts": (
            "- Nhảy dây 10-15 phút giúp tăng độ đàn hồi cổ chân, nhịp bước chân nhanh và sức bền tim mạch rất sát thực chiến cầu lông.\n"
            "- Bài tập xoay cổ tay với tạ nhẹ 1-2kg hoặc chai nước hỗ trợ tăng lực cú ve cầu trái tay và đánh phẳng.\n"
            "- Tập bước chùng chân (lunges) không tạ tăng sức chịu đựng đùi trước cho các pha cứu cầu sát lưới.\n"
            "- Nghỉ ngơi đủ giấc và uống đủ nước giúp phản xạ mắt-tay luôn sắc bén trong các pha cầu nhanh."
        ),
    },
    {
        "sport_type": "Cầu lông",
        "category": "Nhịp đập cộng đồng",
        "topic_title": "Kinh nghiệm tổ chức buổi giao lưu cầu lông câu lạc bộ vui vẻ, công bằng trình độ",
        "angle_notes": "Cách chia cặp xoay tua, cân bằng cầu và tạo không khí thân thiện để nhóm gắn bó lâu dài.",
        "target_tone": "hype",
        "cooldown_days": 30,
        "priority": 7,
        "verified_facts": (
            "- Một sân cầu lông đánh đôi 2 giờ thường phục vụ lý tưởng cho nhóm 6-8 người xoay vòng đều đặn.\n"
            "- Ghép cặp kết hợp giữa người kinh nghiệm và người mới giúp các trận đấu cân bằng và học hỏi nhanh hơn.\n"
            "- Chuẩn bị sẵn 1-2 ống cầu chuẩn và thống nhất cách chia tiền sân minh bạch tạo sự thoải mái cho mọi thành viên.\n"
            "- Đặt sân cố định trong nhà có hệ thống đèn chống chói và thảm PVC chuẩn giúp đảm bảo trải nghiệm tốt mọi thời tiết."
        ),
    },

    # ======================== PICKLEBALL (12) ========================
    {
        "sport_type": "Pickleball",
        "category": "Cẩm nang kỹ thuật",
        "topic_title": "Kỹ thuật đánh Dink và kiểm soát khu vực Kitchen (Non-Volley Zone) trong Pickleball",
        "angle_notes": "Phân tích tư thế cầm vợt, lực cổ tay mềm và cách kiên nhẫn ép đối thủ đánh hỏng trên lưới.",
        "target_tone": "magazine",
        "cooldown_days": 30,
        "priority": 10,
        "verified_facts": (
            "- Sân Pickleball chuẩn có kích thước 20x44 feet (khoảng 6,10m x 13,41m), dùng chung cho cả đánh đơn và đánh đôi.\n"
            "- Khu vực Kitchen (Non-Volley Zone) rộng 7 feet (2,13m) tính từ lưới về mỗi bên sân.\n"
            "- Người chơi không được đánh bóng sống trên không (volley) khi chân đang chạm vạch hoặc đứng trong khu vực Kitchen.\n"
            "- Chiều cao lưới Pickleball chuẩn là 36 inch (91,4cm) ở hai cột biên và 34 inch (86,4cm) ở chính giữa."
        ),
    },
    {
        "sport_type": "Pickleball",
        "category": "Chiến thuật & Luật chơi",
        "topic_title": "Chiến thuật cú đánh thứ 3 (Third Shot Drop) giúp làm chủ thế trận đôi Pickleball",
        "angle_notes": "So sánh khi nào nên drop mềm vào Kitchen và khi nào nên drive mạnh để tiến lên lưới an toàn.",
        "target_tone": "magazine",
        "cooldown_days": 30,
        "priority": 10,
        "verified_facts": (
            "- Pickleball áp dụng luật hai lần nảy (Double Bounce Rule): bóng giao phải nảy 1 lần bên nhận và bóng trả giao phải nảy 1 lần bên giao trước khi được volley.\n"
            "- Cú đánh thứ 3 (Third Shot Drop) đưa bóng vòng cung nhẹ rơi gọn vào Kitchen đối phương để triệt tiêu lực đập bóng.\n"
            "- Mục tiêu chính của cú đánh thứ 3 là mua thời gian cho đội giao bóng di chuyển lên sát vạch Kitchen.\n"
            "- Nếu đối phương trả giao ngắn, đội giao bóng có thể chọn Third Shot Drive áp lực rồi theo lên lưới xử lý cú thứ 5."
        ),
    },
    {
        "sport_type": "Pickleball",
        "category": "Dụng cụ & Sân bãi",
        "topic_title": "Kinh nghiệm chọn vợt Pickleball mặt carbon, lõi 14mm hay 16mm phù hợp lối chơi",
        "angle_notes": "Phân biệt vợt thiên kiểm soát và vợt thiên lực cho người chuyển từ cầu lông hoặc tennis sang Pickleball.",
        "target_tone": "beginner",
        "cooldown_days": 30,
        "priority": 9,
        "verified_facts": (
            "- Vợt Pickleball có lõi dày 16mm thường hấp thụ lực tốt hơn, điểm ngọt rộng và ưu tiên kiểm soát bóng mềm.\n"
            "- Vợt lõi mỏng hơn như 13-14mm tạo độ nảy nhanh (pop), hỗ trợ lối chơi tấn công tốc độ.\n"
            "- Mặt vợt sợi carbon nhám (raw carbon fiber) hỗ trợ tạo độ xoáy topspin và slice ổn định.\n"
            "- Trọng lượng vợt phổ biến rơi vào khoảng 215-235g (7,6-8,3 oz), nhẹ vừa phải để linh hoạt trong các pha đấu lưới nhanh."
        ),
    },
    {
        "sport_type": "Pickleball",
        "category": "Chiến thuật & Luật chơi",
        "topic_title": "Luật đọc tỷ số 3 con số và xoay vòng giao bóng đánh đôi Pickleball dễ nhớ trong 5 phút",
        "angle_notes": "Hướng dẫn trực quan cho người mới ra sân lần đầu không còn bối rối với người giao số 1 và số 2.",
        "target_tone": "beginner",
        "cooldown_days": 30,
        "priority": 9,
        "verified_facts": (
            "- Một ván Pickleball tiêu chuẩn thi đấu chạm 11 điểm và phải cách biệt ít nhất 2 điểm; chỉ bên giao bóng mới ghi được điểm.\n"
            "- Tỷ số đánh đôi đọc gồm 3 số: Điểm đội giao - Điểm đội nhận - Số thứ tự người giao bóng (1 hoặc 2).\n"
            "- Bắt đầu trận đấu ở tỷ số 0-0-2, đội giao bóng đầu tiên chỉ có 1 lượt giao để đảm bảo công bằng.\n"
            "- Giao bóng phải thực hiện từ dưới lên (underhand) với mặt vợt tiếp xúc bóng dưới vùng thắt lưng."
        ),
    },
    {
        "sport_type": "Pickleball",
        "category": "Cẩm nang kỹ thuật",
        "topic_title": "Kỹ thuật Reset bóng mềm trong vùng chuyển tiếp (Transition Zone) khi bị đối thủ ép sân",
        "angle_notes": "Cách hóa giải các pha đập mạnh bằng mặt vợt thả lỏng giúp đội bạn lật ngược thế phòng thủ.",
        "target_tone": "magazine",
        "cooldown_days": 30,
        "priority": 8,
        "verified_facts": (
            "- Vùng chuyển tiếp (Transition Zone) nằm giữa đường biên cuối sân và vạch Kitchen là khu vực dễ bị tấn công vào chân nhất.\n"
            "- Kỹ thuật Reset yêu cầu dừng di chuyển (split step) trước khi đối thủ chạm bóng và nới lỏng lực nắm cán vợt (mức 3-4/10).\n"
            "- Đón bóng mềm để bóng chỉ vừa qua lưới và rơi vào Kitchen giúp trung hòa hoàn toàn ưu thế tấn công của đối phương.\n"
            "- Giữ đầu vợt hơi chúc thấp và quan sát bóng chạm tâm mặt vợt giúp hạn chế bóng bật cao."
        ),
    },
    {
        "sport_type": "Pickleball",
        "category": "Dụng cụ & Sân bãi",
        "topic_title": "Phân biệt bóng Pickleball ngoài trời 40 lỗ và bóng trong nhà 26 lỗ cùng cách chọn giày",
        "angle_notes": "Giải thích vì sao bóng ngoài trời cứng và nhanh hơn, cùng tiêu chuẩn đế giày bảo vệ cổ chân trên sân cứng.",
        "target_tone": "beginner",
        "cooldown_days": 30,
        "priority": 8,
        "verified_facts": (
            "- Bóng Pickleball ngoài trời thường có 40 lỗ nhỏ, nhựa cứng và nặng hơn đôi chút để chống gió tốt hơn.\n"
            "- Bóng trong nhà thường có 26 lỗ lớn hơn, mềm hơn và độ nảy ổn định trên mặt sàn gỗ hoặc thảm indoor.\n"
            "- Sân Pickleball chuẩn mặt phủ acrylic ngoài trời đòi hỏi giày sân cứng (court shoes) có gờ chống lật biên ngang.\n"
            "- Tránh mang giày chạy bộ đế mềm cao khi chơi Pickleball vì dễ lật cổ chân khi trượt ngang đột ngột."
        ),
    },
    {
        "sport_type": "Pickleball",
        "category": "Cẩm nang kỹ thuật",
        "topic_title": "Tư thế sẵn sàng và kỹ năng đấu bóng nhanh trên lưới (Hands Battle) trong Pickleball",
        "angle_notes": "Hướng dẫn đặt vợt vị trí 10-11 giờ và bảo vệ vùng ngực/vai phải trước các cú tăng tốc bất ngờ.",
        "target_tone": "magazine",
        "cooldown_days": 30,
        "priority": 8,
        "verified_facts": (
            "- Ở cự ly sát vạch Kitchen cách nhau chỉ khoảng 4,26m, phản xạ đấu bóng nhanh diễn ra trong tích tắc.\n"
            "- Giữ vợt trước ngực, đầu vợt hơi chếch về phía trái tay giúp che chắn vùng thân người hiệu quả nhất.\n"
            "- Vung vợt biên độ ngắn gọn thay vì kéo vợt quá sâu về sau giúp tăng tốc độ phản đòn liên tiếp.\n"
            "- Chủ động né các quả bóng tốc độ bay quá cao ngoài biên cuối sân (let it fly) giúp ghi điểm miễn phí."
        ),
    },
    {
        "sport_type": "Pickleball",
        "category": "Chiến thuật & Luật chơi",
        "topic_title": "Chiến thuật trả giao bóng sâu và phối hợp di chuyển cặp đôi tránh hở trung lộ",
        "angle_notes": "Mẹo ghim đối thủ ở cuối sân ngay từ cú đánh thứ 2 và quy tắc ai bao bóng giữa sân.",
        "target_tone": "magazine",
        "cooldown_days": 30,
        "priority": 7,
        "verified_facts": (
            "- Cú trả giao bóng sâu về gần đường biên cuối sân buộc đối phương phải thực hiện cú đánh thứ 3 ở cự ly khó hơn.\n"
            "- Ngay sau khi trả giao bóng, người nhận giao cần tiến nhanh lên sát vạch Kitchen chiếm lĩnh thế chủ động.\n"
            "- Trong đánh đôi, hai người chơi nên di chuyển ngang song song theo hướng bóng để thu hẹp khoảng trống giữa sân.\n"
            "- Thông thường người có cú thuận tay (forehand) ở giữa sân sẽ ưu tiên xử lý các quả bóng rơi trung lộ."
        ),
    },
    {
        "sport_type": "Pickleball",
        "category": "Dinh dưỡng & Thể lực",
        "topic_title": "Bài khởi động khớp vai, khuỷu tay và gối dành riêng cho người chơi Pickleball mọi lứa tuổi",
        "angle_notes": "Giảm thiểu nguy cơ đau khuỷu tay (pickleball elbow) và căng bắp chân khi chơi liên tiếp nhiều set.",
        "target_tone": "beginner",
        "cooldown_days": 30,
        "priority": 7,
        "verified_facts": (
            "- Dành 8-10 phút xoay khớp cổ tay, cẳng tay, vai, hông và cổ chân trước khi bước vào set đấu đầu tiên.\n"
            "- Cầm cán vợt quá chặt trong suốt trận đấu là nguyên nhân phổ biến gây mỏi và đau mặt ngoài khuỷu tay.\n"
            "- Khởi động bằng 3-5 phút đánh Dink nhẹ trong khu vực Kitchen giúp làm nóng cảm giác tay và mắt tự nhiên.\n"
            "- Bổ sung nước điện giải đều giữa các game đặc biệt quan trọng khi thi đấu Pickleball sân ngoài trời nắng."
        ),
    },
    {
        "sport_type": "Pickleball",
        "category": "Cẩm nang kỹ thuật",
        "topic_title": "Cú đánh xoáy lên (Topspin) và cắt xoáy (Slice) giúp tạo áp lực đa dạng trong Pickleball",
        "angle_notes": "Cách miết bóng đúng kỹ thuật giúp bóng đi nhanh nhưng vẫn cắm sớm vào trong sân.",
        "target_tone": "magazine",
        "cooldown_days": 30,
        "priority": 7,
        "verified_facts": (
            "- Cú đánh Topspin kéo mặt vợt từ thấp lên cao tạo độ xoáy tới giúp bóng cắm nhanh xuống sân và nảy tiến.\n"
            "- Cú cắt Slice chém nhẹ từ trên xuống giữ bóng bay thấp sát mặt sân, buộc đối thủ phải đánh bóng từ dưới lên.\n"
            "- Trả giao bóng bằng Slice sâu cho người chơi thêm thời gian di chuyển lên vạch Kitchen.\n"
            "- Luôn ưu tiên sự ổn định qua lưới trước khi tăng cường độ xoáy để tránh tự đánh lỗi."
        ),
    },
    {
        "sport_type": "Pickleball",
        "category": "Dụng cụ & Sân bãi",
        "topic_title": "Chăm sóc mặt vợt Pickleball carbon và nâng cấp băng chì cân bằng đúng cách",
        "angle_notes": "Hướng dẫn vệ sinh bụi bóng bằng gôm tẩy carbon giúp duy trì độ nhám tạo xoáy lâu dài.",
        "target_tone": "beginner",
        "cooldown_days": 30,
        "priority": 6,
        "verified_facts": (
            "- Bụi nhựa từ bóng Pickleball bám vào rãnh sợi carbon theo thời gian làm giảm độ ma sát tạo xoáy.\n"
            "- Dùng cục tẩy cao su chuyên dụng lau nhẹ mặt vợt carbon giúp làm sạch bụi bóng mà không làm mòn sợi.\n"
            "- Tránh để vợt Pickleball trong cốp xe quá nóng thời gian dài vì nhiệt độ cao dễ làm hỏng lõi tổ ong polypropylene.\n"
            "- Thay lớp quấn cán ngoài (overgrip) định kỳ giúp thấm mồ hôi và giữ cảm giác mặt vợt chuẩn xác."
        ),
    },
    {
        "sport_type": "Pickleball",
        "category": "Nhịp đập cộng đồng",
        "topic_title": "Hiểu về hệ thống điểm trình độ DUPR và cách ghép kèo Pickleball cân sức tại SPORTY",
        "angle_notes": "Giải thích các mốc trình độ 2.5 - 4.5 giúp người chơi chọn đúng bảng đấu và tìm bạn đánh hợp gu.",
        "target_tone": "hype",
        "cooldown_days": 30,
        "priority": 8,
        "verified_facts": (
            "- Thang điểm trình độ Pickleball phổ biến như DUPR trải dài từ 2.0 (mới làm quen) đến trên 5.0 (bán chuyên/chuyên nghiệp).\n"
            "- Mức 2.5-3.0 phù hợp người mới nắm luật, đánh đều bóng cơ bản; mức 3.5-4.0 đã biết dùng Third Shot Drop và Dink chiến thuật.\n"
            "- Thi đấu đúng hạng trình độ giúp các set đấu kịch tính, cải thiện kỹ năng nhanh và kết nối cộng đồng bền vững.\n"
            "- Chơi luân phiên ghép đôi mở (open play) là cách tuyệt vời để làm quen nhiều phong cách đánh khác nhau."
        ),
    },

    # ======================== TENNIS (12) ========================
    {
        "sport_type": "Tennis",
        "category": "Cẩm nang kỹ thuật",
        "topic_title": "Cải thiện độ ổn định và lực cú giao bóng một cho người chơi Tennis phong trào",
        "angle_notes": "Hướng dẫn tung bóng đều tay, xoay vai tạo lực và hạn chế lỗi giao bóng kép ở các game bản lề.",
        "target_tone": "magazine",
        "cooldown_days": 30,
        "priority": 9,
        "verified_facts": (
            "- Sân Tennis tiêu chuẩn dài 23,77m (78 feet), rộng 8,23m cho đánh đơn và 10,97m cho đánh đôi.\n"
            "- Chiều cao lưới Tennis chuẩn là 1,07m ở hai cột biên và 0,914m ở chính giữa sân.\n"
            "- Cách cầm vợt Continental (số 2) là nền tảng chuẩn để phát triển cả giao bóng phẳng, giao xoáy cắt (slice) và kick serve.\n"
            "- Điểm tung bóng ổn định hơi chếch về phía trước giúp người chơi dồn trọng lượng thân người vào sân tạo lực tự nhiên."
        ),
    },
    {
        "sport_type": "Tennis",
        "category": "Cẩm nang kỹ thuật",
        "topic_title": "Kỹ thuật mở vợt sớm và giữ nhịp Split Step để xử lý bóng sâu cuối sân Tennis",
        "angle_notes": "Giúp người chơi phong trào hết bị đánh muộn, kiểm soát độ xoáy topspin và duy trì rally bền bỉ.",
        "target_tone": "beginner",
        "cooldown_days": 30,
        "priority": 9,
        "verified_facts": (
            "- Nhịp Split Step (bật nhẹ tách hai chân rộng bằng vai) nên tiếp đất ngay lúc đối phương vừa chạm bóng.\n"
            "- Xoay vai mở vợt sớm ngay khi nhận diện hướng bóng sang thuận tay hay trái tay giúp tránh vội vàng ở điểm chạm.\n"
            "- Điểm chạm bóng chuẩn cho cú thuận tay nằm phía trước hông, kết thúc vòng vung qua vai đối diện.\n"
            "- Tạo quỹ đạo bóng qua lưới cao hơn mép lưới khoảng 0,5-1m với độ xoáy topspin giúp giảm rõ rệt lỗi đánh rúc lưới."
        ),
    },
    {
        "sport_type": "Tennis",
        "category": "Chiến thuật & Luật chơi",
        "topic_title": "Chiến thuật đánh đôi Tennis hiện đại: phối hợp bắt lưới và cắt góc ghi điểm hiệu quả",
        "angle_notes": "Bố trí vị trí người đứng lưới, đọc hướng trả giao bóng và di chuyển đồng bộ theo cặp.",
        "target_tone": "magazine",
        "cooldown_days": 30,
        "priority": 8,
        "verified_facts": (
            "- Trong đánh đôi Tennis, phần lớn điểm số được kết thúc khi một hoặc cả hai người kiểm soát khu vực gần lưới.\n"
            "- Người đứng lưới nên linh hoạt chủ động di chuyển cắt bóng (poach) khi đối thủ trả giao bóng bổng vào giữa sân.\n"
            "- Trả giao bóng chéo sân thấp qua lưới giúp tránh tay vợt đứng lưới đối phương và tạo thế phản công.\n"
            "- Đánh bóng vào khe giữa hai đối thủ thường gây lúng túng về phân công đón bóng."
        ),
    },
    {
        "sport_type": "Tennis",
        "category": "Dụng cụ & Sân bãi",
        "topic_title": "Hướng dẫn chọn trọng lượng vợt, kích cỡ mặt vợt và dây căng Tennis theo trình độ",
        "angle_notes": "So sánh mặt vợt 100 sq.in với 98 sq.in, dây đa sợi êm tay và dây polyester giữ xoáy.",
        "target_tone": "beginner",
        "cooldown_days": 30,
        "priority": 8,
        "verified_facts": (
            "- Người chơi Tennis phong trào mới đến trung cấp thường phù hợp mặt vợt 100 sq.in và trọng lượng chưa căng 270-300g.\n"
            "- Dây đa sợi (multifilament) mang lại độ êm cao, trợ lực tốt và giảm rung chấn cho khuỷu tay.\n"
            "- Dây polyester (poly) bền và tạo độ xoáy mạnh nhưng cứng hơn, phù hợp người có tốc độ đầu vợt tốt.\n"
            "- Mức căng dây Tennis phổ biến nằm trong khoảng 21-25kg (46-55 lbs) tùy dòng dây và mặt vợt."
        ),
    },
    {
        "sport_type": "Tennis",
        "category": "Chiến thuật & Luật chơi",
        "topic_title": "Cách tính điểm Tennis chuẩn, luật Tie-break 7 điểm và Super Tie-break 10 điểm trong giải phong trào",
        "angle_notes": "Tóm tắt mạch lạc cách tính 15-30-40, luật bóng vàng (No-Ad) hay áp dụng ở giải cuối tuần.",
        "target_tone": "beginner",
        "cooldown_days": 30,
        "priority": 8,
        "verified_facts": (
            "- Hệ thống tính điểm một game Tennis gồm 0 (Love), 15, 30, 40 và Game; khi hòa 40-40 (Deuce) cần thắng cách biệt 2 điểm.\n"
            "- Nhiều giải phong trào áp dụng luật bóng vàng (No-Ad) ở 40-40, bên trả giao chọn ô đón bóng quyết định game.\n"
            "- Một set chuẩn thắng ở mốc 6 game (cách biệt 2 game); hòa 6-6 đánh Tie-break chạm 7 điểm (cách biệt 2 điểm).\n"
            "- Thể thức đánh đôi thường thay set 3 bằng loạt Super Tie-break chạm 10 điểm để giữ nhịp độ kịch tính."
        ),
    },
    {
        "sport_type": "Tennis",
        "category": "Cẩm nang kỹ thuật",
        "topic_title": "Kỹ thuật bắt Volley sắc nét và Smash trên lưới không bị rụt tay trong Tennis",
        "angle_notes": "Nhấn mạnh động tác đấm bóng gọn không kéo vợt sau lưng và bước chân chéo đón bóng.",
        "target_tone": "magazine",
        "cooldown_days": 30,
        "priority": 7,
        "verified_facts": (
            "- Cầm vợt Continental cho phép xử lý cả volley thuận tay lẫn trái tay trên lưới mà không cần xoay cán vợt.\n"
            "- Động tác volley chuẩn là đẩy gọn mặt vợt phía trước thân người, tận dụng chính tốc độ bóng từ đối phương.\n"
            "- Khi xử lý bóng bổng (Smash), xoay vai nghiêng thân và giơ tay không cầm vợt chỉ theo hướng bóng để căn điểm rơi.\n"
            "- Giữ cổ tay chắc và bước chân về phía trước lúc chạm bóng giúp đường volley đi sâu và khó đoán."
        ),
    },
    {
        "sport_type": "Tennis",
        "category": "Dinh dưỡng & Thể lực",
        "topic_title": "Phòng ngừa hội chứng Tennis Elbow và bảo vệ khớp vai cho người chơi sân cứng",
        "angle_notes": "Phân tích lỗi kỹ thuật đánh bằng cổ tay, chọn dây êm và các bài giãn cơ cẳng tay hữu ích.",
        "target_tone": "magazine",
        "cooldown_days": 30,
        "priority": 8,
        "verified_facts": (
            "- Hội chứng Tennis Elbow là tình trạng quá tải gân duỗi mặt ngoài khuỷu tay do rung chấn lặp lại và đánh muộn.\n"
            "- Chuyển sang dây đa sợi hoặc giảm mức căng dây 1-2kg giúp giảm đáng kể lực rung truyền lên cẳng tay.\n"
            "- Đón bóng phía trước thân người và dùng lực xoay hông-vai giảm tải trực tiếp cho khớp khuỷu tay.\n"
            "- Kéo giãn nhẹ nhóm cơ gập/duỗi cẳng tay sau mỗi buổi chơi giúp cơ gân phục hồi linh hoạt."
        ),
    },
    {
        "sport_type": "Tennis",
        "category": "Cẩm nang kỹ thuật",
        "topic_title": "Lựa chọn cú trái tay hai tay hay một tay và cách cải thiện độ ổn định từ vạch cuối sân",
        "angle_notes": "So sánh ưu nhược điểm hai phong cách để người chơi phong trào tối ưu vũ khí phòng thủ và phản công.",
        "target_tone": "magazine",
        "cooldown_days": 30,
        "priority": 7,
        "verified_facts": (
            "- Trái tay hai tay mang lại độ ổn định cao khi đón bóng tốc độ mạnh và dễ xử lý các quả bóng nảy cao ngang vai.\n"
            "- Trái tay một tay có tầm với rộng, thuận lợi chuyển sang cú cắt bóng thấp (slice) và lên lưới linh hoạt.\n"
            "- Dù đánh một tay hay hai tay, việc xoay vai đưa lưng hướng nhẹ về phía lưới là bước chuẩn bị cốt lõi.\n"
            "- Kết hợp cú cắt trái tay (backhand slice) giúp thay đổi nhịp độ và kéo đối thủ lên sát lưới."
        ),
    },
    {
        "sport_type": "Tennis",
        "category": "Dụng cụ & Sân bãi",
        "topic_title": "Bí quyết chọn giày Tennis chuyên dụng và bảo quản bóng, dây vợt đạt hiệu suất cao",
        "angle_notes": "Cách nhận biết đế xương cá cho sân cứng và thời điểm cần thay dây vợt định kỳ.",
        "target_tone": "beginner",
        "cooldown_days": 30,
        "priority": 6,
        "verified_facts": (
            "- Mặt sân Tennis phổ biến nhất tại Việt Nam là sân cứng (hard court) có độ mài mòn đế giày khá cao.\n"
            "- Giày Tennis sân cứng có phần mũi gia cố chống mài mòn và khung chống xoắn hỗ trợ dừng trượt ngang an toàn.\n"
            "- Quy tắc tham khảo cho người chơi đều đặn: thay dây vợt số lần mỗi năm tương đương số buổi chơi mỗi tuần.\n"
            "- Bóng Tennis hộp áp suất sau khi mở nắp sẽ giảm dần độ nảy sau vài buổi chơi nên cần bảo quản nơi khô mát."
        ),
    },
    {
        "sport_type": "Tennis",
        "category": "Chiến thuật & Luật chơi",
        "topic_title": "Quản lý tâm lý thi đấu và chiến thuật điểm lớn (Big Points) trong trận Tennis căng thẳng",
        "angle_notes": "Cách giữ nhịp thở giữa các điểm, ưu tiên tỷ lệ giao bóng một và hạn chế lỗi tự đánh hỏng.",
        "target_tone": "magazine",
        "cooldown_days": 30,
        "priority": 7,
        "verified_facts": (
            "- Trong thi đấu phong trào, phần lớn điểm số được quyết định bởi lỗi tự đánh hỏng thay vì cú đánh winner.\n"
            "- Ở các điểm quan trọng (30-30, 40-40, break point), ưu tiên giao bóng một an toàn vào ô hơn là cố đánh hết lực.\n"
            "- Duy trì một thói quen ngắn 10-15 giây giữa các điểm (hít sâu, điều chỉnh dây vợt) giúp ổn định nhịp tim.\n"
            "- Đánh bóng sâu vào khu vực an toàn cách biên khoảng 1m tạo áp lực bền bỉ và hạn chế mất điểm sớm."
        ),
    },
    {
        "sport_type": "Tennis",
        "category": "Dinh dưỡng & Thể lực",
        "topic_title": "Chống say nắng và giữ sức bền trong các trận Tennis ngoài trời kéo dài 2 giờ",
        "angle_notes": "Lộ trình bù nước điện giải khi đổi sân lẻ và trang bị chống nắng nhẹ thoáng.",
        "target_tone": "beginner",
        "cooldown_days": 30,
        "priority": 7,
        "verified_facts": (
            "- Người chơi Tennis có thời gian nghỉ đổi sân sau mỗi tổng số game lẻ (1, 3, 5...) khoảng 90 giây để uống nước.\n"
            "- Nên mang theo nước điện giải pha loãng cùng 1 quả chuối hoặc thanh năng lượng nhẹ khi đánh trên 90 phút.\n"
            "- Trang phục vải thấm hút mồ hôi nhanh, mũ lưỡi trai thoáng khí và kem chống nắng giúp giảm mệt mỏi do nhiệt.\n"
            "- Ưu tiên đặt khung giờ sáng sớm (05:30-08:00) hoặc chiều tối có đèn sân giúp giảm nguy cơ sốc nhiệt."
        ),
    },
    {
        "sport_type": "Tennis",
        "category": "Nhịp đập cộng đồng",
        "topic_title": "Xây dựng hội đánh Tennis cuối tuần năng động: cách tổ chức giải mini vòng tròn hấp dẫn",
        "angle_notes": "Gợi ý thể thức chia bảng mini 6-8 cặp đánh chạm 6 game giúp ai cũng có ít nhất 3 trận giao lưu.",
        "target_tone": "hype",
        "cooldown_days": 30,
        "priority": 7,
        "verified_facts": (
            "- Thể thức vòng bảng chạm 6 game (No-Ad, hòa 5-5 đánh tie-break) giúp một giải mini 8 cặp hoàn tất gọn trong 1 buổi.\n"
            "- Bốc thăm phân cặp cân bằng trình độ tạo sự hào hứng từ vòng bảng tới trận chung kết.\n"
            "- Đặt liền kề 2-3 sân trong cùng cụm giúp các cặp đấu nối tiếp mượt mà, giảm thời gian chờ.\n"
            "- Giao lưu ảnh kỷ niệm và bảng điểm nội bộ là động lực tuyệt vời gắn kết cộng đồng yêu quần vợt."
        ),
    },

    # ======================== BÓNG RỔ (12) ========================
    {
        "sport_type": "Bóng rổ",
        "category": "Chiến thuật & Luật chơi",
        "topic_title": "Chiến thuật Pick and Roll và giãn đội hình cơ bản cho bóng rổ phong trào 3x3 và 5x5",
        "angle_notes": "Phân tích thời điểm đặt yểm trợ (screen), góc lăn vào rổ và cách đọc hàng thủ để chuyền bóng thoáng.",
        "target_tone": "magazine",
        "cooldown_days": 30,
        "priority": 10,
        "verified_facts": (
            "- Sân bóng rổ chuẩn FIBA 5x5 có kích thước 28m x 15m với chiều cao vành rổ tiêu chuẩn 3,05m (10 feet).\n"
            "- Thi đấu bóng rổ 3x3 chuẩn FIBA diễn ra trên nửa sân (15m x 11m), dùng đồng hồ tấn công 12 giây và thắng ở mốc 21 điểm hoặc hết 10 phút.\n"
            "- Khi đặt yểm trợ (screen), người yểm trợ cần đứng vững hai chân rộng bằng vai, tránh di chuyển gây lỗi tấn công (moving screen).\n"
            "- Sau khi người cầm bóng đi qua yểm trợ, người đặt screen có thể lăn vào bảng rổ (roll) hoặc tách ra ngoài ném thoáng (pop)."
        ),
    },
    {
        "sport_type": "Bóng rổ",
        "category": "Cẩm nang kỹ thuật",
        "topic_title": "Kỹ thuật ném rổ ổn định: tư thế đặt tay, nhịp bật nhảy và điểm rơi bóng chuẩn xác",
        "angle_notes": "Áp dụng nguyên tắc BEEF cơ bản và bài tập chỉnh form ném 15 phút đầu mỗi buổi ra sân.",
        "target_tone": "beginner",
        "cooldown_days": 30,
        "priority": 9,
        "verified_facts": (
            "- Nguyên tắc nền tảng kỹ thuật ném rổ BEEF gồm: Balance (thăng bằng), Eyes (mắt ngắm mục tiêu), Elbow (khuỷu tay thẳng trục), Follow-through (gập cổ tay theo đà).\n"
            "- Bóng tiếp xúc chủ yếu bằng các đầu ngón tay, giữ một khe hở nhỏ ở lòng bàn tay để tạo độ xoáy ngược (backspin) mềm mại.\n"
            "- Tay phụ chỉ có nhiệm vụ giữ thăng bằng bên hông bóng và tách nhẹ ra ngay trước khi đẩy bóng đi.\n"
            "- Quỹ đạo bóng vòng cung lý tưởng khoảng 45-50 độ giúp mở rộng diện tích miệng rổ hiệu quả khi bóng rơi xuống."
        ),
    },
    {
        "sport_type": "Bóng rổ",
        "category": "Dinh dưỡng & Thể lực",
        "topic_title": "Chế độ dinh dưỡng, bù nước và phục hồi cơ bắp sau các trận bóng rổ cường độ cao",
        "angle_notes": "Hướng dẫn nạp tinh bột, điện giải và thả lỏng cổ chân, đầu gối sau các pha bật nhảy liên tục.",
        "target_tone": "magazine",
        "cooldown_days": 30,
        "priority": 9,
        "verified_facts": (
            "- Bóng rổ đòi hỏi kết hợp liên tục giữa chạy nước rút quãng ngắn, đổi hướng nhanh và bật nhảy cao.\n"
            "- Nên nạp bữa nhẹ giàu carbohydrate và ít béo trước trận 60-90 phút để duy trì đường huyết ổn định.\n"
            "- Bù nước lọc kết hợp chất điện giải (natri, kali) đều đặn trong các quãng hội ý giúp ngăn ngừa chuột rút bắp chân.\n"
            "- Dành 10 phút giãn cơ đùi trước, đùi sau, bắp chân và ngủ đủ 7-8 giờ giúp khớp gối phục hồi tối ưu."
        ),
    },
    {
        "sport_type": "Bóng rổ",
        "category": "Chiến thuật & Luật chơi",
        "topic_title": "Nắm gọn luật bóng rổ 3x3 chuẩn FIBA: điểm 1-2, đồng hồ 12 giây và cách check bóng",
        "angle_notes": "Cẩm nang nhanh giúp các đội phong trào thi đấu tự tin tại các giải bóng rổ 3x3 cuối tuần.",
        "target_tone": "beginner",
        "cooldown_days": 30,
        "priority": 9,
        "verified_facts": (
            "- Trong bóng rổ 3x3 chuẩn FIBA, mỗi pha ghi điểm trong vòng cung tính 1 điểm, ngoài vòng cung tính 2 điểm.\n"
            "- Đồng hồ tấn công trong 3x3 chỉ có 12 giây cho mỗi đợt lên bóng nên nhịp độ thi đấu rất nhanh.\n"
            "- Sau khi ghi điểm, đội phòng thủ đưa bóng ra ngoài vạch vòng cung (clear the ball) trước khi tổ chức tấn công lại.\n"
            "- Trận đấu 3x3 kéo dài 10 phút bóng sống hoặc kết thúc sớm ngay khi một đội đạt 21 điểm trước."
        ),
    },
    {
        "sport_type": "Bóng rổ",
        "category": "Cẩm nang kỹ thuật",
        "topic_title": "Bài tập dẫn bóng hai tay và đổi hướng Crossover gọn gàng không mất nhịp",
        "angle_notes": "Lộ trình luyện cảm giác bóng 10 phút mỗi ngày giúp cầu thủ vòng ngoài xử lý tự tin trước áp lực kèm sát.",
        "target_tone": "beginner",
        "cooldown_days": 30,
        "priority": 8,
        "verified_facts": (
            "- Dẫn bóng bằng lực ép của các đầu ngón tay và cổ tay, giữ mắt nhìn thẳng quan sát đồng đội thay vì nhìn xuống bóng.\n"
            "- Hạ thấp trọng tâm và giữ bóng ở độ cao ngang gối giúp đối phương khó thọc tay cướp bóng.\n"
            "- Kỹ thuật đổi hướng Crossover hiệu quả nhờ sự kết hợp giữa bước chân đánh lừa (jab/hesitation) và tăng tốc ngay sau khi đổi tay.\n"
            "- Luyện đều cả tay thuận và tay không thuận giúp mở rộng gấp đôi góc đột phá trên sân."
        ),
    },
    {
        "sport_type": "Bóng rổ",
        "category": "Dụng cụ & Sân bãi",
        "topic_title": "Hướng dẫn chọn bóng rổ da PU hay cao su (size 6, size 7) và giày bám sân outdoor",
        "angle_notes": "Phân biệt bóng chuẩn nam/nữ, bóng 3x3 và tiêu chí chọn đế giày chịu mài mòn mặt sân xi măng.",
        "target_tone": "beginner",
        "cooldown_days": 30,
        "priority": 8,
        "verified_facts": (
            "- Bóng rổ chuẩn thi đấu 5x5 cho nam dùng cỡ số 7 (chu vi 75-78cm, nặng khoảng 600-650g); cho nữ dùng cỡ số 6.\n"
            "- Bóng thi đấu 3x3 chuẩn FIBA đặc biệt có kích thước nhỏ gọn cỡ số 6 nhưng trọng lượng nặng tương đương cỡ số 7.\n"
            "- Sân ngoài trời mặt bê tông/acrylic nên chọn bóng cao su hoặc da composite bền, cùng giày có đế cao su cứng rãnh sâu.\n"
            "- Sân trong nhà mặt gỗ ưu tiên bóng da PU mềm cho độ bám tay vượt trội và độ nảy chuẩn xác."
        ),
    },
    {
        "sport_type": "Bóng rổ",
        "category": "Chiến thuật & Luật chơi",
        "topic_title": "Kỹ năng phòng thủ 1 kèm 1 và xoay chuyển phòng thủ khu vực 2-3 hiệu quả",
        "angle_notes": "Cách giữ tư thế trượt ngang không bắt chéo chân và đọc hướng chuyền bóng cắt đường lên rổ.",
        "target_tone": "magazine",
        "cooldown_days": 30,
        "priority": 8,
        "verified_facts": (
            "- Tư thế phòng thủ bóng rổ chuẩn gồm gối khuỵu thấp, lưng thẳng, trượt bước ngang rộng vai và không bắt chéo hai chân.\n"
            "- Quan sát vùng hông của người cầm bóng giúp hạn chế bị đánh lừa bởi động tác giả đầu hoặc vai.\n"
            "- Phòng thủ khu vực 2-3 bố trí 2 hậu vệ vòng ngoài và 3 cầu thủ bọc lót khu vực dưới rổ, rất hiệu quả chống đột phá.\n"
            "- Kết thúc mỗi pha phòng thủ bằng kỹ thuật chắn người bắt bóng bật bảng (box-out) để không cho đối phương cơ hội thứ hai."
        ),
    },
    {
        "sport_type": "Bóng rổ",
        "category": "Cẩm nang kỹ thuật",
        "topic_title": "Kỹ thuật lên rổ 2 bước (Lay-up) chuẩn luật và cách dùng bảng rổ ghi điểm chắc chắn",
        "angle_notes": "Hướng dẫn phối hợp tay-chân cùng bên và căn điểm góc ô vuông trên bảng rổ cho người mới.",
        "target_tone": "beginner",
        "cooldown_days": 30,
        "priority": 7,
        "verified_facts": (
            "- Khi lên rổ tay phải, bước nhịp chuẩn là chân phải rồi chân trái bật nhảy, nâng gối phải đồng thời đặt bóng nhẹ lên góc trên bên phải ô vuông bảng rổ.\n"
            "- Sử dụng bảng rổ giúp giảm tốc độ bóng và tăng đáng kể tỷ lệ bóng đi vào vành rổ so với thả trực tiếp.\n"
            "- Bảo vệ bóng sát thân người trong 2 bước đà giúp hạn chế bị đối phương vỗ bóng từ phía sau.\n"
            "- Tập thành thạo cả lên rổ tay phải và tay trái giúp xử lý linh hoạt ở hai biên sân."
        ),
    },
    {
        "sport_type": "Bóng rổ",
        "category": "Dinh dưỡng & Thể lực",
        "topic_title": "Bài tập tăng sức bật và bảo vệ dây chằng cổ chân, đầu gối cho người chơi bóng rổ",
        "angle_notes": "Hướng dẫn kỹ thuật tiếp đất êm bằng mũi bàn chân và các bài tập sức mạnh chân cơ bản.",
        "target_tone": "magazine",
        "cooldown_days": 30,
        "priority": 7,
        "verified_facts": (
            "- Lật cổ chân khi tiếp đất sau pha tranh bóng bật bảng là chấn thương thường gặp nhất trong bóng rổ.\n"
            "- Kỹ thuật tiếp đất an toàn yêu cầu chạm mũi bàn chân trước, khuỵu gối mềm để phân tán xung lực thay vì khóa thẳng gối.\n"
            "- Bài tập sức mạnh cơ mông và đùi (squat, split squat, nâng gót chân) vừa tăng sức bật vừa bảo vệ khớp gối.\n"
            "- Khởi động kỹ khớp cổ chân và cơ gân kheo 10 phút trước khi vào sân giúp giảm rủi ro chấn thương rõ rệt."
        ),
    },
    {
        "sport_type": "Bóng rổ",
        "category": "Cẩm nang kỹ thuật",
        "topic_title": "Nghệ thuật chuyền bóng tốc độ (Chest Pass, Bounce Pass) và cắt vào rổ không bóng",
        "angle_notes": "Giúp đội phong trào chơi bóng đồng đội mượt mà thay vì phụ thuộc vào đột phá cá nhân.",
        "target_tone": "magazine",
        "cooldown_days": 30,
        "priority": 7,
        "verified_facts": (
            "- Chuyền ngang ngực (Chest Pass) đưa bóng nhanh và thẳng khi không có hậu vệ chắn trực tiếp giữa hai cầu thủ.\n"
            "- Chuyền đập đất (Bounce Pass) nên chạm sàn ở khoảng 2/3 quãng đường tới đồng đội để vượt qua tay chắn cao của hậu vệ.\n"
            "- Cắt vào khu vực hình thang (backdoor cut) ngay khi hậu vệ quay đầu nhìn bóng tạo nhiều cơ hội lên rổ trống trải.\n"
            "- Luân chuyển bóng nhanh buộc hàng thủ phải dịch chuyển liên tục và mở ra góc ném 3 điểm thoáng."
        ),
    },
    {
        "sport_type": "Bóng rổ",
        "category": "Dụng cụ & Sân bãi",
        "topic_title": "Mẹo bảo quản bóng rổ, bơm đúng áp suất và chọn phụ kiện bảo vệ cổ chân an toàn",
        "angle_notes": "Cách kiểm tra độ nảy chuẩn trước trận và lựa chọn băng dán/bọc gối phù hợp cho cầu thủ phong trào.",
        "target_tone": "beginner",
        "cooldown_days": 30,
        "priority": 6,
        "verified_facts": (
            "- Áp suất bơm bóng rổ tiêu chuẩn thường nằm trong khoảng 7-9 PSI (tùy khuyến nghị in gần van bơm của từng hãng).\n"
            "- Kiểm tra nhanh độ nảy: thả rơi bóng từ độ cao khoảng 1,8m xuống mặt sân phẳng, bóng chuẩn sẽ nảy lên khoảng 1,2-1,4m.\n"
            "- Làm ướt nhẹ kim bơm trước khi cắm vào van giúp bảo vệ gioăng cao su không bị xì hơi.\n"
            "- Lau sạch bụi mặt sân trên đế giày bằng khăn ẩm giữa giờ giúp duy trì độ bám sân khi phanh gấp."
        ),
    },
    {
        "sport_type": "Bóng rổ",
        "category": "Nhịp đập cộng đồng",
        "topic_title": "Văn hóa chơi bóng rổ pick-up 3x3 văn minh và kinh nghiệm ghép đội giao lưu cuối tuần",
        "angle_notes": "Tinh thần tự trọng luật, luân phiên giữ sân (winner stays) và kết nối nhóm bóng rổ trẻ qua SPORTY.",
        "target_tone": "hype",
        "cooldown_days": 30,
        "priority": 7,
        "verified_facts": (
            "- Các trận pick-up 3x3 thường áp dụng luật tự gọi lỗi trung thực và đội thắng ở lại đấu tiếp (giới hạn 2-3 trận liên tiếp để mọi nhóm đều được chơi).\n"
            "- Chia sẻ bóng đều tay, cổ vũ những pha phòng thủ nỗ lực giúp buổi giao lưu luôn sôi nổi và thân thiện.\n"
            "- Đặt sân bóng rổ có đèn chiếu sáng tốt và rổ lưới nguyên vẹn vào khung giờ chiều mát giúp trải nghiệm thi đấu trọn vẹn.\n"
            "- Tham gia các giải 3x3 cộng đồng định kỳ là cách tốt nhất để cọ xát chiến thuật và nâng tầm đồng đội."
        ),
    },
]


def now_vn_naive() -> datetime.datetime:
    """Current Vietnam time as timezone-naive datetime for consistent MSSQL DATETIME2 / SQLite storage."""
    return datetime.datetime.now(VIETNAM_TZ).replace(tzinfo=None, microsecond=0)


def fold_vietnamese(text: str) -> str:
    """Lowercase and remove Vietnamese diacritics cleanly (including đ/Đ -> d)."""
    if not text:
        return ""
    s = str(text).replace("đ", "d").replace("Đ", "D")
    s = unicodedata.normalize("NFD", s)
    s = "".join(ch for ch in s if unicodedata.category(ch) != "Mn")
    s = s.lower()
    s = re.sub(r"[^a-z0-9\s]", " ", s)
    return re.sub(r"\s+", " ", s).strip()


FOLDED_SPAM_BLOCKLIST: Tuple[str, ...] = tuple(fold_vietnamese(p) for p in SPAM_BLOCKLIST_PHRASES)

SPORT_ALIAS_MAP: Dict[str, str] = {
    "bong da": "Bóng đá",
    "football": "Bóng đá",
    "soccer": "Bóng đá",
    "futsal": "Bóng đá",
    "cau long": "Cầu lông",
    "badminton": "Cầu lông",
    "pickleball": "Pickleball",
    "tennis": "Tennis",
    "quan vot": "Tennis",
    "bong ro": "Bóng rổ",
    "basketball": "Bóng rổ",
    "the thao chung": "Thể thao chung",
    "other": "Thể thao chung",
}

CATEGORY_ALIAS_MAP: Dict[str, str] = {
    fold_vietnamese(c): c for c in EDITORIAL_CATEGORIES
}


def normalize_sport_label(raw: Optional[str]) -> Optional[str]:
    if not raw:
        return None
    s = str(raw).strip()
    if not s:
        return None
    folded = fold_vietnamese(s)
    if folded in ("all", "tat ca", "moi mon"):
        return None
    if s in CANONICAL_SPORTS:
        return s
    if folded in SPORT_ALIAS_MAP:
        return SPORT_ALIAS_MAP[folded]
    for canonical in CANONICAL_SPORTS:
        if fold_vietnamese(canonical) == folded:
            return canonical
    return None


def normalize_category_label(raw: Optional[str], default: str = "Cẩm nang kỹ thuật") -> str:
    if not raw:
        return default
    s = str(raw).strip()
    if not s:
        return default
    if s in EDITORIAL_CATEGORIES:
        return s
    folded = fold_vietnamese(s)
    if folded in CATEGORY_ALIAS_MAP:
        return CATEGORY_ALIAS_MAP[folded]
    for cat in EDITORIAL_CATEGORIES:
        if folded and folded in fold_vietnamese(cat):
            return cat
    return default


def parse_favorite_sports(raw: Any) -> List[str]:
    """Parse favoriteSports from comma-separated string, JSON list string, or list."""
    if raw is None:
        return []
    items: List[str] = []
    if isinstance(raw, (list, tuple, set)):
        candidates = list(raw)
    else:
        s = str(raw).strip()
        if not s:
            return []
        if s.startswith("["):
            try:
                parsed = json.loads(s)
                candidates = parsed if isinstance(parsed, list) else [s]
            except Exception:
                candidates = re.split(r"[,;|]+", s)
        else:
            candidates = re.split(r"[,;|]+", s)
    seen: Set[str] = set()
    for c in candidates:
        norm = normalize_sport_label(str(c))
        if norm and norm not in seen:
            seen.add(norm)
            items.append(norm)
    return items


def clean_plain_text(raw: str) -> str:
    """Strip any stray markup tags and normalize whitespace without third-party HTML parsers."""
    if not raw:
        return ""
    text = html.unescape(str(raw))
    if "<" in text and ">" in text:
        text = re.sub(r"<[^>]+>", " ", text)
    return re.sub(r"\s+", " ", text).strip()


def clean_multiline_text(raw: str) -> str:
    """Strip any stray markup tags while preserving intentional `\\n\\n` paragraph breaks."""
    if not raw:
        return ""
    text = html.unescape(str(raw)).replace("\r\n", "\n").replace("\r", "\n")
    if "<" in text and ">" in text:
        text = re.sub(r"<[^>]+>", " ", text)
    paras = [re.sub(r"[ \t]+", " ", p).strip() for p in re.split(r"\n{2,}", text) if p.strip()]
    return "\n\n".join(paras)


def _split_unified_sapo_to_bullets(raw_text: str, max_items: int = 3) -> List[str]:
    """Convert a unified Sapo paragraph or multi-line string into 1..3 clean summary bullets."""
    cleaned = str(raw_text or "").replace("\r\n", "\n").strip()
    if not cleaned:
        return []
    lines: List[str] = []
    for ln in cleaned.splitlines():
        bt = ln.strip().lstrip("-•*").strip()
        if "<" in bt and ">" in bt:
            bt = re.sub(r"<[^>]+>", "", bt).strip()
        if bt:
            lines.append(bt)
    if len(lines) == 1 and len(lines[0]) >= 30:
        sents = [s.strip() for s in re.split(r"(?<=[.!?])\s+", lines[0]) if len(s.strip()) >= 12]
        if len(sents) >= 2:
            return sents[:max_items]
    return lines[:max_items]


def make_unique_slug(title: str, seed_hash: str) -> str:
    folded = fold_vietnamese(title)
    base = re.sub(r"[^a-z0-9]+", "-", folded).strip("-")
    if not base:
        base = "tap-chi-sporty"
    suffix = (seed_hash or "")[:8]
    max_base_len = 180 - len(suffix) - 1
    base = base[:max_base_len].rstrip("-") or "tap-chi-sporty"
    return f"{base}-{suffix}"


def _ensure_sentence_punct(s: str) -> str:
    t = re.sub(r"\s+", " ", str(s or "")).strip()
    if not t:
        return ""
    if t[-1] not in ".!?…":
        t += "."
    return t


def _sanitize_media_path_guard(raw: Optional[str], *, strict: bool = False) -> Optional[str]:
    from app.extensions.internal_event_harvester import sanitize_internal_media_path
    return sanitize_internal_media_path(raw, strict=strict)


def _sanitize_cta_url_guard(raw: Optional[str], *, fallback: str = "/fields", strict: bool = False) -> str:
    from app.extensions.internal_event_harvester import sanitize_internal_cta_url
    return sanitize_internal_cta_url(raw, fallback=fallback, strict=strict)


def _assert_internal_url_guard(url: str) -> str:
    from app.extensions.internal_event_harvester import assert_internal_only_url
    return assert_internal_only_url(url)


def is_usable_thumbnail(url: Optional[str]) -> bool:
    """Strictly allow ONLY clean relative internal media paths (0% external http/https/protocol-relative hotlinks)."""
    if not url:
        return False
    u = str(url).strip()
    if len(u) < 6 or len(u) > 590:
        return False
    try:
        cleaned = _sanitize_media_path_guard(u, strict=True)
    except ValueError:
        return False
    if not cleaned:
        return False
    base_path = cleaned.lower().split("?", 1)[0].split("#", 1)[0]
    if base_path in SPORT_FALLBACK_COVERS.values():
        return True
    if base_path.startswith(("/api/news/covers/", "/api/news/backdrops/", "/api/ai/marketing/posters/", "/uploads/")):
        return base_path.endswith((".webp", ".png", ".jpg", ".jpeg"))
    return False


def _parse_markdown_sections_verbatim(raw_content: str) -> List[Dict[str, str]]:
    """Parse `## ` markdown headings into structured sections preserving Admin copy verbatim."""
    text = str(raw_content or "").replace("\r\n", "\n").strip()
    if not text:
        return []
    sections: List[Dict[str, str]] = []
    cur_heading = ""
    cur_lines: List[str] = []
    for line in text.split("\n"):
        stripped = line.strip()
        if stripped.startswith("## "):
            if cur_heading or cur_lines:
                body_txt = "\n".join(cur_lines).strip()
                if cur_heading or body_txt:
                    sections.append({"heading": cur_heading or "Nội dung chi tiết", "body": body_txt})
            cur_heading = stripped[3:].strip()
            cur_lines = []
        else:
            cur_lines.append(line)
    if cur_heading or cur_lines:
        body_txt = "\n".join(cur_lines).strip()
        if cur_heading or body_txt:
            sections.append({"heading": cur_heading or "Nội dung chi tiết", "body": body_txt})
    return sections


def _is_clean_internal_event_asset(url: Optional[str]) -> bool:
    """
    Strictly validate Tier-1 internal SPORTY event image assets:
    - MUST be a clean local relative path starting with `/` (NEVER `http://`, `https://`, `//`, `..`, `\\`).
    - MUST NOT be a generic low-res fallback cover (`/soccer_bg.png`, `/badminton_bg.png`, etc.).
    - MUST end in `.webp`, `.png`, `.jpg`, or `.jpeg` (ignoring `?v=...` query string).
    """
    if not url or not isinstance(url, str):
        return False
    u = url.strip()
    if len(u) < 6 or len(u) > 590:
        return False
    low = u.lower()
    if not u.startswith("/") or u.startswith("//"):
        return False
    if low.startswith(("http://", "https://", "data:", "javascript:", "blob:")):
        return False
    if ".." in u or "\x00" in u or "\\" in u:
        return False
    base_path = low.split("?", 1)[0].split("#", 1)[0]
    if base_path in SPORT_FALLBACK_COVERS.values():
        return False
    return base_path.endswith((".webp", ".png", ".jpg", ".jpeg"))


def _extract_critical_errors(warnings: Sequence[str]) -> List[str]:
    """Extract canonical critical error codes persisted in quality_warnings_json."""
    found: List[str] = []
    for raw in warnings or ():
        item = str(raw or "").strip()
        if not item:
            continue
        for code in KNOWN_CRITICAL_ERROR_CODES:
            if item == code or item.startswith(f"{code}:") or item.startswith(f"[{code}]"):
                if code not in found:
                    found.append(code)
                break
    return found


def fallback_cover_for_sport(sport_type: str) -> str:
    return SPORT_FALLBACK_COVERS.get(sport_type, "/soccer_bg.png")


def contains_blocked_spam(title: str, body: str = "") -> Tuple[bool, Optional[str]]:
    raw_text = f"{title or ''} {body or ''}".strip()
    if not raw_text:
        return False, None
    lowered_accented = unicodedata.normalize("NFC", raw_text).lower()
    lowered_folded = fold_vietnamese(raw_text)
    accent_sensitive = {"bán độ", "cá độ"}
    for idx, phrase in enumerate(SPAM_BLOCKLIST_PHRASES):
        if phrase in accent_sensitive:
            if re.search(rf"(?<![\wÀ-ỹ]){re.escape(phrase)}(?![\wÀ-ỹ])", lowered_accented):
                return True, phrase
        else:
            folded_phrase = FOLDED_SPAM_BLOCKLIST[idx]
            if folded_phrase and re.search(rf"(?<![a-z0-9]){re.escape(folded_phrase)}(?![a-z0-9])", lowered_folded):
                return True, phrase
    return False, None


def validate_cron_hours_csv(raw: Any) -> str:
    if isinstance(raw, (list, tuple)):
        parts = [str(x).strip() for x in raw]
    else:
        parts = re.split(r"[,;\s]+", str(raw or "").strip())
    hours: List[int] = []
    for p in parts:
        if not p:
            continue
        try:
            h = int(p)
        except Exception:
            continue
        if 0 <= h <= 23 and h not in hours:
            hours.append(h)
    hours.sort()
    if not hours:
        return "5,10,15"
    return ",".join(str(h) for h in hours)


def validate_cron_hours_csv_strict(raw: Any) -> str:
    """Strict validator for admin settings updates: every token must be an integer 0..23."""
    if isinstance(raw, (list, tuple)):
        parts = [str(x).strip() for x in raw if str(x).strip()]
    else:
        parts = [p for p in re.split(r"[,;\s]+", str(raw or "").strip()) if p]
    if not parts:
        raise ValueError("publish_hours_csv phải chứa ít nhất 1 khung giờ hợp lệ (0..23).")
    hours: List[int] = []
    for p in parts:
        if not re.fullmatch(r"-?\d+", p):
            raise ValueError(f"Khung giờ xuất bản không hợp lệ: '{p}' (chỉ nhận số nguyên 0..23).")
        h = int(p)
        if h < 0 or h > 23:
            raise ValueError(f"Khung giờ xuất bản ngoài phạm vi 0..23: {h}.")
        if h not in hours:
            hours.append(h)
    hours.sort()
    return ",".join(str(h) for h in hours)


def format_cron_display(cron_hours_csv: str, cron_minute: int) -> List[str]:
    clean_csv = validate_cron_hours_csv(cron_hours_csv)
    minute = max(0, min(59, int(cron_minute)))
    return [f"{int(h):02d}:{minute:02d}" for h in clean_csv.split(",") if h.strip()]


def most_recent_scheduled_slot(
    cron_hours_csv: str,
    cron_minute: int,
    now_dt: Optional[datetime.datetime] = None,
) -> datetime.datetime:
    """Compute the most recent scheduled off-peak slot <= now_dt in Asia/Ho_Chi_Minh."""
    ref = (now_dt or now_vn_naive()).replace(microsecond=0)
    if ref.tzinfo is not None:
        ref = ref.astimezone(VIETNAM_TZ).replace(tzinfo=None, microsecond=0)
    clean_csv = validate_cron_hours_csv(cron_hours_csv)
    hours = sorted({int(h) for h in clean_csv.split(",") if h.strip()})
    if not hours:
        hours = [5, 10, 15]
    minute = max(0, min(59, int(cron_minute)))

    today_slots = [ref.replace(hour=h, minute=minute, second=0, microsecond=0) for h in hours]
    past_today = [slot for slot in today_slots if slot <= ref]
    if past_today:
        return max(past_today)
    yesterday = ref - datetime.timedelta(days=1)
    return yesterday.replace(hour=max(hours), minute=minute, second=0, microsecond=0)


def parse_vn_datetime(val: Any) -> Optional[datetime.datetime]:
    """
    Convert ANY ISO-8601 datetime (`Z`, `+07:00`, arbitrary offset, or naive Vietnam local string)
    into a naive `Asia/Ho_Chi_Minh` (UTC+7) datetime matching `now_vn_naive()`.
    Ensures zero 7-hour drift between Python and MSSQL DATETIME2 / SQLite TEXT.
    """
    if val is None:
        return None
    if isinstance(val, datetime.datetime):
        if val.tzinfo is not None:
            return val.astimezone(VIETNAM_TZ).replace(tzinfo=None, microsecond=0)
        return val.replace(microsecond=0)
    if isinstance(val, datetime.date):
        return datetime.datetime(val.year, val.month, val.day, 0, 0, 0)
    s = str(val).strip()
    if not s:
        return None
    try:
        iso_cand = s[:-1] + "+00:00" if s.endswith(("Z", "z")) else s
        iso_cand = re.sub(r"(\.\d{6})\d+", r"\1", iso_cand)
        dt = datetime.datetime.fromisoformat(iso_cand)
        if dt.tzinfo is not None:
            return dt.astimezone(VIETNAM_TZ).replace(tzinfo=None, microsecond=0)
        return dt.replace(microsecond=0)
    except Exception:
        pass
    for fmt in (
        "%Y-%m-%d %H:%M:%S",
        "%Y-%m-%dT%H:%M:%S",
        "%Y-%m-%d %H:%M",
        "%Y-%m-%dT%H:%M",
        "%Y-%m-%d",
        "%d/%m/%Y %H:%M",
        "%d/%m/%Y",
    ):
        try:
            return datetime.datetime.strptime(s[: len(fmt) + 4].strip(), fmt)
        except Exception:
            continue
    return None


def _parse_db_datetime(val: Any) -> Optional[datetime.datetime]:
    return parse_vn_datetime(val)


def _load_editorial_topic_seeds() -> List[Dict[str, Any]]:
    """Load the canonical 60 verified topic seeds from `editorial_topic_seeds.py` with fallback."""
    try:
        from app.extensions.editorial_topic_seeds import EDITORIAL_TOPIC_SEEDS
        if isinstance(EDITORIAL_TOPIC_SEEDS, list) and len(EDITORIAL_TOPIC_SEEDS) >= 60:
            return list(EDITORIAL_TOPIC_SEEDS)
    except Exception:
        pass
    return list(DEFAULT_SEED_TOPICS)


def _normalize_topic_tone(raw: Any) -> str:
    val = str(raw or "MAGAZINE").strip().upper()
    if val in ("MAGAZINE", "HYPE", "BEGINNER"):
        return val
    return "MAGAZINE"


def _default_cta_for_sport_label(sport_type: str) -> Tuple[str, str]:
    from app.extensions.sports_entity_normalizer import get_default_cta_for_sport

    cta = get_default_cta_for_sport(sport_type)
    return (cta["cta_label"], cta["cta_url"])


def _fmt_dt_str(val: Any) -> Optional[str]:
    if val is None:
        return None
    if isinstance(val, datetime.datetime):
        return val.strftime("%Y-%m-%dT%H:%M:%S")
    s = str(val).strip()
    if not s:
        return None
    if " " in s and "T" not in s and len(s) >= 19:
        return s[:19].replace(" ", "T")
    return s


def _fmt_dt_db(dt: datetime.datetime) -> str:
    return dt.strftime("%Y-%m-%d %H:%M:%S")


def _safe_json_list(raw: Any) -> List[str]:
    if isinstance(raw, list):
        return [str(x) for x in raw if str(x).strip()]
    if not raw:
        return []
    try:
        parsed = json.loads(str(raw))
        if isinstance(parsed, list):
            return [str(x) for x in parsed if str(x).strip()]
    except Exception:
        pass
    return []


def _safe_json_sections(raw: Any) -> Tuple[List[Dict[str, str]], str]:
    sections: List[Dict[str, str]] = []
    embedded_tip = ""
    if not raw:
        return sections, embedded_tip
    parsed: Any = raw
    if isinstance(raw, str):
        try:
            parsed = json.loads(raw)
        except Exception:
            return sections, embedded_tip
    if isinstance(parsed, dict):
        embedded_tip = str(parsed.get("practical_tip") or parsed.get("court_tip") or "").strip()
        parsed = parsed.get("sections") or []
    if isinstance(parsed, list):
        for item in parsed:
            if not isinstance(item, dict):
                continue
            heading = clean_plain_text(str(item.get("heading") or item.get("title") or "")).strip()
            body = clean_multiline_text(str(item.get("body") or item.get("content") or ""))
            if heading or body:
                sections.append({"heading": heading or "Phân tích chuyên môn", "body": body})
    return sections, embedded_tip


def _compose_digest_from_sections(sections: List[Dict[str, str]], practical_tip: str = "") -> str:
    parts: List[str] = []
    for sec in sections:
        heading = str(sec.get("heading") or "").strip()
        body = str(sec.get("body") or "").strip()
        if heading and body:
            parts.append(f"{heading}\n{body}")
        elif body:
            parts.append(body)
        elif heading:
            parts.append(heading)
    tip = str(practical_tip or "").strip()
    if tip:
        parts.append(f"Mẹo ra sân từ SPORTY: {tip}")
    return "\n\n".join(parts).strip()


def _parse_facts_lines(raw: Any) -> List[str]:
    if not raw:
        return []
    if isinstance(raw, list):
        return [clean_plain_text(str(x)).lstrip("-•*").strip() for x in raw if str(x).strip()]
    lines = [clean_plain_text(ln).lstrip("-•*").strip() for ln in str(raw).splitlines()]
    return [ln for ln in lines if ln]


def _measure_gpu_vram_mb() -> int:
    """Best-effort non-blocking nvidia-smi VRAM probe (returns 0 if no GPU/nvidia-smi)."""
    try:
        res = subprocess.run(
            ["nvidia-smi", "--query-gpu=memory.used", "--format=csv,noheader,nounits"],
            capture_output=True,
            text=True,
            timeout=2.5,
            check=False,
        )
        if res.returncode == 0 and res.stdout.strip():
            first_line = res.stdout.strip().splitlines()[0].strip()
            return max(0, int(float(first_line)))
    except Exception:
        pass
    return 0


class SportsNewsEngine:
    """
    SPORTY Autonomous AI Newsroom Engine v2.0.
    100% internal editorial generation, threshold-gated off-peak auto-publishing,
    semantic dedup, 6-template CPU WebP covers, expiration sweep, rolling archive,
    and permalink preservation.
    """

    def __init__(
        self,
        sqlite_path: Optional[Path] = None,
        force_sqlite: bool = False,
    ):
        self._sqlite_path = Path(sqlite_path) if sqlite_path else DEFAULT_FALLBACK_SQLITE_PATH
        self._force_sqlite = force_sqlite
        self._mssql_migrated = False
        self._sqlite_migrated = False
        self._sync_lock = asyncio.Lock()
        self._read_lock = threading.Lock()
        self._read_conn = None
        self._scheduler: Optional[AsyncIOScheduler] = None
        self._job_id = "newsroom_autopilot_cron"
        self._sweep_job_id = "newsroom_lifecycle_ticker"
        self._fixtures_sync_job_id = "fixtures_sync"
        self._cached_min_auto_publish_score: int = int(DEFAULT_SETTINGS["min_auto_publish_score"])
        self._recent_audit_cache: Optional[Tuple[float, List[Dict[str, Any]], List[str]]] = None

    # ------------------------------------------------------------------
    # Database Layer (MSSQL sporty_ai_db primary + SQLite fallback parity)
    # ------------------------------------------------------------------

    def _get_mssql_conn(self):
        if self._force_sqlite:
            return None
        return get_connection()

    def _close_read_conn(self) -> None:
        if self._read_conn is not None:
            try:
                self._read_conn.close()
            except Exception:
                pass
            self._read_conn = None

    def _query_mssql_fast(self, query: str, params: Tuple[Any, ...] = ()) -> Optional[List[Dict[str, Any]]]:
        if self._force_sqlite:
            return None
        with self._read_lock:
            for attempt in range(2):
                if self._read_conn is None:
                    self._read_conn = self._get_mssql_conn()
                    if self._read_conn is None:
                        return None
                    try:
                        self._read_conn.autocommit(True)
                    except Exception:
                        pass
                try:
                    with self._read_conn.cursor(as_dict=True) as cursor:
                        cursor.execute(query, params)
                        return cursor.fetchall() or []
                except Exception as exc:
                    logger.debug("[Newsroom] Fast read conn retry (%d): %s", attempt + 1, exc)
                    self._close_read_conn()
            return None

    def _get_sqlite_conn(self) -> sqlite3.Connection:
        self._sqlite_path.parent.mkdir(parents=True, exist_ok=True)
        conn = sqlite3.connect(str(self._sqlite_path), timeout=15.0)
        conn.row_factory = sqlite3.Row
        return conn

    def _ensure_sqlite_schema(self) -> None:
        if self._sqlite_migrated:
            return
        conn = self._get_sqlite_conn()
        try:
            cur = conn.cursor()
            cur.executescript(
                """
                DROP TABLE IF EXISTS SportsNewsSeenHashes;

                CREATE TABLE IF NOT EXISTS SportsNewsSettings (
                    id INTEGER PRIMARY KEY CHECK (id = 1),
                    auto_sync_enabled INTEGER NOT NULL DEFAULT 1,
                    cron_hours_csv TEXT NOT NULL DEFAULT '5,10,15',
                    cron_minute INTEGER NOT NULL DEFAULT 30,
                    auto_publish_enabled INTEGER NOT NULL DEFAULT 1,
                    min_auto_publish_score INTEGER NOT NULL DEFAULT 85,
                    publish_hours_csv TEXT NOT NULL DEFAULT '5,10,15',
                    publish_minute INTEGER NOT NULL DEFAULT 30,
                    articles_per_run INTEGER NOT NULL DEFAULT 1,
                    max_active_articles INTEGER NOT NULL DEFAULT 40,
                    purge_mode TEXT NOT NULL DEFAULT 'ROLLING_ARCHIVE',
                    article_model TEXT NOT NULL DEFAULT 'sporty-editorial-writer:latest',
                    balance_five_sports INTEGER NOT NULL DEFAULT 1,
                    schema_version INTEGER NOT NULL DEFAULT 2,
                    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
                );

                CREATE TABLE IF NOT EXISTS SportsNewsArticles (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    slug TEXT NOT NULL UNIQUE,
                    batch_code TEXT NULL,
                    sport_type TEXT NOT NULL,
                    category TEXT NOT NULL DEFAULT 'Cẩm nang kỹ thuật',
                    title TEXT NOT NULL,
                    summary_bullets_json TEXT NOT NULL,
                    digest_content TEXT NOT NULL,
                    thumbnail_url TEXT NULL,
                    cover_template TEXT NULL,
                    source_name TEXT NOT NULL DEFAULT 'Ban Biên Tập SPORTY',
                    author_label TEXT NOT NULL DEFAULT 'Ban Biên Tập SPORTY',
                    source_url TEXT NULL,
                    url_hash TEXT NULL,
                    reading_time_min INTEGER NOT NULL DEFAULT 2,
                    view_count INTEGER NOT NULL DEFAULT 0,
                    is_pinned INTEGER NOT NULL DEFAULT 0,
                    status TEXT NOT NULL DEFAULT 'PUBLISHED'
                        CONSTRAINT CK_SportsNewsArticles_ValidStatus
                        CHECK (status IN ('PUBLISHED', 'NEEDS_REVIEW', 'DRAFT', 'SCHEDULED', 'HIDDEN', 'ARCHIVED')),
                    publish_mode TEXT NOT NULL DEFAULT 'AUTO',
                    published_at TEXT NOT NULL,
                    synced_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    scheduled_publish_at TEXT NULL,
                    expires_at TEXT NULL,
                    linked_entity_ref TEXT NULL,
                    origin_type TEXT NOT NULL DEFAULT 'AI_TOPIC',
                    source_event_type TEXT NULL,
                    source_event_id TEXT NULL,
                    topic_prompt TEXT NULL,
                    fact_brief_json TEXT NULL,
                    sections_json TEXT NULL,
                    practical_tip TEXT NULL,
                    court_tip TEXT NULL,
                    cta_url TEXT NULL,
                    cta_label TEXT NULL,
                    ai_model_used TEXT NULL,
                    quality_score INTEGER NOT NULL DEFAULT 100,
                    quality_warnings_json TEXT NULL,
                    semantic_fingerprint TEXT NULL,
                    auto_published_at TEXT NULL,
                    is_manual INTEGER NOT NULL DEFAULT 0,
                    updated_at TEXT NULL,
                    CONSTRAINT CK_SportsNews_SelfCreatedOrigin
                        CHECK (origin_type IN ('ADMIN_MANUAL', 'AI_EVENT', 'AI_TOPIC', 'AI_COMMUNITY_DIGEST', 'AI_EVENT_BRIEF')),
                    CONSTRAINT CK_SportsNews_NoExternalSourceUrl
                        CHECK (source_url IS NULL),
                    CONSTRAINT CK_SportsNews_NoExternalImageHotlink
                        CHECK (
                            thumbnail_url IS NULL
                            OR (
                                LOWER(thumbnail_url) NOT LIKE 'http://%'
                                AND LOWER(thumbnail_url) NOT LIKE 'https://%'
                                AND thumbnail_url NOT LIKE '//%'
                            )
                        )
                );

                CREATE TABLE IF NOT EXISTS SportsNewsTopicQueue (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    sport_type TEXT NOT NULL,
                    category TEXT NULL DEFAULT 'Cẩm nang kỹ thuật',
                    topic_title TEXT NOT NULL,
                    editorial_angle TEXT NULL,
                    angle_notes TEXT NULL,
                    fact_bullets_json TEXT NULL,
                    target_tone TEXT NOT NULL DEFAULT 'MAGAZINE',
                    cooldown_days INTEGER NOT NULL DEFAULT 30,
                    verified_facts TEXT NOT NULL DEFAULT '',
                    cta_label TEXT NULL,
                    cta_url TEXT NULL,
                    priority INTEGER NOT NULL DEFAULT 50,
                    is_active INTEGER NOT NULL DEFAULT 1,
                    times_used INTEGER NOT NULL DEFAULT 0,
                    status TEXT NOT NULL DEFAULT 'PENDING',
                    last_used_at TEXT NULL,
                    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                    updated_at TEXT NULL
                );

                CREATE TABLE IF NOT EXISTS SportsNewsPublishLogs (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    run_code TEXT NOT NULL,
                    trigger_source TEXT NOT NULL,
                    attempted_count INTEGER NOT NULL DEFAULT 0,
                    auto_published_count INTEGER NOT NULL DEFAULT 0,
                    needs_review_count INTEGER NOT NULL DEFAULT 0,
                    dedup_rejected_count INTEGER NOT NULL DEFAULT 0,
                    scheduled_released_count INTEGER NOT NULL DEFAULT 0,
                    expired_archived_count INTEGER NOT NULL DEFAULT 0,
                    rolling_archived_count INTEGER NOT NULL DEFAULT 0,
                    avg_quality_score INTEGER NOT NULL DEFAULT 0,
                    peak_vram_mb INTEGER NOT NULL DEFAULT 0,
                    duration_ms INTEGER NOT NULL DEFAULT 0,
                    status TEXT NOT NULL,
                    details_json TEXT NULL,
                    error_message TEXT NULL,
                    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
                );
                """
            )

            # Check if an existing legacy SQLite SportsNewsArticles table needs v2 upgrade / CHECK constraint
            tbl_sql_row = cur.execute(
                "SELECT sql FROM sqlite_master WHERE type='table' AND name='SportsNewsArticles'"
            ).fetchone()
            tbl_sql = str(tbl_sql_row["sql"] or "") if tbl_sql_row else ""
            existing_art_cols = {
                row["name"] for row in cur.execute("PRAGMA table_info(SportsNewsArticles)").fetchall()
            }
            art_additions = (
                ("batch_code", "TEXT NULL"),
                ("published_at", "TEXT NOT NULL DEFAULT ''"),
                ("category", "TEXT NOT NULL DEFAULT 'Cẩm nang kỹ thuật'"),
                ("cover_template", "TEXT NULL"),
                ("author_label", "TEXT NOT NULL DEFAULT 'Ban Biên Tập SPORTY AI'"),
                ("publish_mode", "TEXT NOT NULL DEFAULT 'AUTO'"),
                ("scheduled_publish_at", "TEXT NULL"),
                ("expires_at", "TEXT NULL"),
                ("linked_entity_ref", "TEXT NULL"),
                ("origin_type", "TEXT NOT NULL DEFAULT 'AI_TOPIC'"),
                ("source_event_type", "TEXT NULL"),
                ("source_event_id", "TEXT NULL"),
                ("topic_prompt", "TEXT NULL"),
                ("fact_brief_json", "TEXT NULL"),
                ("sections_json", "TEXT NULL"),
                ("practical_tip", "TEXT NULL"),
                ("court_tip", "TEXT NULL"),
                ("cta_url", "TEXT NULL"),
                ("cta_label", "TEXT NULL"),
                ("ai_model_used", "TEXT NULL"),
                ("quality_score", "INTEGER NOT NULL DEFAULT 100"),
                ("quality_warnings_json", "TEXT NULL"),
                ("semantic_fingerprint", "TEXT NULL"),
                ("auto_published_at", "TEXT NULL"),
                ("is_manual", "INTEGER NOT NULL DEFAULT 0"),
                ("updated_at", "TEXT NULL"),
            )
            for col_name, col_def in art_additions:
                if col_name not in existing_art_cols:
                    cur.execute(f"ALTER TABLE SportsNewsArticles ADD COLUMN {col_name} {col_def}")

            # Sync court_tip <-> practical_tip, normalize synthetic sporty:// source_url, scrub external rows & hotlinks
            cur.execute(
                "UPDATE SportsNewsArticles SET court_tip = practical_tip WHERE (court_tip IS NULL OR TRIM(court_tip) = '') AND practical_tip IS NOT NULL"
            )
            cur.execute(
                "UPDATE SportsNewsArticles SET practical_tip = court_tip WHERE (practical_tip IS NULL OR TRIM(practical_tip) = '') AND court_tip IS NOT NULL"
            )
            cur.execute(
                "UPDATE SportsNewsArticles SET status = 'DRAFT' WHERE status IS NULL OR status NOT IN ('PUBLISHED','NEEDS_REVIEW','DRAFT','SCHEDULED','HIDDEN','ARCHIVED')"
            )
            cur.execute(
                """
                UPDATE SportsNewsArticles
                SET source_url = NULL,
                    source_name = 'Ban Biên Tập SPORTY',
                    author_label = COALESCE(NULLIF(TRIM(author_label), ''), 'Ban Biên Tập SPORTY')
                WHERE origin_type IN ('ADMIN_MANUAL', 'AI_EVENT', 'AI_TOPIC', 'AI_COMMUNITY_DIGEST', 'AI_EVENT_BRIEF')
                  AND source_url IS NOT NULL
                  AND LOWER(TRIM(source_url)) LIKE 'sporty://%'
                """
            )
            _legacy_scrub_like = "%" + "\u0110\u1ecdc b\u00e0i g\u1ed1c" + "%"
            cur.execute(
                """
                DELETE FROM SportsNewsArticles
                WHERE origin_type IS NULL
                   OR origin_type NOT IN ('ADMIN_MANUAL', 'AI_EVENT', 'AI_TOPIC', 'AI_COMMUNITY_DIGEST', 'AI_EVENT_BRIEF')
                   OR source_url IS NOT NULL
                   OR digest_content LIKE ?
                """,
                (_legacy_scrub_like,),
            )
            hotlink_rows_sq = cur.execute(
                """
                SELECT id, slug, title, sport_type, origin_type, category
                FROM SportsNewsArticles
                WHERE thumbnail_url IS NOT NULL
                  AND (
                      LOWER(TRIM(thumbnail_url)) LIKE 'http://%'
                      OR LOWER(TRIM(thumbnail_url)) LIKE 'https://%'
                      OR TRIM(thumbnail_url) LIKE '//%'
                  )
                """
            ).fetchall()
            if hotlink_rows_sq:
                cur.execute(
                    """
                    UPDATE SportsNewsArticles
                    SET thumbnail_url = NULL
                    WHERE thumbnail_url IS NOT NULL
                      AND (
                          LOWER(TRIM(thumbnail_url)) LIKE 'http://%'
                          OR LOWER(TRIM(thumbnail_url)) LIKE 'https://%'
                          OR TRIM(thumbnail_url) LIKE '//%'
                      )
                    """
                )
                for hrow in hotlink_rows_sq:
                    try:
                        from app.extensions.news_cover_renderer import render_editorial_cover
                        cov = render_editorial_cover(
                            slug=str(hrow["slug"] or f"article-{hrow['id']}"),
                            title=str(hrow["title"] or "Tin thể thao SPORTY"),
                            sport_type=str(hrow["sport_type"] or "Bóng đá"),
                            origin_type=str(hrow["origin_type"] or "AI_TOPIC"),
                            category=str(hrow["category"] or "Cẩm nang kỹ thuật"),
                        )
                        if isinstance(cov, dict) and cov.get("thumbnail_url"):
                            cur.execute(
                                "UPDATE SportsNewsArticles SET thumbnail_url = ?, cover_template = ? WHERE id = ?",
                                (str(cov["thumbnail_url"])[:600], str(cov.get("cover_template") or "") or None, int(hrow["id"])),
                            )
                    except Exception as cov_exc:
                        logger.debug("[Newsroom] SQLite hotlink cover scrub fallback (%s): %s", hrow["id"], cov_exc)

            # Rebuild SQLite table cleanly if missing any of the 3 copyright CHECK constraints, ADMIN_MANUAL, or legacy UNIQUE url_hash
            needs_sqlite_rebuild = (
                "CK_SportsNews_SelfCreatedOrigin" not in tbl_sql
                or "CK_SportsNews_NoExternalSourceUrl" not in tbl_sql
                or "CK_SportsNews_NoExternalImageHotlink" not in tbl_sql
                or "ADMIN_MANUAL" not in tbl_sql
                or "url_hash TEXT NOT NULL UNIQUE" in tbl_sql
            )
            if needs_sqlite_rebuild:
                cur.executescript(
                    """
                    CREATE TABLE SportsNewsArticles_v2 (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        slug TEXT NOT NULL UNIQUE,
                        batch_code TEXT NULL,
                        sport_type TEXT NOT NULL,
                        category TEXT NOT NULL DEFAULT 'Cẩm nang kỹ thuật',
                        title TEXT NOT NULL,
                        summary_bullets_json TEXT NOT NULL,
                        digest_content TEXT NOT NULL,
                        thumbnail_url TEXT NULL,
                        cover_template TEXT NULL,
                        source_name TEXT NOT NULL DEFAULT 'Ban Biên Tập SPORTY',
                        author_label TEXT NOT NULL DEFAULT 'Ban Biên Tập SPORTY',
                        source_url TEXT NULL,
                        url_hash TEXT NULL,
                        reading_time_min INTEGER NOT NULL DEFAULT 2,
                        view_count INTEGER NOT NULL DEFAULT 0,
                        is_pinned INTEGER NOT NULL DEFAULT 0,
                        status TEXT NOT NULL DEFAULT 'PUBLISHED'
                            CONSTRAINT CK_SportsNewsArticles_ValidStatus
                            CHECK (status IN ('PUBLISHED', 'NEEDS_REVIEW', 'DRAFT', 'SCHEDULED', 'HIDDEN', 'ARCHIVED')),
                        publish_mode TEXT NOT NULL DEFAULT 'AUTO',
                        published_at TEXT NOT NULL,
                        synced_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
                        scheduled_publish_at TEXT NULL,
                        expires_at TEXT NULL,
                        linked_entity_ref TEXT NULL,
                        origin_type TEXT NOT NULL DEFAULT 'AI_TOPIC',
                        source_event_type TEXT NULL,
                        source_event_id TEXT NULL,
                        topic_prompt TEXT NULL,
                        fact_brief_json TEXT NULL,
                        sections_json TEXT NULL,
                        practical_tip TEXT NULL,
                        court_tip TEXT NULL,
                        cta_url TEXT NULL,
                        cta_label TEXT NULL,
                        ai_model_used TEXT NULL,
                        quality_score INTEGER NOT NULL DEFAULT 100,
                        quality_warnings_json TEXT NULL,
                        semantic_fingerprint TEXT NULL,
                        auto_published_at TEXT NULL,
                        is_manual INTEGER NOT NULL DEFAULT 0,
                        updated_at TEXT NULL,
                        CONSTRAINT CK_SportsNews_SelfCreatedOrigin
                            CHECK (origin_type IN ('ADMIN_MANUAL', 'AI_EVENT', 'AI_TOPIC', 'AI_COMMUNITY_DIGEST', 'AI_EVENT_BRIEF')),
                        CONSTRAINT CK_SportsNews_NoExternalSourceUrl
                            CHECK (source_url IS NULL),
                        CONSTRAINT CK_SportsNews_NoExternalImageHotlink
                            CHECK (
                                thumbnail_url IS NULL
                                OR (
                                    LOWER(thumbnail_url) NOT LIKE 'http://%'
                                    AND LOWER(thumbnail_url) NOT LIKE 'https://%'
                                    AND thumbnail_url NOT LIKE '//%'
                                )
                            )
                    );
                    INSERT INTO SportsNewsArticles_v2 (
                        id, slug, batch_code, sport_type, category, title, summary_bullets_json,
                        digest_content, thumbnail_url, cover_template, source_name, author_label,
                        source_url, url_hash, reading_time_min, view_count, is_pinned, status,
                        publish_mode, published_at, synced_at, scheduled_publish_at, expires_at,
                        linked_entity_ref, origin_type, source_event_type, source_event_id,
                        topic_prompt, fact_brief_json, sections_json, practical_tip, court_tip,
                        cta_url, cta_label, ai_model_used, quality_score, quality_warnings_json,
                        semantic_fingerprint, auto_published_at, is_manual, updated_at
                    )
                    SELECT
                        id, slug, batch_code, sport_type,
                        COALESCE(NULLIF(category, ''), 'Cẩm nang kỹ thuật'),
                        title, summary_bullets_json, digest_content, thumbnail_url, cover_template,
                        COALESCE(NULLIF(source_name, ''), 'Ban Biên Tập SPORTY'),
                        COALESCE(NULLIF(author_label, ''), 'Ban Biên Tập SPORTY'),
                        NULL, url_hash, reading_time_min, view_count, is_pinned, status,
                        COALESCE(NULLIF(publish_mode, ''), 'AUTO'),
                        COALESCE(NULLIF(published_at, ''), NULLIF(synced_at, ''), CURRENT_TIMESTAMP),
                        COALESCE(NULLIF(synced_at, ''), CURRENT_TIMESTAMP),
                        scheduled_publish_at, expires_at,
                        linked_entity_ref, origin_type, source_event_type, source_event_id,
                        topic_prompt, fact_brief_json, sections_json,
                        COALESCE(NULLIF(practical_tip, ''), court_tip),
                        COALESCE(NULLIF(court_tip, ''), practical_tip),
                        cta_url, cta_label, ai_model_used, quality_score, quality_warnings_json,
                        semantic_fingerprint, auto_published_at, is_manual, updated_at
                    FROM SportsNewsArticles
                    WHERE origin_type IN ('ADMIN_MANUAL', 'AI_EVENT', 'AI_TOPIC', 'AI_COMMUNITY_DIGEST', 'AI_EVENT_BRIEF')
                      AND source_url IS NULL;
                    DROP TABLE SportsNewsArticles;
                    ALTER TABLE SportsNewsArticles_v2 RENAME TO SportsNewsArticles;
                    """
                )

            cur.executescript(
                """
                CREATE INDEX IF NOT EXISTS IX_SportsNewsArticles_feed
                    ON SportsNewsArticles(status, sport_type, is_pinned DESC, published_at DESC);
                CREATE INDEX IF NOT EXISTS IX_SportsNewsArticles_feed_v2
                    ON SportsNewsArticles(status, sport_type, category, is_pinned DESC, published_at DESC);
                CREATE INDEX IF NOT EXISTS IX_SportsNewsArticles_category
                    ON SportsNewsArticles(status, category, published_at DESC);
                CREATE INDEX IF NOT EXISTS IX_SportsNewsArticles_scheduled
                    ON SportsNewsArticles(status, scheduled_publish_at);
                CREATE INDEX IF NOT EXISTS IX_SportsNewsArticles_expires
                    ON SportsNewsArticles(status, expires_at);
                """
            )

            # Upgrade SportsNewsSettings columns & migrate v1 -> v2 singleton defaults once
            existing_set_cols = {
                row["name"] for row in cur.execute("PRAGMA table_info(SportsNewsSettings)").fetchall()
            }
            set_additions = (
                ("auto_sync_enabled", "INTEGER NOT NULL DEFAULT 1"),
                ("cron_hours_csv", "TEXT NOT NULL DEFAULT '5,10,15'"),
                ("cron_minute", "INTEGER NOT NULL DEFAULT 30"),
                ("auto_publish_enabled", "INTEGER NOT NULL DEFAULT 1"),
                ("min_auto_publish_score", "INTEGER NOT NULL DEFAULT 85"),
                ("publish_hours_csv", "TEXT NOT NULL DEFAULT '5,10,15'"),
                ("publish_minute", "INTEGER NOT NULL DEFAULT 30"),
                ("articles_per_run", "INTEGER NOT NULL DEFAULT 1"),
                ("max_active_articles", "INTEGER NOT NULL DEFAULT 40"),
                ("purge_mode", "TEXT NOT NULL DEFAULT 'ROLLING_ARCHIVE'"),
                ("article_model", "TEXT NOT NULL DEFAULT 'sporty-editorial-writer:latest'"),
                ("balance_five_sports", "INTEGER NOT NULL DEFAULT 1"),
                ("schema_version", "INTEGER NOT NULL DEFAULT 1"),
            )
            for col_name, col_def in set_additions:
                if col_name not in existing_set_cols:
                    cur.execute(f"ALTER TABLE SportsNewsSettings ADD COLUMN {col_name} {col_def}")

            now_str = _fmt_dt_db(now_vn_naive())
            cur.execute(
                """
                INSERT OR IGNORE INTO SportsNewsSettings (
                    id, auto_sync_enabled, cron_hours_csv, cron_minute,
                    auto_publish_enabled, min_auto_publish_score,
                    publish_hours_csv, publish_minute, articles_per_run,
                    max_active_articles, purge_mode, article_model, balance_five_sports,
                    schema_version, updated_at
                ) VALUES (1, 1, '5,10,15', 30, 1, 85, '5,10,15', 30, 1, 40, 'ROLLING_ARCHIVE', ?, 1, 2, ?)
                """,
                (DEFAULT_EDITORIAL_MODEL, now_str),
            )
            cur.execute(
                """
                UPDATE SportsNewsSettings
                SET auto_publish_enabled = 1,
                    min_auto_publish_score = 85,
                    publish_hours_csv = '5,10,15',
                    publish_minute = 30,
                    articles_per_run = 1,
                    max_active_articles = 40,
                    purge_mode = 'ROLLING_ARCHIVE',
                    article_model = ?,
                    balance_five_sports = 1,
                    auto_sync_enabled = 1,
                    cron_hours_csv = '5,10,15',
                    cron_minute = 30,
                    schema_version = 2,
                    updated_at = ?
                WHERE id = 1 AND (schema_version IS NULL OR schema_version < 2)
                """,
                (DEFAULT_EDITORIAL_MODEL, now_str),
            )

            cur.execute(
                """
                UPDATE SportsNewsSettings
                SET purge_mode = 'ROLLING_ARCHIVE',
                    updated_at = ?
                WHERE id = 1 AND (purge_mode IS NULL OR TRIM(purge_mode) = '' OR purge_mode NOT IN ('ROLLING_ARCHIVE', 'KEEP_ALL'))
                """,
                (now_str,),
            )
            existing_log_cols = {
                row["name"] for row in cur.execute("PRAGMA table_info(SportsNewsPublishLogs)").fetchall()
            }
            for col_name, col_def in (
                ("scheduled_released_count", "INTEGER NOT NULL DEFAULT 0"),
                ("rolling_archived_count", "INTEGER NOT NULL DEFAULT 0"),
                ("details_json", "TEXT NULL"),
            ):
                if col_name not in existing_log_cols:
                    cur.execute(f"ALTER TABLE SportsNewsPublishLogs ADD COLUMN {col_name} {col_def}")
            cur.execute(
                "CREATE INDEX IF NOT EXISTS IX_SportsNewsPublishLogs_created_trigger ON SportsNewsPublishLogs(created_at DESC, trigger_source)"
            )

            # Upgrade SportsNewsTopicQueue columns + idempotent 60-seed upsert by (sport_type, topic_title)
            existing_topic_cols = {
                row["name"] for row in cur.execute("PRAGMA table_info(SportsNewsTopicQueue)").fetchall()
            }
            topic_additions = (
                ("category", "TEXT NULL DEFAULT 'Cẩm nang kỹ thuật'"),
                ("editorial_angle", "TEXT NULL"),
                ("target_tone", "TEXT NOT NULL DEFAULT 'MAGAZINE'"),
                ("cooldown_days", "INTEGER NOT NULL DEFAULT 30"),
                ("verified_facts", "TEXT NOT NULL DEFAULT ''"),
                ("cta_label", "TEXT NULL"),
                ("cta_url", "TEXT NULL"),
                ("is_active", "INTEGER NOT NULL DEFAULT 1"),
                ("times_used", "INTEGER NOT NULL DEFAULT 0"),
                ("updated_at", "TEXT NULL"),
            )
            for col_name, col_def in topic_additions:
                if col_name not in existing_topic_cols:
                    cur.execute(f"ALTER TABLE SportsNewsTopicQueue ADD COLUMN {col_name} {col_def}")

            cur.execute("UPDATE SportsNewsTopicQueue SET editorial_angle = angle_notes WHERE (editorial_angle IS NULL OR TRIM(editorial_angle) = '') AND angle_notes IS NOT NULL")
            cur.execute("UPDATE SportsNewsTopicQueue SET angle_notes = editorial_angle WHERE (angle_notes IS NULL OR TRIM(angle_notes) = '') AND editorial_angle IS NOT NULL")
            cur.execute("UPDATE SportsNewsTopicQueue SET is_active = 0 WHERE UPPER(COALESCE(status, '')) = 'PAUSED'")

            existing_topics_map: Dict[Tuple[str, str], Dict[str, Any]] = {}
            for r in cur.execute(
                "SELECT id, sport_type, category, topic_title, editorial_angle, angle_notes, verified_facts, cta_label, cta_url FROM SportsNewsTopicQueue"
            ).fetchall():
                key = (
                    normalize_sport_label(r["sport_type"]) or str(r["sport_type"] or "").strip(),
                    str(r["topic_title"] or "").strip(),
                )
                existing_topics_map[key] = dict(r)

            seed_topics = _load_editorial_topic_seeds()
            for topic in seed_topics:
                t_sport = normalize_sport_label(topic.get("sport_type")) or str(topic.get("sport_type") or "Bóng đá").strip()
                t_cat = normalize_category_label(topic.get("category"), default="Cẩm nang kỹ thuật")
                t_title = str(topic["topic_title"]).strip()
                t_angle = str(topic.get("editorial_angle") or topic.get("angle_notes") or "").strip()[:400] or None
                t_vf = str(topic.get("verified_facts") or "").strip()[:1000]
                t_tone = _normalize_topic_tone(topic.get("target_tone"))
                t_cd = max(1, min(180, int(topic.get("cooldown_days", 30))))
                t_prio = max(1, min(100, int(topic.get("priority", 50))))
                def_cta_lbl, def_cta_url = _default_cta_for_sport_label(t_sport)
                t_cta_lbl = str(topic.get("cta_label") or def_cta_lbl).strip()[:120]
                t_cta_url = str(topic.get("cta_url") or def_cta_url).strip()[:300]
                fb_json = json.dumps(_parse_facts_lines(t_vf), ensure_ascii=False)
                t_key = (t_sport, t_title)

                if t_key not in existing_topics_map:
                    cur.execute(
                        """
                        INSERT INTO SportsNewsTopicQueue (
                            sport_type, category, topic_title, editorial_angle, angle_notes, fact_bullets_json,
                            target_tone, cooldown_days, verified_facts, cta_label, cta_url,
                            priority, is_active, times_used, status, last_used_at, created_at, updated_at
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, 0, 'PENDING', NULL, ?, ?)
                        """,
                        (
                            t_sport, t_cat, t_title, t_angle, t_angle, fb_json,
                            t_tone, t_cd, t_vf, t_cta_lbl, t_cta_url,
                            t_prio, now_str, now_str,
                        ),
                    )
                else:
                    ex = existing_topics_map[t_key]
                    tid = int(ex["id"])
                    cur_vf = str(ex.get("verified_facts") or "").strip()
                    cur_ang = str(ex.get("editorial_angle") or ex.get("angle_notes") or "").strip()
                    cur_cta_lbl = str(ex.get("cta_label") or "").strip()
                    cur_cta_url = str(ex.get("cta_url") or "").strip()
                    needs_vf_upgrade = (len(cur_vf) < 80 and len(t_vf) >= 80) or (len(cur_vf) <= 5 and bool(t_vf))
                    if needs_vf_upgrade or (not cur_ang and t_angle) or (not cur_cta_lbl) or (not cur_cta_url):
                        cur.execute(
                            """
                            UPDATE SportsNewsTopicQueue
                            SET category = COALESCE(NULLIF(category, ''), ?),
                                editorial_angle = COALESCE(NULLIF(editorial_angle, ''), ?),
                                angle_notes = COALESCE(NULLIF(angle_notes, ''), ?),
                                verified_facts = CASE WHEN LENGTH(TRIM(COALESCE(verified_facts, ''))) < 80 THEN ? ELSE verified_facts END,
                                fact_bullets_json = CASE WHEN LENGTH(TRIM(COALESCE(verified_facts, ''))) < 80 THEN ? ELSE fact_bullets_json END,
                                cta_label = COALESCE(NULLIF(cta_label, ''), ?),
                                cta_url = COALESCE(NULLIF(cta_url, ''), ?),
                                updated_at = ?
                            WHERE id = ?
                            """,
                            (t_cat, t_angle, t_angle, t_vf, fb_json, t_cta_lbl, t_cta_url, now_str, tid),
                        )

            # Backfill any legacy rows still missing verified_facts or category
            cur.execute(
                """
                UPDATE SportsNewsTopicQueue
                SET category = 'Cẩm nang kỹ thuật'
                WHERE category IS NULL OR TRIM(category) = ''
                """
            )
            cur.execute(
                """
                UPDATE SportsNewsTopicQueue
                SET verified_facts = 'Dữ kiện chuyên môn cơ bản được kiểm chứng bởi Ban Biên Tập SPORTY AI dành cho người chơi thể thao phong trào tại Việt Nam.'
                WHERE verified_facts IS NULL OR LENGTH(TRIM(verified_facts)) <= 5
                """
            )

            # Stage 4: Local Fixtures & Standings tables (SQLite parity)
            from app.extensions.sports_fixtures_store import ensure_fixtures_schema_sqlite
            ensure_fixtures_schema_sqlite(conn)

            conn.commit()
            self._sqlite_migrated = True
        finally:
            conn.close()

    def ensure_schema_migrations(self) -> bool:
        """
        Idempotent v2.0 migration on MSSQL sporty_ai_db (with SQLite fallback parity):
        - Drops legacy url_hash UNIQUE constraint, batch index, and SportsNewsSeenHashes table.
        - Makes source_url, url_hash, batch_code nullable; wipes legacy non-AI rows.
        - Enforces CHECK CONSTRAINT CK_SportsNewsArticles_OriginOnlyAI.
        - Upgrades SportsNewsSettings to v2 defaults once (schema_version < 2).
        - Tops up 60 rich Vietnamese topics with verified_facts in SportsNewsTopicQueue.
        - Creates SportsNewsPublishLogs.
        """
        self._ensure_sqlite_schema()
        if self._force_sqlite:
            return True
        if self._mssql_migrated:
            return True

        conn = self._get_mssql_conn()
        if conn is None:
            logger.warning("[Newsroom] MSSQL unreachable; running with SQLite fallback parity.")
            return False

        try:
            now_str = _fmt_dt_db(now_vn_naive())
            with conn.cursor() as cursor:
                # 1. Drop legacy seen-hash table
                cursor.execute(
                    "IF OBJECT_ID(N'dbo.SportsNewsSeenHashes', N'U') IS NOT NULL DROP TABLE dbo.SportsNewsSeenHashes;"
                )

                # 2. SportsNewsArticles base table + v2 Phase 3/Copyright Hardening columns
                cursor.execute(
                    """
                    IF OBJECT_ID(N'dbo.SportsNewsArticles', N'U') IS NULL
                    BEGIN
                        CREATE TABLE dbo.SportsNewsArticles (
                            id INT IDENTITY(1,1) PRIMARY KEY,
                            slug VARCHAR(180) NOT NULL UNIQUE,
                            batch_code VARCHAR(40) NULL,
                            sport_type NVARCHAR(50) NOT NULL,
                            category NVARCHAR(60) NOT NULL DEFAULT N'Cẩm nang kỹ thuật',
                            title NVARCHAR(260) NOT NULL,
                            summary_bullets_json NVARCHAR(MAX) NOT NULL,
                            digest_content NVARCHAR(MAX) NOT NULL,
                            thumbnail_url NVARCHAR(600) NULL,
                            cover_template VARCHAR(40) NULL,
                            source_name NVARCHAR(100) NOT NULL DEFAULT N'Ban Biên Tập SPORTY',
                            author_label NVARCHAR(80) NOT NULL DEFAULT N'Ban Biên Tập SPORTY',
                            source_url NVARCHAR(700) NULL,
                            url_hash CHAR(64) NULL,
                            reading_time_min INT NOT NULL DEFAULT 2,
                            view_count INT NOT NULL DEFAULT 0,
                            is_pinned BIT NOT NULL DEFAULT 0,
                            status VARCHAR(20) NOT NULL DEFAULT 'PUBLISHED',
                            publish_mode VARCHAR(20) NOT NULL DEFAULT 'AUTO',
                            published_at DATETIME2 NOT NULL,
                            synced_at DATETIME2 NOT NULL DEFAULT SYSDATETIME(),
                            scheduled_publish_at DATETIME2 NULL,
                            expires_at DATETIME2 NULL,
                            linked_entity_ref VARCHAR(120) NULL,
                            origin_type VARCHAR(30) NOT NULL DEFAULT 'AI_TOPIC',
                            source_event_type VARCHAR(40) NULL,
                            source_event_id VARCHAR(80) NULL,
                            topic_prompt NVARCHAR(400) NULL,
                            fact_brief_json NVARCHAR(MAX) NULL,
                            sections_json NVARCHAR(MAX) NULL,
                            practical_tip NVARCHAR(600) NULL,
                            court_tip NVARCHAR(600) NULL,
                            cta_url VARCHAR(300) NULL,
                            cta_label NVARCHAR(120) NULL,
                            ai_model_used VARCHAR(80) NULL,
                            quality_score INT NOT NULL DEFAULT 100,
                            quality_warnings_json NVARCHAR(MAX) NULL,
                            semantic_fingerprint NVARCHAR(600) NULL,
                            auto_published_at DATETIME2 NULL,
                            is_manual BIT NOT NULL DEFAULT 0,
                            updated_at DATETIME2 NULL
                        );
                    END;
                    """
                )

                # Dynamically drop legacy UNIQUE constraint / indexes on url_hash, legacy batch index,
                # and any old origin_type / source_url / thumbnail_url CHECK constraints before locking the 3 strict named constraints
                cursor.execute(
                    """
                    DECLARE @dropSql NVARCHAR(MAX) = N'';
                    SELECT @dropSql += N'ALTER TABLE dbo.SportsNewsArticles DROP CONSTRAINT [' + kc.name + N'];'
                    FROM sys.key_constraints kc
                    JOIN sys.index_columns ic
                      ON kc.parent_object_id = ic.object_id AND kc.unique_index_id = ic.index_id
                    JOIN sys.columns c
                      ON ic.object_id = c.object_id AND ic.column_id = c.column_id
                    WHERE kc.parent_object_id = OBJECT_ID(N'dbo.SportsNewsArticles')
                      AND kc.type = 'UQ'
                      AND c.name = 'url_hash';
                    IF LEN(@dropSql) > 0 EXEC sp_executesql @dropSql;

                    DECLARE @dropChkSql NVARCHAR(MAX) = N'';
                    SELECT @dropChkSql += N'ALTER TABLE dbo.SportsNewsArticles DROP CONSTRAINT [' + cc.name + N'];'
                    FROM sys.check_constraints cc
                    WHERE cc.parent_object_id = OBJECT_ID(N'dbo.SportsNewsArticles')
                      AND cc.name NOT IN (
                          'CK_SportsNewsArticles_ValidStatus',
                          'CK_SportsNews_SelfCreatedOrigin',
                          'CK_SportsNews_NoExternalSourceUrl',
                          'CK_SportsNews_NoExternalImageHotlink'
                      )
                      AND (
                          cc.definition LIKE N'%origin_type%'
                          OR cc.definition LIKE N'%source_url%'
                          OR cc.definition LIKE N'%thumbnail_url%'
                      );
                    IF LEN(@dropChkSql) > 0 EXEC sp_executesql @dropChkSql;

                    DECLARE @dropIdxSql NVARCHAR(MAX) = N'';
                    SELECT @dropIdxSql += N'DROP INDEX [' + i.name + N'] ON dbo.SportsNewsArticles;'
                    FROM sys.indexes i
                    WHERE i.object_id = OBJECT_ID(N'dbo.SportsNewsArticles')
                      AND i.is_primary_key = 0
                      AND i.is_unique_constraint = 0
                      AND (
                          i.name IN ('IX_SportsNews_BatchCode', 'IX_SportsNewsArticles_batch')
                          OR EXISTS (
                              SELECT 1 FROM sys.index_columns ic
                              JOIN sys.columns c ON ic.object_id = c.object_id AND ic.column_id = c.column_id
                              WHERE ic.object_id = i.object_id AND ic.index_id = i.index_id AND c.name = 'url_hash'
                          )
                      );
                    IF LEN(@dropIdxSql) > 0 EXEC sp_executesql @dropIdxSql;
                    """
                )

                # Make legacy source_url, url_hash, batch_code nullable & set default source_name
                cursor.execute(
                    """
                    IF EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.SportsNewsArticles') AND name = 'source_url' AND is_nullable = 0)
                        ALTER TABLE dbo.SportsNewsArticles ALTER COLUMN source_url NVARCHAR(700) NULL;
                    IF EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.SportsNewsArticles') AND name = 'url_hash' AND is_nullable = 0)
                        ALTER TABLE dbo.SportsNewsArticles ALTER COLUMN url_hash CHAR(64) NULL;
                    IF EXISTS (SELECT 1 FROM sys.columns WHERE object_id = OBJECT_ID(N'dbo.SportsNewsArticles') AND name = 'batch_code' AND is_nullable = 0)
                        ALTER TABLE dbo.SportsNewsArticles ALTER COLUMN batch_code VARCHAR(40) NULL;

                    DECLARE @defName SYSNAME;
                    SELECT @defName = dc.name
                    FROM sys.default_constraints dc
                    JOIN sys.columns c ON dc.parent_object_id = c.object_id AND dc.parent_column_id = c.column_id
                    WHERE dc.parent_object_id = OBJECT_ID(N'dbo.SportsNewsArticles') AND c.name = 'source_name';
                    IF @defName IS NULL
                        ALTER TABLE dbo.SportsNewsArticles ADD CONSTRAINT DF_SportsNewsArticles_SourceName DEFAULT N'Ban Biên Tập SPORTY' FOR source_name;
                    """
                )

                # Additive v2 columns on dbo.SportsNewsArticles
                cursor.execute(
                    """
                    IF COL_LENGTH(N'dbo.SportsNewsArticles', N'origin_type') IS NULL
                        ALTER TABLE dbo.SportsNewsArticles ADD origin_type VARCHAR(30) NOT NULL DEFAULT 'AI_TOPIC';
                    IF COL_LENGTH(N'dbo.SportsNewsArticles', N'source_event_type') IS NULL
                        ALTER TABLE dbo.SportsNewsArticles ADD source_event_type VARCHAR(40) NULL;
                    IF COL_LENGTH(N'dbo.SportsNewsArticles', N'source_event_id') IS NULL
                        ALTER TABLE dbo.SportsNewsArticles ADD source_event_id VARCHAR(80) NULL;
                    IF COL_LENGTH(N'dbo.SportsNewsArticles', N'topic_prompt') IS NULL
                        ALTER TABLE dbo.SportsNewsArticles ADD topic_prompt NVARCHAR(400) NULL;
                    IF COL_LENGTH(N'dbo.SportsNewsArticles', N'fact_brief_json') IS NULL
                        ALTER TABLE dbo.SportsNewsArticles ADD fact_brief_json NVARCHAR(MAX) NULL;
                    IF COL_LENGTH(N'dbo.SportsNewsArticles', N'sections_json') IS NULL
                        ALTER TABLE dbo.SportsNewsArticles ADD sections_json NVARCHAR(MAX) NULL;
                    IF COL_LENGTH(N'dbo.SportsNewsArticles', N'practical_tip') IS NULL
                        ALTER TABLE dbo.SportsNewsArticles ADD practical_tip NVARCHAR(600) NULL;
                    IF COL_LENGTH(N'dbo.SportsNewsArticles', N'court_tip') IS NULL
                        ALTER TABLE dbo.SportsNewsArticles ADD court_tip NVARCHAR(600) NULL;
                    IF COL_LENGTH(N'dbo.SportsNewsArticles', N'cta_url') IS NULL
                        ALTER TABLE dbo.SportsNewsArticles ADD cta_url VARCHAR(300) NULL;
                    IF COL_LENGTH(N'dbo.SportsNewsArticles', N'cta_label') IS NULL
                        ALTER TABLE dbo.SportsNewsArticles ADD cta_label NVARCHAR(120) NULL;
                    IF COL_LENGTH(N'dbo.SportsNewsArticles', N'ai_model_used') IS NULL
                        ALTER TABLE dbo.SportsNewsArticles ADD ai_model_used VARCHAR(80) NULL;
                    IF COL_LENGTH(N'dbo.SportsNewsArticles', N'quality_score') IS NULL
                        ALTER TABLE dbo.SportsNewsArticles ADD quality_score INT NOT NULL DEFAULT 100;
                    IF COL_LENGTH(N'dbo.SportsNewsArticles', N'quality_warnings_json') IS NULL
                        ALTER TABLE dbo.SportsNewsArticles ADD quality_warnings_json NVARCHAR(MAX) NULL;
                    IF COL_LENGTH(N'dbo.SportsNewsArticles', N'is_manual') IS NULL
                        ALTER TABLE dbo.SportsNewsArticles ADD is_manual BIT NOT NULL DEFAULT 0;
                    IF COL_LENGTH(N'dbo.SportsNewsArticles', N'updated_at') IS NULL
                        ALTER TABLE dbo.SportsNewsArticles ADD updated_at DATETIME2 NULL;
                    IF COL_LENGTH(N'dbo.SportsNewsArticles', N'category') IS NULL
                        ALTER TABLE dbo.SportsNewsArticles ADD category NVARCHAR(60) NOT NULL DEFAULT N'Cẩm nang kỹ thuật';
                    IF COL_LENGTH(N'dbo.SportsNewsArticles', N'cover_template') IS NULL
                        ALTER TABLE dbo.SportsNewsArticles ADD cover_template VARCHAR(40) NULL;
                    IF COL_LENGTH(N'dbo.SportsNewsArticles', N'publish_mode') IS NULL
                        ALTER TABLE dbo.SportsNewsArticles ADD publish_mode VARCHAR(20) NOT NULL DEFAULT 'AUTO';
                    IF COL_LENGTH(N'dbo.SportsNewsArticles', N'scheduled_publish_at') IS NULL
                        ALTER TABLE dbo.SportsNewsArticles ADD scheduled_publish_at DATETIME2 NULL;
                    IF COL_LENGTH(N'dbo.SportsNewsArticles', N'expires_at') IS NULL
                        ALTER TABLE dbo.SportsNewsArticles ADD expires_at DATETIME2 NULL;
                    IF COL_LENGTH(N'dbo.SportsNewsArticles', N'linked_entity_ref') IS NULL
                        ALTER TABLE dbo.SportsNewsArticles ADD linked_entity_ref VARCHAR(120) NULL;
                    IF COL_LENGTH(N'dbo.SportsNewsArticles', N'author_label') IS NULL
                        ALTER TABLE dbo.SportsNewsArticles ADD author_label NVARCHAR(80) NOT NULL DEFAULT N'Ban Biên Tập SPORTY';
                    IF COL_LENGTH(N'dbo.SportsNewsArticles', N'semantic_fingerprint') IS NULL
                        ALTER TABLE dbo.SportsNewsArticles ADD semantic_fingerprint NVARCHAR(600) NULL;
                    IF COL_LENGTH(N'dbo.SportsNewsArticles', N'auto_published_at') IS NULL
                        ALTER TABLE dbo.SportsNewsArticles ADD auto_published_at DATETIME2 NULL;
                    """
                )

                # Separate batch: sync court_tip <-> practical_tip, normalize synthetic sporty:// source_url,
                # scrub legacy external rows & external image hotlinks before locking all 3 strict Copyright CHECK constraints
                _legacy_scrub_like_ms = "%" + "\u0110\u1ecdc b\u00e0i g\u1ed1c" + "%"
                cursor.execute(
                    """
                    UPDATE dbo.SportsNewsArticles
                    SET court_tip = practical_tip
                    WHERE (court_tip IS NULL OR LTRIM(RTRIM(court_tip)) = N'')
                      AND practical_tip IS NOT NULL;
                    UPDATE dbo.SportsNewsArticles
                    SET practical_tip = court_tip
                    WHERE (practical_tip IS NULL OR LTRIM(RTRIM(practical_tip)) = N'')
                      AND court_tip IS NOT NULL;
                    UPDATE dbo.SportsNewsArticles
                    SET status = 'DRAFT'
                    WHERE status IS NULL
                       OR status NOT IN ('PUBLISHED', 'NEEDS_REVIEW', 'DRAFT', 'SCHEDULED', 'HIDDEN', 'ARCHIVED');
                    UPDATE dbo.SportsNewsArticles
                    SET source_url = NULL,
                        source_name = N'Ban Biên Tập SPORTY',
                        author_label = COALESCE(NULLIF(LTRIM(RTRIM(author_label)), N''), N'Ban Biên Tập SPORTY')
                    WHERE origin_type IN ('ADMIN_MANUAL', 'AI_EVENT', 'AI_TOPIC', 'AI_COMMUNITY_DIGEST', 'AI_EVENT_BRIEF')
                      AND source_url IS NOT NULL
                      AND LOWER(LTRIM(source_url)) LIKE N'sporty://%';
                    DELETE FROM dbo.SportsNewsArticles
                    WHERE origin_type IS NULL
                       OR origin_type NOT IN ('ADMIN_MANUAL', 'AI_EVENT', 'AI_TOPIC', 'AI_COMMUNITY_DIGEST', 'AI_EVENT_BRIEF')
                       OR source_url IS NOT NULL
                       OR digest_content LIKE %s;
                    """,
                    (_legacy_scrub_like_ms,),
                )

                # Scrub any remaining external image hotlinks -> NULL then re-render clean local .webp cover
                cursor.execute(
                    """
                    SELECT id, slug, title, sport_type, origin_type, category
                    FROM dbo.SportsNewsArticles
                    WHERE thumbnail_url IS NOT NULL
                      AND (
                          LOWER(LTRIM(thumbnail_url)) LIKE N'http://%'
                          OR LOWER(LTRIM(thumbnail_url)) LIKE N'https://%'
                          OR LTRIM(thumbnail_url) LIKE N'//%'
                      )
                    """
                )
                hotlink_rows_ms = cursor.fetchall() or []
                if hotlink_rows_ms:
                    cursor.execute(
                        """
                        UPDATE dbo.SportsNewsArticles
                        SET thumbnail_url = NULL, updated_at = %s
                        WHERE thumbnail_url IS NOT NULL
                          AND (
                              LOWER(LTRIM(thumbnail_url)) LIKE N'http://%'
                              OR LOWER(LTRIM(thumbnail_url)) LIKE N'https://%'
                              OR LTRIM(thumbnail_url) LIKE N'//%'
                          )
                        """,
                        (now_str,),
                    )
                    for hrow in hotlink_rows_ms:
                        try:
                            from app.extensions.news_cover_renderer import render_editorial_cover
                            if isinstance(hrow, dict):
                                h_id, h_slug, h_title, h_sport, h_origin, h_cat = (
                                    int(hrow["id"]),
                                    str(hrow.get("slug") or f"article-{hrow['id']}"),
                                    str(hrow.get("title") or "Tin thể thao SPORTY"),
                                    str(hrow.get("sport_type") or "Bóng đá"),
                                    str(hrow.get("origin_type") or "AI_TOPIC"),
                                    str(hrow.get("category") or "Cẩm nang kỹ thuật"),
                                )
                            else:
                                h_id, h_slug, h_title, h_sport, h_origin, h_cat = (
                                    int(hrow[0]),
                                    str(hrow[1] or f"article-{hrow[0]}"),
                                    str(hrow[2] or "Tin thể thao SPORTY"),
                                    str(hrow[3] or "Bóng đá"),
                                    str(hrow[4] or "AI_TOPIC"),
                                    str(hrow[5] or "Cẩm nang kỹ thuật"),
                                )
                            cov = render_editorial_cover(
                                slug=h_slug,
                                title=h_title,
                                sport_type=h_sport,
                                origin_type=h_origin,
                                category=h_cat,
                            )
                            if isinstance(cov, dict) and cov.get("thumbnail_url"):
                                cursor.execute(
                                    "UPDATE dbo.SportsNewsArticles SET thumbnail_url = %s, cover_template = %s, updated_at = %s WHERE id = %s",
                                    (str(cov["thumbnail_url"])[:600], str(cov.get("cover_template") or "") or None, now_str, h_id),
                                )
                        except Exception as cov_exc:
                            logger.debug("[Newsroom] MSSQL hotlink cover scrub fallback: %s", cov_exc)

                # Lock ALL 3 strict named Copyright CHECK CONSTRAINTS + Status CHECK + Indexes
                cursor.execute(
                    """
                    IF NOT EXISTS (
                        SELECT 1 FROM sys.check_constraints
                        WHERE name = 'CK_SportsNews_SelfCreatedOrigin'
                          AND parent_object_id = OBJECT_ID(N'dbo.SportsNewsArticles')
                    )
                    BEGIN
                        ALTER TABLE dbo.SportsNewsArticles WITH CHECK
                        ADD CONSTRAINT CK_SportsNews_SelfCreatedOrigin
                        CHECK (origin_type IN ('ADMIN_MANUAL', 'AI_EVENT', 'AI_TOPIC', 'AI_COMMUNITY_DIGEST', 'AI_EVENT_BRIEF'));
                    END;
                    IF NOT EXISTS (
                        SELECT 1 FROM sys.check_constraints
                        WHERE name = 'CK_SportsNews_NoExternalSourceUrl'
                          AND parent_object_id = OBJECT_ID(N'dbo.SportsNewsArticles')
                    )
                    BEGIN
                        ALTER TABLE dbo.SportsNewsArticles WITH CHECK
                        ADD CONSTRAINT CK_SportsNews_NoExternalSourceUrl
                        CHECK (source_url IS NULL);
                    END;
                    IF NOT EXISTS (
                        SELECT 1 FROM sys.check_constraints
                        WHERE name = 'CK_SportsNews_NoExternalImageHotlink'
                          AND parent_object_id = OBJECT_ID(N'dbo.SportsNewsArticles')
                    )
                    BEGIN
                        ALTER TABLE dbo.SportsNewsArticles WITH CHECK
                        ADD CONSTRAINT CK_SportsNews_NoExternalImageHotlink
                        CHECK (
                            thumbnail_url IS NULL
                            OR (
                                thumbnail_url NOT LIKE N'http://%'
                                AND thumbnail_url NOT LIKE N'https://%'
                                AND thumbnail_url NOT LIKE N'//%'
                            )
                        );
                    END;
                    IF NOT EXISTS (
                        SELECT 1 FROM sys.check_constraints
                        WHERE name = 'CK_SportsNewsArticles_ValidStatus'
                          AND parent_object_id = OBJECT_ID(N'dbo.SportsNewsArticles')
                    )
                    BEGIN
                        ALTER TABLE dbo.SportsNewsArticles WITH CHECK
                        ADD CONSTRAINT CK_SportsNewsArticles_ValidStatus
                        CHECK (status IN ('PUBLISHED', 'NEEDS_REVIEW', 'DRAFT', 'SCHEDULED', 'HIDDEN', 'ARCHIVED'));
                    END;
                    IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_SportsNewsArticles_feed' AND object_id = OBJECT_ID(N'dbo.SportsNewsArticles'))
                        CREATE INDEX IX_SportsNewsArticles_feed ON dbo.SportsNewsArticles(status, sport_type, is_pinned DESC, published_at DESC);
                    IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_SportsNewsArticles_feed_v2' AND object_id = OBJECT_ID(N'dbo.SportsNewsArticles'))
                        CREATE INDEX IX_SportsNewsArticles_feed_v2 ON dbo.SportsNewsArticles(status, sport_type, category, is_pinned DESC, published_at DESC);
                    IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_SportsNewsArticles_category' AND object_id = OBJECT_ID(N'dbo.SportsNewsArticles'))
                        CREATE INDEX IX_SportsNewsArticles_category ON dbo.SportsNewsArticles(status, category, published_at DESC);
                    IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_SportsNewsArticles_scheduled' AND object_id = OBJECT_ID(N'dbo.SportsNewsArticles'))
                        CREATE INDEX IX_SportsNewsArticles_scheduled ON dbo.SportsNewsArticles(status, scheduled_publish_at);
                    IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_SportsNewsArticles_expires' AND object_id = OBJECT_ID(N'dbo.SportsNewsArticles'))
                        CREATE INDEX IX_SportsNewsArticles_expires ON dbo.SportsNewsArticles(status, expires_at);
                    """
                )

                # 3. SportsNewsSettings v2 Phase 3
                cursor.execute(
                    """
                    IF OBJECT_ID(N'dbo.SportsNewsSettings', N'U') IS NULL
                    BEGIN
                        CREATE TABLE dbo.SportsNewsSettings (
                            id INT NOT NULL PRIMARY KEY CONSTRAINT CK_SportsNewsSettings_Singleton CHECK (id = 1),
                            auto_sync_enabled BIT NOT NULL DEFAULT 1,
                            cron_hours_csv VARCHAR(50) NOT NULL DEFAULT '5,10,15',
                            cron_minute INT NOT NULL DEFAULT 30,
                            auto_publish_enabled BIT NOT NULL DEFAULT 1,
                            min_auto_publish_score INT NOT NULL DEFAULT 85,
                            publish_hours_csv VARCHAR(50) NOT NULL DEFAULT '5,10,15',
                            publish_minute INT NOT NULL DEFAULT 30,
                            articles_per_run INT NOT NULL DEFAULT 1,
                            max_active_articles INT NOT NULL DEFAULT 40,
                            purge_mode VARCHAR(30) NOT NULL DEFAULT 'ROLLING_ARCHIVE',
                            article_model VARCHAR(80) NOT NULL DEFAULT 'sporty-editorial-writer:latest',
                            balance_five_sports BIT NOT NULL DEFAULT 1,
                            schema_version INT NOT NULL DEFAULT 2,
                            updated_at DATETIME2 NOT NULL DEFAULT SYSDATETIME()
                        );
                    END;
                    IF COL_LENGTH(N'dbo.SportsNewsSettings', N'auto_publish_enabled') IS NULL
                        ALTER TABLE dbo.SportsNewsSettings ADD auto_publish_enabled BIT NOT NULL DEFAULT 1;
                    IF COL_LENGTH(N'dbo.SportsNewsSettings', N'min_auto_publish_score') IS NULL
                        ALTER TABLE dbo.SportsNewsSettings ADD min_auto_publish_score INT NOT NULL DEFAULT 85;
                    IF COL_LENGTH(N'dbo.SportsNewsSettings', N'publish_hours_csv') IS NULL
                        ALTER TABLE dbo.SportsNewsSettings ADD publish_hours_csv VARCHAR(50) NOT NULL DEFAULT '5,10,15';
                    IF COL_LENGTH(N'dbo.SportsNewsSettings', N'publish_minute') IS NULL
                        ALTER TABLE dbo.SportsNewsSettings ADD publish_minute INT NOT NULL DEFAULT 30;
                    IF COL_LENGTH(N'dbo.SportsNewsSettings', N'articles_per_run') IS NULL
                        ALTER TABLE dbo.SportsNewsSettings ADD articles_per_run INT NOT NULL DEFAULT 1;
                    IF COL_LENGTH(N'dbo.SportsNewsSettings', N'max_active_articles') IS NULL
                        ALTER TABLE dbo.SportsNewsSettings ADD max_active_articles INT NOT NULL DEFAULT 40;
                    IF COL_LENGTH(N'dbo.SportsNewsSettings', N'purge_mode') IS NULL
                        ALTER TABLE dbo.SportsNewsSettings ADD purge_mode VARCHAR(30) NOT NULL DEFAULT 'ROLLING_ARCHIVE';
                    IF COL_LENGTH(N'dbo.SportsNewsSettings', N'article_model') IS NULL
                        ALTER TABLE dbo.SportsNewsSettings ADD article_model VARCHAR(80) NOT NULL DEFAULT 'sporty-editorial-writer:latest';
                    IF COL_LENGTH(N'dbo.SportsNewsSettings', N'balance_five_sports') IS NULL
                        ALTER TABLE dbo.SportsNewsSettings ADD balance_five_sports BIT NOT NULL DEFAULT 1;
                    IF COL_LENGTH(N'dbo.SportsNewsSettings', N'schema_version') IS NULL
                        ALTER TABLE dbo.SportsNewsSettings ADD schema_version INT NOT NULL DEFAULT 1;
                    """
                )

                # Separate batch: insert singleton if missing, or upgrade v1 -> v2 defaults cleanly once (strict VN time)
                cursor.execute(
                    """
                    IF NOT EXISTS (SELECT 1 FROM dbo.SportsNewsSettings WHERE id = 1)
                    BEGIN
                        INSERT INTO dbo.SportsNewsSettings (
                            id, auto_publish_enabled, min_auto_publish_score,
                            publish_hours_csv, publish_minute, articles_per_run,
                            max_active_articles, purge_mode, article_model, balance_five_sports,
                            schema_version, updated_at
                        )
                        VALUES (1, 1, 85, '5,10,15', 30, 1, 40, 'ROLLING_ARCHIVE', 'sporty-editorial-writer:latest', 1, 2, %s);
                    END;
                    UPDATE dbo.SportsNewsSettings
                    SET auto_publish_enabled = 1,
                        min_auto_publish_score = 85,
                        publish_hours_csv = '5,10,15',
                        publish_minute = 30,
                        articles_per_run = 1,
                        max_active_articles = 40,
                        purge_mode = 'ROLLING_ARCHIVE',
                        article_model = 'sporty-editorial-writer:latest',
                        balance_five_sports = 1,
                        schema_version = 2,
                        updated_at = %s
                    WHERE id = 1 AND (schema_version IS NULL OR schema_version < 2);
                    UPDATE dbo.SportsNewsSettings
                    SET purge_mode = 'ROLLING_ARCHIVE',
                        updated_at = %s
                    WHERE id = 1 AND (purge_mode IS NULL OR LTRIM(RTRIM(purge_mode)) = '' OR purge_mode NOT IN ('ROLLING_ARCHIVE', 'KEEP_ALL'));
                    """,
                    (now_str, now_str, now_str),
                )
                # Sync legacy columns if still present on upgraded v1 table
                cursor.execute(
                    """
                    IF COL_LENGTH(N'dbo.SportsNewsSettings', N'auto_sync_enabled') IS NOT NULL
                       AND COL_LENGTH(N'dbo.SportsNewsSettings', N'cron_hours_csv') IS NOT NULL
                       AND COL_LENGTH(N'dbo.SportsNewsSettings', N'cron_minute') IS NOT NULL
                    BEGIN
                        EXEC(N'UPDATE dbo.SportsNewsSettings SET auto_sync_enabled = auto_publish_enabled, cron_hours_csv = publish_hours_csv, cron_minute = publish_minute WHERE id = 1');
                    END;
                    """
                )

                # 4. SportsNewsTopicQueue v2 Phase 3 + idempotent 60-seed upsert by (sport_type, topic_title)
                cursor.execute(
                    """
                    IF OBJECT_ID(N'dbo.SportsNewsTopicQueue', N'U') IS NULL
                    BEGIN
                        CREATE TABLE dbo.SportsNewsTopicQueue (
                            id INT IDENTITY(1,1) PRIMARY KEY,
                            sport_type NVARCHAR(50) NOT NULL,
                            category NVARCHAR(60) NULL DEFAULT N'Cẩm nang kỹ thuật',
                            topic_title NVARCHAR(260) NOT NULL,
                            editorial_angle NVARCHAR(400) NULL,
                            angle_notes NVARCHAR(600) NULL,
                            fact_bullets_json NVARCHAR(MAX) NULL,
                            target_tone VARCHAR(30) NOT NULL DEFAULT 'MAGAZINE',
                            cooldown_days INT NOT NULL DEFAULT 30,
                            verified_facts NVARCHAR(1000) NOT NULL DEFAULT N'',
                            cta_label NVARCHAR(120) NULL,
                            cta_url VARCHAR(300) NULL,
                            priority INT NOT NULL DEFAULT 50,
                            is_active BIT NOT NULL DEFAULT 1,
                            times_used INT NOT NULL DEFAULT 0,
                            status VARCHAR(20) NOT NULL DEFAULT 'PENDING',
                            last_used_at DATETIME2 NULL,
                            created_at DATETIME2 NOT NULL DEFAULT SYSDATETIME(),
                            updated_at DATETIME2 NULL
                        );
                    END;
                    IF COL_LENGTH(N'dbo.SportsNewsTopicQueue', N'category') IS NULL
                        ALTER TABLE dbo.SportsNewsTopicQueue ADD category NVARCHAR(60) NULL DEFAULT N'Cẩm nang kỹ thuật';
                    IF COL_LENGTH(N'dbo.SportsNewsTopicQueue', N'editorial_angle') IS NULL
                        ALTER TABLE dbo.SportsNewsTopicQueue ADD editorial_angle NVARCHAR(400) NULL;
                    IF COL_LENGTH(N'dbo.SportsNewsTopicQueue', N'target_tone') IS NULL
                        ALTER TABLE dbo.SportsNewsTopicQueue ADD target_tone VARCHAR(30) NOT NULL DEFAULT 'MAGAZINE';
                    IF COL_LENGTH(N'dbo.SportsNewsTopicQueue', N'cooldown_days') IS NULL
                        ALTER TABLE dbo.SportsNewsTopicQueue ADD cooldown_days INT NOT NULL DEFAULT 30;
                    IF COL_LENGTH(N'dbo.SportsNewsTopicQueue', N'verified_facts') IS NULL
                        ALTER TABLE dbo.SportsNewsTopicQueue ADD verified_facts NVARCHAR(1000) NOT NULL DEFAULT N'';
                    IF COL_LENGTH(N'dbo.SportsNewsTopicQueue', N'cta_label') IS NULL
                        ALTER TABLE dbo.SportsNewsTopicQueue ADD cta_label NVARCHAR(120) NULL;
                    IF COL_LENGTH(N'dbo.SportsNewsTopicQueue', N'cta_url') IS NULL
                        ALTER TABLE dbo.SportsNewsTopicQueue ADD cta_url VARCHAR(300) NULL;
                    IF COL_LENGTH(N'dbo.SportsNewsTopicQueue', N'is_active') IS NULL
                        ALTER TABLE dbo.SportsNewsTopicQueue ADD is_active BIT NOT NULL DEFAULT 1;
                    IF COL_LENGTH(N'dbo.SportsNewsTopicQueue', N'times_used') IS NULL
                        ALTER TABLE dbo.SportsNewsTopicQueue ADD times_used INT NOT NULL DEFAULT 0;
                    IF COL_LENGTH(N'dbo.SportsNewsTopicQueue', N'updated_at') IS NULL
                        ALTER TABLE dbo.SportsNewsTopicQueue ADD updated_at DATETIME2 NULL;
                    """
                )

                # Separate batch: normalize legacy columns, read existing topics, idempotently upsert 60 seeds
                cursor.execute(
                    """
                    UPDATE dbo.SportsNewsTopicQueue
                    SET editorial_angle = LEFT(angle_notes, 400)
                    WHERE (editorial_angle IS NULL OR LTRIM(RTRIM(editorial_angle)) = N'')
                      AND angle_notes IS NOT NULL;
                    UPDATE dbo.SportsNewsTopicQueue
                    SET angle_notes = editorial_angle
                    WHERE (angle_notes IS NULL OR LTRIM(RTRIM(angle_notes)) = N'')
                      AND editorial_angle IS NOT NULL;
                    UPDATE dbo.SportsNewsTopicQueue
                    SET is_active = 0
                    WHERE UPPER(ISNULL(status, '')) = 'PAUSED';
                    UPDATE dbo.SportsNewsTopicQueue
                    SET verified_facts = N''
                    WHERE verified_facts IS NULL;
                    """
                )
                cursor.execute(
                    """
                    SELECT id, sport_type, category, topic_title, editorial_angle, angle_notes,
                           verified_facts, cta_label, cta_url
                    FROM dbo.SportsNewsTopicQueue
                    """
                )
                raw_existing_topics = cursor.fetchall() or []
                existing_t_map: Dict[Tuple[str, str], Dict[str, Any]] = {}
                for r in raw_existing_topics:
                    if isinstance(r, dict):
                        sp_k = normalize_sport_label(r.get("sport_type")) or str(r.get("sport_type") or "").strip()
                        tt_k = str(r.get("topic_title") or "").strip()
                        existing_t_map[(sp_k, tt_k)] = r
                    else:
                        sp_k = normalize_sport_label(r[1]) or str(r[1] or "").strip()
                        tt_k = str(r[3] or "").strip()
                        existing_t_map[(sp_k, tt_k)] = {
                            "id": int(r[0]),
                            "sport_type": r[1],
                            "category": r[2],
                            "topic_title": r[3],
                            "editorial_angle": r[4],
                            "angle_notes": r[5],
                            "verified_facts": r[6],
                            "cta_label": r[7],
                            "cta_url": r[8],
                        }

                seed_topics = _load_editorial_topic_seeds()
                for topic in seed_topics:
                    t_sport = normalize_sport_label(topic.get("sport_type")) or str(topic.get("sport_type") or "Bóng đá").strip()
                    t_cat = normalize_category_label(topic.get("category"), default="Cẩm nang kỹ thuật")
                    t_title = str(topic["topic_title"]).strip()
                    t_angle = str(topic.get("editorial_angle") or topic.get("angle_notes") or "").strip()[:400] or None
                    vf = str(topic.get("verified_facts") or "").strip()[:1000]
                    t_tone = _normalize_topic_tone(topic.get("target_tone"))
                    t_cd = max(1, min(180, int(topic.get("cooldown_days", 30))))
                    t_prio = max(1, min(100, int(topic.get("priority", 50))))
                    def_cta_lbl, def_cta_url = _default_cta_for_sport_label(t_sport)
                    t_cta_lbl = str(topic.get("cta_label") or def_cta_lbl).strip()[:120]
                    t_cta_url = str(topic.get("cta_url") or def_cta_url).strip()[:300]
                    fb_json = json.dumps(_parse_facts_lines(vf), ensure_ascii=False)
                    t_key = (t_sport, t_title)

                    if t_key not in existing_t_map:
                        cursor.execute(
                            """
                            INSERT INTO dbo.SportsNewsTopicQueue (
                                sport_type, category, topic_title, editorial_angle, angle_notes, fact_bullets_json,
                                target_tone, cooldown_days, verified_facts, cta_label, cta_url,
                                priority, is_active, times_used, status, last_used_at, created_at, updated_at
                            )
                            VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, 1, 0, 'PENDING', NULL, %s, %s)
                            """,
                            (
                                t_sport, t_cat, t_title, t_angle, t_angle, fb_json,
                                t_tone, t_cd, vf, t_cta_lbl, t_cta_url,
                                t_prio, now_str, now_str,
                            ),
                        )
                    else:
                        ex = existing_t_map[t_key]
                        tid = int(ex["id"])
                        cur_vf = str(ex.get("verified_facts") or "").strip()
                        cur_ang = str(ex.get("editorial_angle") or ex.get("angle_notes") or "").strip()
                        cur_cta_lbl = str(ex.get("cta_label") or "").strip()
                        cur_cta_url = str(ex.get("cta_url") or "").strip()
                        needs_vf_upgrade = (len(cur_vf) < 80 and len(vf) >= 80) or (len(cur_vf) <= 5 and bool(vf))
                        if needs_vf_upgrade or (not cur_ang and t_angle) or (not cur_cta_lbl) or (not cur_cta_url):
                            cursor.execute(
                                """
                                UPDATE dbo.SportsNewsTopicQueue
                                SET category = COALESCE(NULLIF(category, N''), %s),
                                    editorial_angle = COALESCE(NULLIF(editorial_angle, N''), %s),
                                    angle_notes = COALESCE(NULLIF(angle_notes, N''), %s),
                                    verified_facts = CASE WHEN LEN(LTRIM(RTRIM(ISNULL(verified_facts, N'')))) < 80 THEN %s ELSE verified_facts END,
                                    fact_bullets_json = CASE WHEN LEN(LTRIM(RTRIM(ISNULL(verified_facts, N'')))) < 80 THEN %s ELSE fact_bullets_json END,
                                    cta_label = COALESCE(NULLIF(cta_label, N''), %s),
                                    cta_url = COALESCE(NULLIF(cta_url, ''), %s),
                                    updated_at = %s
                                WHERE id = %s
                                """,
                                (t_cat, t_angle, t_angle, vf, fb_json, t_cta_lbl, t_cta_url, now_str, tid),
                            )

                # Backfill any legacy rows still missing verified_facts or category
                cursor.execute(
                    """
                    UPDATE dbo.SportsNewsTopicQueue
                    SET category = N'Cẩm nang kỹ thuật'
                    WHERE category IS NULL OR LTRIM(RTRIM(category)) = N'';
                    UPDATE dbo.SportsNewsTopicQueue
                    SET verified_facts = N'Dữ kiện chuyên môn cơ bản được kiểm chứng bởi Ban Biên Tập SPORTY AI dành cho người chơi thể thao phong trào tại Việt Nam.'
                    WHERE verified_facts IS NULL OR LEN(LTRIM(RTRIM(verified_facts))) <= 5;
                    """
                )

                # 5. SportsNewsPublishLogs v2 Phase 3
                cursor.execute(
                    """
                    IF OBJECT_ID(N'dbo.SportsNewsPublishLogs', N'U') IS NULL
                    BEGIN
                        CREATE TABLE dbo.SportsNewsPublishLogs (
                            id INT IDENTITY(1,1) PRIMARY KEY,
                            run_code VARCHAR(40) NOT NULL,
                            trigger_source VARCHAR(40) NOT NULL,
                            attempted_count INT NOT NULL DEFAULT 0,
                            auto_published_count INT NOT NULL DEFAULT 0,
                            needs_review_count INT NOT NULL DEFAULT 0,
                            dedup_rejected_count INT NOT NULL DEFAULT 0,
                            scheduled_released_count INT NOT NULL DEFAULT 0,
                            expired_archived_count INT NOT NULL DEFAULT 0,
                            rolling_archived_count INT NOT NULL DEFAULT 0,
                            avg_quality_score INT NOT NULL DEFAULT 0,
                            peak_vram_mb INT NOT NULL DEFAULT 0,
                            duration_ms INT NOT NULL DEFAULT 0,
                            status VARCHAR(30) NOT NULL,
                            details_json NVARCHAR(MAX) NULL,
                            error_message NVARCHAR(1000) NULL,
                            created_at DATETIME2 NOT NULL DEFAULT SYSDATETIME()
                        );
                    END;
                    IF COL_LENGTH(N'dbo.SportsNewsPublishLogs', N'scheduled_released_count') IS NULL
                        ALTER TABLE dbo.SportsNewsPublishLogs ADD scheduled_released_count INT NOT NULL DEFAULT 0;
                    IF COL_LENGTH(N'dbo.SportsNewsPublishLogs', N'rolling_archived_count') IS NULL
                        ALTER TABLE dbo.SportsNewsPublishLogs ADD rolling_archived_count INT NOT NULL DEFAULT 0;
                    IF COL_LENGTH(N'dbo.SportsNewsPublishLogs', N'details_json') IS NULL
                        ALTER TABLE dbo.SportsNewsPublishLogs ADD details_json NVARCHAR(MAX) NULL;
                    IF NOT EXISTS (SELECT 1 FROM sys.indexes WHERE name = 'IX_SportsNewsPublishLogs_created_trigger' AND object_id = OBJECT_ID(N'dbo.SportsNewsPublishLogs'))
                        CREATE INDEX IX_SportsNewsPublishLogs_created_trigger ON dbo.SportsNewsPublishLogs(created_at DESC, trigger_source);
                    """
                )

                # 6. Stage 4: dbo.SportsFixtures + dbo.SportsStandings (with CK_SportsFixtures_no_urls)
                from app.extensions.sports_fixtures_store import ensure_fixtures_schema_mssql
                ensure_fixtures_schema_mssql(cursor)

            conn.commit()
            self._mssql_migrated = True
            return True
        except Exception as exc:
            logger.error("[Newsroom] MSSQL v2 migration error: %s", exc)
            return False
        finally:
            try:
                conn.close()
            except Exception:
                pass

    # ------------------------------------------------------------------
    # Serializers
    # ------------------------------------------------------------------

    def _serialize_article_row(
        self,
        row: Dict[str, Any],
        favorite_sports_set: Optional[Set[str]] = None,
        min_auto_publish_score: Optional[int] = None,
    ) -> Dict[str, Any]:
        sport_type = str(row.get("sport_type") or "Thể thao chung")
        category = normalize_category_label(row.get("category"), default="Cẩm nang kỹ thuật")
        raw_thumb = str(row.get("thumbnail_url") or "").strip()
        thumb = _sanitize_media_path_guard(raw_thumb, strict=False) if raw_thumb else None
        if not thumb:
            thumb = fallback_cover_for_sport(sport_type)
        bullets = _safe_json_list(row.get("summary_bullets_json"))
        sections, embedded_tip = _safe_json_sections(row.get("sections_json"))
        practical_tip = str(row.get("court_tip") or row.get("practical_tip") or "").strip() or embedded_tip
        fact_brief = _safe_json_list(row.get("fact_brief_json"))
        quality_warnings = _safe_json_list(row.get("quality_warnings_json"))
        critical_errors = _extract_critical_errors(quality_warnings)
        origin_type = str(row.get("origin_type") or "AI_TOPIC").strip().upper()
        if origin_type not in VALID_ORIGIN_TYPES:
            origin_type = "AI_TOPIC"
        status_val = str(row.get("status") or "PUBLISHED").strip().upper()
        if status_val not in VALID_ARTICLE_STATUSES:
            status_val = "PUBLISHED"
        publish_mode = str(row.get("publish_mode") or "AUTO").strip().upper()
        if publish_mode not in VALID_PUBLISH_MODES:
            publish_mode = "AUTO"
        q_raw = row.get("quality_score")
        quality_score = max(0, min(100, int(q_raw) if q_raw is not None else 100))
        threshold_score = (
            int(min_auto_publish_score)
            if min_auto_publish_score is not None
            else int(self._cached_min_auto_publish_score)
        )
        has_fallback_flag = any("dự phòng cục bộ" in w.lower() for w in quality_warnings)
        recommended_status = (
            "PUBLISHED"
            if (quality_score >= threshold_score and len(critical_errors) == 0 and not has_fallback_flag)
            else "NEEDS_REVIEW"
        )
        author_label = str(row.get("author_label") or row.get("source_name") or DEFAULT_AUTHOR_LABEL).strip()
        fav_set = favorite_sports_set or set()
        exp_dt = parse_vn_datetime(row.get("expires_at"))
        now_dt = now_vn_naive()
        is_expired = bool(exp_dt is not None and exp_dt < now_dt)
        is_live_event = bool(
            origin_type in ("AI_EVENT", "AI_EVENT_BRIEF")
            and status_val == "PUBLISHED"
            and not is_expired
        )

        return {
            "id": int(row["id"]),
            "slug": str(row.get("slug") or ""),
            "sport_type": sport_type,
            "category": category,
            "title": str(row.get("title") or ""),
            "summary_bullets": bullets,
            "sapo": "\n".join(bullets),
            "digest_content": str(row.get("digest_content") or ""),
            "thumbnail_url": thumb,
            "cover_template": str(row.get("cover_template")).strip() if row.get("cover_template") else None,
            "author_label": author_label,
            "source_name": author_label,
            "reading_time_min": int(row.get("reading_time_min") or 2),
            "view_count": int(row.get("view_count") or 0),
            "is_pinned": bool(row.get("is_pinned")),
            "is_personalized": sport_type in fav_set,
            "is_archived": status_val == "ARCHIVED",
            "is_live_event": is_live_event,
            "status": status_val,
            "publish_mode": publish_mode,
            "published_at": _fmt_dt_str(row.get("published_at")),
            "synced_at": _fmt_dt_str(row.get("synced_at")),
            "scheduled_publish_at": _fmt_dt_str(row.get("scheduled_publish_at")),
            "expires_at": _fmt_dt_str(row.get("expires_at")),
            "linked_entity_ref": str(row.get("linked_entity_ref")).strip() if row.get("linked_entity_ref") else None,
            "origin_type": origin_type,
            "source_event_type": str(row.get("source_event_type")).strip() if row.get("source_event_type") else None,
            "source_event_id": str(row.get("source_event_id")).strip() if row.get("source_event_id") else None,
            "topic_prompt": str(row.get("topic_prompt")).strip() if row.get("topic_prompt") else None,
            "fact_brief": fact_brief,
            "sections": sections,
            "practical_tip": practical_tip or None,
            "court_tip": practical_tip or None,
            "cta_url": (
                _sanitize_cta_url_guard(str(row.get("cta_url")).strip(), fallback="/fields", strict=False)
                if row.get("cta_url") and str(row.get("cta_url")).strip()
                else None
            ),
            "cta_label": str(row.get("cta_label")).strip() if row.get("cta_label") else None,
            "ai_model_used": str(row.get("ai_model_used")).strip() if row.get("ai_model_used") else None,
            "quality_score": quality_score,
            "quality_warnings": quality_warnings,
            "critical_errors": critical_errors,
            "recommended_status": recommended_status,
            "semantic_fingerprint": str(row.get("semantic_fingerprint")).strip() if row.get("semantic_fingerprint") else None,
            "auto_published_at": _fmt_dt_str(row.get("auto_published_at")),
            "is_manual": bool(row.get("is_manual")),
            "updated_at": _fmt_dt_str(row.get("updated_at")),
        }

    def _serialize_settings_row(self, row: Optional[Dict[str, Any]]) -> Dict[str, Any]:
        if not row:
            base = dict(DEFAULT_SETTINGS)
            base["updated_at"] = _fmt_dt_str(now_vn_naive())
            return base
        auto_pub = bool(row.get("auto_publish_enabled", True))
        pub_hours = validate_cron_hours_csv(row.get("publish_hours_csv") or row.get("cron_hours_csv") or "5,10,15")
        pub_min = max(0, min(59, int(row.get("publish_minute") if row.get("publish_minute") is not None else (row.get("cron_minute") or 30))))
        article_model = str(row.get("article_model") or DEFAULT_EDITORIAL_MODEL).strip()[:80] or DEFAULT_EDITORIAL_MODEL
        min_score = max(75, min(95, int(row.get("min_auto_publish_score", 85))))
        raw_purge = str(row.get("purge_mode") or "ROLLING_ARCHIVE").strip().upper()
        purge_mode = raw_purge if raw_purge in VALID_PURGE_MODES else "ROLLING_ARCHIVE"
        self._cached_min_auto_publish_score = min_score
        return {
            "id": 1,
            "auto_publish_enabled": auto_pub,
            "min_auto_publish_score": min_score,
            "publish_hours_csv": pub_hours,
            "publish_minute": pub_min,
            "articles_per_run": max(1, min(3, int(row.get("articles_per_run", 1)))),
            "max_active_articles": max(1, min(200, int(row.get("max_active_articles", 40)))),
            "purge_mode": purge_mode,
            "article_model": article_model,
            "balance_five_sports": bool(row.get("balance_five_sports", True)),
            "schema_version": int(row.get("schema_version", 2)),
            # Clean aliases for scheduler consumers
            "auto_sync_enabled": auto_pub,
            "cron_hours_csv": pub_hours,
            "cron_minute": pub_min,
            "updated_at": _fmt_dt_str(row.get("updated_at")),
        }

    @staticmethod
    def _serialize_publish_log_row(row: Dict[str, Any]) -> Dict[str, Any]:
        details_obj: Any = None
        raw_details = row.get("details_json")
        if raw_details:
            try:
                details_obj = json.loads(str(raw_details))
            except Exception:
                details_obj = str(raw_details)
        return {
            "id": int(row["id"]),
            "run_code": str(row.get("run_code") or ""),
            "trigger_source": str(row.get("trigger_source") or ""),
            "attempted_count": int(row.get("attempted_count") or 0),
            "auto_published_count": int(row.get("auto_published_count") or 0),
            "needs_review_count": int(row.get("needs_review_count") or 0),
            "dedup_rejected_count": int(row.get("dedup_rejected_count") or 0),
            "scheduled_released_count": int(row.get("scheduled_released_count") or 0),
            "expired_archived_count": int(row.get("expired_archived_count") or 0),
            "rolling_archived_count": int(row.get("rolling_archived_count") or 0),
            "avg_quality_score": int(row.get("avg_quality_score") or 0),
            "peak_vram_mb": int(row.get("peak_vram_mb") or 0),
            "duration_ms": int(row.get("duration_ms") or 0),
            "status": str(row.get("status") or ""),
            "details": details_obj,
            "details_json": raw_details,
            "error_message": row.get("error_message"),
            "created_at": _fmt_dt_str(row.get("created_at")),
        }

    @staticmethod
    def _serialize_topic_row(row: Dict[str, Any]) -> Dict[str, Any]:
        raw_status = str(row.get("status") or "PENDING").strip().upper()
        raw_is_active = row.get("is_active")
        if raw_is_active is None:
            is_active = raw_status != "PAUSED"
        else:
            is_active = bool(raw_is_active)
        if not is_active and raw_status != "PAUSED":
            raw_status = "PAUSED"
        raw_tone = _normalize_topic_tone(row.get("target_tone"))
        vf = str(row.get("verified_facts") or "").strip()
        fb = _safe_json_list(row.get("fact_bullets_json"))
        if not fb and vf:
            fb = _parse_facts_lines(vf)
        angle_txt = str(row.get("editorial_angle") or row.get("angle_notes") or "").strip()
        return {
            "id": int(row["id"]),
            "sport_type": str(row.get("sport_type") or "Bóng đá"),
            "category": normalize_category_label(row.get("category"), default="Cẩm nang kỹ thuật"),
            "topic_title": str(row.get("topic_title") or ""),
            "editorial_angle": angle_txt,
            "angle_notes": angle_txt,
            "fact_bullets": fb,
            "verified_facts": vf,
            "target_tone": raw_tone,
            "cta_label": str(row.get("cta_label")).strip() if row.get("cta_label") else None,
            "cta_url": str(row.get("cta_url")).strip() if row.get("cta_url") else None,
            "cooldown_days": max(1, min(180, int(row.get("cooldown_days") or 30))),
            "priority": max(1, min(100, int(row.get("priority", 50)))),
            "is_active": is_active,
            "times_used": max(0, int(row.get("times_used") or 0)),
            "status": raw_status if raw_status in VALID_TOPIC_STATUSES else "PENDING",
            "last_used_at": _fmt_dt_str(row.get("last_used_at")),
            "created_at": _fmt_dt_str(row.get("created_at")),
            "updated_at": _fmt_dt_str(row.get("updated_at")),
        }

    # ------------------------------------------------------------------
    # Settings & Off-Peak Autopilot Scheduler
    # ------------------------------------------------------------------

    def get_settings(self) -> Dict[str, Any]:
        self.ensure_schema_migrations()
        conn = self._get_mssql_conn()
        if conn is not None:
            try:
                with conn.cursor(as_dict=True) as cursor:
                    cursor.execute("SELECT TOP 1 * FROM dbo.SportsNewsSettings WHERE id = 1")
                    row = cursor.fetchone()
                    return self._serialize_settings_row(row)
            except Exception as exc:
                logger.warning("[Newsroom] get_settings MSSQL warning: %s", exc)
            finally:
                try:
                    conn.close()
                except Exception:
                    pass

        sconn = self._get_sqlite_conn()
        try:
            row = sconn.execute("SELECT * FROM SportsNewsSettings WHERE id = 1").fetchone()
            return self._serialize_settings_row(dict(row) if row else None)
        finally:
            sconn.close()

    def update_settings(self, payload: Dict[str, Any]) -> Dict[str, Any]:
        self.ensure_schema_migrations()
        current = self.get_settings()

        def _pick(*keys: str, default: Any = None) -> Any:
            for k in keys:
                if k in payload and payload[k] is not None:
                    return payload[k]
            return default

        auto_publish_enabled = bool(
            _pick(
                "auto_publish_enabled",
                "autoPublishEnabled",
                "auto_sync_enabled",
                "autoSyncEnabled",
                default=current["auto_publish_enabled"],
            )
        )

        raw_min_score = _pick("min_auto_publish_score", "minAutoPublishScore", default=None)
        if raw_min_score is not None:
            try:
                min_score = int(raw_min_score)
            except Exception as exc:
                raise ValueError("min_auto_publish_score phải là số nguyên từ 75 đến 95.") from exc
            if min_score < 75 or min_score > 95:
                raise ValueError("min_auto_publish_score phải nằm trong khoảng 75 đến 95.")
        else:
            min_score = int(current["min_auto_publish_score"])

        raw_hours = _pick(
            "publish_hours_csv",
            "publishHoursCsv",
            "cron_hours_csv",
            "cronHoursCsv",
            "cron_hours",
            default=None,
        )
        if raw_hours is not None:
            publish_hours_csv = validate_cron_hours_csv_strict(raw_hours)
        else:
            publish_hours_csv = validate_cron_hours_csv(current["publish_hours_csv"])

        raw_minute = _pick("publish_minute", "publishMinute", "cron_minute", "cronMinute", default=None)
        if raw_minute is not None:
            try:
                publish_minute = int(raw_minute)
            except Exception as exc:
                raise ValueError("publish_minute phải là số nguyên từ 0 đến 59.") from exc
            if publish_minute < 0 or publish_minute > 59:
                raise ValueError("publish_minute phải nằm trong khoảng 0 đến 59.")
        else:
            publish_minute = int(current["publish_minute"])

        raw_per_run = _pick("articles_per_run", "articlesPerRun", "max_ai_articles_per_run", default=None)
        if raw_per_run is not None:
            try:
                articles_per_run = int(raw_per_run)
            except Exception as exc:
                raise ValueError("articles_per_run phải là số nguyên từ 1 đến 3.") from exc
            if articles_per_run < 1 or articles_per_run > 3:
                raise ValueError("articles_per_run phải nằm trong khoảng 1 đến 3.")
        else:
            articles_per_run = int(current["articles_per_run"])

        raw_max_active = _pick("max_active_articles", "maxActiveArticles", default=None)
        if raw_max_active is not None:
            try:
                max_active_articles = int(raw_max_active)
            except Exception as exc:
                raise ValueError("max_active_articles phải là số nguyên từ 10 đến 200.") from exc
            if max_active_articles < 10 or max_active_articles > 200:
                raise ValueError("max_active_articles phải nằm trong khoảng 10 đến 200.")
        else:
            max_active_articles = int(current["max_active_articles"])

        raw_purge = _pick("purge_mode", "purgeMode", default=None)
        if raw_purge is not None:
            purge_mode = str(raw_purge).strip().upper()
            if purge_mode not in VALID_PURGE_MODES:
                raise ValueError(f"purge_mode không hợp lệ (chỉ hỗ trợ {VALID_PURGE_MODES}).")
        else:
            purge_mode = str(current.get("purge_mode") or "ROLLING_ARCHIVE").strip().upper()
            if purge_mode not in VALID_PURGE_MODES:
                purge_mode = "ROLLING_ARCHIVE"

        article_model = str(
            _pick("article_model", "articleModel", default=current["article_model"])
        ).strip()[:80] or DEFAULT_EDITORIAL_MODEL
        balance_five_sports = bool(
            _pick("balance_five_sports", "balanceFiveSports", default=current["balance_five_sports"])
        )
        now_str = _fmt_dt_db(now_vn_naive())

        conn = self._get_mssql_conn()
        if conn is not None:
            try:
                with conn.cursor() as cursor:
                    cursor.execute(
                        """
                        UPDATE dbo.SportsNewsSettings
                        SET auto_publish_enabled = %s,
                            min_auto_publish_score = %s,
                            publish_hours_csv = %s,
                            publish_minute = %s,
                            articles_per_run = %s,
                            max_active_articles = %s,
                            purge_mode = %s,
                            article_model = %s,
                            balance_five_sports = %s,
                            schema_version = 2,
                            updated_at = %s
                        WHERE id = 1
                        """,
                        (
                            1 if auto_publish_enabled else 0,
                            min_score,
                            publish_hours_csv,
                            publish_minute,
                            articles_per_run,
                            max_active_articles,
                            purge_mode,
                            article_model,
                            1 if balance_five_sports else 0,
                            now_str,
                        ),
                    )
                    # Keep legacy columns mirrored if present
                    cursor.execute(
                        """
                        IF COL_LENGTH(N'dbo.SportsNewsSettings', N'auto_sync_enabled') IS NOT NULL
                           AND COL_LENGTH(N'dbo.SportsNewsSettings', N'cron_hours_csv') IS NOT NULL
                           AND COL_LENGTH(N'dbo.SportsNewsSettings', N'cron_minute') IS NOT NULL
                        BEGIN
                            EXEC(N'UPDATE dbo.SportsNewsSettings SET auto_sync_enabled = auto_publish_enabled, cron_hours_csv = publish_hours_csv, cron_minute = publish_minute WHERE id = 1');
                        END;
                        """
                    )
                conn.commit()
            finally:
                try:
                    conn.close()
                except Exception:
                    pass
        else:
            sconn = self._get_sqlite_conn()
            try:
                sconn.execute(
                    """
                    UPDATE SportsNewsSettings
                    SET auto_publish_enabled = ?,
                        min_auto_publish_score = ?,
                        publish_hours_csv = ?,
                        publish_minute = ?,
                        articles_per_run = ?,
                        max_active_articles = ?,
                        purge_mode = ?,
                        article_model = ?,
                        balance_five_sports = ?,
                        auto_sync_enabled = ?,
                        cron_hours_csv = ?,
                        cron_minute = ?,
                        schema_version = 2,
                        updated_at = ?
                    WHERE id = 1
                    """,
                    (
                        1 if auto_publish_enabled else 0,
                        min_score,
                        publish_hours_csv,
                        publish_minute,
                        articles_per_run,
                        max_active_articles,
                        purge_mode,
                        article_model,
                        1 if balance_five_sports else 0,
                        1 if auto_publish_enabled else 0,
                        publish_hours_csv,
                        publish_minute,
                        now_str,
                    ),
                )
                sconn.commit()
            finally:
                sconn.close()

        updated = self.get_settings()
        self.reload_scheduler_from_settings(updated)
        return {
            "success": True,
            "message": "Đã cập nhật cấu hình Tòa soạn AI Tự động & áp dụng lịch xuất bản mới ngay lập tức.",
            "settings": updated,
            "scheduler": self.get_scheduler_status(updated),
        }

    def start_scheduler(self) -> None:
        self.ensure_schema_migrations()
        if self._scheduler is None:
            self._scheduler = AsyncIOScheduler(timezone=VIETNAM_TZ)
        if not self._scheduler.running:
            self._scheduler.start()
        self.reload_scheduler_from_settings()

    def shutdown_scheduler(self) -> None:
        if self._scheduler is not None and self._scheduler.running:
            try:
                self._scheduler.shutdown(wait=False)
            except Exception as exc:
                logger.warning("[Newsroom] Scheduler shutdown warning: %s", exc)
        with self._read_lock:
            self._close_read_conn()

    def reload_scheduler_from_settings(self, settings: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        """Reload both APScheduler jobs cleanly from dbo.SportsNewsSettings (Asia/Ho_Chi_Minh)."""
        cfg = settings or self.get_settings()
        if self._scheduler is None:
            return self.get_scheduler_status(cfg)

        for jid in (self._job_id, self._sweep_job_id, self._fixtures_sync_job_id):
            try:
                if self._scheduler.get_job(jid) is not None:
                    self._scheduler.remove_job(jid)
            except Exception:
                pass

        # Job 2: Lightweight 60-second lifecycle ticker (pure SQL/CPU, 0% GPU VRAM)
        self._scheduler.add_job(
            self.run_editorial_lifecycle_sweep,
            trigger=IntervalTrigger(seconds=60, timezone=VIETNAM_TZ),
            id=self._sweep_job_id,
            replace_existing=True,
            coalesce=True,
            max_instances=1,
            kwargs={"log_if_changed": True},
        )

        # Job 3 (Stage 4): Fixtures & Standings structured-scalar sync every 6h (Asia/Ho_Chi_Minh, 0% GPU VRAM)
        self._scheduler.add_job(
            self.run_fixtures_sync_job,
            trigger=IntervalTrigger(hours=6, timezone=VIETNAM_TZ),
            id=self._fixtures_sync_job_id,
            replace_existing=True,
            coalesce=True,
            max_instances=1,
            kwargs={"trigger_source": "SCHEDULED_6H"},
        )

        # Job 1: Off-peak Autonomous AI Publishing Cron
        if cfg.get("auto_publish_enabled"):
            hours_csv = validate_cron_hours_csv(cfg.get("publish_hours_csv", "5,10,15"))
            minute = max(0, min(59, int(cfg.get("publish_minute", 30))))
            trigger = CronTrigger(hour=hours_csv, minute=minute, timezone=VIETNAM_TZ)
            self._scheduler.add_job(
                self.run_autopilot_publish_batch,
                trigger=trigger,
                id=self._job_id,
                replace_existing=True,
                coalesce=True,
                max_instances=1,
                kwargs={"trigger_source": "CRON_AUTOPILOT", "use_llm": True},
            )
            logger.info(
                "[Newsroom] Scheduled off-peak Autopilot %s at hours=%s minute=%02d + 60s %s (Asia/Ho_Chi_Minh)",
                self._job_id,
                hours_csv,
                minute,
                self._sweep_job_id,
            )
        else:
            logger.info("[Newsroom] Autopilot paused; 60s %s remains active.", self._sweep_job_id)

        return self.get_scheduler_status(cfg)

    def reschedule_jobs(self, settings: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        """Backward-compatible alias for reload_scheduler_from_settings()."""
        return self.reload_scheduler_from_settings(settings)

    def get_scheduler_status(self, settings: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
        cfg = settings or self.get_settings()
        running = bool(self._scheduler is not None and self._scheduler.running)
        next_run_iso: Optional[str] = None
        jobs_info: List[Dict[str, Any]] = []
        if running and self._scheduler is not None:
            for job in self._scheduler.get_jobs():
                nrt = job.next_run_time.isoformat() if job.next_run_time else None
                jobs_info.append({"id": job.id, "next_run_at": nrt})
                if job.id == self._job_id:
                    next_run_iso = nrt
        pub_hours = cfg.get("publish_hours_csv", "5,10,15")
        pub_min = int(cfg.get("publish_minute", 30))
        return {
            "running": running,
            "auto_publish_enabled": bool(cfg.get("auto_publish_enabled", True)),
            "auto_sync_enabled": bool(cfg.get("auto_publish_enabled", True)),
            "timezone": "Asia/Ho_Chi_Minh",
            "next_run_at": next_run_iso,
            "publish_hours_csv": pub_hours,
            "publish_minute": pub_min,
            "cron_hours_csv": pub_hours,
            "cron_minute": pub_min,
            "cron_display": format_cron_display(pub_hours, pub_min),
            "jobs": jobs_info,
        }

    def _count_published_articles(self) -> int:
        self.ensure_schema_migrations()
        conn = self._get_mssql_conn()
        if conn is not None:
            try:
                with conn.cursor(as_dict=True) as cursor:
                    cursor.execute("SELECT COUNT(1) AS cnt FROM dbo.SportsNewsArticles WHERE status = 'PUBLISHED'")
                    row = cursor.fetchone()
                    return int((row or {}).get("cnt", 0))
            except Exception:
                pass
            finally:
                try:
                    conn.close()
                except Exception:
                    pass
        sconn = self._get_sqlite_conn()
        try:
            row = sconn.execute("SELECT COUNT(1) AS cnt FROM SportsNewsArticles WHERE status = 'PUBLISHED'").fetchone()
            return int(row["cnt"]) if row else 0
        finally:
            sconn.close()

    def _get_last_publish_at(self) -> Optional[datetime.datetime]:
        self.ensure_schema_migrations()
        candidates: List[datetime.datetime] = []
        conn = self._get_mssql_conn()
        if conn is not None:
            try:
                with conn.cursor(as_dict=True) as cursor:
                    cursor.execute("SELECT MAX(published_at) AS dt FROM dbo.SportsNewsArticles WHERE status = 'PUBLISHED'")
                    r1 = cursor.fetchone()
                    dt1 = _parse_db_datetime((r1 or {}).get("dt"))
                    if dt1:
                        candidates.append(dt1)
                    cursor.execute(
                        "SELECT MAX(created_at) AS dt FROM dbo.SportsNewsPublishLogs WHERE status IN ('SUCCESS', 'NO_NEW_ARTICLES')"
                    )
                    r2 = cursor.fetchone()
                    dt2 = _parse_db_datetime((r2 or {}).get("dt"))
                    if dt2:
                        candidates.append(dt2)
                return max(candidates) if candidates else None
            except Exception:
                pass
            finally:
                try:
                    conn.close()
                except Exception:
                    pass

        sconn = self._get_sqlite_conn()
        try:
            r1 = sconn.execute("SELECT MAX(published_at) AS dt FROM SportsNewsArticles WHERE status = 'PUBLISHED'").fetchone()
            dt1 = _parse_db_datetime(r1["dt"] if r1 else None)
            if dt1:
                candidates.append(dt1)
            r2 = sconn.execute(
                "SELECT MAX(created_at) AS dt FROM SportsNewsPublishLogs WHERE status IN ('SUCCESS', 'NO_NEW_ARTICLES')"
            ).fetchone()
            dt2 = _parse_db_datetime(r2["dt"] if r2 else None)
            if dt2:
                candidates.append(dt2)
            return max(candidates) if candidates else None
        finally:
            sconn.close()

    async def run_fixtures_sync_job(self, trigger_source: str = "SCHEDULED_6H") -> Optional[Dict[str, Any]]:
        """
        Stage 4 APScheduler job (`fixtures_sync`, mỗi 6 giờ Asia/Ho_Chi_Minh):
        Đồng bộ số liệu lịch thi đấu & bảng xếp hạng từ nguồn số liệu cấu trúc khi có mạng.
        Tôn trọng SPORTY_OFFLINE_ONLY=1; mọi lỗi mạng kết thúc êm và giữ nguyên dữ liệu DB cũ.
        """
        try:
            from app.extensions.live_match_stats_adapter import is_offline_only_mode, sync_all_leagues
            if is_offline_only_mode():
                return {"success": False, "offline": True, "error": "OFFLINE_ONLY"}
            res = await sync_all_leagues()
            logger.info(
                "[Newsroom] fixtures_sync (%s): success=%s inserted=%d updated=%d standings=%d error=%s",
                trigger_source,
                res.get("success"),
                int(res.get("inserted") or 0),
                int(res.get("updated") or 0),
                int(res.get("standings_rows") or 0),
                res.get("error"),
            )
            return res
        except Exception as exc:
            logger.debug("[Newsroom] fixtures_sync (%s) quiet fallback: %s", trigger_source, exc)
            return {"success": False, "error": "SYNC_EXCEPTION"}

    async def maybe_warm_sync_on_startup(self) -> Optional[Dict[str, Any]]:
        """
        On startup:
        1. Sweep scheduled releases, expired articles & rolling archive immediately (pure SQL/CPU).
        2. Fire one non-blocking fixtures_sync pass when online (never blocks startup or chatbot).
        3. If 0 PUBLISHED articles exist -> trigger STARTUP_SEED.
        4. Else if auto_publish_enabled and last publish is older than most recent off-peak slot -> STARTUP_CATCHUP.
        """
        try:
            self.ensure_schema_migrations()
            self.run_editorial_lifecycle_sweep(log_if_changed=True)
            if not self._force_sqlite:
                from app.extensions.live_match_stats_adapter import is_offline_only_mode
                if not is_offline_only_mode():
                    asyncio.create_task(self.run_fixtures_sync_job(trigger_source="STARTUP"))
            cfg = self.get_settings()
            pub_count = self._count_published_articles()
            if pub_count == 0:
                logger.info("[Newsroom] Startup Seed triggered (0 PUBLISHED articles).")
                return await self.run_autopilot_publish_batch(trigger_source="STARTUP_SEED", count=1, use_llm=True)
            if not cfg.get("auto_publish_enabled", True):
                return None
            last_slot = most_recent_scheduled_slot(
                cfg.get("publish_hours_csv", "5,10,15"),
                int(cfg.get("publish_minute", 30)),
            )
            last_pub = self._get_last_publish_at()
            if last_pub is None or last_pub < last_slot:
                logger.info(
                    "[Newsroom] Startup Catch-Up triggered (last_pub=%s < last_slot=%s).",
                    last_pub,
                    last_slot,
                )
                return await self.run_autopilot_publish_batch(trigger_source="STARTUP_CATCHUP", use_llm=True)
            return None
        except Exception as exc:
            logger.warning("[Newsroom] Startup check warning: %s", exc)
            return None

    # ------------------------------------------------------------------
    # Expiration Sweep, Scheduled Release & Rolling Archive (0% VRAM)
    # ------------------------------------------------------------------

    def run_editorial_lifecycle_sweep(self, log_if_changed: bool = True) -> Dict[str, Any]:
        """
        Pure SQL/CPU lifecycle ticker (0% GPU VRAM), strictly using Vietnam time (`now_vn_naive()`):
        1. SCHEDULED -> PUBLISHED when scheduled_publish_at <= now_vn.
        2. PUBLISHED -> ARCHIVED when expires_at IS NOT NULL AND expires_at < now_vn (ALL expired articles).
        3. ROLLING_ARCHIVE when purge_mode == 'ROLLING_ARCHIVE': keeps ALL is_pinned=1 + newest max_active_articles
           unpinned PUBLISHED; older unpinned PUBLISHED move cleanly to ARCHIVED (NEVER hard-deleted).
        4. Writes 1 audit row to SportsNewsPublishLogs (SCHEDULED_RELEASE if released > 0 else MAINTENANCE_SWEEP)
           ONLY when >= 1 article changed status.
        """
        start_t = time.monotonic()
        self.ensure_schema_migrations()
        cfg = self.get_settings()
        now_dt = now_vn_naive()
        now_str = _fmt_dt_db(now_dt)
        released = 0
        expired_archived = 0
        rolling_archived = 0

        conn = self._get_mssql_conn()
        if conn is not None:
            try:
                with conn.cursor() as cursor:
                    cursor.execute(
                        """
                        UPDATE dbo.SportsNewsArticles
                        SET status = 'PUBLISHED',
                            publish_mode = 'SCHEDULED',
                            published_at = CASE WHEN scheduled_publish_at IS NOT NULL THEN scheduled_publish_at ELSE %s END,
                            auto_published_at = %s,
                            updated_at = %s
                        WHERE status = 'SCHEDULED'
                          AND scheduled_publish_at IS NOT NULL
                          AND scheduled_publish_at <= %s
                        """,
                        (now_str, now_str, now_str, now_str),
                    )
                    released = max(0, int(cursor.rowcount or 0))
                    cursor.execute(
                        """
                        UPDATE dbo.SportsNewsArticles
                        SET status = 'ARCHIVED',
                            updated_at = %s
                        WHERE status = 'PUBLISHED'
                          AND expires_at IS NOT NULL
                          AND expires_at < %s
                        """,
                        (now_str, now_str),
                    )
                    expired_archived = max(0, int(cursor.rowcount or 0))
                conn.commit()
            finally:
                try:
                    conn.close()
                except Exception:
                    pass
        else:
            sconn = self._get_sqlite_conn()
            try:
                cur1 = sconn.execute(
                    """
                    UPDATE SportsNewsArticles
                    SET status = 'PUBLISHED',
                        publish_mode = 'SCHEDULED',
                        published_at = COALESCE(scheduled_publish_at, ?),
                        auto_published_at = ?,
                        updated_at = ?
                    WHERE status = 'SCHEDULED'
                      AND scheduled_publish_at IS NOT NULL
                      AND scheduled_publish_at <= ?
                    """,
                    (now_str, now_str, now_str, now_str),
                )
                released = max(0, int(cur1.rowcount or 0))
                cur2 = sconn.execute(
                    """
                    UPDATE SportsNewsArticles
                    SET status = 'ARCHIVED',
                        updated_at = ?
                    WHERE status = 'PUBLISHED'
                      AND expires_at IS NOT NULL
                      AND expires_at < ?
                    """,
                    (now_str, now_str),
                )
                expired_archived = max(0, int(cur2.rowcount or 0))
                sconn.commit()
            finally:
                sconn.close()

        if str(cfg.get("purge_mode") or "ROLLING_ARCHIVE").strip().upper() == "ROLLING_ARCHIVE":
            rolling_archived = self._enforce_rolling_archive_cap(int(cfg.get("max_active_articles") or 40))

        total_changed = released + expired_archived + rolling_archived
        duration_ms = max(1, int(round((time.monotonic() - start_t) * 1000)))
        if log_if_changed and total_changed > 0:
            trigger = "SCHEDULED_RELEASE" if released > 0 else "MAINTENANCE_SWEEP"
            run_code = f"LIFE_{now_dt.strftime('%Y%m%d_%H%M%S')}"
            details_payload = json.dumps(
                {
                    "scheduled_released_count": released,
                    "expired_archived_count": expired_archived,
                    "rolling_archived_count": rolling_archived,
                    "vn_timestamp": now_str,
                },
                ensure_ascii=False,
            )
            try:
                self._record_publish_log(
                    run_code=run_code,
                    trigger_source=trigger,
                    attempted_count=0,
                    auto_published_count=released,
                    needs_review_count=0,
                    dedup_rejected_count=0,
                    scheduled_released_count=released,
                    expired_archived_count=expired_archived,
                    rolling_archived_count=rolling_archived,
                    avg_quality_score=0,
                    peak_vram_mb=0,
                    duration_ms=duration_ms,
                    status_val="SUCCESS",
                    details_json=details_payload,
                )
            except Exception as log_exc:
                logger.warning("[Newsroom] Lifecycle sweep log warning: %s", log_exc)

        return {
            "scheduled_released_count": released,
            "expired_archived_count": expired_archived,
            "rolling_archived_count": rolling_archived,
            "total_changed": total_changed,
            # Backward-compatible aliases
            "released_scheduled": released,
            "archived_expired": expired_archived,
            "rolling_archived": rolling_archived,
        }

    def sweep_expired_and_scheduled(self, log_if_changed: bool = True) -> Dict[str, Any]:
        """Backward-compatible alias for run_editorial_lifecycle_sweep()."""
        return self.run_editorial_lifecycle_sweep(log_if_changed=log_if_changed)

    def _enforce_rolling_archive_cap(self, max_active_articles: int) -> int:
        """
        ROLLING_ARCHIVE: transitions oldest unpinned PUBLISHED articles beyond cap to ARCHIVED.
        NEVER hard-deletes articles and NEVER touches DRAFT, NEEDS_REVIEW, SCHEDULED, or is_pinned=1!
        """
        cap = max(1, int(max_active_articles or 40))
        now_str = _fmt_dt_db(now_vn_naive())

        conn = self._get_mssql_conn()
        if conn is not None:
            try:
                with conn.cursor() as cursor:
                    cursor.execute(
                        """
                        ;WITH Ranked AS (
                            SELECT id, ROW_NUMBER() OVER (ORDER BY published_at DESC, id DESC) AS rn
                            FROM dbo.SportsNewsArticles
                            WHERE is_pinned = 0 AND status = 'PUBLISHED'
                        )
                        UPDATE dbo.SportsNewsArticles
                        SET status = 'ARCHIVED', updated_at = %s
                        WHERE id IN (SELECT id FROM Ranked WHERE rn > %s)
                        """,
                        (now_str, cap),
                    )
                    archived = max(0, int(cursor.rowcount or 0))
                conn.commit()
                return archived
            finally:
                try:
                    conn.close()
                except Exception:
                    pass

        sconn = self._get_sqlite_conn()
        try:
            cur = sconn.execute(
                """
                UPDATE SportsNewsArticles
                SET status = 'ARCHIVED', updated_at = ?
                WHERE is_pinned = 0 AND status = 'PUBLISHED'
                  AND id NOT IN (
                      SELECT id FROM SportsNewsArticles
                      WHERE is_pinned = 0 AND status = 'PUBLISHED'
                      ORDER BY published_at DESC, id DESC
                      LIMIT ?
                  )
                """,
                (now_str, cap),
            )
            archived = max(0, int(cur.rowcount or 0))
            sconn.commit()
            return archived
        finally:
            sconn.close()

    # ------------------------------------------------------------------
    # Cover Helpers & Backdrops Delegation
    # ------------------------------------------------------------------

    @staticmethod
    def _get_news_covers_dir() -> Path:
        try:
            from app.extensions.news_cover_renderer import NEWS_COVERS_DIR
            NEWS_COVERS_DIR.mkdir(parents=True, exist_ok=True)
            return NEWS_COVERS_DIR
        except Exception:
            NEWS_COVERS_FALLBACK_DIR.mkdir(parents=True, exist_ok=True)
            return NEWS_COVERS_FALLBACK_DIR

    @staticmethod
    def _sanitize_cover_name(filename: str) -> Optional[str]:
        try:
            from app.extensions.news_cover_renderer import sanitize_cover_filename
            return sanitize_cover_filename(filename)
        except Exception:
            raw = str(filename or "").split("?", 1)[0].strip()
            if not raw or ".." in raw or "/" in raw or "\\" in raw or "\x00" in raw or raw.startswith("."):
                return None
            if not re.match(r"^[A-Za-z0-9._-]+\.(?:webp|png|jpg|jpeg)$", raw, re.IGNORECASE):
                return None
            return raw

    @staticmethod
    def get_cover_templates_meta() -> List[Dict[str, str]]:
        try:
            from app.extensions.news_cover_renderer import COVER_TEMPLATES, COVER_TEMPLATE_LABELS
            return [
                {"id": tpl, "label": COVER_TEMPLATE_LABELS.get(tpl, tpl)}
                for tpl in COVER_TEMPLATES
            ]
        except Exception:
            defaults = (
                ("split_magazine", "Tạp chí chia đôi"),
                ("stat_spotlight", "Điểm nhấn số liệu"),
                ("matchday_card", "Thẻ sự kiện Matchday"),
                ("tip_editorial", "Cẩm nang kỹ thuật"),
                ("tournament_gold", "Giải đấu Vàng"),
                ("minimal_court", "Tối giản sân đấu"),
            )
            return [{"id": k, "label": v} for k, v in defaults]

    def list_backdrops(self) -> List[Dict[str, Any]]:
        from app.extensions.news_cover_renderer import list_editorial_backdrops
        return list_editorial_backdrops()

    def save_backdrop(self, sport_type: str, file_bytes: bytes, original_filename: str) -> Dict[str, Any]:
        from app.extensions.news_cover_renderer import save_editorial_backdrop
        norm_sport = normalize_sport_label(sport_type) or "Bóng đá"
        return save_editorial_backdrop(norm_sport, file_bytes, original_filename)

    def delete_backdrop(self, filename: str) -> bool:
        from app.extensions.news_cover_renderer import delete_editorial_backdrop
        return delete_editorial_backdrop(filename)

    def delete_backdrop_by_sport(self, sport_key: str, filename: str) -> bool:
        from app.extensions.news_cover_renderer import delete_editorial_backdrop_by_sport
        return delete_editorial_backdrop_by_sport(sport_key, filename)

    # ------------------------------------------------------------------
    # State Queries for Editorial Planner (Fingerprints, Templates, 7-day Sport Balance)
    # ------------------------------------------------------------------

    def _get_recent_articles_and_templates(
        self,
        article_limit: int = 50,
        tpl_limit: int = 3,
    ) -> Tuple[List[Dict[str, Any]], List[str]]:
        """
        Fetch up to `article_limit` (default 50) recent articles (`slug`, `title`, `sport_type`,
        `semantic_fingerprint`) for CPU Semantic Deduplication, AND the last `tpl_limit` (default 3)
        PUBLISHED articles' `cover_template` values so adjacent feed cards NEVER repeat templates.
        """
        self.ensure_schema_migrations()
        lim = max(1, min(100, int(article_limit or 50)))
        tlim = max(1, min(10, int(tpl_limit or 3)))
        rows: List[Dict[str, Any]] = []
        pub_tpl_rows: List[Dict[str, Any]] = []

        conn = self._get_mssql_conn()
        if conn is not None:
            try:
                with conn.cursor(as_dict=True) as cursor:
                    cursor.execute(
                        f"""
                        SELECT TOP ({lim}) slug, title, sport_type, category, summary_bullets_json,
                               semantic_fingerprint, cover_template, status
                        FROM dbo.SportsNewsArticles
                        ORDER BY id DESC
                        """
                    )
                    rows = cursor.fetchall() or []
                    cursor.execute(
                        f"""
                        SELECT TOP ({tlim}) cover_template
                        FROM dbo.SportsNewsArticles
                        WHERE status = 'PUBLISHED' AND cover_template IS NOT NULL AND LTRIM(RTRIM(cover_template)) <> ''
                        ORDER BY published_at DESC, id DESC
                        """
                    )
                    pub_tpl_rows = cursor.fetchall() or []
            finally:
                try:
                    conn.close()
                except Exception:
                    pass
        else:
            sconn = self._get_sqlite_conn()
            try:
                rows = [
                    dict(r)
                    for r in sconn.execute(
                        """
                        SELECT slug, title, sport_type, category, summary_bullets_json,
                               semantic_fingerprint, cover_template, status
                        FROM SportsNewsArticles
                        ORDER BY id DESC
                        LIMIT ?
                        """,
                        (lim,),
                    ).fetchall()
                ]
                pub_tpl_rows = [
                    dict(r)
                    for r in sconn.execute(
                        """
                        SELECT cover_template
                        FROM SportsNewsArticles
                        WHERE status = 'PUBLISHED' AND cover_template IS NOT NULL AND TRIM(cover_template) <> ''
                        ORDER BY published_at DESC, id DESC
                        LIMIT ?
                        """,
                        (tlim,),
                    ).fetchall()
                ]
            finally:
                sconn.close()

        recent_articles: List[Dict[str, Any]] = []
        for r in rows:
            title_val = str(r.get("title") or "").strip()
            bullets = _safe_json_list(r.get("summary_bullets_json"))
            fp = str(r.get("semantic_fingerprint") or "").strip()
            if not fp:
                fp = fold_vietnamese(f"{r.get('sport_type') or ''} {title_val} {' '.join(bullets)}")[:600]
            if fp or title_val:
                recent_articles.append(
                    {
                        "slug": str(r.get("slug") or "").strip() or None,
                        "title": title_val,
                        "sport_type": str(r.get("sport_type") or "").strip(),
                        "category": str(r.get("category") or "").strip(),
                        "summary_bullets": bullets,
                        "semantic_fingerprint": fp,
                    }
                )

        tpls: List[str] = []
        for r in pub_tpl_rows:
            tpl = str(r.get("cover_template") or "").strip()
            if tpl:
                tpls.append(tpl)
        # Fallback to most recent overall templates if fewer than `tlim` published rows exist
        if len(tpls) < tlim:
            for r in rows:
                if len(tpls) >= tlim:
                    break
                tpl = str(r.get("cover_template") or "").strip()
                if tpl and tpl not in tpls:
                    tpls.append(tpl)
        return recent_articles[:lim], tpls[:tlim]

    def _get_recent_fingerprints_and_templates(
        self,
        fp_limit: int = 50,
        tpl_limit: int = 4,
    ) -> Tuple[List[str], List[str]]:
        recent_articles, tpls = self._get_recent_articles_and_templates(
            article_limit=fp_limit,
            tpl_limit=tpl_limit,
        )
        fps = [
            str(a.get("semantic_fingerprint") or "").strip()
            for a in recent_articles
            if str(a.get("semantic_fingerprint") or "").strip()
        ]
        return fps, tpls

    def invalidate_recent_audit_cache(self) -> None:
        self._recent_audit_cache = None

    def get_recent_articles_for_audit(
        self,
        exclude_slug: Optional[str] = None,
        limit: int = 50,
        ttl_seconds: float = 15.0,
    ) -> Tuple[List[Dict[str, Any]], List[str]]:
        """Cached 50-article snapshot for ultra-fast (< 30ms) CPU Google News & semantic dedup audit."""
        now_mono = time.monotonic()
        cached = self._recent_audit_cache
        if cached is not None and (now_mono - cached[0]) <= max(0.0, float(ttl_seconds)):
            arts, tpls = cached[1], cached[2]
        else:
            arts, tpls = self._get_recent_articles_and_templates(article_limit=max(50, int(limit)), tpl_limit=4)
            self._recent_audit_cache = (now_mono, arts, tpls)

        clean_exc = str(exclude_slug or "").strip().lower()
        if clean_exc:
            filtered = [a for a in arts if str(a.get("slug") or "").strip().lower() != clean_exc]
            return filtered[:limit], list(tpls)
        return list(arts[:limit]), list(tpls)

    def _get_seven_day_sport_counts(self) -> Dict[str, int]:
        self.ensure_schema_migrations()
        cutoff_str = _fmt_dt_db(now_vn_naive() - datetime.timedelta(days=7))
        counts: Dict[str, int] = {sp: 0 for sp in CORE_FIVE_SPORTS}
        conn = self._get_mssql_conn()
        if conn is not None:
            try:
                with conn.cursor(as_dict=True) as cursor:
                    cursor.execute(
                        """
                        SELECT sport_type, COUNT(1) AS cnt
                        FROM dbo.SportsNewsArticles
                        WHERE status = 'PUBLISHED' AND published_at >= %s
                        GROUP BY sport_type
                        """,
                        (cutoff_str,),
                    )
                    for r in cursor.fetchall() or []:
                        sp = str(r.get("sport_type") or "")
                        if sp in counts:
                            counts[sp] = int(r.get("cnt") or 0)
                return counts
            finally:
                try:
                    conn.close()
                except Exception:
                    pass

        sconn = self._get_sqlite_conn()
        try:
            rows = sconn.execute(
                """
                SELECT sport_type, COUNT(1) AS cnt
                FROM SportsNewsArticles
                WHERE status = 'PUBLISHED' AND published_at >= ?
                GROUP BY sport_type
                """,
                (cutoff_str,),
            ).fetchall()
            for r in rows:
                sp = str(r["sport_type"] or "")
                if sp in counts:
                    counts[sp] = int(r["cnt"] or 0)
            return counts
        finally:
            sconn.close()

    def _recent_ai_event_ids(self, hours: int = 48) -> Set[str]:
        self.ensure_schema_migrations()
        cutoff_str = _fmt_dt_db(now_vn_naive() - datetime.timedelta(hours=max(1, int(hours))))
        seen: Set[str] = set()
        conn = self._get_mssql_conn()
        if conn is not None:
            try:
                with conn.cursor(as_dict=True) as cursor:
                    cursor.execute(
                        """
                        SELECT source_event_id
                        FROM dbo.SportsNewsArticles
                        WHERE source_event_id IS NOT NULL AND synced_at >= %s
                        """,
                        (cutoff_str,),
                    )
                    for r in cursor.fetchall() or []:
                        val = str(r.get("source_event_id") or "").strip()
                        if val:
                            seen.add(val)
                return seen
            finally:
                try:
                    conn.close()
                except Exception:
                    pass

        sconn = self._get_sqlite_conn()
        try:
            rows = sconn.execute(
                "SELECT source_event_id FROM SportsNewsArticles WHERE source_event_id IS NOT NULL AND synced_at >= ?",
                (cutoff_str,),
            ).fetchall()
            for r in rows:
                val = str(r["source_event_id"] or "").strip()
                if val:
                    seen.add(val)
            return seen
        finally:
            sconn.close()

    def _recent_linked_entity_refs(self, days: int = 7) -> Set[str]:
        """Return linked_entity_ref values already covered within the last `days` (strict VN time)."""
        self.ensure_schema_migrations()
        cutoff_str = _fmt_dt_db(now_vn_naive() - datetime.timedelta(days=max(1, int(days))))
        seen: Set[str] = set()
        conn = self._get_mssql_conn()
        if conn is not None:
            try:
                with conn.cursor(as_dict=True) as cursor:
                    cursor.execute(
                        """
                        SELECT linked_entity_ref
                        FROM dbo.SportsNewsArticles
                        WHERE linked_entity_ref IS NOT NULL
                          AND LTRIM(RTRIM(linked_entity_ref)) <> ''
                          AND (published_at >= %s OR synced_at >= %s)
                        """,
                        (cutoff_str, cutoff_str),
                    )
                    for r in cursor.fetchall() or []:
                        val = str(r.get("linked_entity_ref") or "").strip().upper()
                        if val:
                            seen.add(val)
                return seen
            finally:
                try:
                    conn.close()
                except Exception:
                    pass

        sconn = self._get_sqlite_conn()
        try:
            rows = sconn.execute(
                """
                SELECT linked_entity_ref
                FROM SportsNewsArticles
                WHERE linked_entity_ref IS NOT NULL
                  AND TRIM(linked_entity_ref) <> ''
                  AND (published_at >= ? OR synced_at >= ?)
                """,
                (cutoff_str, cutoff_str),
            ).fetchall()
            for r in rows:
                val = str(r["linked_entity_ref"] or "").strip().upper()
                if val:
                    seen.add(val)
            return seen
        finally:
            sconn.close()

    def _get_last_published_category(self) -> Optional[str]:
        """Fetch the most recent article's category so EditorialPlanner avoids back-to-back repeats."""
        self.ensure_schema_migrations()
        conn = self._get_mssql_conn()
        if conn is not None:
            try:
                with conn.cursor(as_dict=True) as cursor:
                    cursor.execute(
                        """
                        SELECT TOP 1 category
                        FROM dbo.SportsNewsArticles
                        WHERE status IN ('PUBLISHED', 'NEEDS_REVIEW')
                        ORDER BY published_at DESC, id DESC
                        """
                    )
                    row = cursor.fetchone()
                    return normalize_category_label(row.get("category")) if row and row.get("category") else None
            except Exception:
                return None
            finally:
                try:
                    conn.close()
                except Exception:
                    pass

        sconn = self._get_sqlite_conn()
        try:
            row = sconn.execute(
                """
                SELECT category
                FROM SportsNewsArticles
                WHERE status IN ('PUBLISHED', 'NEEDS_REVIEW')
                ORDER BY published_at DESC, id DESC
                LIMIT 1
                """
            ).fetchone()
            return normalize_category_label(row["category"]) if row and row["category"] else None
        except Exception:
            return None
        finally:
            sconn.close()

    def _has_recent_community_digest(self, days: int = 5) -> bool:
        self.ensure_schema_migrations()
        cutoff_str = _fmt_dt_db(now_vn_naive() - datetime.timedelta(days=max(1, int(days))))
        conn = self._get_mssql_conn()
        if conn is not None:
            try:
                with conn.cursor(as_dict=True) as cursor:
                    cursor.execute(
                        """
                        SELECT COUNT(1) AS cnt
                        FROM dbo.SportsNewsArticles
                        WHERE origin_type = 'AI_COMMUNITY_DIGEST' AND synced_at >= %s
                        """,
                        (cutoff_str,),
                    )
                    row = cursor.fetchone()
                    return int((row or {}).get("cnt", 0)) > 0
            finally:
                try:
                    conn.close()
                except Exception:
                    pass

        sconn = self._get_sqlite_conn()
        try:
            row = sconn.execute(
                "SELECT COUNT(1) AS cnt FROM SportsNewsArticles WHERE origin_type = 'AI_COMMUNITY_DIGEST' AND synced_at >= ?",
                (cutoff_str,),
            ).fetchone()
            return bool(row and int(row["cnt"]) > 0)
        finally:
            sconn.close()

    # ------------------------------------------------------------------
    # Article Insert & Publish Logs
    # ------------------------------------------------------------------

    def get_article_by_id(self, article_id: int) -> Optional[Dict[str, Any]]:
        self.ensure_schema_migrations()
        aid = int(article_id)
        conn = self._get_mssql_conn()
        if conn is not None:
            try:
                with conn.cursor(as_dict=True) as cursor:
                    cursor.execute(
                        f"SELECT TOP 1 {ARTICLE_SELECT_COLUMNS} FROM dbo.SportsNewsArticles WHERE id = %s",
                        (aid,),
                    )
                    row = cursor.fetchone()
                    return self._serialize_article_row(row) if row else None
            finally:
                try:
                    conn.close()
                except Exception:
                    pass
        sconn = self._get_sqlite_conn()
        try:
            row = sconn.execute(
                f"SELECT {ARTICLE_SELECT_COLUMNS} FROM SportsNewsArticles WHERE id = ? LIMIT 1",
                (aid,),
            ).fetchone()
            return self._serialize_article_row(dict(row)) if row else None
        finally:
            sconn.close()

    def _insert_article_record(self, record: Dict[str, Any]) -> Dict[str, Any]:
        self.invalidate_recent_audit_cache()
        self.ensure_schema_migrations()
        now_dt = now_vn_naive()
        now_str = _fmt_dt_db(now_dt)

        pub_dt = _parse_db_datetime(record.get("published_at")) or now_dt
        pub_str = _fmt_dt_db(pub_dt)
        sched_dt = _parse_db_datetime(record.get("scheduled_publish_at"))
        sched_str = _fmt_dt_db(sched_dt) if sched_dt else None
        exp_dt = _parse_db_datetime(record.get("expires_at"))
        exp_str = _fmt_dt_db(exp_dt) if exp_dt else None
        auto_pub_dt = _parse_db_datetime(record.get("auto_published_at"))
        auto_pub_str = _fmt_dt_db(auto_pub_dt) if auto_pub_dt else None

        origin_type = str(record.get("origin_type") or "AI_TOPIC").strip().upper()
        if origin_type not in VALID_ORIGIN_TYPES:
            raise ValueError(f"origin_type không hợp lệ: {origin_type}. Chỉ chấp nhận {VALID_ORIGIN_TYPES}.")
        status_val = str(record.get("status") or "PUBLISHED").strip().upper()
        if status_val not in VALID_ARTICLE_STATUSES:
            status_val = "NEEDS_REVIEW"
        publish_mode = str(record.get("publish_mode") or "AUTO").strip().upper()
        if publish_mode not in VALID_PUBLISH_MODES:
            publish_mode = "AUTO"

        bullets_json = json.dumps(record.get("summary_bullets") or [], ensure_ascii=False)
        fact_brief_json = json.dumps(record.get("fact_brief") or [], ensure_ascii=False)
        sections_json = json.dumps(record.get("sections") or [], ensure_ascii=False)
        warnings_json = json.dumps(record.get("quality_warnings") or [], ensure_ascii=False)
        author_label = str(record.get("author_label") or DEFAULT_AUTHOR_LABEL).strip()[:80] or DEFAULT_AUTHOR_LABEL
        category = normalize_category_label(record.get("category"), default="Cẩm nang kỹ thuật")
        is_manual_int = 1 if bool(record.get("is_manual", False)) else 0
        is_pinned_int = 1 if bool(record.get("is_pinned", False)) else 0
        quality_score = max(0, min(100, int(record.get("quality_score", 100))))
        reading_time_min = max(1, int(record.get("reading_time_min", 2)))
        raw_thumb_in = record.get("thumbnail_url")
        if raw_thumb_in is not None and str(raw_thumb_in).strip():
            clean_thumb = _sanitize_media_path_guard(str(raw_thumb_in).strip(), strict=True)
            if not clean_thumb:
                raise ValueError("EXTERNAL_MEDIA_URL_FORBIDDEN: Chỉ chấp nhận đường dẫn ảnh nội bộ bắt đầu bằng '/'.")
            thumb_url = clean_thumb[:600]
        else:
            thumb_url = fallback_cover_for_sport(record["sport_type"])[:600]

        raw_cta_in = record.get("cta_url")
        clean_cta_url: Optional[str] = None
        if raw_cta_in is not None and str(raw_cta_in).strip():
            clean_cta_url = _sanitize_cta_url_guard(str(raw_cta_in).strip(), strict=True)[:300]

        tip_val = str(record.get("court_tip") or record.get("practical_tip") or "").strip()[:600] or None

        conn = self._get_mssql_conn()
        if conn is not None:
            try:
                with conn.cursor(as_dict=True) as cursor:
                    cursor.execute(
                        """
                        INSERT INTO dbo.SportsNewsArticles (
                            slug, batch_code, sport_type, category, title,
                            summary_bullets_json, digest_content, thumbnail_url, cover_template,
                            source_name, author_label, source_url, url_hash,
                            reading_time_min, view_count, is_pinned, status, publish_mode,
                            published_at, synced_at, scheduled_publish_at, expires_at,
                            linked_entity_ref, origin_type, source_event_type, source_event_id,
                            topic_prompt, fact_brief_json, sections_json, practical_tip, court_tip,
                            cta_url, cta_label, ai_model_used, quality_score, quality_warnings_json,
                            semantic_fingerprint, auto_published_at, is_manual, updated_at
                        )
                        OUTPUT INSERTED.id
                        VALUES (
                            %s, %s, %s, %s, %s,
                            %s, %s, %s, %s,
                            %s, %s, %s, %s,
                            %s, 0, %s, %s, %s,
                            %s, %s, %s, %s,
                            %s, %s, %s, %s,
                            %s, %s, %s, %s, %s,
                            %s, %s, %s, %s, %s,
                            %s, %s, %s, %s
                        )
                        """,
                        (
                            str(record["slug"])[:180],
                            (str(record["run_code"])[:40] if record.get("run_code") else None),
                            str(record["sport_type"])[:50],
                            category[:60],
                            str(record["title"])[:260],
                            bullets_json,
                            str(record.get("digest_content") or ""),
                            thumb_url,
                            (str(record["cover_template"])[:40] if record.get("cover_template") else None),
                            DEFAULT_AUTHOR_LABEL[:100],
                            author_label[:80],
                            None,
                            None,
                            reading_time_min,
                            is_pinned_int,
                            status_val,
                            publish_mode,
                            pub_str,
                            now_str,
                            sched_str,
                            exp_str,
                            (str(record["linked_entity_ref"])[:120] if record.get("linked_entity_ref") else None),
                            origin_type,
                            (str(record["source_event_type"])[:40] if record.get("source_event_type") else None),
                            (str(record["source_event_id"])[:80] if record.get("source_event_id") else None),
                            (str(record["topic_prompt"])[:400] if record.get("topic_prompt") else None),
                            fact_brief_json,
                            sections_json,
                            tip_val,
                            tip_val,
                            clean_cta_url,
                            (str(record["cta_label"])[:120] if record.get("cta_label") else None),
                            (str(record["ai_model_used"])[:80] if record.get("ai_model_used") else None),
                            quality_score,
                            warnings_json,
                            (str(record["semantic_fingerprint"])[:600] if record.get("semantic_fingerprint") else None),
                            auto_pub_str,
                            is_manual_int,
                            now_str,
                        ),
                    )
                    ins = cursor.fetchone()
                    new_id = int(ins["id"])
                    conn.commit()
                    cursor.execute(
                        f"SELECT TOP 1 {ARTICLE_SELECT_COLUMNS} FROM dbo.SportsNewsArticles WHERE id = %s",
                        (new_id,),
                    )
                    return self._serialize_article_row(cursor.fetchone())
            finally:
                try:
                    conn.close()
                except Exception:
                    pass

        sconn = self._get_sqlite_conn()
        try:
            cur = sconn.cursor()
            cur.execute(
                """
                INSERT INTO SportsNewsArticles (
                    slug, batch_code, sport_type, category, title,
                    summary_bullets_json, digest_content, thumbnail_url, cover_template,
                    source_name, author_label, source_url, url_hash,
                    reading_time_min, view_count, is_pinned, status, publish_mode,
                    published_at, synced_at, scheduled_publish_at, expires_at,
                    linked_entity_ref, origin_type, source_event_type, source_event_id,
                    topic_prompt, fact_brief_json, sections_json, practical_tip, court_tip,
                    cta_url, cta_label, ai_model_used, quality_score, quality_warnings_json,
                    semantic_fingerprint, auto_published_at, is_manual, updated_at
                )
                VALUES (
                    ?, ?, ?, ?, ?,
                    ?, ?, ?, ?,
                    ?, ?, ?, ?,
                    ?, 0, ?, ?, ?,
                    ?, ?, ?, ?,
                    ?, ?, ?, ?,
                    ?, ?, ?, ?, ?,
                    ?, ?, ?, ?, ?,
                    ?, ?, ?, ?
                )
                """,
                (
                    str(record["slug"])[:180],
                    (str(record["run_code"])[:40] if record.get("run_code") else None),
                    str(record["sport_type"])[:50],
                    category[:60],
                    str(record["title"])[:260],
                    bullets_json,
                    str(record.get("digest_content") or ""),
                    thumb_url,
                    (str(record["cover_template"])[:40] if record.get("cover_template") else None),
                    DEFAULT_AUTHOR_LABEL[:100],
                    author_label[:80],
                    None,
                    None,
                    reading_time_min,
                    is_pinned_int,
                    status_val,
                    publish_mode,
                    pub_str,
                    now_str,
                    sched_str,
                    exp_str,
                    (str(record["linked_entity_ref"])[:120] if record.get("linked_entity_ref") else None),
                    origin_type,
                    (str(record["source_event_type"])[:40] if record.get("source_event_type") else None),
                    (str(record["source_event_id"])[:80] if record.get("source_event_id") else None),
                    (str(record["topic_prompt"])[:400] if record.get("topic_prompt") else None),
                    fact_brief_json,
                    sections_json,
                    tip_val,
                    tip_val,
                    clean_cta_url,
                    (str(record["cta_label"])[:120] if record.get("cta_label") else None),
                    (str(record["ai_model_used"])[:80] if record.get("ai_model_used") else None),
                    quality_score,
                    warnings_json,
                    (str(record["semantic_fingerprint"])[:600] if record.get("semantic_fingerprint") else None),
                    auto_pub_str,
                    is_manual_int,
                    now_str,
                ),
            )
            new_id = int(cur.lastrowid)
            sconn.commit()
            row = sconn.execute(
                f"SELECT {ARTICLE_SELECT_COLUMNS} FROM SportsNewsArticles WHERE id = ?",
                (new_id,),
            ).fetchone()
            return self._serialize_article_row(dict(row))
        finally:
            sconn.close()

    def _insert_single_article(self, record: Dict[str, Any]) -> Dict[str, Any]:
        """Alias for _insert_article_record() enforcing source_url=NULL and internal media/CTA guards."""
        return self._insert_article_record(record)

    def _record_publish_log(
        self,
        *,
        run_code: str,
        trigger_source: str,
        attempted_count: int,
        auto_published_count: int,
        needs_review_count: int,
        dedup_rejected_count: int,
        expired_archived_count: int,
        avg_quality_score: int,
        peak_vram_mb: int,
        duration_ms: int,
        status_val: str,
        scheduled_released_count: int = 0,
        rolling_archived_count: int = 0,
        details_json: Optional[str] = None,
        error_message: Optional[str] = None,
    ) -> None:
        now_str = _fmt_dt_db(now_vn_naive())
        conn = self._get_mssql_conn()
        if conn is not None:
            try:
                with conn.cursor() as cursor:
                    cursor.execute(
                        """
                        INSERT INTO dbo.SportsNewsPublishLogs (
                            run_code, trigger_source, attempted_count, auto_published_count,
                            needs_review_count, dedup_rejected_count, scheduled_released_count,
                            expired_archived_count, rolling_archived_count,
                            avg_quality_score, peak_vram_mb, duration_ms, status,
                            details_json, error_message, created_at
                        )
                        VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
                        """,
                        (
                            run_code[:40],
                            trigger_source[:40],
                            int(attempted_count),
                            int(auto_published_count),
                            int(needs_review_count),
                            int(dedup_rejected_count),
                            int(scheduled_released_count),
                            int(expired_archived_count),
                            int(rolling_archived_count),
                            int(avg_quality_score),
                            int(peak_vram_mb),
                            max(1, int(duration_ms)),
                            status_val[:30],
                            details_json,
                            (error_message[:1000] if error_message else None),
                            now_str,
                        ),
                    )
                conn.commit()
                return
            finally:
                try:
                    conn.close()
                except Exception:
                    pass

        sconn = self._get_sqlite_conn()
        try:
            sconn.execute(
                """
                INSERT INTO SportsNewsPublishLogs (
                    run_code, trigger_source, attempted_count, auto_published_count,
                    needs_review_count, dedup_rejected_count, scheduled_released_count,
                    expired_archived_count, rolling_archived_count,
                    avg_quality_score, peak_vram_mb, duration_ms, status,
                    details_json, error_message, created_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    run_code[:40],
                    trigger_source[:40],
                    int(attempted_count),
                    int(auto_published_count),
                    int(needs_review_count),
                    int(dedup_rejected_count),
                    int(scheduled_released_count),
                    int(expired_archived_count),
                    int(rolling_archived_count),
                    int(avg_quality_score),
                    int(peak_vram_mb),
                    max(1, int(duration_ms)),
                    status_val[:30],
                    details_json,
                    (error_message[:1000] if error_message else None),
                    now_str,
                ),
            )
            sconn.commit()
        finally:
            sconn.close()

    def list_publish_logs(
        self,
        limit: int = 20,
        trigger_source: Optional[str] = None,
    ) -> List[Dict[str, Any]]:
        self.ensure_schema_migrations()
        lim = max(1, min(100, int(limit or 20)))
        clean_trigger = str(trigger_source or "").strip().upper() or None
        conn = self._get_mssql_conn()
        if conn is not None:
            try:
                with conn.cursor(as_dict=True) as cursor:
                    if clean_trigger:
                        cursor.execute(
                            f"""
                            SELECT TOP ({lim}) id, run_code, trigger_source, attempted_count,
                                   auto_published_count, needs_review_count, dedup_rejected_count,
                                   scheduled_released_count, expired_archived_count, rolling_archived_count,
                                   avg_quality_score, peak_vram_mb, duration_ms, status,
                                   details_json, error_message, created_at
                            FROM dbo.SportsNewsPublishLogs
                            WHERE trigger_source = %s
                            ORDER BY id DESC
                            """,
                            (clean_trigger,),
                        )
                    else:
                        cursor.execute(
                            f"""
                            SELECT TOP ({lim}) id, run_code, trigger_source, attempted_count,
                                   auto_published_count, needs_review_count, dedup_rejected_count,
                                   scheduled_released_count, expired_archived_count, rolling_archived_count,
                                   avg_quality_score, peak_vram_mb, duration_ms, status,
                                   details_json, error_message, created_at
                            FROM dbo.SportsNewsPublishLogs
                            ORDER BY id DESC
                            """
                        )
                    return [self._serialize_publish_log_row(r) for r in (cursor.fetchall() or [])]
            finally:
                try:
                    conn.close()
                except Exception:
                    pass

        sconn = self._get_sqlite_conn()
        try:
            if clean_trigger:
                rows = sconn.execute(
                    """
                    SELECT id, run_code, trigger_source, attempted_count,
                           auto_published_count, needs_review_count, dedup_rejected_count,
                           scheduled_released_count, expired_archived_count, rolling_archived_count,
                           avg_quality_score, peak_vram_mb, duration_ms, status,
                           details_json, error_message, created_at
                    FROM SportsNewsPublishLogs
                    WHERE trigger_source = ?
                    ORDER BY id DESC
                    LIMIT ?
                    """,
                    (clean_trigger, lim),
                ).fetchall()
            else:
                rows = sconn.execute(
                    """
                    SELECT id, run_code, trigger_source, attempted_count,
                           auto_published_count, needs_review_count, dedup_rejected_count,
                           scheduled_released_count, expired_archived_count, rolling_archived_count,
                           avg_quality_score, peak_vram_mb, duration_ms, status,
                           details_json, error_message, created_at
                    FROM SportsNewsPublishLogs
                    ORDER BY id DESC
                    LIMIT ?
                    """,
                    (lim,),
                ).fetchall()
            return [self._serialize_publish_log_row(dict(r)) for r in rows]
        finally:
            sconn.close()

    # ------------------------------------------------------------------
    # Single Editorial Generation (Studio Composer + Autopilot Core)
    # ------------------------------------------------------------------

    async def generate_local_article(
        self,
        *,
        mode: str = "AI_TOPIC",
        sport_type: str = "Bóng đá",
        category: Optional[str] = None,
        topic: str = "",
        event_key: Optional[str] = None,
        fact_bullets: Optional[List[str]] = None,
        verified_facts: Optional[Any] = None,
        fact_sheet: Optional[Dict[str, Any]] = None,
        tone: str = "magazine",
        length: str = "standard",
        model_override: Optional[str] = None,
        cover_template: Optional[str] = None,
        expires_at: Optional[Any] = None,
        linked_entity_ref: Optional[str] = None,
        publish_action: Optional[str] = None,
        publish_immediately: Optional[bool] = None,
        scheduled_publish_at: Optional[Any] = None,
        generate_cover: bool = True,
        cta_url: Optional[str] = None,
        cta_label: Optional[str] = None,
        is_manual: bool = True,
        trigger_source: str = "MANUAL_COMPOSER",
        allow_deterministic_fallback: bool = True,
        run_code: Optional[str] = None,
        source_event_type: Optional[str] = None,
        source_event_id: Optional[str] = None,
        existing_image_url: Optional[str] = None,
        event_asset_url: Optional[str] = None,
        thumbnail_url: Optional[str] = None,
        recent_articles: Optional[Sequence[Any]] = None,
        recent_fingerprints: Optional[Sequence[str]] = None,
        recent_templates: Optional[Sequence[str]] = None,
        auto_gate_publish: bool = False,
    ) -> Dict[str, Any]:
        """
        Generate 1 original Vietnamese magazine article locally via Ollama (0 external web calls),
        enforce the 5-Layer Quality Gate (G1-G5) + 50-article CPU Semantic Dedup (< 0.72),
        render a 1200x630 WebP editorial cover (or verified Tier-1 local event_asset_url), and store in DB.
        """
        from app.extensions.internal_event_harvester import internal_event_harvester
        from app.extensions.local_article_generator import local_article_generator
        from app.extensions.news_cover_renderer import (
            _verify_clean_internal_event_asset,
            render_editorial_cover,
            select_next_cover_template,
        )

        self.ensure_schema_migrations()
        settings = self.get_settings()

        clean_mode = str(mode or "AI_TOPIC").strip().upper()
        if clean_mode not in VALID_ORIGIN_TYPES:
            raise ValueError(f"mode không hợp lệ: '{clean_mode}'. Chỉ hỗ trợ {VALID_ORIGIN_TYPES}.")

        clean_facts = _parse_facts_lines(fact_bullets)
        clean_verified = _parse_facts_lines(verified_facts)
        resolved_fact_sheet: Optional[Dict[str, Any]] = dict(fact_sheet) if isinstance(fact_sheet, dict) else None
        clean_topic = clean_plain_text(str(topic or "")).strip()
        requested_sport = normalize_sport_label(sport_type)
        resolved_sport = requested_sport or "Bóng đá"
        resolved_category = normalize_category_label(category, default="") if category else ""
        resolved_cta_url = (
            _sanitize_cta_url_guard(str(cta_url).strip(), strict=True)[:300]
            if cta_url and str(cta_url).strip()
            else None
        )
        resolved_cta_label = str(cta_label).strip()[:120] if cta_label else None
        resolved_expires = _parse_db_datetime(expires_at)
        resolved_entity_ref = str(linked_entity_ref).strip()[:120] if linked_entity_ref else None
        ev_type = source_event_type
        ev_id = source_event_id
        raw_explicit_ev_img = event_asset_url or existing_image_url
        ev_img = (
            _sanitize_media_path_guard(str(raw_explicit_ev_img).strip(), strict=True)
            if raw_explicit_ev_img and str(raw_explicit_ev_img).strip()
            else None
        )
        if resolved_fact_sheet:
            if not clean_facts:
                clean_facts = _parse_facts_lines(
                    resolved_fact_sheet.get("facts_bullets") or resolved_fact_sheet.get("fact_bullets")
                )
            ev_img = ev_img or resolved_fact_sheet.get("event_asset_url") or resolved_fact_sheet.get("existing_image_url")
            resolved_cta_url = resolved_cta_url or resolved_fact_sheet.get("cta_url")
            resolved_cta_label = resolved_cta_label or resolved_fact_sheet.get("cta_label")
            resolved_expires = resolved_expires or _parse_db_datetime(resolved_fact_sheet.get("expires_at"))
            resolved_entity_ref = resolved_entity_ref or resolved_fact_sheet.get("linked_entity_ref")
            ev_type = ev_type or resolved_fact_sheet.get("event_type")
            ev_id = ev_id or resolved_fact_sheet.get("source_event_id") or resolved_fact_sheet.get("event_key")

        if clean_mode == "AI_EVENT" and event_key:
            ev = await internal_event_harvester.get_event_by_key(str(event_key).strip())
            if ev:
                resolved_fact_sheet = resolved_fact_sheet or ev
                resolved_sport = normalize_sport_label(ev.get("sport_type")) or resolved_sport
                if not resolved_category and ev.get("category"):
                    resolved_category = normalize_category_label(ev.get("category"))
                if not clean_topic:
                    ev_title = clean_plain_text(str(ev.get("title") or "")).strip()
                    ev_sub = clean_plain_text(str(ev.get("subtitle") or "")).strip()
                    clean_topic = f"{ev_title} — {ev_sub}" if ev_sub and ev_sub not in ev_title else ev_title
                if not clean_facts:
                    clean_facts = _parse_facts_lines(ev.get("facts_bullets") or ev.get("fact_bullets"))
                ev_img = ev_img or ev.get("event_asset_url") or ev.get("existing_image_url")
                resolved_cta_url = resolved_cta_url or ev.get("cta_url")
                resolved_cta_label = resolved_cta_label or ev.get("cta_label")
                resolved_expires = resolved_expires or _parse_db_datetime(ev.get("expires_at"))
                resolved_entity_ref = resolved_entity_ref or ev.get("linked_entity_ref")
                ev_type = ev_type or ev.get("event_type")
                ev_id = ev_id or ev.get("source_event_id") or ev.get("event_key")
            elif not clean_topic:
                raise ValueError(f"Không tìm thấy sự kiện nội bộ '{event_key}'.")

        elif clean_mode == "AI_COMMUNITY_DIGEST":
            digest_ev = resolved_fact_sheet
            if digest_ev is None:
                digest_sport_arg = (
                    requested_sport
                    if (requested_sport and requested_sport != "Thể thao chung")
                    else None
                )
                digest_ev = await internal_event_harvester.harvest_weekly_community_digest(
                    sport_type=digest_sport_arg
                )
            if isinstance(digest_ev, dict):
                resolved_fact_sheet = digest_ev
                resolved_sport = (
                    requested_sport
                    or normalize_sport_label(digest_ev.get("sport_type"))
                    or "Thể thao chung"
                )
                if not resolved_category:
                    resolved_category = normalize_category_label(digest_ev.get("category"), default="Nhịp đập cộng đồng")
                if not clean_topic:
                    clean_topic = clean_plain_text(str(digest_ev.get("title") or "Tổng kết cộng đồng thể thao SPORTY tuần này"))
                if not clean_facts:
                    clean_facts = _parse_facts_lines(digest_ev.get("facts_bullets") or digest_ev.get("fact_bullets"))
                ev_img = ev_img or digest_ev.get("event_asset_url") or digest_ev.get("existing_image_url")
                resolved_cta_url = resolved_cta_url or digest_ev.get("cta_url")
                resolved_cta_label = resolved_cta_label or digest_ev.get("cta_label")
                resolved_expires = resolved_expires or _parse_db_datetime(digest_ev.get("expires_at"))
                resolved_entity_ref = resolved_entity_ref or digest_ev.get("linked_entity_ref")
                ev_type = ev_type or digest_ev.get("event_type") or "COMMUNITY_DIGEST"
                ev_id = ev_id or digest_ev.get("source_event_id") or digest_ev.get("event_key")

        if clean_mode == "AI_TOPIC" and clean_facts and not clean_verified:
            clean_mode = "AI_EVENT_BRIEF"

        if not resolved_category:
            if clean_mode == "AI_EVENT":
                resolved_category = "Sự kiện SPORTY"
            elif clean_mode == "AI_COMMUNITY_DIGEST":
                resolved_category = "Nhịp đập cộng đồng"
            else:
                resolved_category = "Cẩm nang kỹ thuật"

        if not clean_topic:
            raise ValueError("Vui lòng nhập chủ đề hoặc chọn sự kiện nội bộ để AI sáng tác bài báo.")

        effective_model = (
            str(model_override).strip()
            if model_override and str(model_override).strip()
            else (str(settings.get("article_model") or "").strip() or DEFAULT_EDITORIAL_MODEL)
        )
        min_score = int(settings.get("min_auto_publish_score", 85))

        fps_payload: Optional[List[str]] = None
        if recent_fingerprints is not None:
            fps_payload = [str(x).strip() for x in recent_fingerprints if str(x).strip()][:50]

        if recent_articles is None or recent_templates is None:
            db_recent_arts, db_tpls = self._get_recent_articles_and_templates(article_limit=50, tpl_limit=3)
            if recent_articles is not None:
                recent_arts_payload = list(recent_articles)[:50]
            elif fps_payload:
                # Preserve explicit caller-supplied fingerprints within the 50-item CPU dedup window
                recent_arts_payload = db_recent_arts[: max(0, 50 - len(fps_payload))]
            else:
                recent_arts_payload = db_recent_arts
            tpls = list(recent_templates)[:3] if recent_templates is not None else db_tpls
        else:
            recent_arts_payload = list(recent_articles)[:50]
            tpls = list(recent_templates)[:3]

        raw_length = str(length or "standard").strip().lower()
        length_norm_map = {
            "short": "short",
            "brief": "short",
            "quick": "short",
            "standard": "standard",
            "medium": "standard",
            "normal": "standard",
            "deep": "deep",
            "long": "deep",
            "deep_dive": "deep",
            "deep-dive": "deep",
        }
        resolved_length = length_norm_map.get(raw_length, "standard")

        generated = await local_article_generator.generate_article(
            mode=clean_mode,
            sport_type=resolved_sport,
            category=resolved_category,
            topic=clean_topic,
            fact_bullets=clean_facts or None,
            verified_facts=clean_verified or None,
            fact_sheet=resolved_fact_sheet,
            tone=str(tone or "magazine").strip().lower(),
            length=resolved_length,
            model_override=effective_model,
            cta_url=resolved_cta_url,
            cta_label=resolved_cta_label,
            recent_articles=recent_arts_payload,
            recent_fingerprints=fps_payload,
            min_auto_publish_score=min_score,
            allow_deterministic_fallback=allow_deterministic_fallback,
        )

        final_sport = normalize_sport_label(generated.get("sport_type")) or resolved_sport
        final_category = normalize_category_label(generated.get("category"), default=resolved_category)
        final_title = clean_plain_text(str(generated.get("title") or clean_topic))[:260]
        raw_seed = f"sporty-v2/{clean_mode}/{final_sport}/{final_title}/{time.time_ns()}"
        seed_hash = hashlib.sha256(raw_seed.encode("utf-8")).hexdigest()
        slug = make_unique_slug(final_title, seed_hash)

        # Cover 3-tier waterfall:
        # (1) Tier-1 verified clean internal local wide event_asset_url (unless Admin forced a Pillow template)
        # (2) Tier-2 Pillow 6-layout 1200x630 WebP via select_next_cover_template(last 2-3 published templates)
        # (3) Sport fallback cover
        cover_info: Optional[Dict[str, Any]] = None
        chosen_thumb = fallback_cover_for_sport(final_sport)
        chosen_template: Optional[str] = None
        raw_req_tpl = str(cover_template or "").strip().lower()
        explicit_pillow_tpl = raw_req_tpl if raw_req_tpl and raw_req_tpl not in ("auto", "event_asset") else None
        clean_internal_asset = str(ev_img).strip() if _is_clean_internal_event_asset(ev_img) else None

        raw_explicit_thumb = str(thumbnail_url or "").strip() if thumbnail_url else ""
        explicit_prebuilt_thumb: Optional[str] = None
        if raw_explicit_thumb:
            clean_prebuilt = _sanitize_media_path_guard(raw_explicit_thumb, strict=True)
            if not clean_prebuilt or not is_usable_thumbnail(clean_prebuilt):
                raise ValueError("EXTERNAL_MEDIA_URL_FORBIDDEN: Ảnh bìa chỉ chấp nhận đường dẫn nội bộ hợp lệ bắt đầu bằng '/'.")
            explicit_prebuilt_thumb = clean_prebuilt[:600]

        tier1_used = False
        if explicit_prebuilt_thumb:
            chosen_thumb = explicit_prebuilt_thumb
            chosen_template = raw_req_tpl[:40] if (raw_req_tpl and raw_req_tpl != "auto") else "custom_upload"
            tier1_used = True
        elif clean_internal_asset and not explicit_pillow_tpl:
            verified_local = await asyncio.to_thread(_verify_clean_internal_event_asset, clean_internal_asset)
            if verified_local is not None:
                try:
                    cover_info = await asyncio.to_thread(
                        render_editorial_cover,
                        slug=slug,
                        title=final_title,
                        sport_type=final_sport,
                        origin_type=clean_mode,
                        category=final_category,
                        template=None,
                        recent_templates=tpls[:3],
                        event_asset_url=clean_internal_asset,
                    )
                    if isinstance(cover_info, dict) and cover_info.get("thumbnail_url"):
                        chosen_thumb = str(cover_info["thumbnail_url"]).strip()[:600]
                        chosen_template = str(cover_info.get("cover_template") or "event_asset")
                        tier1_used = True
                except Exception as t1_exc:
                    logger.warning("[Newsroom] Tier-1 event asset cover warning (%s): %s", slug, t1_exc)
            elif clean_internal_asset.lower().split("?", 1)[0].startswith("/uploads/"):
                chosen_thumb = clean_internal_asset[:600]
                chosen_template = "event_asset"
                tier1_used = True

        if not tier1_used and generate_cover:
            try:
                badge_text = (
                    "SỰ KIỆN SPORTY"
                    if clean_mode == "AI_EVENT"
                    else ("NHỊP ĐẬP CỘNG ĐỒNG" if clean_mode == "AI_COMMUNITY_DIGEST" else final_category.upper())
                )
                target_template = explicit_pillow_tpl or select_next_cover_template(
                    recent_templates=tpls[:3],
                    category=final_category,
                    origin_type=clean_mode,
                )
                cover_info = await asyncio.to_thread(
                    render_editorial_cover,
                    slug=slug,
                    title=final_title,
                    sport_type=final_sport,
                    origin_type=clean_mode,
                    category=final_category,
                    badge_text=badge_text,
                    template=target_template,
                    recent_templates=tpls[:3],
                    event_asset_url=None,
                )
                if isinstance(cover_info, dict) and cover_info.get("thumbnail_url"):
                    chosen_thumb = str(cover_info["thumbnail_url"]).strip()[:600]
                    chosen_template = str(cover_info.get("cover_template") or target_template) or None
            except Exception as cov_exc:
                logger.warning("[Newsroom] Editorial WebP cover fallback (%s): %s", slug, cov_exc)

        clean_sections: List[Dict[str, str]] = []
        for s in generated.get("sections") or []:
            if isinstance(s, dict):
                h = clean_plain_text(str(s.get("heading") or "")).strip()
                b = clean_plain_text(str(s.get("body") or "")).strip()
                if h or b:
                    clean_sections.append({"heading": h or "Nội dung chính", "body": b})
        practical_tip = clean_plain_text(
            str(generated.get("practical_tip") or generated.get("court_tip") or "")
        ).strip()
        digest_content = str(generated.get("digest_content") or "").strip()
        if not digest_content and clean_sections:
            digest_content = _compose_digest_from_sections(clean_sections, practical_tip)

        bullets = [
            _ensure_sentence_punct(clean_plain_text(str(b)))
            for b in (generated.get("summary_bullets") or [])
            if str(b).strip()
        ][:3]
        while len(bullets) < 3:
            bullets.append(_ensure_sentence_punct(f"Góc nhìn {final_sport}: {final_title}"))

        # 5-Layer Quality Gate evaluation & status decision
        quality_score = max(0, min(100, int(generated.get("quality_score", 85))))
        similarity_score = float(
            generated.get("similarity_score")
            if generated.get("similarity_score") is not None
            else (generated.get("max_similarity") or 0.0)
        )
        title_similarity = float(generated.get("title_similarity") or 0.0)
        matched_slug = generated.get("matched_slug")
        raw_critical_errors = [
            str(code).strip()
            for code in (generated.get("critical_errors") or [])
            if str(code).strip()
        ]
        raw_warnings = [
            str(w).strip()
            for w in (
                generated.get("quality_warnings")
                if generated.get("quality_warnings") is not None
                else (generated.get("warnings") or [])
            )
            if str(w).strip()
        ]
        persisted_warnings: List[str] = []
        for entry in raw_critical_errors + raw_warnings:
            if entry not in persisted_warnings:
                persisted_warnings.append(entry)

        used_fallback = bool(generated.get("used_fallback"))
        auto_eligible = (
            bool(generated.get("auto_publish_eligible", False))
            and not used_fallback
            and quality_score >= min_score
            and len(raw_critical_errors) == 0
            and similarity_score < 0.72
            and title_similarity < 0.80
        )
        recommended_status = "PUBLISHED" if auto_eligible else "NEEDS_REVIEW"

        sched_dt = _parse_db_datetime(scheduled_publish_at)
        now_dt = now_vn_naive()
        auto_published_at: Optional[datetime.datetime] = None

        action = str(publish_action or "").strip().upper()
        if auto_gate_publish or action in ("AUTO", "AUTO_GATE"):
            if settings.get("auto_publish_enabled", True) and auto_eligible:
                final_status = "PUBLISHED"
                final_pub_mode = "AUTO"
                auto_published_at = now_dt
            else:
                final_status = "NEEDS_REVIEW"
                final_pub_mode = "AUTO"
                if not settings.get("auto_publish_enabled", True):
                    pause_note = "Tòa soạn đang tắt chế độ tự động xuất bản (auto_publish_enabled=false) — chuyển sang NEEDS_REVIEW."
                    if pause_note not in persisted_warnings:
                        persisted_warnings.append(pause_note)
                elif not persisted_warnings:
                    if quality_score < min_score:
                        persisted_warnings.append(
                            f"Điểm chất lượng ({quality_score}/100) thấp hơn ngưỡng tự xuất bản ({min_score}/100) — chuyển sang NEEDS_REVIEW."
                        )
                    else:
                        persisted_warnings.append(
                            "Bài viết chưa đạt đầy đủ tiêu chuẩn tự xuất bản của Cổng Kiểm Duyệt 5 Tầng — chuyển sang NEEDS_REVIEW."
                        )
        else:
            if not action:
                if publish_immediately is True:
                    action = "PUBLISH_NOW"
                elif sched_dt is not None:
                    action = "SCHEDULE"
                else:
                    action = "SAVE_DRAFT"
            if action in ("PUBLISH", "PUBLISH_NOW", "PUBLISH_IMMEDIATELY"):
                final_status = "PUBLISHED"
                final_pub_mode = "MANUAL"
                auto_published_at = now_dt
            elif action in ("SCHEDULE", "SCHEDULED"):
                if sched_dt is None:
                    raise ValueError("Vui lòng chọn thời điểm hẹn giờ đăng bài (scheduled_publish_at).")
                final_status = "SCHEDULED"
                final_pub_mode = "SCHEDULED"
            elif action == "NEEDS_REVIEW":
                final_status = "NEEDS_REVIEW"
                final_pub_mode = "MANUAL"
            else:
                final_status = "DRAFT"
                final_pub_mode = "MANUAL"

        all_facts = clean_facts + [f for f in clean_verified if f not in clean_facts]
        sem_fp = str(generated.get("semantic_fingerprint") or "").strip() or fold_vietnamese(
            f"{final_sport} {final_title} {' '.join(bullets)}"
        )[:600]

        article_record = {
            "slug": slug,
            "run_code": run_code or f"RUN_{now_dt.strftime('%Y%m%d_%H%M%S')}",
            "sport_type": final_sport,
            "category": final_category,
            "title": final_title,
            "summary_bullets": bullets,
            "digest_content": digest_content,
            "thumbnail_url": chosen_thumb,
            "cover_template": chosen_template,
            "author_label": str(generated.get("author_label") or DEFAULT_AUTHOR_LABEL),
            "reading_time_min": max(2, int(generated.get("reading_time_min") or 2)),
            "is_pinned": False,
            "status": final_status,
            "publish_mode": final_pub_mode,
            "published_at": now_dt,
            "scheduled_publish_at": sched_dt,
            "expires_at": resolved_expires,
            "linked_entity_ref": resolved_entity_ref,
            "origin_type": clean_mode,
            "source_event_type": ev_type,
            "source_event_id": ev_id,
            "topic_prompt": clean_topic[:400],
            "fact_brief": all_facts,
            "sections": clean_sections,
            "practical_tip": practical_tip[:600] if practical_tip else None,
            "court_tip": practical_tip[:600] if practical_tip else None,
            "cta_url": generated.get("cta_url") or resolved_cta_url,
            "cta_label": generated.get("cta_label") or resolved_cta_label,
            "ai_model_used": generated.get("ai_model_used") or effective_model,
            "quality_score": quality_score,
            "quality_warnings": persisted_warnings,
            "semantic_fingerprint": sem_fp,
            "auto_published_at": auto_published_at,
            "is_manual": bool(is_manual),
        }

        inserted = self._insert_article_record(article_record)
        # Ensure exact gate diagnostics from this run are mirrored cleanly on the returned article object
        inserted["critical_errors"] = raw_critical_errors
        inserted["recommended_status"] = recommended_status
        inserted["court_tip"] = inserted.get("practical_tip")
        msg_map = {
            "PUBLISHED": f"SPORTY AI đã sáng tác & xuất bản bài '{inserted['title']}'",
            "SCHEDULED": f"Đã hẹn giờ xuất bản bài '{inserted['title']}' vào {_fmt_dt_str(sched_dt)}",
            "NEEDS_REVIEW": f"Bài '{inserted['title']}' đã được tạo (điểm {quality_score}/100) và chuyển vào mục Chờ rà soát",
            "DRAFT": f"Đã lưu bản nháp '{inserted['title']}'",
        }
        return {
            "success": True,
            "message": msg_map.get(final_status, f"Đã tạo bài '{inserted['title']}'"),
            "article": inserted,
            "used_fallback": used_fallback,
            "ai_model_used": inserted.get("ai_model_used"),
            "quality_score": inserted.get("quality_score"),
            "breakdown": generated.get("breakdown") or {},
            "quality_warnings": inserted.get("quality_warnings") or [],
            "warnings": raw_warnings,
            "critical_errors": raw_critical_errors,
            "recommended_status": recommended_status,
            "auto_publish_eligible": auto_eligible,
            "similarity_score": round(similarity_score, 4),
            "max_similarity": round(similarity_score, 4),
            "title_similarity": round(title_similarity, 4),
            "matched_slug": matched_slug,
            "court_tip": inserted.get("court_tip"),
            "practical_tip": inserted.get("practical_tip"),
            "cover_template": inserted.get("cover_template"),
            "semantic_fingerprint": inserted.get("semantic_fingerprint"),
            "expires_at": inserted.get("expires_at"),
            "linked_entity_ref": inserted.get("linked_entity_ref"),
            "category": inserted.get("category"),
            "word_count": int(generated.get("word_count") or len(digest_content.split())),
            "cover": cover_info,
            "trigger_source": trigger_source,
        }

    # ------------------------------------------------------------------
    # Off-Peak Autonomous Publish Batch (Zero External Network Calls)
    # ------------------------------------------------------------------

    async def run_autopilot_publish_batch(
        self,
        trigger_source: str = "CRON_AUTOPILOT",
        count: Optional[int] = None,
        force_sport: Optional[str] = None,
        use_llm: bool = True,
        max_articles: Optional[int] = None,
        run_code_override: Optional[str] = None,
    ) -> Dict[str, Any]:
        """
        100% Autonomous Off-Peak AI Newsroom Batch (ZERO external internet calls):
        1. Run lifecycle sweep first (SCHEDULED -> PUBLISHED, expired -> ARCHIVED, ROLLING_ARCHIVE).
        2. Balance 5 core sports using 7-day PUBLISHED distribution (or honor force_sport).
        3. 3-tier priority per slot:
           (1) Fresh AI_EVENT not duplicating linked_entity_ref in 7d (or source_event_id in 48h).
           (2) AI_COMMUNITY_DIGEST if none in 5d.
           (3) TopicQueue (is_active=1, VN cooldown_days respected, avoiding previous category,
               ordered times_used ASC, priority DESC, incrementing times_used & last_used_at on success).
        4. Generate via Ollama with verified_facts + 5-layer gate + 50-article semantic dedup + 6-layout WebP.
        5. Threshold-gated Auto-Publish (PUBLISHED vs NEEDS_REVIEW).
        6. Enforce ROLLING_ARCHIVE cap (max_active_articles, never hard-deletes).
        7. Measure live VRAM via nvidia-smi & log complete audit row to SportsNewsPublishLogs.
        """
        async with self._sync_lock:
            from app.extensions.internal_event_harvester import internal_event_harvester

            start_t = time.monotonic()
            self.ensure_schema_migrations()
            settings = self.get_settings()

            # Strict Manual-Review-Only Toggle (auto_publish_enabled == 0):
            # background cron / startup catchup skips immediately with 0 LLM calls.
            clean_trigger_up = str(trigger_source or "CRON_AUTOPILOT").strip().upper()
            if (
                not settings.get("auto_publish_enabled", True)
                and clean_trigger_up in ("CRON_AUTOPILOT", "STARTUP_CATCHUP")
            ):
                run_code_skip = (
                    str(run_code_override).strip()[:40]
                    if run_code_override
                    else f"SKIP_{now_vn_naive().strftime('%Y%m%d_%H%M%S')}"
                )
                return {
                    "success": True,
                    "run_code": run_code_skip,
                    "trigger_source": trigger_source,
                    "attempted_count": 0,
                    "inserted_count": 0,
                    "auto_published_count": 0,
                    "needs_review_count": 0,
                    "dedup_rejected_count": 0,
                    "scheduled_released_count": 0,
                    "released_scheduled_count": 0,
                    "expired_archived_count": 0,
                    "rolling_archived_count": 0,
                    "avg_quality_score": 0,
                    "peak_vram_mb": 0,
                    "duration_ms": max(1, int(round((time.monotonic() - start_t) * 1000))),
                    "status": "SKIPPED_AUTOPILOT_DISABLED",
                    "error_message": None,
                    "message": "Autopilot đang tắt (chế độ Kiểm duyệt tay tuyệt đối) — bỏ qua lượt tự chạy nền.",
                    "articles": [],
                }

            sweep = self.run_editorial_lifecycle_sweep(log_if_changed=False)
            scheduled_released_count = int(sweep.get("scheduled_released_count", 0))
            expired_archived_count = int(sweep.get("expired_archived_count", 0))
            rolling_archived_count = int(sweep.get("rolling_archived_count", 0))

            requested_count = count if count is not None else max_articles
            target_count = max(
                1,
                min(5, int(requested_count if requested_count is not None else (settings.get("articles_per_run") or 1))),
            )
            forced_sport = normalize_sport_label(force_sport)
            max_active = max(10, int(settings.get("max_active_articles") or 40))
            purge_mode = str(settings.get("purge_mode") or "ROLLING_ARCHIVE").strip().upper()
            model_name = str(settings.get("article_model") or DEFAULT_EDITORIAL_MODEL).strip() or DEFAULT_EDITORIAL_MODEL
            run_code = (
                str(run_code_override).strip()[:40]
                if run_code_override
                else f"PUB_{now_vn_naive().strftime('%Y%m%d_%H%M%S')}"
            )

            attempted_count = 0
            auto_published_count = 0
            needs_review_count = 0
            dedup_rejected_count = 0
            quality_scores: List[int] = []
            created_articles: List[Dict[str, Any]] = []
            errors: List[str] = []

            recent_arts, recent_tpls = self._get_recent_articles_and_templates(article_limit=50, tpl_limit=3)
            sport_counts = self._get_seven_day_sport_counts()
            balance_sports = bool(settings.get("balance_five_sports", True))
            if forced_sport:
                preferred_sports = [forced_sport]
            elif balance_sports:
                preferred_sports = sorted(
                    CORE_FIVE_SPORTS,
                    key=lambda s: (sport_counts.get(s, 0), CORE_FIVE_SPORTS.index(s)),
                )
            else:
                preferred_sports = list(CORE_FIVE_SPORTS)

            last_category = self._get_last_published_category()

            # Build 3-tier candidate worklist:
            # Tier 1: fresh AI_EVENT not duplicating linked_entity_ref in 7d / source_event_id in 48h
            # Tier 2: AI_COMMUNITY_DIGEST if none in 5d
            # Tier 3: TopicQueue (is_active=1, VN cooldown respected, avoiding previous category, times_used ASC, priority DESC)
            worklist: List[Dict[str, Any]] = []
            try:
                events = await internal_event_harvester.harvest_events(include_weather=True)
                recent_ev_ids = self._recent_ai_event_ids(hours=48)
                recent_entity_refs = self._recent_linked_entity_refs(days=7)
                unseen_events = []
                for ev in events:
                    ev_id_val = str(ev.get("source_event_id") or ev.get("event_key") or "").strip()
                    ent_ref_val = str(ev.get("linked_entity_ref") or "").strip().upper()
                    if ev_id_val and ev_id_val in recent_ev_ids:
                        continue
                    if ent_ref_val and ent_ref_val in recent_entity_refs:
                        continue
                    ev_sport = normalize_sport_label(ev.get("sport_type")) or str(ev.get("sport_type") or "Bóng đá")
                    if forced_sport and ev_sport != forced_sport:
                        continue
                    unseen_events.append(ev)

                if unseen_events:
                    unseen_events.sort(
                        key=lambda ev: (
                            -int(ev.get("freshness_score") or 0),
                            sport_counts.get(str(ev.get("sport_type") or ""), 99),
                        )
                    )
                    top_ev = unseen_events[0]
                    ev_title = clean_plain_text(str(top_ev.get("title") or "")).strip()
                    ev_sub = clean_plain_text(str(top_ev.get("subtitle") or "")).strip()
                    worklist.append(
                        {
                            "kind": "EVENT",
                            "mode": "AI_EVENT",
                            "sport_type": str(top_ev.get("sport_type") or forced_sport or "Bóng đá"),
                            "category": str(top_ev.get("category") or "Sự kiện SPORTY"),
                            "topic": f"{ev_title} — {ev_sub}" if ev_sub and ev_sub not in ev_title else ev_title,
                            "fact_bullets": _parse_facts_lines(top_ev.get("facts_bullets") or top_ev.get("fact_bullets")),
                            "verified_facts": None,
                            "fact_sheet": top_ev,
                            "tone": "hype" if top_ev.get("event_type") in ("TOURNAMENT", "CAMPAIGN") else "magazine",
                            "cta_url": top_ev.get("cta_url"),
                            "cta_label": top_ev.get("cta_label"),
                            "expires_at": top_ev.get("expires_at"),
                            "linked_entity_ref": top_ev.get("linked_entity_ref"),
                            "source_event_type": top_ev.get("event_type"),
                            "source_event_id": top_ev.get("source_event_id") or top_ev.get("event_key"),
                            "event_asset_url": top_ev.get("event_asset_url") or top_ev.get("existing_image_url"),
                        }
                    )
            except Exception as exc:
                logger.warning("[Newsroom] Internal event harvest warning: %s", exc)
                errors.append(f"event:{exc}")

            # Tier 2: Weekly community digest if none published/synced in the last 5 days
            if not self._has_recent_community_digest(days=5):
                try:
                    digest_sport = forced_sport or (preferred_sports[0] if (balance_sports and preferred_sports) else None)
                    digest_ev = await internal_event_harvester.harvest_weekly_community_digest(
                        sport_type=digest_sport
                    )
                    if isinstance(digest_ev, dict) and digest_ev.get("title"):
                        digest_candidate = {
                            "kind": "DIGEST",
                            "mode": "AI_COMMUNITY_DIGEST",
                            "sport_type": str(forced_sport or digest_ev.get("sport_type") or digest_sport or "Thể thao chung"),
                            "category": str(digest_ev.get("category") or "Nhịp đập cộng đồng"),
                            "topic": str(digest_ev.get("title")),
                            "fact_bullets": _parse_facts_lines(digest_ev.get("facts_bullets") or digest_ev.get("fact_bullets")),
                            "verified_facts": None,
                            "fact_sheet": digest_ev,
                            "tone": "hype",
                            "cta_url": digest_ev.get("cta_url"),
                            "cta_label": digest_ev.get("cta_label"),
                            "expires_at": digest_ev.get("expires_at"),
                            "linked_entity_ref": digest_ev.get("linked_entity_ref"),
                            "source_event_type": digest_ev.get("event_type") or "COMMUNITY_DIGEST",
                            "source_event_id": digest_ev.get("source_event_id") or digest_ev.get("event_key"),
                            "event_asset_url": digest_ev.get("event_asset_url") or digest_ev.get("existing_image_url"),
                        }
                        if worklist and worklist[0].get("source_event_type") == "WEATHER":
                            worklist.insert(0, digest_candidate)
                        else:
                            worklist.append(digest_candidate)
                except Exception as exc:
                    logger.debug("[Newsroom] Weekly digest warning: %s", exc)

            # Tier 3: Generous TopicQueue pool (target_count + 2 extra for dedup fallback)
            picked_topics = self._pick_topics_for_batch(
                count=max(target_count + 2, 3),
                preferred_sports=preferred_sports,
                force_sport=forced_sport,
                avoid_category=last_category,
            )
            for t in picked_topics:
                t_title = str(t.get("topic_title") or "").strip()
                t_notes = str(t.get("editorial_angle") or t.get("angle_notes") or "").strip()
                vf_lines = _parse_facts_lines(t.get("verified_facts")) or list(t.get("fact_bullets") or [])
                worklist.append(
                    {
                        "kind": "TOPIC",
                        "topic_id": int(t["id"]),
                        "mode": "AI_TOPIC",
                        "sport_type": str(t.get("sport_type") or forced_sport or "Bóng đá"),
                        "category": str(t.get("category") or "Cẩm nang kỹ thuật"),
                        "topic": f"{t_title} ({t_notes})" if t_notes else t_title,
                        "fact_bullets": None,
                        "verified_facts": vf_lines,
                        "fact_sheet": None,
                        "tone": str(t.get("target_tone") or "magazine").lower(),
                        "cta_url": t.get("cta_url"),
                        "cta_label": t.get("cta_label"),
                        "expires_at": None,
                        "linked_entity_ref": None,
                        "source_event_type": None,
                        "source_event_id": None,
                        "event_asset_url": None,
                    }
                )

            # Execute sequentially 1 article at a time (RTX 3050 Ti 4GB safe)
            for candidate in worklist:
                if len(created_articles) >= target_count:
                    break
                attempted_count += 1
                try:
                    gen_res = await self.generate_local_article(
                        mode=candidate["mode"],
                        sport_type=candidate["sport_type"],
                        category=candidate["category"],
                        topic=candidate["topic"],
                        fact_bullets=candidate.get("fact_bullets"),
                        verified_facts=candidate.get("verified_facts"),
                        fact_sheet=candidate.get("fact_sheet"),
                        tone=candidate.get("tone", "magazine"),
                        length="standard",
                        model_override=model_name if use_llm else None,
                        expires_at=candidate.get("expires_at"),
                        linked_entity_ref=candidate.get("linked_entity_ref"),
                        generate_cover=True,
                        cta_url=candidate.get("cta_url"),
                        cta_label=candidate.get("cta_label"),
                        is_manual=False,
                        trigger_source=trigger_source,
                        allow_deterministic_fallback=True,
                        run_code=run_code,
                        source_event_type=candidate.get("source_event_type"),
                        source_event_id=candidate.get("source_event_id"),
                        event_asset_url=candidate.get("event_asset_url"),
                        recent_articles=recent_arts[:50],
                        recent_templates=recent_tpls[:3],
                        auto_gate_publish=True,
                    )
                    art = gen_res.get("article")
                    if art:
                        created_articles.append(art)
                        quality_scores.append(int(art.get("quality_score") or 0))
                        sim_val = float(gen_res.get("similarity_score") or gen_res.get("max_similarity") or 0.0)
                        crit_errs = gen_res.get("critical_errors") or []
                        if sim_val >= 0.72 or any("SEMANTIC_DUPLICATE" in str(e).upper() for e in crit_errs):
                            dedup_rejected_count += 1
                        if art.get("status") == "PUBLISHED":
                            auto_published_count += 1
                        else:
                            needs_review_count += 1
                        recent_arts.insert(
                            0,
                            {
                                "slug": art.get("slug"),
                                "title": art.get("title") or "",
                                "sport_type": art.get("sport_type") or "",
                                "category": art.get("category") or "",
                                "summary_bullets": art.get("summary_bullets") or [],
                                "semantic_fingerprint": art.get("semantic_fingerprint") or "",
                            },
                        )
                        del recent_arts[50:]
                        if art.get("cover_template"):
                            recent_tpls.insert(0, str(art["cover_template"]))
                            del recent_tpls[4:]
                        if candidate.get("kind") == "TOPIC" and candidate.get("topic_id"):
                            self._mark_topic_used(int(candidate["topic_id"]))
                except Exception as exc:
                    logger.warning("[Newsroom] Autopilot generation error (%s): %s", candidate.get("kind"), exc)
                    errors.append(f"{candidate.get('kind')}:{exc}")

            if created_articles and purge_mode == "ROLLING_ARCHIVE":
                rolling_archived_count += self._enforce_rolling_archive_cap(max_active)

            peak_vram_mb = await asyncio.to_thread(_measure_gpu_vram_mb)
            duration_ms = max(1, int(round((time.monotonic() - start_t) * 1000)))
            avg_quality = int(round(sum(quality_scores) / len(quality_scores))) if quality_scores else 0
            err_msg = "; ".join(errors)[:1000] if errors else None
            inserted_count = len(created_articles)
            status_val = (
                "FAILED"
                if err_msg and inserted_count == 0
                else ("SUCCESS" if inserted_count > 0 else "NO_NEW_ARTICLES")
            )
            details_json = json.dumps(
                {
                    "force_sport": forced_sport,
                    "preferred_sports": preferred_sports,
                    "articles": [
                        {
                            "id": a.get("id"),
                            "slug": a.get("slug"),
                            "sport_type": a.get("sport_type"),
                            "category": a.get("category"),
                            "origin_type": a.get("origin_type"),
                            "status": a.get("status"),
                            "quality_score": a.get("quality_score"),
                        }
                        for a in created_articles
                    ],
                },
                ensure_ascii=False,
            )

            self._record_publish_log(
                run_code=run_code,
                trigger_source=trigger_source,
                attempted_count=attempted_count,
                auto_published_count=auto_published_count,
                needs_review_count=needs_review_count,
                dedup_rejected_count=dedup_rejected_count,
                scheduled_released_count=scheduled_released_count,
                expired_archived_count=expired_archived_count,
                rolling_archived_count=rolling_archived_count,
                avg_quality_score=avg_quality,
                peak_vram_mb=peak_vram_mb,
                duration_ms=duration_ms,
                status_val=status_val,
                details_json=details_json,
                error_message=err_msg,
            )

            if auto_published_count > 0:
                msg = (
                    f"Tòa soạn AI đã tự sáng tác & xuất bản {auto_published_count} bài mới"
                    + (f", {needs_review_count} bài chờ rà soát" if needs_review_count else "")
                    + (f", lưu trữ {expired_archived_count + rolling_archived_count} bài cũ/hết hạn" if (expired_archived_count + rolling_archived_count) else "")
                )
            elif needs_review_count > 0:
                msg = f"Đã tạo {needs_review_count} bài mới chuyển vào hàng chờ rà soát (NEEDS_REVIEW)"
            elif status_val == "FAILED":
                msg = f"Đợt xuất bản gặp lỗi tạm thời: {err_msg}"
            else:
                msg = "Không có bài mới được tạo trong đợt này."

            return {
                "success": status_val != "FAILED",
                "run_code": run_code,
                "trigger_source": trigger_source,
                "attempted_count": attempted_count,
                "inserted_count": inserted_count,
                "auto_published_count": auto_published_count,
                "needs_review_count": needs_review_count,
                "dedup_rejected_count": dedup_rejected_count,
                "scheduled_released_count": scheduled_released_count,
                "released_scheduled_count": scheduled_released_count,
                "expired_archived_count": expired_archived_count,
                "rolling_archived_count": rolling_archived_count,
                "avg_quality_score": avg_quality,
                "peak_vram_mb": peak_vram_mb,
                "duration_ms": duration_ms,
                "status": status_val,
                "error_message": err_msg,
                "message": msg,
                "articles": created_articles,
            }

    async def run_publish_batch(
        self,
        trigger_source: str = "CRON_AUTOPILOT",
        max_articles: Optional[int] = None,
        use_llm: bool = True,
        run_code_override: Optional[str] = None,
        count: Optional[int] = None,
        force_sport: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Backward-compatible alias routing directly to run_autopilot_publish_batch()."""
        return await self.run_autopilot_publish_batch(
            trigger_source=trigger_source,
            count=count if count is not None else max_articles,
            force_sport=force_sport,
            use_llm=use_llm,
            run_code_override=run_code_override,
        )

    async def run_sync(
        self,
        trigger_source: str = "MANUAL_BATCH",
        use_llm: bool = True,
        max_articles: Optional[int] = None,
        count: Optional[int] = None,
        force_sport: Optional[str] = None,
    ) -> Dict[str, Any]:
        """Backward-compatible alias routing directly to Autonomous AI Publish Batch."""
        return await self.run_autopilot_publish_batch(
            trigger_source=trigger_source,
            count=count if count is not None else max_articles,
            force_sport=force_sport,
            use_llm=use_llm,
        )

    # ------------------------------------------------------------------
    # Manual CMS Authoring (ADMIN_MANUAL — 100% Verbatim Admin Copy, 0 Ollama Calls)
    # ------------------------------------------------------------------

    def create_manual_article(self, payload: Dict[str, Any]) -> Dict[str, Any]:
        """
        Create a 100% self-authored editorial article by Admin (`origin_type='ADMIN_MANUAL'`,
        0 Ollama calls, 0 external links, `source_url=None`, `ai_model_used=None`, `quality_score=100`).
        Preserves Admin's title, summary_bullets, sections, digest_content, court_tip, CTA,
        and author_label verbatim; renders a CPU 1200x630 WebP cover (< 250ms, 0% VRAM) when
        thumbnail_url is not pre-supplied.
        """
        from app.extensions.news_cover_renderer import (
            render_editorial_cover,
            select_next_cover_template,
        )

        self.ensure_schema_migrations()
        if not isinstance(payload, dict):
            raise ValueError("Payload tạo bài viết thủ công không hợp lệ.")

        def _pick(*keys: str, default: Any = None) -> Any:
            for k in keys:
                if k in payload and payload[k] is not None:
                    return payload[k]
            return default

        raw_title = str(_pick("title", default="") or "").strip()
        if "<" in raw_title and ">" in raw_title:
            raw_title = re.sub(r"<[^>]+>", "", raw_title).strip()
        if len(raw_title) < 5:
            raise ValueError("Tiêu đề bài viết thủ công phải có ít nhất 5 ký tự.")
        title = raw_title[:260]

        raw_sport = _pick("sport_type", "sportType", default="Bóng đá")
        sport_type = normalize_sport_label(str(raw_sport))
        if not sport_type:
            raise ValueError(f"Môn thể thao không hợp lệ (hỗ trợ: {CANONICAL_SPORTS}).")

        category = normalize_category_label(
            str(_pick("category", default="Cẩm nang kỹ thuật") or "Cẩm nang kỹ thuật"),
            default="Cẩm nang kỹ thuật",
        )

        raw_author = str(_pick("author_label", "authorLabel", default=DEFAULT_AUTHOR_LABEL) or "").strip()
        if "<" in raw_author and ">" in raw_author:
            raw_author = re.sub(r"<[^>]+>", "", raw_author).strip()
        author_label = (raw_author or DEFAULT_AUTHOR_LABEL)[:80]

        raw_tip = _pick("court_tip", "courtTip", "practical_tip", "practicalTip", default=None)
        court_tip: Optional[str] = None
        if raw_tip is not None:
            tip_clean = str(raw_tip).strip()
            if "<" in tip_clean and ">" in tip_clean:
                tip_clean = re.sub(r"<[^>]+>", "", tip_clean).strip()
            court_tip = tip_clean[:600] or None

        # Preserve sections & digest_content verbatim (only strip raw HTML tags if present)
        raw_sections = _pick("sections", default=None)
        sections: List[Dict[str, str]] = []
        if raw_sections is not None:
            if not isinstance(raw_sections, list):
                raise ValueError("sections phải là danh sách đối tượng {heading, body}.")
            for sec in raw_sections:
                if not isinstance(sec, dict):
                    continue
                h_raw = str(sec.get("heading") or sec.get("title") or "").strip()
                b_raw = str(sec.get("body") or sec.get("content") or "").replace("\r\n", "\n").strip()
                if "<" in h_raw and ">" in h_raw:
                    h_raw = re.sub(r"<[^>]+>", "", h_raw).strip()
                if "<" in b_raw and ">" in b_raw:
                    b_raw = re.sub(r"<[^>]+>", "", b_raw).strip()
                if b_raw:
                    b_paras = [re.sub(r"[ \t]+", " ", p).strip() for p in re.split(r"\n{2,}", b_raw) if p.strip()]
                    b_raw = "\n\n".join(b_paras)
                if h_raw or b_raw:
                    sections.append({"heading": h_raw or "Nội dung chi tiết", "body": b_raw})

        raw_digest = _pick("digest_content", "digestContent", default=None)
        digest_content = ""
        if raw_digest is not None and str(raw_digest).strip():
            d_clean = str(raw_digest).strip()
            if "<" in d_clean and ">" in d_clean:
                d_clean = re.sub(r"<[^>]+>", "", d_clean).strip()
            digest_content = d_clean
            if not sections:
                sections = _parse_markdown_sections_verbatim(digest_content)
        elif sections:
            digest_content = _compose_digest_from_sections(sections, court_tip or "")

        if not sections and not digest_content:
            raise ValueError("Bài viết thủ công phải có nội dung (sections hoặc digest_content).")

        # Preserve summary_bullets verbatim; support unified `sapo` string cleanly
        raw_bullets = _pick("summary_bullets", "summaryBullets", default=None)
        raw_sapo = _pick("sapo", default=None)
        bullets: List[str] = []
        if isinstance(raw_bullets, list):
            for b in raw_bullets:
                bt = str(b or "").strip()
                if "<" in bt and ">" in bt:
                    bt = re.sub(r"<[^>]+>", "", bt).strip()
                if bt:
                    bullets.append(bt)
            if len(bullets) == 1 and len(bullets[0]) >= 30:
                split_sapo = _split_unified_sapo_to_bullets(bullets[0], max_items=3)
                if len(split_sapo) >= 2:
                    bullets = split_sapo
        elif isinstance(raw_bullets, str) and raw_bullets.strip():
            bullets = _split_unified_sapo_to_bullets(raw_bullets, max_items=5)
        if not bullets and isinstance(raw_sapo, str) and raw_sapo.strip():
            bullets = _split_unified_sapo_to_bullets(raw_sapo, max_items=3)
        bullets = bullets[:5]
        if len(bullets) < 3:
            fallback_pool: List[str] = [title]
            for sec in sections:
                if sec.get("heading") and sec["heading"] not in fallback_pool:
                    fallback_pool.append(sec["heading"])
            if court_tip:
                fallback_pool.append(court_tip[:160])
            fallback_pool.append(f"Chuyên mục {category} — {sport_type} tại SPORTY.")
            for cand in fallback_pool:
                if len(bullets) >= 3:
                    break
                if cand and cand not in bullets:
                    bullets.append(cand)
            while len(bullets) < 3:
                bullets.append(f"Góc nhìn {sport_type}: {title}")

        # Strict internal-only CTA validation (rejects http://, https://, //, javascript:)
        def_cta_lbl, def_cta_url = _default_cta_for_sport_label(sport_type)
        raw_cta_url = _pick("cta_url", "ctaUrl", default=None)
        if raw_cta_url is not None and str(raw_cta_url).strip():
            cta_url = _sanitize_cta_url_guard(str(raw_cta_url).strip(), strict=True)[:300]
        else:
            cta_url = def_cta_url

        raw_cta_lbl = _pick("cta_label", "ctaLabel", default=None)
        if raw_cta_lbl is not None and str(raw_cta_lbl).strip():
            cta_label = str(raw_cta_lbl).strip()[:120]
        else:
            cta_label = def_cta_lbl

        # Strict internal-only thumbnail validation if supplied; else render CPU Pillow WebP (< 250ms, 0% VRAM)
        now_dt = now_vn_naive()
        raw_seed = f"sporty-manual/{sport_type}/{title}/{time.time_ns()}"
        seed_hash = hashlib.sha256(raw_seed.encode("utf-8")).hexdigest()
        slug = make_unique_slug(title, seed_hash)

        raw_thumb = _pick("thumbnail_url", "thumbnailUrl", default=None)
        req_tpl = str(_pick("cover_template", "coverTemplate", default="") or "").strip().lower()
        chosen_thumb: str
        chosen_tpl: Optional[str] = None
        if raw_thumb is not None and str(raw_thumb).strip():
            clean_thumb = _sanitize_media_path_guard(str(raw_thumb).strip(), strict=True)
            if not clean_thumb or not is_usable_thumbnail(clean_thumb):
                raise ValueError("EXTERNAL_MEDIA_URL_FORBIDDEN: Ảnh bìa chỉ chấp nhận đường dẫn nội bộ hợp lệ bắt đầu bằng '/'.")
            chosen_thumb = clean_thumb[:600]
            chosen_tpl = req_tpl[:40] if req_tpl and req_tpl != "auto" else "custom_upload"
        else:
            _, recent_tpls = self._get_recent_articles_and_templates(article_limit=4, tpl_limit=3)
            explicit_tpl = req_tpl if req_tpl and req_tpl not in ("", "auto", "custom_upload") else None
            target_tpl = explicit_tpl or select_next_cover_template(
                recent_templates=recent_tpls[:3],
                category=category,
                origin_type="ADMIN_MANUAL",
            )
            try:
                cov = render_editorial_cover(
                    slug=slug,
                    title=title,
                    sport_type=sport_type,
                    origin_type="ADMIN_MANUAL",
                    category=category,
                    badge_text=category.upper(),
                    template=target_tpl,
                    recent_templates=recent_tpls[:3],
                    event_asset_url=None,
                )
                chosen_thumb = str(cov.get("thumbnail_url") or fallback_cover_for_sport(sport_type))[:600]
                chosen_tpl = str(cov.get("cover_template") or target_tpl) or None
            except Exception as cov_exc:
                logger.warning("[Newsroom] Manual article Pillow cover fallback (%s): %s", slug, cov_exc)
                chosen_thumb = fallback_cover_for_sport(sport_type)
                chosen_tpl = target_tpl

        # Publish action & dates (strict Vietnam timezone UTC+7)
        raw_action = _pick("publish_action", "publishAction", "status", default="SAVE_DRAFT")
        action = str(raw_action or "SAVE_DRAFT").strip().upper()
        raw_sched = _pick("scheduled_publish_at", "scheduledPublishAt", default=None)
        sched_dt = parse_vn_datetime(raw_sched) if raw_sched else None
        raw_exp = _pick("expires_at", "expiresAt", default=None)
        exp_dt = parse_vn_datetime(raw_exp) if raw_exp else None
        linked_entity_ref = str(_pick("linked_entity_ref", "linkedEntityRef", default="") or "").strip()[:120] or None
        is_pinned = bool(_pick("is_pinned", "isPinned", default=False))

        if action in ("PUBLISH_NOW", "PUBLISHED", "PUBLISH"):
            final_status = "PUBLISHED"
            final_pub_mode = "MANUAL"
            sched_dt = None
        elif action in ("SCHEDULE", "SCHEDULED"):
            if sched_dt is None:
                raise ValueError("Vui lòng chọn thời điểm hẹn giờ đăng bài hợp lệ (scheduled_publish_at).")
            final_status = "SCHEDULED"
            final_pub_mode = "SCHEDULED"
        elif action in ("SAVE_DRAFT", "DRAFT"):
            final_status = "DRAFT"
            final_pub_mode = "MANUAL"
        else:
            raise ValueError("publish_action không hợp lệ (chỉ nhận PUBLISH_NOW, SCHEDULE hoặc SAVE_DRAFT).")

        raw_origin = _pick("origin_type", "originType", default="ADMIN_MANUAL")
        resolved_origin = str(raw_origin or "ADMIN_MANUAL").strip().upper()
        if resolved_origin == "AI_PROMPT":
            resolved_origin = "AI_TOPIC"
        if resolved_origin not in SELF_CREATED_ORIGIN_TYPES:
            raise ValueError(
                f"origin_type '{resolved_origin}' không hợp lệ (chỉ chấp nhận nội dung nội bộ: {SELF_CREATED_ORIGIN_TYPES})."
            )
        raw_ai_model = _pick("ai_model_used", "aiModelUsed", default=None)
        resolved_ai_model = (
            str(raw_ai_model).strip()[:80]
            if (resolved_origin != "ADMIN_MANUAL" and raw_ai_model and str(raw_ai_model).strip())
            else None
        )
        raw_topic_prompt = _pick("topic_prompt", "topicPrompt", "prompt", default=None)
        resolved_topic_prompt = str(raw_topic_prompt).strip()[:400] if (raw_topic_prompt and str(raw_topic_prompt).strip()) else None
        raw_fact_brief = _pick("fact_brief", "factBrief", "locked_facts", "lockedFacts", default=None)
        resolved_fact_brief = _parse_facts_lines(raw_fact_brief) if raw_fact_brief else []
        raw_qscore = _pick("quality_score", "qualityScore", default=None)
        if raw_qscore is not None:
            try:
                resolved_qscore = max(0, min(100, int(round(float(raw_qscore)))))
            except Exception:
                resolved_qscore = 100
        else:
            resolved_qscore = 100

        word_count = len(digest_content.split())
        reading_time_min = max(1, int(round(word_count / 200.0))) if word_count > 0 else 2
        sem_fp = fold_vietnamese(f"{sport_type} {title} {' '.join(bullets)}")[:600]

        article_record = {
            "slug": slug,
            "run_code": f"{'MANUAL' if resolved_origin == 'ADMIN_MANUAL' else 'HYBRID'}_{now_dt.strftime('%Y%m%d_%H%M%S')}",
            "sport_type": sport_type,
            "category": category,
            "title": title,
            "summary_bullets": bullets,
            "digest_content": digest_content,
            "thumbnail_url": chosen_thumb,
            "cover_template": chosen_tpl,
            "author_label": author_label,
            "reading_time_min": reading_time_min,
            "is_pinned": is_pinned,
            "status": final_status,
            "publish_mode": final_pub_mode,
            "published_at": now_dt,
            "scheduled_publish_at": sched_dt,
            "expires_at": exp_dt,
            "linked_entity_ref": linked_entity_ref,
            "origin_type": resolved_origin,
            "source_event_type": None,
            "source_event_id": None,
            "topic_prompt": resolved_topic_prompt,
            "fact_brief": resolved_fact_brief,
            "sections": sections,
            "practical_tip": court_tip,
            "court_tip": court_tip,
            "cta_url": cta_url,
            "cta_label": cta_label,
            "ai_model_used": resolved_ai_model,
            "quality_score": resolved_qscore,
            "quality_warnings": [],
            "semantic_fingerprint": sem_fp,
            "auto_published_at": None,
            "is_manual": True,
        }

        created = self._insert_article_record(article_record)
        if final_status == "PUBLISHED":
            cfg = self.get_settings()
            if str(cfg.get("purge_mode") or "ROLLING_ARCHIVE").strip().upper() == "ROLLING_ARCHIVE":
                self._enforce_rolling_archive_cap(int(cfg.get("max_active_articles") or 40))
        return created

    # ------------------------------------------------------------------
    # Article Editing, Unpublish, Schedule, Cover Upload & Regenerate
    # ------------------------------------------------------------------

    def update_article(self, article_id: int, payload: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        self.ensure_schema_migrations()
        existing = self.get_article_by_id(article_id)
        if not existing:
            return None

        aid = int(article_id)
        now_str = _fmt_dt_db(now_vn_naive())

        def _pick(*keys: str, default: Any = None) -> Any:
            for k in keys:
                if k in payload and payload[k] is not None:
                    return payload[k]
            return default

        sets_mssql: List[str] = ["is_manual = 1", "updated_at = %s"]
        params_mssql: List[Any] = [now_str]
        sets_sqlite: List[str] = ["is_manual = 1", "updated_at = ?"]
        params_sqlite: List[Any] = [now_str]

        def _add_col(col: str, val: Any) -> None:
            sets_mssql.append(f"{col} = %s")
            params_mssql.append(val)
            sets_sqlite.append(f"{col} = ?")
            params_sqlite.append(val)

        new_title = _pick("title")
        if new_title is not None:
            clean_t = clean_plain_text(str(new_title)).strip()[:260]
            if not clean_t:
                raise ValueError("Tiêu đề bài viết không được để trống.")
            _add_col("title", clean_t)

        new_sport = _pick("sport_type", "sportType")
        if new_sport is not None:
            norm_sp = normalize_sport_label(str(new_sport))
            if not norm_sp:
                raise ValueError(f"Môn thể thao không hợp lệ (hỗ trợ: {CANONICAL_SPORTS}).")
            _add_col("sport_type", norm_sp)

        new_cat = _pick("category")
        if new_cat is not None:
            _add_col("category", normalize_category_label(str(new_cat))[:60])

        new_bullets = _pick("summary_bullets", "summaryBullets")
        new_sapo = _pick("sapo")
        resolved_bullets_for_fp: Optional[List[str]] = None
        if new_bullets is not None or new_sapo is not None:
            if isinstance(new_bullets, list):
                raw_b_list = [str(b or "").strip() for b in new_bullets if str(b or "").strip()]
                if len(raw_b_list) == 1 and len(raw_b_list[0]) >= 30:
                    split_sapo = _split_unified_sapo_to_bullets(raw_b_list[0], max_items=3)
                    if len(split_sapo) >= 2:
                        raw_b_list = split_sapo
                clean_b = [_ensure_sentence_punct(clean_plain_text(b)) for b in raw_b_list if clean_plain_text(b)]
            elif isinstance(new_bullets, str) and new_bullets.strip():
                clean_b = [
                    _ensure_sentence_punct(clean_plain_text(b))
                    for b in _split_unified_sapo_to_bullets(new_bullets, max_items=5)
                    if clean_plain_text(b)
                ]
            elif new_bullets is None and isinstance(new_sapo, str) and new_sapo.strip():
                clean_b = [
                    _ensure_sentence_punct(clean_plain_text(b))
                    for b in _split_unified_sapo_to_bullets(new_sapo, max_items=3)
                    if clean_plain_text(b)
                ]
            else:
                raise ValueError("summary_bullets phải là danh sách chuỗi hoặc chuỗi văn bản Sapo hợp lệ.")
            if not clean_b:
                raise ValueError("Cần ít nhất 1 ý tóm tắt cho bài viết.")
            resolved_bullets_for_fp = clean_b[:5]
            _add_col("summary_bullets_json", json.dumps(resolved_bullets_for_fp, ensure_ascii=False))

        new_sections = _pick("sections")
        clean_sections: Optional[List[Dict[str, str]]] = None
        if new_sections is not None:
            if not isinstance(new_sections, list):
                raise ValueError("sections phải là danh sách đối tượng {heading, body}.")
            clean_sections = []
            for sec in new_sections:
                if not isinstance(sec, dict):
                    continue
                h = clean_plain_text(str(sec.get("heading") or "")).strip()
                raw_b = str(sec.get("body") or sec.get("content") or "").replace("\r\n", "\n").strip()
                if "<" in raw_b and ">" in raw_b:
                    raw_b = re.sub(r"<[^>]+>", "", raw_b).strip()
                paras = [re.sub(r"[ \t]+", " ", p).strip() for p in re.split(r"\n{2,}", raw_b) if p.strip()]
                b = "\n\n".join(paras)
                if h or b:
                    clean_sections.append({"heading": h or "Nội dung chính", "body": b})
            _add_col("sections_json", json.dumps(clean_sections, ensure_ascii=False))

        new_tip = _pick("practical_tip", "practicalTip", "court_tip", "courtTip")
        if new_tip is not None:
            tip_str = clean_plain_text(str(new_tip)).strip()[:600]
            _add_col("practical_tip", tip_str or None)
            _add_col("court_tip", tip_str or None)
        else:
            tip_str = str(existing.get("practical_tip") or existing.get("court_tip") or "")

        new_digest = _pick("digest_content", "digestContent")
        final_digest: Optional[str] = None
        if new_digest is not None:
            final_digest = str(new_digest).strip()
        elif clean_sections is not None:
            final_digest = _compose_digest_from_sections(clean_sections, tip_str)
        if final_digest is not None:
            _add_col("digest_content", final_digest)
            wc = len(final_digest.split())
            _add_col("reading_time_min", max(2, int(round(wc / 200.0))))

        if "cta_url" in payload or "ctaUrl" in payload:
            raw_cta_url = _pick("cta_url", "ctaUrl", default="")
            raw_cta_str = str(raw_cta_url or "").strip()
            if raw_cta_str:
                clean_cta = _sanitize_cta_url_guard(raw_cta_str, strict=True)[:300]
                _add_col("cta_url", clean_cta)
            else:
                _add_col("cta_url", None)

        if "cta_label" in payload or "ctaLabel" in payload:
            raw_cta_lbl = _pick("cta_label", "ctaLabel", default="")
            _add_col("cta_label", clean_plain_text(str(raw_cta_lbl)).strip()[:120] or None)

        new_thumb = _pick("thumbnail_url", "thumbnailUrl")
        if new_thumb is not None:
            t_url = str(new_thumb).strip()[:600]
            if t_url:
                clean_t = _sanitize_media_path_guard(t_url, strict=True)
                if not clean_t or not is_usable_thumbnail(clean_t):
                    raise ValueError("EXTERNAL_MEDIA_URL_FORBIDDEN: Chỉ chấp nhận đường dẫn ảnh nội bộ bắt đầu bằng '/'.")
                _add_col("thumbnail_url", clean_t[:600])

        if "cover_template" in payload or "coverTemplate" in payload:
            ct = _pick("cover_template", "coverTemplate", default="")
            _add_col("cover_template", str(ct).strip()[:40] or None)

        if "expires_at" in payload or "expiresAt" in payload:
            raw_exp = payload.get("expires_at") if "expires_at" in payload else payload.get("expiresAt")
            exp_dt = _parse_db_datetime(raw_exp)
            _add_col("expires_at", _fmt_dt_db(exp_dt) if exp_dt else None)

        if "scheduled_publish_at" in payload or "scheduledPublishAt" in payload:
            raw_sched = payload.get("scheduled_publish_at") if "scheduled_publish_at" in payload else payload.get("scheduledPublishAt")
            sched_dt = _parse_db_datetime(raw_sched)
            _add_col("scheduled_publish_at", _fmt_dt_db(sched_dt) if sched_dt else None)
            explicit_sched_present = True
            resolved_sched_dt = sched_dt
        else:
            explicit_sched_present = False
            resolved_sched_dt = _parse_db_datetime(existing.get("scheduled_publish_at"))

        if "linked_entity_ref" in payload or "linkedEntityRef" in payload:
            ler = _pick("linked_entity_ref", "linkedEntityRef", default="")
            _add_col("linked_entity_ref", str(ler).strip()[:120] or None)

        if any(k in payload for k in ("fact_brief", "factBrief", "locked_facts", "lockedFacts")):
            raw_fb = _pick("fact_brief", "factBrief", "locked_facts", "lockedFacts", default=None)
            parsed_fb = _parse_facts_lines(raw_fb) if raw_fb else []
            _add_col("fact_brief_json", json.dumps(parsed_fb, ensure_ascii=False) if parsed_fb else None)

        new_origin = _pick("origin_type", "originType")
        if new_origin is not None and str(new_origin).strip():
            orig_upper = str(new_origin).strip().upper()
            if orig_upper == "AI_PROMPT":
                orig_upper = "AI_TOPIC"
            if orig_upper not in SELF_CREATED_ORIGIN_TYPES:
                raise ValueError(
                    f"origin_type '{orig_upper}' không hợp lệ (chỉ chấp nhận nội dung nội bộ: {SELF_CREATED_ORIGIN_TYPES})."
                )
            _add_col("origin_type", orig_upper)

        if "ai_model_used" in payload or "aiModelUsed" in payload:
            raw_ai_mod = _pick("ai_model_used", "aiModelUsed", default="")
            _add_col("ai_model_used", str(raw_ai_mod or "").strip()[:80] or None)

        if "topic_prompt" in payload or "topicPrompt" in payload:
            raw_tp = _pick("topic_prompt", "topicPrompt", default="")
            _add_col("topic_prompt", str(raw_tp or "").strip()[:400] or None)

        new_status = _pick("status")
        if new_status is None:
            raw_pub_action = _pick("publish_action", "publishAction")
            if raw_pub_action is not None and str(raw_pub_action).strip():
                act_map = {
                    "PUBLISH_NOW": "PUBLISHED",
                    "PUBLISHED": "PUBLISHED",
                    "PUBLISH": "PUBLISHED",
                    "SCHEDULE": "SCHEDULED",
                    "SCHEDULED": "SCHEDULED",
                    "SAVE_DRAFT": "DRAFT",
                    "DRAFT": "DRAFT",
                }
                mapped_st = act_map.get(str(raw_pub_action).strip().upper())
                if mapped_st is None:
                    raise ValueError("publish_action không hợp lệ (chỉ nhận PUBLISH_NOW, SCHEDULE hoặc SAVE_DRAFT).")
                new_status = mapped_st

        transitioned_to_published = False
        if new_status is not None:
            st = str(new_status).strip().upper()
            if st not in VALID_ARTICLE_STATUSES:
                raise ValueError(f"Trạng thái bài viết không hợp lệ (chỉ nhận {VALID_ARTICLE_STATUSES}).")
            if st == "SCHEDULED" and resolved_sched_dt is None:
                raise ValueError("Vui lòng chọn thời điểm hẹn giờ đăng bài hợp lệ (scheduled_publish_at).")
            _add_col("status", st)
            if st == "PUBLISHED":
                if existing.get("status") != "PUBLISHED":
                    _add_col("publish_mode", "MANUAL")
                    _add_col("published_at", now_str)
                    transitioned_to_published = True
                if not explicit_sched_present:
                    _add_col("scheduled_publish_at", None)
            elif st == "SCHEDULED":
                _add_col("publish_mode", "SCHEDULED")

        if new_title is not None or new_sport is not None or resolved_bullets_for_fp is not None:
            fp_sport = normalize_sport_label(str(new_sport)) if new_sport is not None else str(existing.get("sport_type") or "")
            fp_title = clean_plain_text(str(new_title)).strip()[:260] if new_title is not None else str(existing.get("title") or "")
            fp_bullets = resolved_bullets_for_fp if resolved_bullets_for_fp is not None else list(existing.get("summary_bullets") or [])
            _add_col("semantic_fingerprint", fold_vietnamese(f"{fp_sport} {fp_title} {' '.join(fp_bullets)}")[:600])

        new_author = _pick("author_label", "authorLabel")
        if new_author is not None:
            clean_auth = clean_plain_text(str(new_author)).strip()[:80]
            if clean_auth:
                _add_col("author_label", clean_auth)

        new_qscore = _pick("quality_score", "qualityScore")
        if new_qscore is not None:
            try:
                _add_col("quality_score", max(0, min(100, int(round(float(new_qscore))))))
            except Exception:
                pass

        new_pinned = _pick("is_pinned", "isPinned")
        if new_pinned is not None:
            _add_col("is_pinned", 1 if bool(new_pinned) else 0)

        self.invalidate_recent_audit_cache()

        updated_row: Optional[Dict[str, Any]] = None
        conn = self._get_mssql_conn()
        if conn is not None:
            try:
                with conn.cursor(as_dict=True) as cursor:
                    cursor.execute(
                        f"UPDATE dbo.SportsNewsArticles SET {', '.join(sets_mssql)} WHERE id = %s",
                        tuple(params_mssql + [aid]),
                    )
                    if int(cursor.rowcount or 0) == 0:
                        return None
                    conn.commit()
                    cursor.execute(
                        f"SELECT TOP 1 {ARTICLE_SELECT_COLUMNS} FROM dbo.SportsNewsArticles WHERE id = %s",
                        (aid,),
                    )
                    row = cursor.fetchone()
                    updated_row = self._serialize_article_row(row) if row else None
            finally:
                try:
                    conn.close()
                except Exception:
                    pass
        else:
            sconn = self._get_sqlite_conn()
            try:
                cur = sconn.execute(
                    f"UPDATE SportsNewsArticles SET {', '.join(sets_sqlite)} WHERE id = ?",
                    tuple(params_sqlite + [aid]),
                )
                if int(cur.rowcount or 0) == 0:
                    return None
                sconn.commit()
                row = sconn.execute(
                    f"SELECT {ARTICLE_SELECT_COLUMNS} FROM SportsNewsArticles WHERE id = ?",
                    (aid,),
                ).fetchone()
                updated_row = self._serialize_article_row(dict(row)) if row else None
            finally:
                sconn.close()

        if updated_row and transitioned_to_published:
            cfg = self.get_settings()
            if str(cfg.get("purge_mode") or "ROLLING_ARCHIVE").strip().upper() == "ROLLING_ARCHIVE":
                self._enforce_rolling_archive_cap(int(cfg.get("max_active_articles") or 40))
        return updated_row

    def patch_article(
        self,
        article_id: int,
        is_pinned: Optional[bool] = None,
        status: Optional[str] = None,
    ) -> Optional[Dict[str, Any]]:
        payload: Dict[str, Any] = {}
        if is_pinned is not None:
            payload["is_pinned"] = bool(is_pinned)
        if status is not None:
            payload["status"] = str(status)
        if not payload:
            raise ValueError("Cần cung cấp ít nhất một trường để cập nhật (is_pinned hoặc status).")
        return self.update_article(article_id, payload)

    def publish_article(self, article_id: int) -> Optional[Dict[str, Any]]:
        """Immediately publish an article (MANUAL) and clear scheduled_publish_at."""
        self.ensure_schema_migrations()
        existing = self.get_article_by_id(article_id)
        if not existing:
            return None
        updated = self.update_article(
            article_id,
            {"status": "PUBLISHED", "scheduled_publish_at": None},
        )
        if updated:
            cfg = self.get_settings()
            if str(cfg.get("purge_mode") or "ROLLING_ARCHIVE").strip().upper() == "ROLLING_ARCHIVE":
                self._enforce_rolling_archive_cap(int(cfg.get("max_active_articles") or 40))
        return updated

    def unpublish_article(self, article_id: int, target_status: str = "HIDDEN") -> Optional[Dict[str, Any]]:
        """1-click hot take-down moving article immediately to HIDDEN (or DRAFT/ARCHIVED)."""
        st = str(target_status or "HIDDEN").strip().upper()
        if st not in ("HIDDEN", "DRAFT", "ARCHIVED"):
            raise ValueError("target_status không hợp lệ (chỉ hỗ trợ HIDDEN, DRAFT hoặc ARCHIVED).")
        return self.update_article(article_id, {"status": st})

    def schedule_article(self, article_id: int, scheduled_publish_at: Any) -> Optional[Dict[str, Any]]:
        """Schedule an article for automatic future release (strict Asia/Ho_Chi_Minh UTC+7)."""
        sched_dt = parse_vn_datetime(scheduled_publish_at)
        if sched_dt is None:
            raise ValueError("Thời gian hẹn giờ đăng bài không hợp lệ (định dạng YYYY-MM-DDTHH:MM:SS).")
        return self.update_article(
            article_id,
            {"status": "SCHEDULED", "scheduled_publish_at": _fmt_dt_str(sched_dt)},
        )

    def toggle_pin_article(self, article_id: int, is_pinned: Optional[bool] = None) -> Optional[Dict[str, Any]]:
        """Pin/unpin an article (toggles current state if is_pinned is None)."""
        self.ensure_schema_migrations()
        existing = self.get_article_by_id(article_id)
        if not existing:
            return None
        target_pin = (not bool(existing.get("is_pinned"))) if is_pinned is None else bool(is_pinned)
        return self.update_article(article_id, {"is_pinned": target_pin})

    def save_uploaded_cover(
        self,
        article_id: int,
        file_bytes: bytes,
        original_filename: str,
    ) -> Optional[Dict[str, Any]]:
        """
        Safely validate, EXIF-transpose, strip 100% EXIF, resize to 1200x630 WebP via
        `sanitize_and_save_uploaded_cover` (0% VRAM Pillow), and update the article's cover.
        Raises ValueError on empty, >5MB, spoofed SVG/HTML/XML, or non-PNG/JPEG/WEBP inputs.
        """
        from app.extensions.news_cover_renderer import sanitize_and_save_uploaded_cover

        self.ensure_schema_migrations()
        article = self.get_article_by_id(article_id)
        if not article:
            return None

        slug_str = str(article.get("slug") or f"article-{article_id}")
        saved = sanitize_and_save_uploaded_cover(
            slug=slug_str,
            file_bytes=file_bytes,
            original_filename=original_filename or "upload.png",
            max_bytes=MAX_UPLOAD_COVER_BYTES,
        )
        return self.update_article(
            article_id,
            {
                "thumbnail_url": str(saved["thumbnail_url"]),
                "cover_template": str(saved.get("cover_template") or "custom_upload"),
            },
        )

    def rerender_article_cover(
        self,
        article_id: int,
        cover_template: Optional[str] = None,
        theme: Optional[str] = None,
    ) -> Optional[Dict[str, Any]]:
        """Re-render a 1200x630 CPU WebP editorial cover (selecting requested or non-repeating template)."""
        from app.extensions.news_cover_renderer import (
            render_editorial_cover,
            select_next_cover_template,
        )

        self.ensure_schema_migrations()
        article = self.get_article_by_id(article_id)
        if not article:
            return None

        origin_type = str(article.get("origin_type") or "AI_TOPIC")
        category = str(article.get("category") or "Cẩm nang kỹ thuật")
        badge_text = (
            "SỰ KIỆN SPORTY"
            if origin_type == "AI_EVENT"
            else ("NHỊP ĐẬP CỘNG ĐỒNG" if origin_type == "AI_COMMUNITY_DIGEST" else category.upper())
        )
        base_slug = re.sub(r"[^a-zA-Z0-9_-]+", "-", str(article.get("slug") or f"article-{article_id}")).strip("-")[:90]
        _, recent_tpls = self._get_recent_articles_and_templates(article_limit=4, tpl_limit=3)
        if article.get("cover_template"):
            cur_tpl = str(article["cover_template"]).strip()
            if cur_tpl:
                recent_tpls.insert(0, cur_tpl)

        explicit_tpl = (
            str(cover_template).strip().lower()
            if cover_template and str(cover_template).strip().lower() not in ("", "auto")
            else None
        )
        chosen_tpl = explicit_tpl or select_next_cover_template(
            recent_templates=recent_tpls[:3],
            category=category,
            origin_type=origin_type,
        )
        cover_info = render_editorial_cover(
            slug=base_slug,
            title=str(article.get("title") or ""),
            sport_type=str(article.get("sport_type") or "Bóng đá"),
            origin_type=origin_type,
            category=category,
            badge_text=badge_text,
            template=chosen_tpl,
            theme=theme,
            recent_templates=recent_tpls[:3],
        )
        thumb_url = str(cover_info.get("thumbnail_url") or "")
        used_tpl = str(cover_info.get("cover_template") or chosen_tpl or "") or None
        updated = self.update_article(
            article_id,
            {"thumbnail_url": thumb_url, "cover_template": used_tpl},
        )
        return {
            "success": True,
            "thumbnail_url": thumb_url,
            "cover_template": used_tpl,
            "article": updated,
            "cover": cover_info,
        }

    def regenerate_article_cover(
        self,
        article_id: int,
        template: Optional[str] = None,
        theme: Optional[str] = None,
    ) -> Optional[Dict[str, Any]]:
        """Backward-compatible alias for rerender_article_cover()."""
        return self.rerender_article_cover(
            article_id=article_id,
            cover_template=template,
            theme=theme,
        )

    def delete_article(self, article_id: int) -> bool:
        self.ensure_schema_migrations()
        self.invalidate_recent_audit_cache()
        aid = int(article_id)

        conn = self._get_mssql_conn()
        if conn is not None:
            try:
                with conn.cursor() as cursor:
                    cursor.execute("DELETE FROM dbo.SportsNewsArticles WHERE id = %s", (aid,))
                    deleted = int(cursor.rowcount or 0) > 0
                conn.commit()
                return deleted
            finally:
                try:
                    conn.close()
                except Exception:
                    pass

        sconn = self._get_sqlite_conn()
        try:
            cur = sconn.execute("DELETE FROM SportsNewsArticles WHERE id = ?", (aid,))
            deleted = int(cur.rowcount or 0) > 0
            sconn.commit()
            return deleted
        finally:
            sconn.close()

    # ------------------------------------------------------------------
    # Topic Bank CRUD (SportsNewsTopicQueue — 60+ Topics with verified_facts)
    # ------------------------------------------------------------------

    def list_topics(
        self,
        status: Optional[str] = None,
        sport: Optional[str] = None,
        category: Optional[str] = None,
        is_active: Optional[bool] = None,
    ) -> List[Dict[str, Any]]:
        self.ensure_schema_migrations()
        clauses_ms: List[str] = []
        params_ms: List[Any] = []
        clauses_sq: List[str] = []
        params_sq: List[Any] = []

        if status:
            st = str(status).strip().upper()
            if st in VALID_TOPIC_STATUSES:
                clauses_ms.append("status = %s")
                params_ms.append(st)
                clauses_sq.append("status = ?")
                params_sq.append(st)
        if is_active is not None:
            ia_int = 1 if bool(is_active) else 0
            clauses_ms.append("is_active = %s")
            params_ms.append(ia_int)
            clauses_sq.append("is_active = ?")
            params_sq.append(ia_int)
        norm_sp = normalize_sport_label(sport)
        if norm_sp:
            clauses_ms.append("sport_type = %s")
            params_ms.append(norm_sp)
            clauses_sq.append("sport_type = ?")
            params_sq.append(norm_sp)
        if category and str(category).strip():
            norm_cat = normalize_category_label(category)
            clauses_ms.append("category = %s")
            params_ms.append(norm_cat)
            clauses_sq.append("category = ?")
            params_sq.append(norm_cat)

        where_ms = f"WHERE {' AND '.join(clauses_ms)}" if clauses_ms else ""
        where_sq = f"WHERE {' AND '.join(clauses_sq)}" if clauses_sq else ""

        topic_cols = (
            "id, sport_type, category, topic_title, editorial_angle, angle_notes, "
            "fact_bullets_json, target_tone, cooldown_days, verified_facts, "
            "cta_label, cta_url, priority, is_active, times_used, status, "
            "last_used_at, created_at, updated_at"
        )

        conn = self._get_mssql_conn()
        if conn is not None:
            try:
                with conn.cursor(as_dict=True) as cursor:
                    cursor.execute(
                        f"""
                        SELECT {topic_cols}
                        FROM dbo.SportsNewsTopicQueue
                        {where_ms}
                        ORDER BY is_active DESC, times_used ASC, priority DESC, id ASC
                        """,
                        tuple(params_ms),
                    )
                    return [self._serialize_topic_row(r) for r in (cursor.fetchall() or [])]
            finally:
                try:
                    conn.close()
                except Exception:
                    pass

        sconn = self._get_sqlite_conn()
        try:
            rows = sconn.execute(
                f"""
                SELECT {topic_cols}
                FROM SportsNewsTopicQueue
                {where_sq}
                ORDER BY is_active DESC, times_used ASC, priority DESC, id ASC
                """,
                tuple(params_sq),
            ).fetchall()
            return [self._serialize_topic_row(dict(r)) for r in rows]
        finally:
            sconn.close()

    def find_matching_topic_verified_facts(
        self,
        prompt: str,
        sport_type: Optional[str] = None,
        limit: int = 4,
    ) -> List[str]:
        """
        Truy tìm nhanh các `verified_facts` khớp chủ đề từ bảng nội bộ `dbo.SportsNewsTopicQueue`
        (fallback `DEFAULT_SEED_TOPICS` nếu DB tạm trống), 100% CPU nội bộ (< 5ms).
        """
        q_norm = fold_vietnamese(prompt or "")
        q_tokens = {w for w in re.findall(r"[a-z0-9]+", q_norm) if len(w) >= 2}
        if not q_tokens:
            return []

        try:
            topics = self.list_topics(sport=sport_type or None, is_active=True)
        except Exception:
            topics = []
        if not topics:
            topics = [
                t for t in _load_editorial_topic_seeds()
                if not sport_type or normalize_sport_label(t.get("sport_type")) == normalize_sport_label(sport_type)
            ]

        best_score = 0
        best_topic: Optional[Dict[str, Any]] = None
        for t in topics:
            t_blob = fold_vietnamese(f"{t.get('topic_title') or ''} {t.get('editorial_angle') or ''} {t.get('angle_notes') or ''}")
            t_tokens = {w for w in re.findall(r"[a-z0-9]+", t_blob) if len(w) >= 2}
            overlap = len(q_tokens & t_tokens)
            if overlap > best_score:
                best_score = overlap
                best_topic = t

        if not best_topic or best_score < 2:
            return []

        raw_vf = best_topic.get("verified_facts") or ""
        facts: List[str] = []
        if isinstance(raw_vf, list):
            facts = [str(x).strip().lstrip("-•* ").strip() for x in raw_vf if str(x).strip()]
        elif isinstance(raw_vf, str) and raw_vf.strip():
            facts = [ln.strip().lstrip("-•* ").strip() for ln in raw_vf.splitlines() if ln.strip()]
        return facts[:max(1, int(limit))]

    def _pick_topics_for_batch(
        self,
        count: int,
        preferred_sports: Optional[Sequence[str]] = None,
        force_sport: Optional[str] = None,
        avoid_category: Optional[str] = None,
    ) -> List[Dict[str, Any]]:
        """
        Pick eligible active topics (`is_active=1`, `status != 'PAUSED'`) balancing
        `preferred_sports` first, respecting `cooldown_days` (strict VN time), avoiding
        repeating `avoid_category`, and ordering by `times_used ASC, priority DESC`.
        """
        need = max(1, int(count))
        all_topics = self.list_topics(sport=force_sport)
        now_dt = now_vn_naive()
        sport_rank = {sp: idx for idx, sp in enumerate(preferred_sports or CORE_FIVE_SPORTS)}
        norm_avoid_cat = normalize_category_label(avoid_category, default="") if avoid_category else ""

        eligible: List[Dict[str, Any]] = []
        recent_used: List[Dict[str, Any]] = []

        for t in all_topics:
            if not t.get("is_active", True) or t.get("status") == "PAUSED":
                continue
            last_dt = parse_vn_datetime(t.get("last_used_at"))
            cd_days = max(1, int(t.get("cooldown_days") or 30))
            if last_dt is None or (now_dt - last_dt) >= datetime.timedelta(days=cd_days):
                eligible.append(t)
            else:
                recent_used.append(t)

        def _sort_key(item: Dict[str, Any]) -> Tuple[Any, ...]:
            same_cat_penalty = 1 if (norm_avoid_cat and item.get("category") == norm_avoid_cat) else 0
            return (
                sport_rank.get(item["sport_type"], 99),
                same_cat_penalty,
                int(item.get("times_used") or 0),
                -int(item.get("priority") or 50),
                item.get("last_used_at") or "",
                int(item["id"]),
            )

        ordered = sorted(eligible, key=_sort_key) + sorted(recent_used, key=_sort_key)
        return ordered[:need]

    def _mark_topic_used(self, topic_id: int) -> None:
        now_str = _fmt_dt_db(now_vn_naive())
        conn = self._get_mssql_conn()
        if conn is not None:
            try:
                with conn.cursor() as cursor:
                    cursor.execute(
                        """
                        UPDATE dbo.SportsNewsTopicQueue
                        SET status = 'USED',
                            times_used = ISNULL(times_used, 0) + 1,
                            last_used_at = %s,
                            updated_at = %s
                        WHERE id = %s
                        """,
                        (now_str, now_str, int(topic_id)),
                    )
                conn.commit()
                return
            finally:
                try:
                    conn.close()
                except Exception:
                    pass

        sconn = self._get_sqlite_conn()
        try:
            sconn.execute(
                """
                UPDATE SportsNewsTopicQueue
                SET status = 'USED',
                    times_used = COALESCE(times_used, 0) + 1,
                    last_used_at = ?,
                    updated_at = ?
                WHERE id = ?
                """,
                (now_str, now_str, int(topic_id)),
            )
            sconn.commit()
        finally:
            sconn.close()

    def create_topic(self, payload: Dict[str, Any]) -> Dict[str, Any]:
        self.ensure_schema_migrations()

        def _pick(*keys: str, default: Any = None) -> Any:
            for k in keys:
                if k in payload and payload[k] is not None:
                    return payload[k]
            return default

        sport_type = normalize_sport_label(str(_pick("sport_type", "sportType", default="Bóng đá"))) or "Bóng đá"
        category = normalize_category_label(str(_pick("category", default="Cẩm nang kỹ thuật")))
        topic_title = clean_plain_text(str(_pick("topic_title", "topicTitle", "title", default=""))).strip()[:260]
        if not topic_title:
            raise ValueError("Tiêu đề chủ đề (topic_title) không được để trống.")
        raw_angle = _pick("editorial_angle", "editorialAngle", "angle_notes", "angleNotes", default="")
        angle_str = clean_plain_text(str(raw_angle)).strip()[:400] or None
        raw_vf = _pick("verified_facts", "verifiedFacts", default=None)
        raw_fb = _pick("fact_bullets", "factBullets", default=None)
        facts_list = _parse_facts_lines(raw_vf if raw_vf is not None else raw_fb)
        verified_facts_str = (
            str(raw_vf).strip()[:1000]
            if isinstance(raw_vf, str) and raw_vf.strip()
            else "\n".join(f"- {f}" for f in facts_list)[:1000]
        )
        target_tone = _normalize_topic_tone(_pick("target_tone", "targetTone", default="MAGAZINE"))
        cooldown_days = max(1, min(180, int(_pick("cooldown_days", "cooldownDays", default=30))))
        priority = max(1, min(100, int(_pick("priority", default=50))))
        raw_is_active = _pick("is_active", "isActive", default=None)
        raw_status = _pick("status", default=None)
        if raw_is_active is not None:
            is_active_bool = bool(raw_is_active)
            status_val = "PAUSED" if not is_active_bool else (
                str(raw_status).strip().upper() if raw_status and str(raw_status).strip().upper() in VALID_TOPIC_STATUSES else "PENDING"
            )
        else:
            st_up = str(raw_status or "PENDING").strip().upper()
            status_val = st_up if st_up in VALID_TOPIC_STATUSES else "PENDING"
            is_active_bool = status_val != "PAUSED"

        def_cta_lbl, def_cta_url = _default_cta_for_sport_label(sport_type)
        cta_label = clean_plain_text(str(_pick("cta_label", "ctaLabel", default=def_cta_lbl))).strip()[:120] or def_cta_lbl
        raw_t_cta_url = _pick("cta_url", "ctaUrl", default=None)
        cta_url = (
            _sanitize_cta_url_guard(str(raw_t_cta_url).strip(), strict=True)[:300]
            if raw_t_cta_url is not None and str(raw_t_cta_url).strip()
            else def_cta_url
        )
        facts_json = json.dumps(facts_list, ensure_ascii=False)
        now_str = _fmt_dt_db(now_vn_naive())

        conn = self._get_mssql_conn()
        if conn is not None:
            try:
                with conn.cursor(as_dict=True) as cursor:
                    cursor.execute(
                        """
                        INSERT INTO dbo.SportsNewsTopicQueue (
                            sport_type, category, topic_title, editorial_angle, angle_notes, fact_bullets_json,
                            target_tone, cooldown_days, verified_facts, cta_label, cta_url,
                            priority, is_active, times_used, status, last_used_at, created_at, updated_at
                        )
                        OUTPUT INSERTED.id
                        VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, 0, %s, NULL, %s, %s)
                        """,
                        (
                            sport_type,
                            category,
                            topic_title,
                            angle_str,
                            angle_str,
                            facts_json,
                            target_tone,
                            cooldown_days,
                            verified_facts_str,
                            cta_label,
                            cta_url,
                            priority,
                            1 if is_active_bool else 0,
                            status_val,
                            now_str,
                            now_str,
                        ),
                    )
                    ins = cursor.fetchone()
                    new_id = int(ins["id"])
                    conn.commit()
                    cursor.execute("SELECT TOP 1 * FROM dbo.SportsNewsTopicQueue WHERE id = %s", (new_id,))
                    return self._serialize_topic_row(cursor.fetchone())
            finally:
                try:
                    conn.close()
                except Exception:
                    pass

        sconn = self._get_sqlite_conn()
        try:
            cur = sconn.execute(
                """
                INSERT INTO SportsNewsTopicQueue (
                    sport_type, category, topic_title, editorial_angle, angle_notes, fact_bullets_json,
                    target_tone, cooldown_days, verified_facts, cta_label, cta_url,
                    priority, is_active, times_used, status, last_used_at, created_at, updated_at
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, NULL, ?, ?)
                """,
                (
                    sport_type,
                    category,
                    topic_title,
                    angle_str,
                    angle_str,
                    facts_json,
                    target_tone,
                    cooldown_days,
                    verified_facts_str,
                    cta_label,
                    cta_url,
                    priority,
                    1 if is_active_bool else 0,
                    status_val,
                    now_str,
                    now_str,
                ),
            )
            new_id = int(cur.lastrowid)
            sconn.commit()
            row = sconn.execute("SELECT * FROM SportsNewsTopicQueue WHERE id = ?", (new_id,)).fetchone()
            return self._serialize_topic_row(dict(row))
        finally:
            sconn.close()

    def update_topic(self, topic_id: int, payload: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        self.ensure_schema_migrations()
        tid = int(topic_id)
        now_str = _fmt_dt_db(now_vn_naive())

        def _pick(*keys: str, default: Any = None) -> Any:
            for k in keys:
                if k in payload and payload[k] is not None:
                    return payload[k]
            return default

        sets_ms: List[str] = []
        params_ms: List[Any] = []
        sets_sq: List[str] = []
        params_sq: List[Any] = []

        def _add(col: str, val: Any) -> None:
            sets_ms.append(f"{col} = %s")
            params_ms.append(val)
            sets_sq.append(f"{col} = ?")
            params_sq.append(val)

        sp = _pick("sport_type", "sportType")
        if sp is not None:
            norm_sp = normalize_sport_label(str(sp))
            if not norm_sp:
                raise ValueError("Môn thể thao không hợp lệ.")
            _add("sport_type", norm_sp)

        cat = _pick("category")
        if cat is not None:
            _add("category", normalize_category_label(str(cat))[:60])

        tt = _pick("topic_title", "topicTitle", "title")
        if tt is not None:
            clean_tt = clean_plain_text(str(tt)).strip()[:260]
            if not clean_tt:
                raise ValueError("Tiêu đề chủ đề không được để trống.")
            _add("topic_title", clean_tt)

        if any(k in payload for k in ("editorial_angle", "editorialAngle", "angle_notes", "angleNotes")):
            an = clean_plain_text(
                str(_pick("editorial_angle", "editorialAngle", "angle_notes", "angleNotes", default=""))
            ).strip()[:400]
            _add("editorial_angle", an or None)
            _add("angle_notes", an or None)

        if any(k in payload for k in ("verified_facts", "verifiedFacts", "fact_bullets", "factBullets")):
            rvf = _pick("verified_facts", "verifiedFacts", default=None)
            rfb = _pick("fact_bullets", "factBullets", default=None)
            flist = _parse_facts_lines(rvf if rvf is not None else rfb)
            vf_str = (
                str(rvf).strip()[:1000]
                if isinstance(rvf, str)
                else "\n".join(f"- {f}" for f in flist)[:1000]
            )
            _add("verified_facts", vf_str)
            _add("fact_bullets_json", json.dumps(flist, ensure_ascii=False))

        if "cta_label" in payload or "ctaLabel" in payload:
            cl = clean_plain_text(str(_pick("cta_label", "ctaLabel", default=""))).strip()[:120]
            _add("cta_label", cl or None)

        if "cta_url" in payload or "ctaUrl" in payload:
            cu_raw = str(_pick("cta_url", "ctaUrl", default="") or "").strip()
            cu = _sanitize_cta_url_guard(cu_raw, strict=True)[:300] if cu_raw else None
            _add("cta_url", cu)

        tone = _pick("target_tone", "targetTone")
        if tone is not None:
            _add("target_tone", _normalize_topic_tone(tone))

        cd = _pick("cooldown_days", "cooldownDays")
        if cd is not None:
            _add("cooldown_days", max(1, min(180, int(cd))))

        pr = _pick("priority")
        if pr is not None:
            _add("priority", max(1, min(100, int(pr))))

        ia = _pick("is_active", "isActive")
        st = _pick("status")
        if ia is not None:
            ia_bool = bool(ia)
            _add("is_active", 1 if ia_bool else 0)
            if st is None:
                _add("status", "PENDING" if ia_bool else "PAUSED")
        if st is not None:
            st_up = str(st).strip().upper()
            if st_up not in VALID_TOPIC_STATUSES:
                raise ValueError(f"Trạng thái chủ đề phải thuộc {VALID_TOPIC_STATUSES}.")
            _add("status", st_up)
            if ia is None:
                _add("is_active", 0 if st_up == "PAUSED" else 1)

        if not sets_ms:
            raise ValueError("Cần cung cấp ít nhất một trường cần cập nhật cho chủ đề.")

        _add("updated_at", now_str)

        conn = self._get_mssql_conn()
        if conn is not None:
            try:
                with conn.cursor(as_dict=True) as cursor:
                    cursor.execute(
                        f"UPDATE dbo.SportsNewsTopicQueue SET {', '.join(sets_ms)} WHERE id = %s",
                        tuple(params_ms + [tid]),
                    )
                    if int(cursor.rowcount or 0) == 0:
                        return None
                    conn.commit()
                    cursor.execute("SELECT TOP 1 * FROM dbo.SportsNewsTopicQueue WHERE id = %s", (tid,))
                    row = cursor.fetchone()
                    return self._serialize_topic_row(row) if row else None
            finally:
                try:
                    conn.close()
                except Exception:
                    pass

        sconn = self._get_sqlite_conn()
        try:
            cur = sconn.execute(
                f"UPDATE SportsNewsTopicQueue SET {', '.join(sets_sq)} WHERE id = ?",
                tuple(params_sq + [tid]),
            )
            if int(cur.rowcount or 0) == 0:
                return None
            sconn.commit()
            row = sconn.execute("SELECT * FROM SportsNewsTopicQueue WHERE id = ?", (tid,)).fetchone()
            return self._serialize_topic_row(dict(row)) if row else None
        finally:
            sconn.close()

    def delete_topic(self, topic_id: int) -> bool:
        self.ensure_schema_migrations()
        tid = int(topic_id)
        conn = self._get_mssql_conn()
        if conn is not None:
            try:
                with conn.cursor() as cursor:
                    cursor.execute("DELETE FROM dbo.SportsNewsTopicQueue WHERE id = %s", (tid,))
                    deleted = int(cursor.rowcount or 0) > 0
                conn.commit()
                return deleted
            finally:
                try:
                    conn.close()
                except Exception:
                    pass

        sconn = self._get_sqlite_conn()
        try:
            cur = sconn.execute("DELETE FROM SportsNewsTopicQueue WHERE id = ?", (tid,))
            deleted = int(cur.rowcount or 0) > 0
            sconn.commit()
            return deleted
        finally:
            sconn.close()

    # ------------------------------------------------------------------
    # Public Read APIs (< 30ms fast indexed path + ARCHIVED Permalink Support)
    # ------------------------------------------------------------------

    def get_public_feed(
        self,
        sport: Optional[str] = None,
        category: Optional[str] = None,
        q: Optional[str] = None,
        page: int = 1,
        limit: int = 12,
        offset: Optional[int] = None,
        favorite_sports: Optional[Sequence[str]] = None,
    ) -> Dict[str, Any]:
        """
        Public magazine feed (< 30ms fast indexed path):
        - Strictly excludes expired articles (`expires_at < now_vn`).
        - Supports VN accent-insensitive search `q`, sport/category filtering, `page` & `offset`.
        - Returns `sport_counts`, `category_counts`, and per-article `is_live_event`.
        """
        self.ensure_schema_migrations()
        limit = max(1, min(50, int(limit or 12)))
        if offset is None:
            page_num = max(1, int(page or 1))
            resolved_offset = (page_num - 1) * limit
        else:
            resolved_offset = max(0, int(offset))
            page_num = (resolved_offset // limit) + 1

        norm_sport = normalize_sport_label(sport)
        norm_category = (
            normalize_category_label(category, default="")
            if category and fold_vietnamese(category) not in ("all", "tat ca", "")
            else ""
        )
        fav_list = parse_favorite_sports(favorite_sports)
        fav_set = set(fav_list)
        q_folded = fold_vietnamese(q or "")
        now_str = _fmt_dt_db(now_vn_naive())

        all_active_rows: List[Dict[str, Any]] = []
        fast_rows = self._query_mssql_fast(
            f"""
            SELECT {ARTICLE_SELECT_COLUMNS}
            FROM dbo.SportsNewsArticles
            WHERE status = 'PUBLISHED'
              AND origin_type IN ('ADMIN_MANUAL', 'AI_EVENT', 'AI_TOPIC', 'AI_COMMUNITY_DIGEST', 'AI_EVENT_BRIEF')
              AND source_url IS NULL
              AND (expires_at IS NULL OR expires_at >= %s)
            ORDER BY is_pinned DESC, published_at DESC, id DESC
            """,
            (now_str,),
        )
        if fast_rows is not None:
            all_active_rows = fast_rows
        else:
            sconn = self._get_sqlite_conn()
            try:
                raw_rows = sconn.execute(
                    f"""
                    SELECT {ARTICLE_SELECT_COLUMNS}
                    FROM SportsNewsArticles
                    WHERE status = 'PUBLISHED'
                      AND origin_type IN ('ADMIN_MANUAL', 'AI_EVENT', 'AI_TOPIC', 'AI_COMMUNITY_DIGEST', 'AI_EVENT_BRIEF')
                      AND source_url IS NULL
                      AND (expires_at IS NULL OR expires_at >= ?)
                    ORDER BY is_pinned DESC, published_at DESC, id DESC
                    """,
                    (now_str,),
                ).fetchall()
                all_active_rows = [dict(r) for r in raw_rows]
            finally:
                sconn.close()

        all_items = [self._serialize_article_row(r, favorite_sports_set=fav_set) for r in all_active_rows]

        sport_counts: Dict[str, int] = {sp: 0 for sp in CORE_FIVE_SPORTS}
        category_counts: Dict[str, int] = {cat: 0 for cat in EDITORIAL_CATEGORIES}
        for it in all_items:
            sp_key = it["sport_type"]
            cat_key = it["category"]
            sport_counts[sp_key] = sport_counts.get(sp_key, 0) + 1
            category_counts[cat_key] = category_counts.get(cat_key, 0) + 1

        items = all_items
        if norm_sport:
            items = [it for it in items if it["sport_type"] == norm_sport]
        if norm_category:
            items = [it for it in items if it["category"] == norm_category]

        last_published_at: Optional[str] = None
        if items:
            pub_vals = [it["published_at"] for it in items if it.get("published_at")]
            if pub_vals:
                last_published_at = max(pub_vals)
        elif all_items:
            pub_vals = [it["published_at"] for it in all_items if it.get("published_at")]
            if pub_vals:
                last_published_at = max(pub_vals)

        if q_folded:
            filtered: List[Dict[str, Any]] = []
            for it in items:
                hay = fold_vietnamese(
                    f"{it['title']} {it['sport_type']} {it['category']} {it['author_label']} "
                    f"{it['digest_content']} {' '.join(it['summary_bullets'])}"
                )
                if q_folded in hay:
                    filtered.append(it)
            items = filtered

        if not norm_sport and fav_set:
            items.sort(
                key=lambda it: (
                    1 if it["is_pinned"] else 0,
                    1 if it["is_personalized"] else 0,
                    it.get("published_at") or "",
                    it["id"],
                ),
                reverse=True,
            )

        total = len(items)
        total_pages = math.ceil(total / limit) if total > 0 else 0
        sliced = items[resolved_offset : resolved_offset + limit]

        return {
            "success": True,
            "total": total,
            "page": page_num,
            "limit": limit,
            "offset": resolved_offset,
            "total_pages": total_pages,
            "sport_counts": sport_counts,
            "category_counts": category_counts,
            "last_published_at": last_published_at,
            "last_synced_at": last_published_at,
            "favorite_sports": fav_list,
            "categories": list(EDITORIAL_CATEGORIES),
            "items": sliced,
        }

    def get_article_by_slug(self, slug: str) -> Optional[Dict[str, Any]]:
        """
        Serve public article detail preserving HTTP 200 permalinks for both PUBLISHED and ARCHIVED.
        Strictly returns None (HTTP 404) for DRAFT, NEEDS_REVIEW, SCHEDULED, HIDDEN.
        """
        self.ensure_schema_migrations()
        clean_slug = str(slug or "").strip()
        if not clean_slug:
            return None

        now_str = _fmt_dt_db(now_vn_naive())
        article_row: Optional[Dict[str, Any]] = None
        related_rows: List[Dict[str, Any]] = []

        conn = self._get_mssql_conn()
        if conn is not None:
            try:
                with conn.cursor(as_dict=True) as cursor:
                    cursor.execute(
                        """
                        UPDATE dbo.SportsNewsArticles
                        SET view_count = view_count + 1
                        WHERE slug = %s
                          AND status IN ('PUBLISHED', 'ARCHIVED')
                          AND origin_type IN ('ADMIN_MANUAL', 'AI_EVENT', 'AI_TOPIC', 'AI_COMMUNITY_DIGEST', 'AI_EVENT_BRIEF')
                          AND source_url IS NULL
                        """,
                        (clean_slug,),
                    )
                    conn.commit()
                    cursor.execute(
                        f"""
                        SELECT TOP 1 {ARTICLE_SELECT_COLUMNS}
                        FROM dbo.SportsNewsArticles
                        WHERE slug = %s
                          AND status IN ('PUBLISHED', 'ARCHIVED')
                          AND origin_type IN ('ADMIN_MANUAL', 'AI_EVENT', 'AI_TOPIC', 'AI_COMMUNITY_DIGEST', 'AI_EVENT_BRIEF')
                          AND source_url IS NULL
                        """,
                        (clean_slug,),
                    )
                    article_row = cursor.fetchone()
                    if article_row:
                        cursor.execute(
                            f"""
                            SELECT TOP 3 {ARTICLE_SELECT_COLUMNS}
                            FROM dbo.SportsNewsArticles
                            WHERE status = 'PUBLISHED'
                              AND origin_type IN ('ADMIN_MANUAL', 'AI_EVENT', 'AI_TOPIC', 'AI_COMMUNITY_DIGEST', 'AI_EVENT_BRIEF')
                              AND source_url IS NULL
                              AND (expires_at IS NULL OR expires_at >= %s)
                              AND sport_type = %s
                              AND slug <> %s
                            ORDER BY is_pinned DESC, published_at DESC, id DESC
                            """,
                            (now_str, article_row["sport_type"], clean_slug),
                        )
                        related_rows = cursor.fetchall() or []
            finally:
                try:
                    conn.close()
                except Exception:
                    pass
        else:
            sconn = self._get_sqlite_conn()
            try:
                sconn.execute(
                    """
                    UPDATE SportsNewsArticles
                    SET view_count = view_count + 1
                    WHERE slug = ?
                      AND status IN ('PUBLISHED', 'ARCHIVED')
                      AND origin_type IN ('ADMIN_MANUAL', 'AI_EVENT', 'AI_TOPIC', 'AI_COMMUNITY_DIGEST', 'AI_EVENT_BRIEF')
                      AND source_url IS NULL
                    """,
                    (clean_slug,),
                )
                sconn.commit()
                r = sconn.execute(
                    f"""
                    SELECT {ARTICLE_SELECT_COLUMNS}
                    FROM SportsNewsArticles
                    WHERE slug = ?
                      AND status IN ('PUBLISHED', 'ARCHIVED')
                      AND origin_type IN ('ADMIN_MANUAL', 'AI_EVENT', 'AI_TOPIC', 'AI_COMMUNITY_DIGEST', 'AI_EVENT_BRIEF')
                      AND source_url IS NULL
                    LIMIT 1
                    """,
                    (clean_slug,),
                ).fetchone()
                article_row = dict(r) if r else None
                if article_row:
                    rel = sconn.execute(
                        f"""
                        SELECT {ARTICLE_SELECT_COLUMNS}
                        FROM SportsNewsArticles
                        WHERE status = 'PUBLISHED'
                          AND origin_type IN ('ADMIN_MANUAL', 'AI_EVENT', 'AI_TOPIC', 'AI_COMMUNITY_DIGEST', 'AI_EVENT_BRIEF')
                          AND source_url IS NULL
                          AND (expires_at IS NULL OR expires_at >= ?)
                          AND sport_type = ?
                          AND slug <> ?
                        ORDER BY is_pinned DESC, published_at DESC, id DESC
                        LIMIT 3
                        """,
                        (now_str, article_row["sport_type"], clean_slug),
                    ).fetchall()
                    related_rows = [dict(x) for x in rel]
            finally:
                sconn.close()

        if not article_row:
            return None

        article = self._serialize_article_row(article_row)
        related = [self._serialize_article_row(r) for r in related_rows]
        return {
            "success": True,
            "article": article,
            **article,
            "related_articles": related,
        }

    # ------------------------------------------------------------------
    # Admin Newsroom Overview, Filtered Article List & Full Dashboard
    # ------------------------------------------------------------------

    def _fetch_all_article_rows_admin(self) -> List[Dict[str, Any]]:
        self.ensure_schema_migrations()
        conn = self._get_mssql_conn()
        if conn is not None:
            try:
                with conn.cursor(as_dict=True) as cursor:
                    cursor.execute(
                        f"""
                        SELECT {ARTICLE_SELECT_COLUMNS}
                        FROM dbo.SportsNewsArticles
                        ORDER BY is_pinned DESC, published_at DESC, id DESC
                        """
                    )
                    return cursor.fetchall() or []
            finally:
                try:
                    conn.close()
                except Exception:
                    pass

        sconn = self._get_sqlite_conn()
        try:
            return [
                dict(r)
                for r in sconn.execute(
                    f"""
                    SELECT {ARTICLE_SELECT_COLUMNS}
                    FROM SportsNewsArticles
                    ORDER BY is_pinned DESC, published_at DESC, id DESC
                    """
                ).fetchall()
            ]
        finally:
            sconn.close()

    def list_admin_articles(
        self,
        status: Optional[str] = None,
        sport: Optional[str] = None,
        category: Optional[str] = None,
        origin_type: Optional[str] = None,
        q: Optional[str] = None,
        page: int = 1,
        limit: int = 20,
    ) -> Dict[str, Any]:
        """Paginated admin article listing with multi-facet filtering & VN accent-insensitive search."""
        self.ensure_schema_migrations()
        settings = self.get_settings()
        min_auto_score = int(settings.get("min_auto_publish_score", 85))
        raw_rows = self._fetch_all_article_rows_admin()
        all_articles = [self._serialize_article_row(r, min_auto_publish_score=min_auto_score) for r in raw_rows]

        status_counts: Dict[str, int] = {st: 0 for st in VALID_ARTICLE_STATUSES}
        for a in all_articles:
            st = a["status"]
            status_counts[st] = status_counts.get(st, 0) + 1

        filtered = all_articles
        clean_status = str(status or "").strip().upper()
        if clean_status and clean_status != "ALL":
            if clean_status in VALID_ARTICLE_STATUSES:
                filtered = [a for a in filtered if a["status"] == clean_status]
        norm_sp = normalize_sport_label(sport)
        if norm_sp:
            filtered = [a for a in filtered if a["sport_type"] == norm_sp]
        if category and fold_vietnamese(category) not in ("all", "tat ca", ""):
            norm_cat = normalize_category_label(category)
            filtered = [a for a in filtered if a["category"] == norm_cat]
        clean_origin = str(origin_type or "").strip().upper()
        if clean_origin and clean_origin != "ALL" and clean_origin in VALID_ORIGIN_TYPES:
            filtered = [a for a in filtered if a["origin_type"] == clean_origin]

        q_folded = fold_vietnamese(q or "")
        if q_folded:
            q_matched: List[Dict[str, Any]] = []
            for a in filtered:
                hay = fold_vietnamese(
                    f"{a['title']} {a['slug']} {a['sport_type']} {a['category']} "
                    f"{a['origin_type']} {a['author_label']} {a['digest_content']} "
                    f"{' '.join(a['summary_bullets'])}"
                )
                if q_folded in hay:
                    q_matched.append(a)
            filtered = q_matched

        lim = max(1, min(100, int(limit or 20)))
        page_num = max(1, int(page or 1))
        offset = (page_num - 1) * lim
        total = len(filtered)
        total_pages = math.ceil(total / lim) if total > 0 else 0
        sliced = filtered[offset : offset + lim]

        return {
            "success": True,
            "total": total,
            "page": page_num,
            "limit": lim,
            "offset": offset,
            "total_pages": total_pages,
            "status_counts": status_counts,
            "items": sliced,
            "articles": sliced,
        }

    def get_admin_overview(self) -> Dict[str, Any]:
        """Lightweight executive KPI summary for Admin Newsroom Overview (`/api/admin/news/overview`)."""
        self.ensure_schema_migrations()
        settings = self.get_settings()
        scheduler_status = self.get_scheduler_status(settings)
        min_auto_score = int(settings.get("min_auto_publish_score", 85))
        articles = [
            self._serialize_article_row(r, min_auto_publish_score=min_auto_score)
            for r in self._fetch_all_article_rows_admin()
        ]
        publish_logs = self.list_publish_logs(limit=10)
        topics = self.list_topics()
        try:
            backdrops = self.list_backdrops()
        except Exception:
            backdrops = []

        today_prefix = now_vn_naive().strftime("%Y-%m-%d")
        published_count = sum(1 for a in articles if a["status"] == "PUBLISHED")
        needs_review_count = sum(1 for a in articles if a["status"] == "NEEDS_REVIEW")
        scheduled_count = sum(1 for a in articles if a["status"] == "SCHEDULED")
        draft_count = sum(1 for a in articles if a["status"] == "DRAFT")
        archived_count = sum(1 for a in articles if a["status"] == "ARCHIVED")
        hidden_count = sum(1 for a in articles if a["status"] == "HIDDEN")
        pinned_count = sum(1 for a in articles if a["is_pinned"])
        auto_published_today = sum(
            1
            for a in articles
            if a["status"] == "PUBLISHED"
            and a.get("publish_mode") == "AUTO"
            and str(a.get("auto_published_at") or a.get("published_at") or "").startswith(today_prefix)
        )
        total_views = sum(int(a["view_count"]) for a in articles)
        avg_quality = (
            int(round(sum(int(a["quality_score"]) for a in articles) / len(articles)))
            if articles
            else 0
        )

        sport_breakdown: Dict[str, int] = {sp: 0 for sp in CORE_FIVE_SPORTS}
        category_breakdown: Dict[str, int] = {cat: 0 for cat in EDITORIAL_CATEGORIES}
        for a in articles:
            if a["status"] == "PUBLISHED":
                sport_breakdown[a["sport_type"]] = sport_breakdown.get(a["sport_type"], 0) + 1
                category_breakdown[a["category"]] = category_breakdown.get(a["category"], 0) + 1

        topics_by_sport: Dict[str, int] = {sp: 0 for sp in CORE_FIVE_SPORTS}
        topics_by_category: Dict[str, int] = {cat: 0 for cat in EDITORIAL_CATEGORIES}
        active_topics = 0
        for t in topics:
            if t.get("is_active"):
                active_topics += 1
            topics_by_sport[t["sport_type"]] = topics_by_sport.get(t["sport_type"], 0) + 1
            topics_by_category[t["category"]] = topics_by_category.get(t["category"], 0) + 1

        last_run_code = publish_logs[0]["run_code"] if publish_logs else None
        last_published_at = (
            publish_logs[0]["created_at"]
            if publish_logs
            else (articles[0]["published_at"] if articles else None)
        )

        return {
            "success": True,
            "settings": settings,
            "scheduler": scheduler_status,
            "stats": {
                "total_articles": len(articles),
                "total_active_articles": published_count,
                "published_count": published_count,
                "needs_review_count": needs_review_count,
                "scheduled_count": scheduled_count,
                "draft_count": draft_count,
                "archived_count": archived_count,
                "hidden_count": hidden_count,
                "pinned_count": pinned_count,
                "auto_published_today": auto_published_today,
                "total_views": total_views,
                "avg_quality_score": avg_quality,
                "last_run_code": last_run_code,
                "last_published_at": last_published_at,
                "sport_breakdown": sport_breakdown,
                "category_breakdown": category_breakdown,
            },
            "topics_summary": {
                "total": len(topics),
                "active": active_topics,
                "paused": len(topics) - active_topics,
                "by_sport": topics_by_sport,
                "by_category": topics_by_category,
            },
            "backdrops_count": len(backdrops),
            "publish_logs": publish_logs,
            "recent_logs": publish_logs,
            "cover_templates": self.get_cover_templates_meta(),
            "categories": list(EDITORIAL_CATEGORIES),
            "sports": list(CORE_FIVE_SPORTS),
        }

    def get_admin_dashboard(self) -> Dict[str, Any]:
        self.ensure_schema_migrations()
        settings = self.get_settings()
        scheduler_status = self.get_scheduler_status(settings)
        article_rows = self._fetch_all_article_rows_admin()

        min_auto_score = int(settings.get("min_auto_publish_score", 85))
        articles = [self._serialize_article_row(r, min_auto_publish_score=min_auto_score) for r in article_rows]
        publish_logs = self.list_publish_logs(limit=20)
        topics = self.list_topics()
        try:
            backdrops = self.list_backdrops()
        except Exception:
            backdrops = []

        today_prefix = now_vn_naive().strftime("%Y-%m-%d")
        published_count = sum(1 for a in articles if a["status"] == "PUBLISHED")
        needs_review_count = sum(1 for a in articles if a["status"] == "NEEDS_REVIEW")
        scheduled_count = sum(1 for a in articles if a["status"] == "SCHEDULED")
        draft_count = sum(1 for a in articles if a["status"] == "DRAFT")
        archived_count = sum(1 for a in articles if a["status"] == "ARCHIVED")
        hidden_count = sum(1 for a in articles if a["status"] == "HIDDEN")
        pinned_count = sum(1 for a in articles if a["is_pinned"])
        auto_published_today = sum(
            1
            for a in articles
            if a["status"] == "PUBLISHED"
            and a.get("publish_mode") == "AUTO"
            and str(a.get("auto_published_at") or a.get("published_at") or "").startswith(today_prefix)
        )
        total_views = sum(int(a["view_count"]) for a in articles)
        avg_quality = (
            int(round(sum(int(a["quality_score"]) for a in articles) / len(articles)))
            if articles
            else 0
        )

        sport_breakdown: Dict[str, int] = {}
        category_breakdown: Dict[str, int] = {}
        for a in articles:
            if a["status"] == "PUBLISHED":
                sport_breakdown[a["sport_type"]] = sport_breakdown.get(a["sport_type"], 0) + 1
                category_breakdown[a["category"]] = category_breakdown.get(a["category"], 0) + 1

        last_run_code = publish_logs[0]["run_code"] if publish_logs else None
        last_published_at = (
            publish_logs[0]["created_at"]
            if publish_logs
            else (articles[0]["published_at"] if articles else None)
        )

        return {
            "success": True,
            "settings": settings,
            "scheduler": scheduler_status,
            "stats": {
                "total_articles": len(articles),
                "total_active_articles": published_count,
                "published_count": published_count,
                "needs_review_count": needs_review_count,
                "scheduled_count": scheduled_count,
                "draft_count": draft_count,
                "archived_count": archived_count,
                "hidden_count": hidden_count,
                "pinned_count": pinned_count,
                "auto_published_today": auto_published_today,
                "total_views": total_views,
                "avg_quality_score": avg_quality,
                "last_run_code": last_run_code,
                "last_published_at": last_published_at,
                "sport_breakdown": sport_breakdown,
                "category_breakdown": category_breakdown,
            },
            "publish_logs": publish_logs,
            "articles": articles,
            "topics": topics,
            "cover_templates": self.get_cover_templates_meta(),
            "categories": list(EDITORIAL_CATEGORIES),
            "backdrops": backdrops,
        }


sports_news_engine = SportsNewsEngine()
