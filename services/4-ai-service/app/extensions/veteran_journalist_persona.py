"""
SPORTY - Veteran 10-Year Sports Journalist Persona & Intent Few-Shot Engine (Stage 3/3)
File: services/4-ai-service/app/extensions/veteran_journalist_persona.py

100% CPU (< 3ms, 0% VRAM, Zero External Calls):
- `SPORT_JOURNALIST_LEXICON`: Kho thuật ngữ báo chí & chuyên môn đích thực cho cả 5 bộ môn
  (Bóng đá, Pickleball, Cầu lông, Tennis, Bóng rổ) + Thể thao chung.
- `get_intent_editorial_rules(topic_intent, allow_score_claims)`: Quy tắc cấu trúc, thì động từ,
  Kim Tự Tháp Ngược và rào chắn chống bịa tỷ số chuyên biệt theo 6 `topic_intent`.
- `GOLDEN_FEW_SHOT_BY_INTENT`: 6 trích đoạn mẫu JSON chuẩn báo chí tiếng Việt (140-175 từ mỗi mẫu)
  không chứa tên CLB nhạy cảm dễ gây nhiễu ngữ cảnh sang trận khác.
- `build_veteran_journalist_system_prompt(context_packet)`: Lắp ghép System Prompt tinh gọn
  cho `num_ctx=2560` (< 3.5GB VRAM RTX 3050 Ti), chỉ tiêm ĐÚNG 1 golden few-shot khớp ngữ cảnh.
"""

from __future__ import annotations

import json
from typing import Any, Dict, List, Optional, Tuple

from app.extensions.internal_event_harvester import normalize_sport_type

# =============================================================================
# 1. AUTHENTIC 5-SPORT VETERAN JOURNALIST LEXICON
# =============================================================================

SPORT_JOURNALIST_LEXICON: Dict[str, List[str]] = {
    "Bóng đá": [
        "pressing tầm cao",
        "thoát pressing",
        "chuyển đổi trạng thái",
        "hành lang trong (half-space)",
        "bọc lót trung lộ",
        "khối phòng ngự tầm trung",
        "cự ly đội hình",
        "nhịp lên bóng trực diện",
        "tuyến hai băng lên",
        "căng ngang tầm thấp",
        "phản công sắc lẹm",
        "khóa chặt hai biên",
        "sơ đồ 2-3-1 sân 7",
        "đánh vỗ mặt trung lộ",
        "kiểm soát không gian",
    ],
    "Pickleball": [
        "khu vực Kitchen (NVZ 2.13m)",
        "cú Dink mềm sát lưới",
        "Third Shot Drop",
        "luật hai nhịp nảy (Two-Bounce Rule)",
        "cú Reset giảm tốc",
        "đấu tay nhanh (Hands Battle)",
        "lõi Polymer Honeycomb 16mm",
        "mặt vợt Carbon T700",
        "trọng tâm thấp kiểm soát lưới",
        "bắt lưới chủ động",
        "đánh đôi giữ thế chủ động",
        "điều bóng chéo sân",
    ],
    "Cầu lông": [
        "bước tách chân (Split Step)",
        "bộ pháp Chasse",
        "nhảy đập cầu (Jump Smash)",
        "bỏ nhỏ sát lưới (Drop Shot)",
        "phông cầu sâu cuối sân (Clear)",
        "bung cầu phòng thủ (Lift)",
        "phản tạt ngang lưới (Drive)",
        "xoay cẳng tay (Pronation)",
        "xoay vòng công – thủ đánh đôi",
        "đội hình trước – sau",
        "mức căng cước 10.0–11.5 kg",
        "độ bám thảm PVC",
    ],
    "Tennis": [
        "giao bóng & lên lưới (Serve & Volley)",
        "cú đánh xoáy Topspin",
        "cắt bóng thấp (Slice)",
        "trả giao bóng sâu (Return)",
        "nhịp di chuyển Baseline",
        "bước Split Step chủ động",
        "kiểu cầm vợt Semi-Western",
        "dây Multifilament giảm chấn",
        "dây Polyester tạo xoáy",
        "phòng ngừa Tennis Elbow",
        "bản lĩnh loạt Tie-break",
        "đánh đè bóng sớm",
    ],
    "Bóng rổ": [
        "bài đánh Pick and Roll",
        "yểm trợ & cắt rổ (Screen & Roll)",
        "phòng thủ khu vực (Zone 2-3)",
        "đổi người kèm (Switch)",
        "mở khoảng trống (Spacing)",
        "khóa vị trí bắt bật bảng (Box-out Rebound)",
        "đột phá lên rổ (Layup)",
        "nhồi bóng đổi hướng (Crossover)",
        "đồng hồ ném 12 giây FIBA 3x3",
        "phòng thủ kèm người chặt",
        "chuyền xẻ nách",
        "cú ném 3 điểm ngoài vòng cung",
    ],
    "Thể thao chung": [
        "khởi động động các khớp",
        "phân phối thể lực bền bỉ",
        "nhịp chuyển trạng thái",
        "bù nước điện giải",
        "giãn cơ phục hồi",
        "giữ thăng bằng trọng tâm",
        "tinh thần Fair-Play",
    ],
}

# Future-prediction phrases strictly banned in completed MATCH_RECAP articles
FORBIDDEN_MATCH_RECAP_FUTURE_PHRASES: Tuple[str, ...] = (
    "hứa hẹn mang đến",
    "hứa hẹn sẽ là",
    "hứa hẹn sẽ",
    "dự kiến sẽ diễn ra",
    "dự kiến diễn ra",
    "đáng chờ đợi",
    "sẽ chạm trán nhau",
    "sẽ chạm trán",
)

# =============================================================================
# 2. INTENT-SPECIFIC EDITORIAL RULES (6 EDITORIAL + 8 LOOKUP = 14 INTENTS)
# =============================================================================

EDITORIAL_INTENTS: Tuple[str, ...] = (
    "MATCH_RECAP",
    "TACTICAL_PREVIEW",
    "DAILY_MATCHDAY",
    "TECHNIQUE_GUIDE",
    "GEAR_AND_HEALTH",
    "EVENT_PROMO",
)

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


def get_intent_editorial_rules(topic_intent: str, allow_score_claims: bool) -> Dict[str, Any]:
    """
    Trả về bộ quy tắc biên tập chuẩn nhà báo thể thao 10 năm kinh nghiệm theo 14 `topic_intent`
    (6 ý định chuyên đề + 8 ý định tra cứu thời sự) và cờ `allow_score_claims` (< 0.2ms CPU, 0% VRAM).
    """
    intent = str(topic_intent or "TECHNIQUE_GUIDE").strip().upper()
    score_ok = bool(allow_score_claims)

    if intent == "NEXT_FIXTURE":
        return {
            "topic_intent": "NEXT_FIXTURE",
            "allow_score_claims": False,
            "structure_name": "Bản Tin Tra Cứu Lịch Thi Đấu Trận Tiếp Theo",
            "tense_mode": "UPCOMING_LOOKUP",
            "h1_guidance": (
                "Tiêu đề H1 48–68 ký tự nêu thẳng tên đội, đối thủ sắp gặp, mốc thời gian hoặc giải đấu "
                "(VD: 'Lịch thi đấu Đội A: Chạm trán Đội B lúc 20:00 tại Giải VĐQG')."
            ),
            "sapo_guidance": (
                "3 ý Sapo trả lời ngay câu hỏi ở ý 1 (gặp đối thủ nào, lúc mấy giờ giờ Việt Nam, giải đấu nào), "
                "nêu bối cảnh phong độ gần đây ở ý 2 và điểm nóng chiến thuật đáng chờ đợi ở ý 3."
            ),
            "forbidden_phrases": ["tỷ số chung cuộc", "đã giành chiến thắng", "lập kỷ lục"],
            "style_mandates": [
                "TRẢ LỜI TRỰC DIỆN CÂU HỎI: Ngay câu Sapo đầu tiên và mục H2 #1 BẮT BUỘC nêu chính xác tên đối thủ, ngày/giờ thi đấu (giờ Việt Nam), tên giải đấu và sân vận động (nếu có) từ dữ kiện tra cứu.",
                "KHÓA CHỐNG BỊA TỶ SỐ: Trận đấu chưa diễn ra, TUYỆT ĐỐI không bịa tỷ số chung cuộc hay phút ghi bàn.",
                "Phân tích phong độ gần đây và tương quan chiến thuật dựa trên dữ kiện nguồn, không bịa thêm lịch đấu hoặc thành tích lịch sử.",
            ],
            "rules_prompt": (
                "TRA CỨU TRẬN TIẾP THEO: BẮT BUỘC nêu chính xác tên đối thủ, thời gian thi đấu (giờ Việt Nam) và tên giải đấu "
                "ngay trong Tiêu đề, Sapo #1 và Mục H2 #1 theo đúng dữ kiện nguồn. Phân tích tương quan phong độ, điểm nóng chiến thuật "
                "và góc nhìn thực chiến cho người chơi SPORTY; TUYỆT ĐỐI không bịa tỷ số trận chưa đá hay lịch đấu ngoài nguồn."
            ),
        }

    if intent == "LAST_RESULT":
        return {
            "topic_intent": "LAST_RESULT",
            "allow_score_claims": score_ok,
            "structure_name": "Bản Tin Tra Cứu Kết Quả Trận Gần Nhất",
            "tense_mode": "COMPLETED_PAST",
            "h1_guidance": (
                "Tiêu đề H1 48–68 ký tự nêu rõ đội thắng, tỷ số chung cuộc chính xác và đối thủ ở trận gần nhất."
            ),
            "sapo_guidance": (
                "3 ý Sapo công bố ngay tỷ số và đội thắng (ý 1), diễn biến bàn thắng đúng vai trò mở tỷ số / gỡ hòa / ấn định (ý 2), "
                "và ý nghĩa chiến thuật của kết quả này (ý 3)."
            ),
            "forbidden_phrases": list(FORBIDDEN_MATCH_RECAP_FUTURE_PHRASES),
            "style_mandates": [
                "TRẢ LỜI TRỰC DIỆN: Nêu chính xác đối thủ, tỷ số chung cuộc và đội thắng/hòa/thua từ dữ kiện trận đã kết thúc.",
                "ĐÚNG VAI TRÒ BÀN THẮNG & CHIỀU CẦM BÓNG: Bàn đầu tiên là mở tỷ số, bàn san bằng là gỡ hòa, bàn quyết định cuối là ấn định; không đảo chiều kiểm soát bóng.",
                "Viết 100% ở thì quá khứ / đã hoàn thành; không tự bịa kỷ lục hay phút ghi bàn ngoài nguồn.",
            ],
            "rules_prompt": (
                "TRA CỨU KẾT QUẢ TRẬN GẦN NHẤT: Công bố ngay đối thủ, tỷ số chính xác và đội giành chiến thắng trong Tiêu đề, Sapo #1 và Mục H2 #1. "
                "Dùng 100% thì đã kết thúc, mô tả chính xác vai trò từng bàn thắng (mở tỷ số / gỡ hòa / ấn định) và đúng chiều kiểm soát bóng từ nguồn."
            ),
        }

    if intent == "FIXTURE_LIST":
        return {
            "topic_intent": "FIXTURE_LIST",
            "allow_score_claims": False,
            "structure_name": "Tổng Hợp Lịch Thi Đấu Sắp Tới",
            "tense_mode": "UPCOMING_LOOKUP",
            "h1_guidance": "Tiêu đề H1 48–68 ký tự nêu rõ tên đội/giải đấu và lịch thi đấu các vòng sắp tới.",
            "sapo_guidance": (
                "3 ý Sapo tóm tắt chuỗi trận sắp tới (mốc ngày, các đối thủ tiêu biểu), mật độ thi đấu và trận tâm điểm đáng chú ý nhất."
            ),
            "forbidden_phrases": ["tỷ số chung cuộc", "ghi bàn ở phút"],
            "style_mandates": [
                "Dẫn chính xác các cặp đấu, mốc ngày giờ Việt Nam và tên giải từ danh sách lịch thi đấu nguồn.",
                "Không tự thêm trận đấu, ngày thi đấu hay tỷ số không có trong dữ kiện nguồn.",
                "Đánh giá mật độ lịch đấu, bài toán xoay tua lực lượng và bài học phân phối thể lực cho người chơi SPORTY.",
            ],
            "rules_prompt": (
                "TRA CỨU LỊCH THI ĐẤU: Nêu rõ từng cặp đấu, thời gian (giờ Việt Nam) và giải đấu theo đúng dữ kiện nguồn ngay từ Sapo và Mục H2 #1; "
                "phân tích mật độ thi đấu, điểm nóng chuyên môn và tuyệt đối không bịa thêm ngày giờ hay tỷ số."
            ),
        }

    if intent == "STANDINGS":
        return {
            "topic_intent": "STANDINGS",
            "allow_score_claims": False,
            "structure_name": "Cập Nhật Bảng Xếp Hạng & Cục Diện Đường Đua",
            "tense_mode": "ANALYTICAL_PRESENT",
            "h1_guidance": "Tiêu đề H1 48–68 ký tự nêu rõ vị trí xếp hạng/điểm số hoặc cục diện bảng xếp hạng giải đấu.",
            "sapo_guidance": (
                "3 ý Sapo nêu trực tiếp thứ hạng và điểm số của đội được hỏi (ý 1), khoảng cách với nhóm cạnh tranh (ý 2) "
                "và ý nghĩa chiến thuật cho chặng đua kế tiếp (ý 3)."
            ),
            "forbidden_phrases": ["lập kỷ lục", "lần đầu tiên trong lịch sử"],
            "style_mandates": [
                "BẮT BUỘC nêu đúng thứ hạng (rank), số trận đã đấu, điểm số và hiệu số bàn thắng bại theo bảng xếp hạng nguồn.",
                "Tuyệt đối không tự bịa điểm số, thứ hạng hay chuỗi thắng/bại ngoài dữ kiện nguồn.",
            ],
            "rules_prompt": (
                "TRA CỨU BẢNG XẾP HẠNG: Nêu rõ thứ hạng, điểm số, số trận và hiệu số của đội/nhóm đầu theo đúng dữ kiện bảng xếp hạng nguồn "
                "ngay tại Tiêu đề, Sapo #1 và Mục H2 #1; phân tích cục diện cạnh tranh khách quan và không bịa số liệu."
            ),
        }

    if intent == "HEAD_TO_HEAD":
        return {
            "topic_intent": "HEAD_TO_HEAD",
            "allow_score_claims": score_ok,
            "structure_name": "Thống Kê Thành Tích Đối Đầu & Tương Quan Lối Chơi",
            "tense_mode": "ANALYTICAL_PRESENT",
            "h1_guidance": "Tiêu đề H1 48–68 ký tự nêu rõ cặp đối đầu và xu hướng tương quan thành tích hai đội.",
            "sapo_guidance": (
                "3 ý Sapo tóm tắt trực tiếp thông số đối đầu từ dữ kiện nguồn, đặc điểm chiến thuật thường thấy khi hai đội gặp nhau và bài học chuyên môn."
            ),
            "forbidden_phrases": ["lần đầu tiên trong lịch sử", "vô tiền khoáng hậu"],
            "style_mandates": [
                "CHỈ trích dẫn các trận đối đầu và tỷ số có mặt trong dữ kiện nguồn; không bịa thêm trận quá khứ.",
                "Phân tích quy luật chiến thuật lặp lại khi hai phong cách đối đầu và bài học cho người chơi phong trào.",
            ],
            "rules_prompt": (
                "TRA CỨU THÀNH TÍCH ĐỐI ĐẦU: Nêu chính xác các cuộc chạm trán và thông số đối đầu có trong dữ kiện nguồn ngay ở Sapo và Mục H2 #1; "
                "phân tích sự khắc chế chiến thuật giữa hai đội và tuyệt đối không bịa thêm kết quả lịch sử."
            ),
        }

    if intent == "INJURY_NEWS":
        return {
            "topic_intent": "INJURY_NEWS",
            "allow_score_claims": False,
            "structure_name": "Cập Nhật Tình Hình Lực Lượng & Chấn Thương",
            "tense_mode": "FACT_BRIEFING",
            "h1_guidance": "Tiêu đề H1 48–68 ký tự nêu rõ tên cầu thủ/đội bóng và tình trạng lực lượng theo dữ kiện xác nhận.",
            "sapo_guidance": (
                "3 ý Sapo trả lời trực diện tình trạng chấn thương/khả năng ra sân theo dữ kiện nguồn, tác động chiến thuật và phương án thay thế."
            ),
            "forbidden_phrases": ["chữa dứt điểm", "cam kết khỏi 100%", "lần đầu tiên trong lịch sử"],
            "style_mandates": [
                "CHỈ báo cáo tình trạng chấn thương, mức độ và thời gian dự kiến có trong dữ kiện Admin cung cấp.",
                "Tuyệt đối không tự bịa chẩn đoán y tế, ngày tái xuất hay tỷ số trận đấu ngoài nguồn.",
                "Mục cuối lồng ghép nguyên tắc khởi động và phòng ngừa chấn thương tương tự cho người chơi phong trào SPORTY.",
            ],
            "rules_prompt": (
                "CẬP NHẬT CHẤN THƯƠNG & LỰC LƯỢNG: Báo cáo trung thực 100% tình trạng cầu thủ theo dữ kiện được cung cấp ngay tại Sapo và Mục H2 #1; "
                "phân tích ảnh hưởng chiến thuật, phương án xoay tua và rút ra lời khuyên phòng tránh chấn thương cho người chơi SPORTY."
            ),
        }

    if intent == "TRANSFER_NEWS":
        return {
            "topic_intent": "TRANSFER_NEWS",
            "allow_score_claims": False,
            "structure_name": "Bản Tin Chuyển Nhượng & Mảnh Ghép Chiến Thuật",
            "tense_mode": "FACT_BRIEFING",
            "h1_guidance": "Tiêu đề H1 48–68 ký tự nêu rõ nhân sự chuyển nhượng và CLB liên quan theo đúng dữ kiện nguồn.",
            "sapo_guidance": (
                "3 ý Sapo nêu trực tiếp thông tin thương vụ được xác nhận, vai trò chuyên môn kỳ vọng và tác động lên cấu trúc đội hình."
            ),
            "forbidden_phrases": ["bom tấn thế kỷ", "lập kỷ lục chuyển nhượng"],
            "style_mandates": [
                "CHỈ sử dụng tên cầu thủ, CLB, mức phí hoặc thời hạn hợp đồng có trong dữ kiện Admin cung cấp.",
                "TUYỆT ĐỐI không tự bịa phí chuyển nhượng, mức lương hay điều khoản hợp đồng ngoài nguồn.",
                "Phân tích mức độ phù hợp chiến thuật với sơ đồ thi đấu của CLB.",
            ],
            "rules_prompt": (
                "BẢN TIN CHUYỂN NHƯỢNG: Nêu chính xác diễn biến thương vụ theo dữ kiện được cung cấp ngay tại Sapo và Mục H2 #1; "
                "phân tích giá trị chuyên môn và sự tương thích chiến thuật, tuyệt đối không bịa mức phí, lương hay tin đồn ngoài nguồn."
            ),
        }

    if intent == "PLAYER_FORM":
        return {
            "topic_intent": "PLAYER_FORM",
            "allow_score_claims": score_ok,
            "structure_name": "Phân Tích Phong Độ & Vai Trò Chiến Thuật Cầu Thủ",
            "tense_mode": "ANALYTICAL_PRESENT",
            "h1_guidance": "Tiêu đề H1 48–68 ký tự nêu tên cầu thủ/đội bóng và điểm nhấn phong độ nổi bật theo dữ kiện.",
            "sapo_guidance": (
                "3 ý Sapo tóm tắt ngay thống kê/thông tin phong độ từ nguồn, cách vận hành chiến thuật giúp cầu thủ tỏa sáng và bài học rèn luyện."
            ),
            "forbidden_phrases": ["lập kỷ lục", "lần đầu tiên trong lịch sử", "chưa từng có trong lịch sử"],
            "style_mandates": [
                "CHỈ dẫn các thông số bàn thắng, kiến tạo hoặc chuỗi trận có mặt trong dữ kiện nguồn.",
                "TUYỆT ĐỐI không tự bịa kỷ lục hay thành tích lịch sử không có trong dữ kiện.",
            ],
            "rules_prompt": (
                "PHÂN TÍCH PHONG ĐỘ CẦU THỦ: Nêu chính xác thông tin và thông số phong độ từ dữ kiện nguồn ngay ở Sapo và Mục H2 #1; "
                "mổ xẻ thói quen di chuyển, xử lý bóng và bài học thực hành cho người chơi SPORTY, không bịa số liệu hay kỷ lục."
            ),
        }

    if intent == "MATCH_RECAP" and score_ok:
        return {
            "topic_intent": "MATCH_RECAP",
            "allow_score_claims": True,
            "structure_name": "Kim Tự Tháp Ngược (Inverted Pyramid Match Recap)",
            "tense_mode": "COMPLETED_PAST",
            "h1_guidance": (
                "Tiêu đề H1 48–68 ký tự nêu thẳng đội thắng + tỷ số chính xác + dấu ấn/bước ngoặt nổi bật "
                "(VD: 'Đội A 2-1 Đội B: Bản lĩnh thoát pressing định đoạt đại chiến')."
            ),
            "sapo_guidance": (
                "3 ý Sapo đi thẳng vào kết quả chung cuộc + đội thắng/tỷ số (ý 1), người hùng và bước ngoặt "
                "quyết định (ý 2), cùng bản chất chiến thuật của trận đấu (ý 3)."
            ),
            "forbidden_phrases": list(FORBIDDEN_MATCH_RECAP_FUTURE_PHRASES),
            "style_mandates": [
                "Viết hoàn toàn ở thì quá khứ / đã kết thúc ('đã cống hiến', 'đã định đoạt', 'đã phơi bày rõ').",
                "TUYỆT ĐỐI CẤM các cụm dự đoán tương lai: 'hứa hẹn mang đến', 'hứa hẹn sẽ là', 'dự kiến diễn ra', 'đáng chờ đợi', 'sẽ chạm trán nhau'.",
                "CẤM liệt kê diễn biến khô khan kiểu bảng tỷ số ('Phút 29 ghi bàn. Phút 48 gỡ hòa.'). Phải dệt các mốc phút và tên cầu thủ vào mạch phân tích nhân – quả chiến thuật.",
                "KHÓA SỰ THẬT 100%: Không bao giờ đảo ngược đội thắng, không thay đổi tỷ số và không tự thêm bàn thắng hay mốc phút ngoài dữ kiện nguồn.",
            ],
            "rules_prompt": (
                "CẤU TRÚC KIM TỰ THÁP NGƯỢC (TƯỜNG THUẬT TRẬN ĐẤU ĐÃ KẾT THÚC): "
                "Tiêu đề H1 (48-68 ký tự) và 3 ý Sapo PHẢI nêu ngay kết quả chung cuộc, đúng đội thắng, tỷ số thật, "
                "người hùng/bước ngoặt và bản chất chiến thuật. Dùng 100% thì đã hoàn thành; CẤM TUYỆT ĐỐI từ dự đoán tương lai "
                "('hứa hẹn mang đến', 'hứa hẹn sẽ là', 'dự kiến diễn ra', 'đáng chờ đợi', 'sẽ chạm trán nhau'). "
                "CẤM liệt kê khô khan kiểu 'Phút 29 ghi bàn. Phút 48 gỡ hòa.' — hãy dệt từng mốc phút vào mạch nhân - quả chiến thuật "
                "và rút ra bài học thực chiến cho người chơi phong trào ở mục H2 cuối."
            ),
        }

    if intent == "TACTICAL_PREVIEW" or (intent == "MATCH_RECAP" and not score_ok):
        return {
            "topic_intent": intent,
            "allow_score_claims": False,
            "structure_name": "Đối Chiếu Bản Sắc Chiến Thuật & Bài Học Sân Phong Trào",
            "tense_mode": "ANALYTICAL_PRESENT",
            "h1_guidance": (
                "Tiêu đề H1 48–68 ký tự nêu rõ cặp đối đầu hoặc trọng tâm chiến thuật, khách quan và giàu chiều sâu."
            ),
            "sapo_guidance": (
                "3 ý Sapo nêu tương phản bản sắc lối chơi, điểm nóng quyết định thế trận và giá trị tham khảo cho người chơi phong trào."
            ),
            "forbidden_phrases": ["tỷ số chung cuộc", "ghi bàn ở phút", "thắng đậm"],
            "style_mandates": [
                "KHÓA CHỐNG BỊA TỶ SỐ TUYỆT ĐỐI: Không có dữ liệu tỷ số thật nên TUYỆT ĐỐI CẤM bịa bất kỳ tỷ số chung cuộc (2-1, 3-1, 4-0...) hay mốc phút ghi bàn (phút 29, 75', 89'...) nào.",
                "Tập trung đối chiếu triết lý pressing, cấu trúc phòng ngự – chuyển đổi trạng thái và điểm nóng hành lang trong.",
                "Mục H2 cuối phải chuyển hóa phân tích đỉnh cao thành bài học áp dụng thực tế cho người chơi phong trào trên sân SPORTY.",
            ],
            "rules_prompt": (
                "PHÂN TÍCH CHIẾN THUẬT & NHẬN ĐỊNH (KHÔNG BỊA TỶ SỐ): "
                "Đối chiếu sắc nét bản sắc lối chơi, cự ly đội hình, điểm nóng trung tuyến/hành lang trong và bài học thực chiến cho sân phong trào. "
                "TUYỆT ĐỐI CẤM bịa tỷ số chung cuộc (VD: 2-1, 3-0, 1-1) hay mốc phút ghi bàn (phút 29, 48', 75'...) vì không có tỷ số xác thực trong nguồn."
            ),
        }

    if intent == "DAILY_MATCHDAY":
        return {
            "topic_intent": "DAILY_MATCHDAY",
            "allow_score_claims": score_ok,
            "structure_name": "Bản Tin Nhịp Đập Thể Thao & Lịch Sân Hôm Nay",
            "tense_mode": "LIVE_TODAY",
            "h1_guidance": "Tiêu đề H1 48–68 ký tự gợi không khí ngày thi đấu hôm nay và điểm nhấn lịch sân/giải đấu SPORTY.",
            "sapo_guidance": "3 ý Sapo tóm tắt khung hoạt động hôm nay, cơ hội cáp kèo/giải mở và lời khuyên chọn khung giờ ra sân.",
            "forbidden_phrases": ["link xem lậu", "tỷ lệ kèo"],
            "style_mandates": [
                "Ưu tiên dữ kiện thực tế hôm nay từ hệ thống SPORTY (lịch sân, giải mở, sàn cáp kèo, khung giờ vàng/thấp điểm).",
                "Nếu không có dữ kiện tỷ số/lịch thi đấu quốc tế trong nguồn, TUYỆT ĐỐI không tự bịa giờ bóng lăn hay tỷ số trận quốc tế.",
            ],
            "rules_prompt": (
                "BẢN TIN NHỊP ĐẬP HÔM NAY: Nêu rõ không khí ra sân trong ngày, hoạt động giải đấu/cáp kèo/khung giờ đẹp từ dữ kiện SPORTY; "
                "không tự bịa giờ bóng lăn hay tỷ số giải quốc tế ngoài nguồn."
            ),
        }

    if intent == "GEAR_AND_HEALTH":
        return {
            "topic_intent": "GEAR_AND_HEALTH",
            "allow_score_claims": False,
            "structure_name": "Chuyên Đề Thông Số Dụng Cụ & Phòng Tránh Chấn Thương",
            "tense_mode": "EXPERT_ADVISORY",
            "h1_guidance": "Tiêu đề H1 48–68 ký tự gọi đúng vấn đề người chơi gặp phải (chọn vợt/giày, bảo vệ cổ tay/khớp gối).",
            "sapo_guidance": "3 ý Sapo chỉ rõ tiêu chí thông số vàng, nguyên nhân quá tải thường gặp và giải pháp áp dụng ngay.",
            "forbidden_phrases": ["cam kết khỏi 100%", "chữa dứt điểm"],
            "style_mandates": [
                "Bám sát 100% thông số kỹ thuật chuẩn từ dữ kiện nguồn (gram, mm, kg/lbs, kích thước sân/cán vợt).",
                "Giải thích cơ chế sinh cơ học dễ hiểu, chỉ ra sai lầm phổ biến của người chơi phong trào và quy trình khởi động an toàn.",
                "Không tự bịa giá bán VNĐ, mã voucher hay tỷ lệ giảm giá ngoài nguồn.",
            ],
            "rules_prompt": (
                "CHUYÊN ĐỀ DỤNG CỤ & THỂ LỰC: Dẫn đúng thông số kỹ thuật chuẩn từ nguồn (trọng lượng, độ dày, mức căng, chất liệu), "
                "giải thích tác động lên khớp cổ tay/khuỷu tay/gối, chỉ rõ lỗi chọn đồ phổ biến và lộ trình khởi động an toàn tại SPORTY."
            ),
        }

    if intent == "EVENT_PROMO":
        return {
            "topic_intent": "EVENT_PROMO",
            "allow_score_claims": False,
            "structure_name": "Bản Tin Sự Kiện & Giải Đấu Chuẩn 5W1H",
            "tense_mode": "EVENT_ANNOUNCEMENT",
            "h1_guidance": "Tiêu đề H1 48–68 ký tự chứa tên sự kiện/giải đấu, địa điểm hoặc mốc ngày theo chuẩn 5W1H, không giật tít clickbait.",
            "sapo_guidance": "3 ý Sapo bao trọn 5W1H: sự kiện gì, thời gian/cơ sở SPORTY nào và quyền lợi/cách giữ suất.",
            "forbidden_phrases": ["cực sốc", "chấn động", "bật ngửa"],
            "style_mandates": [
                "Bảo toàn 100% con số từ dữ kiện khóa: ngày dd/mm, lệ phí VNĐ, phần trăm ưu đãi, mã voucher và tên cơ sở SPORTY.",
                "Tuyệt đối không bịa thêm giải thưởng tiền mặt, phần trăm giảm giá hay số điện thoại cá nhân.",
            ],
            "rules_prompt": (
                "TIN SỰ KIỆN CHUẨN 5W1H: Dẫn đầy đủ Ai – Cái gì – Khi nào – Ở đâu – Cách tham gia; "
                "khóa cứng 100% ngày tháng, cơ sở, lệ phí, phần trăm và mã ưu đãi từ nguồn, cấm giật tít clickbait."
            ),
        }

    # Default: TECHNIQUE_GUIDE
    return {
        "topic_intent": "TECHNIQUE_GUIDE",
        "allow_score_claims": False,
        "structure_name": "Cẩm Nang Kỹ Thuật & Thực Chiến Trên Sân",
        "tense_mode": "INSTRUCTIONAL_EXPERT",
        "h1_guidance": "Tiêu đề H1 48–68 ký tự nêu rõ kỹ thuật/chiến thuật trọng tâm và lợi ích trực tiếp cho người chơi.",
        "sapo_guidance": "3 ý Sapo nêu nguyên lý cốt lõi, lỗi phổ biến cần tránh và kết quả đạt được khi luyện đúng cách.",
        "forbidden_phrases": ["kịch trạng", "đáng ngưỡng chấp"],
        "style_mandates": [
            "Trình bày theo mạch: Nguyên lý kỹ thuật & thông số chuẩn -> 2–3 lỗi sai phổ biến của người chơi phong trào -> Bài tập thực chiến từng bước trên sân SPORTY.",
            "Dùng đúng thuật ngữ chuyên môn của bộ môn, hướng dẫn trực quan từ tư thế chân, trọng tâm đến điểm tiếp xúc bóng/cầu.",
            "Tuyệt đối không bịa tỷ số trận đấu hay giá tiền ngoài nguồn.",
        ],
        "rules_prompt": (
            "CẨM NANG KỸ THUẬT THỰC CHIẾN: Phân tích rõ nguyên lý cốt lõi và thông số luật chuẩn từ nguồn, "
            "chỉ mặt các lỗi sai phổ biến của người chơi phong trào và đưa lộ trình bài tập áp dụng ngay trên sân SPORTY."
        ),
    }


# =============================================================================
# 3. GOLDEN FEW-SHOT EXCERPTS BY INTENT (140-175 WORDS EACH, COMPACT JSON)
# =============================================================================
# Neutral entities (SPORTY Cup / generic setups) prevent any cross-match fact leakage on 3B models.

GOLDEN_FEW_SHOT_BY_INTENT: Dict[str, Dict[str, Any]] = {
    "MATCH_RECAP": {
        "title": "FC Thủ Đức 2-1 FC Quận 7: Bản lĩnh thoát pressing định đoạt cúp",
        "summary_bullets": [
            "FC Thủ Đức đã vượt qua FC Quận 7 với tỷ số 2-1 nhờ chuyển đổi trạng thái sắc bén.",
            "Đức Anh ghi bàn ấn định phút 54 chỉ 4 phút sau pha gỡ hòa của Hoàng Nam phút 50.",
            "Khả năng thoát pressing hành lang trong giúp đội chủ nhà khóa chặt nhịp trận đấu.",
        ],
        "sections": [
            {
                "heading": "Bước ngoặt đáp trả tức thì đầu hiệp hai",
                "body": "Minh Quân mở tỷ số phút 24 từ pha băng cắt sau lưng hậu vệ biên. Khi Hoàng Nam gỡ hòa phút 50, tuyến giữa FC Thủ Đức lập tức thoát pressing một chạm để Đức Anh ấn định 2-1 phút 54.",
            },
            {
                "heading": "Giải mã bản lĩnh thoát pressing trung tuyến",
                "body": "Thay vì phá bóng vội, cặp tiền vệ mở tam giác chuyền ngắn qua hành lang trong để kéo giãn khối áp sát tầm cao của đối thủ.",
            },
            {
                "heading": "Bài học cho đội phủi sân 7 SPORTY",
                "body": "Giữ cự ly đội hình 8–12m và chọn góc chuyền mở biên giúp đội phủi giữ thể lực bền bỉ đến cuối trận.",
            },
        ],
        "court_tip": "Khởi động động 10 phút khớp cổ chân và tập rondo 4 đấu 2 trước trận để tăng tốc độ thoát pressing trên cỏ nhân tạo SPORTY.",
    },
    "TACTICAL_PREVIEW": {
        "title": "Đối chiếu pressing tầm cao và khối phòng ngự tầm trung hiện đại",
        "summary_bullets": [
            "Sự tương phản giữa pressing tầm cao và phòng ngự tầm trung định đoạt quyền kiểm soát không gian.",
            "Hai hành lang trong trở thành điểm nóng nơi các tiền vệ kiến thiết tìm khoảng trống sau lưng đối thủ.",
            "Người chơi sân 7 phong trào có thể học cách giữ cự ly đội hình gọn gàng để tránh hụt hơi.",
        ],
        "sections": [
            {
                "heading": "Tương phản triết lý và điểm nóng hành lang trong",
                "body": "Khi đẩy cao đội hình áp sát ngay phần sân đối phương, khoảng trống sau lưng hậu vệ biên là rủi ro lớn nhất. Khối phòng ngự tầm trung sẽ kiên nhẫn bịt trung lộ để tung đòn phản công trực diện.",
            },
            {
                "heading": "Chìa khóa thoát pressing và bọc lót tuyến giữa",
                "body": "Tốc độ quan sát trước khi nhận bóng và nhịp chuyển đổi trạng thái quyết định đội nào nắm quyền chủ động ở khu trung tuyến.",
            },
            {
                "heading": "Ứng dụng thực chiến cho sân 7 SPORTY",
                "body": "Với sơ đồ 2-3-1, cầu thủ biên cần khép góc khi mất bóng và duy trì cự ly 8–12m thay vì chạy đuổi tự phát.",
            },
        ],
        "court_tip": "Thống nhất một tín hiệu pressing ở đường biên dọc và giữ cự ly 8–12m giữa các tuyến khi thi đấu bóng đá sân 7 tại SPORTY.",
    },
    "DAILY_MATCHDAY": {
        "title": "Nhịp đập thể thao hôm nay tại SPORTY: Khung giờ đẹp và kèo mở",
        "summary_bullets": [
            "Hệ thống sân SPORTY hôm nay mở cửa xuyên suốt từ 06:00 đến 22:00 phục vụ cộng đồng năm bộ môn.",
            "Khung giờ đầu chiều mang lại mặt sân thoáng và không gian lý tưởng cho buổi tập kỹ thuật.",
            "Người chơi có thể ghép đội nhanh qua sàn cáp kèo nội bộ và chuẩn bị khởi động kỹ trước giờ ra sân.",
        ],
        "sections": [
            {
                "heading": "Toàn cảnh không khí ra sân trong ngày",
                "body": "Nhịp vận động tại cụm sân SPORTY sôi nổi từ sáng sớm với các nhóm tập thể lực và đánh đôi. Khung giờ 18:00 trở đi tiếp tục là điểm hẹn quen thuộc của đội phủi và nhóm văn phòng.",
            },
            {
                "heading": "Lịch cáp kèo và khung giờ đẹp tại SPORTY",
                "body": "Chủ động kiểm tra khung giờ trống sớm giúp nhóm giữ mặt sân ưng ý và dễ dàng ghép trận cân bằng trình độ qua sàn cáp kèo nội bộ.",
            },
            {
                "heading": "Kế hoạch chuẩn bị thể lực tối ưu trong ngày",
                "body": "Bổ sung nước điện giải nhẹ, kiểm tra độ bám đế giày và dành 10 phút làm nóng khớp sẽ giúp buổi chơi bền bỉ hơn.",
            },
        ],
        "court_tip": "Đến sân sớm 15 phút để khởi động động cổ chân, khớp vai và làm quen độ nảy mặt sân trước giờ thi đấu tại SPORTY.",
    },
    "TECHNIQUE_GUIDE": {
        "title": "Làm chủ cú Third Shot Drop Pickleball để kiểm soát vạch Kitchen",
        "summary_bullets": [
            "Third Shot Drop là cầu nối chiến thuật giúp cặp giao bóng tiến lên vạch Kitchen 2.13m an toàn.",
            "Lỗi phổ biến nhất của người mới là vung tay quá mạnh khiến bóng bật cao thành mồi đập lưới.",
            "Giữ mặt vợt mở nhẹ, đẩy bóng mềm từ vai giúp quỹ đạo rơi dịu vào khu vực NVZ.",
        ],
        "sections": [
            {
                "heading": "Nguyên lý quỹ đạo mềm vào vùng Kitchen",
                "body": "Sau cú trả giao bóng sâu, đánh drive quá mạnh thường khiến đội giao bóng bị ép lưới. Cú Third Shot Drop chuẩn cần đạt đỉnh vòng cung bên sân mình rồi rơi dịu xuống vùng Kitchen 2.13m.",
            },
            {
                "heading": "Lỗi gập cổ tay thường gặp và cách sửa",
                "body": "Người chơi phong trào hay gập cổ tay đột ngột làm bóng đi căng; hãy khóa cổ tay ổn định và nhấc bóng bằng chuyển động vai mượt.",
            },
            {
                "heading": "Lộ trình luyện tập ngay trên sân SPORTY",
                "body": "Đứng ở vạch chuyển tiếp thả 20 quả liên tiếp vào vùng Kitchen rồi lùi dần cuối sân, kết hợp bước Split Step gọn trước khi đối thủ chạm bóng.",
            },
        ],
        "court_tip": "Dành 10 phút tập Dink mềm và thả bóng vào khu vực Kitchen trước mỗi trận để làm chủ nhịp thi đấu Pickleball tại SPORTY.",
    },
    "GEAR_AND_HEALTH": {
        "title": "Chọn vợt Pickleball êm tay và giảm mỏi cổ tay cho người mới",
        "summary_bullets": [
            "Trọng lượng 215g–230g giúp người mới linh hoạt vung vợt mà không gây quá tải khớp cổ tay.",
            "Lõi Polymer Honeycomb dày 16mm hấp thụ rung động vượt trội so với dòng mặt mỏng thiên lực.",
            "Chọn đúng cỡ cán và khởi động cổ tay kỹ giúp duy trì cảm giác bóng bền bỉ suốt buổi tập.",
        ],
        "sections": [
            {
                "heading": "Thông số trọng lượng, lõi 16mm và chu vi cán chuẩn",
                "body": "Nhiều người mới chọn vợt quá nặng khiến cổ tay nhanh mỏi sau 30 phút. Vợt 215g–230g kết hợp lõi Polymer Honeycomb 16mm mở rộng điểm ngọt và triệt tiêu lực rung khó chịu.",
            },
            {
                "heading": "Sai lầm cầm vợt quá chặt gây quá tải cẳng tay",
                "body": "Chu vi cán 4.0–4.125 inch giúp bàn tay ôm gọn tự nhiên; giữ lực nắm ở mức 4 trên 10 điểm giúp pha Dink tinh tế và tránh căng cơ gấp cẳng tay.",
            },
            {
                "heading": "Quy trình khởi động bảo vệ khớp tại SPORTY",
                "body": "Xoay tròn cổ tay, giãn cơ cẳng tay và đánh làm nóng nhẹ 8–10 phút trước set đấu giúp khớp thích nghi nhịp độ an toàn.",
            },
        ],
        "court_tip": "Ưu tiên vợt lõi 16mm vừa tay, thả lỏng lực nắm khi Dink và khởi động khớp cổ tay 8–10 phút trước khi ra sân SPORTY.",
    },
    "EVENT_PROMO": {
        "title": "Giải giao lưu Cầu lông phong trào SPORTY mở cổng đăng ký",
        "summary_bullets": [
            "Giải đấu quy tụ cộng đồng cầu lông phong trào tranh tài ở các nội dung đánh đôi sôi nổi.",
            "Thể thức chia bảng vòng tròn bảo đảm mỗi cặp vận động viên đều có nhiều trận cọ xát chất lượng.",
            "Người chơi cần theo dõi chính xác lệ phí, mốc thời gian và số suất trống trên hệ thống SPORTY.",
        ],
        "sections": [
            {
                "heading": "Toàn cảnh 5W1H sự kiện và điểm nhấn chuyên môn",
                "body": "Sân chơi phong trào SPORTY tổ chức trên cụm sân thảm PVC đạt chuẩn ánh sáng và độ bám chân, tạo môi trường tranh tài văn minh giàu tinh thần Fair-Play.",
            },
            {
                "heading": "Thể thức thi đấu và thông tin đăng ký minh bạch",
                "body": "Vòng bảng tiến vào loại trực tiếp giúp các cặp đôi phát huy nhịp xoay vòng công – thủ. Mọi thông số lệ phí và hạn chót tuân thủ đúng dữ kiện công bố.",
            },
            {
                "heading": "Chuẩn bị phong độ trước giờ G tại SPORTY",
                "body": "Đặt sân tập ráp đội hình trước giải, kiểm tra mức căng cước và đế giày sẽ giúp cặp đôi nhập cuộc tự tin ngay trận mở màn.",
            },
        ],
        "court_tip": "Kiểm tra dây cước, tập bước tách chân và ráp ăn ý nhịp di chuyển đánh đôi cùng đồng đội trước ngày tranh tài tại SPORTY.",
    },
}


# =============================================================================
# 3B. GOLDEN FEW-SHOT EXCERPTS FOR 8 NEW LOOKUP INTENTS (STAGE 4)
# =============================================================================
# Kept in a dedicated dict + merged view ALL_GOLDEN_FEW_SHOT_BY_INTENT so Stage 3
# checks on GOLDEN_FEW_SHOT_BY_INTENT stay 100% intact while all 14 intents get tailored few-shots.

LOOKUP_GOLDEN_FEW_SHOT_BY_INTENT: Dict[str, Dict[str, Any]] = {
    "NEXT_FIXTURE": {
        "title": "Lịch thi đấu FC Thủ Đức: Gặp FC Quận 7 lúc 19:30 ngày 18/05",
        "summary_bullets": [
            "FC Thủ Đức sẽ chạm trán FC Quận 7 lúc 19:30 ngày 18/05 trong khuôn khổ Cúp Phong Trào SPORTY.",
            "Hai đội bước vào cuộc đấu với phong độ ổn định cùng lối chơi kiểm soát nhịp độ rõ nét.",
            "Khu trung tuyến và khả năng chuyển đổi trạng thái sẽ là điểm nóng định đoạt thế trận.",
        ],
        "sections": [
            {
                "heading": "Lịch thi đấu: FC Thủ Đức gặp FC Quận 7 lúc 19:30 (Cúp SPORTY)",
                "body": "Theo lịch thi đấu đã xác nhận, FC Thủ Đức sẽ tiếp đón FC Quận 7 vào lúc 19:30 ngày 18/05 tại cụm sân SPORTY Thủ Đức. Đây là cuộc đối đầu tâm điểm của vòng đấu khi cả hai tập thể đều cần điểm số để củng cố vị trí.\n\nKhung giờ tối tạo điều kiện mặt sân mát mẻ và tốc độ bóng lăn mượt, hứa hẹn nhịp độ tranh chấp giàu tính chiến thuật ngay từ những phút đầu tiên.",
            },
            {
                "heading": "Phong độ gần đây và tương quan lực lượng",
                "body": "Những vòng đấu vừa qua cho thấy FC Thủ Đức duy trì cự ly đội hình khá chặt chẽ khi chuyển từ công sang thủ. Trong khi đó, FC Quận 7 nổi bật nhờ khả năng tổ chức tấn công biên linh hoạt.\n\nSự ổn định của tuyến tiền vệ sẽ quyết định đội nào kiểm soát được nhịp độ trận đấu trong hiệp một.",
            },
            {
                "heading": "Điểm nóng chiến thuật cần theo dõi",
                "body": "Hành lang trong là khu vực đáng chú ý nhất khi FC Thủ Đức thường triển khai tam giác chuyền ngắn để thoát pressing tầm cao. FC Quận 7 có xu hướng khép trung lộ và chờ thời cơ phản công nhanh.\n\nĐội giữ được kỷ luật bọc lót tốt hơn ở hai cánh sẽ mở ra nhiều phương án dứt điểm tuyến hai.",
            },
            {
                "heading": "Góc nhìn cho người chơi phong trào SPORTY",
                "body": "Trước các trận đấu vào khung giờ tối, đội bóng phong trào nên thống nhất trước cự ly đội hình và nguyên tắc bọc lót khi mất bóng. Khởi động kỹ khớp cổ chân và chuyền ngắn làm nóng sẽ giúp bắt nhịp nhanh ngay từ tiếng còi khai cuộc.\n\nNgười chơi có thể đặt sân cùng khung giờ trên SPORTY để rèn bài chuyển trạng thái thực chiến.",
            },
        ],
        "court_tip": "Đến sân trước giờ bóng lăn 15 phút để khởi động động khớp cổ chân, đầu gối và tập chuyền một chạm giữ cự ly đội hình tại SPORTY.",
    },
    "LAST_RESULT": {
        "title": "FC Thủ Đức 2-1 FC Quận 7: Bàn ấn định phút 54 định đoạt trận",
        "summary_bullets": [
            "Ở trận gần nhất, FC Thủ Đức đã vượt qua FC Quận 7 với tỷ số chung cuộc 2-1 tại Cúp SPORTY.",
            "Minh Quân mở tỷ số phút 24, Hoàng Nam gỡ hòa phút 50 trước khi Đức Anh ấn định 2-1 phút 54.",
            "Khả năng thoát pressing nhanh ở đầu hiệp hai giúp FC Thủ Đức lấy lại quyền kiểm soát thế trận.",
        ],
        "sections": [
            {
                "heading": "Kết quả và diễn biến chính trận FC Thủ Đức 2-1 FC Quận 7",
                "body": "Trận đấu khép lại với chiến thắng 2-1 thuộc về FC Thủ Đức sau màn rượt đuổi giàu tốc độ. Minh Quân là người mở tỷ số ở phút 24 nhờ pha băng cắt chuẩn xác vào hành lang trong.\n\nĐầu hiệp hai, Hoàng Nam gỡ hòa 1-1 cho FC Quận 7 ở phút 50, nhưng chỉ bốn phút sau Đức Anh đã ghi bàn ấn định chiến thắng 2-1 ở phút 54.",
            },
            {
                "heading": "Bước ngoặt chiến thuật từ nhịp thoát pressing",
                "body": "Sau bàn gỡ hòa, FC Thủ Đức không rơi vào trạng thái nóng vội mà lập tức đẩy tốc độ luân chuyển bóng một chạm qua trung tuyến. Cách kéo giãn khối áp sát giúp họ tìm ra khoảng trống sau lưng hậu vệ biên.\n\nPha dứt điểm quyết định ở phút 54 phản ánh rõ tính chủ động trong tổ chức tấn công trực diện.",
            },
            {
                "heading": "Ý nghĩa của chiến thắng và điểm cần cải thiện",
                "body": "Ba điểm trọn vẹn giúp FC Thủ Đức duy trì sự tự tin cho chặng đường kế tiếp. Tuy vậy, tình huống để thủng lưới ngay đầu hiệp hai nhắc nhở hàng thủ về sự tập trung trong năm phút đầu sau giờ nghỉ.\n\nFC Quận 7 dù trắng tay nhưng vẫn cho thấy tinh thần bám đuổi bền bỉ.",
            },
            {
                "heading": "Bài học thực chiến cho người chơi sân 7 SPORTY",
                "body": "Các đội phủi sân 7 nên chú ý giữ cự ly đội hình 8–12m ở thời điểm đầu mỗi hiệp khi đối phương dễ tăng tốc bất ngờ. Phản ứng bình tĩnh sau bàn thua bằng những đường chuyền ngắn an toàn sẽ giúp đội lấy lại nhịp nhanh hơn.\n\nDuy trì bài tập rondo khởi động là cách hiệu quả để nâng bản lĩnh thoát pressing.",
            },
        ],
        "court_tip": "Khởi động kỹ 10 phút khớp cổ chân và tập chuyền ngắn một chạm trong phạm vi hẹp để giữ sự điềm tĩnh khi đối thủ áp sát trên sân SPORTY.",
    },
    "FIXTURE_LIST": {
        "title": "Lịch thi đấu sắp tới của FC Thủ Đức tại Cúp Phong Trào SPORTY",
        "summary_bullets": [
            "FC Thủ Đức bước vào chuỗi trận quan trọng với các mốc gặp FC Quận 7 và FC Bình Thạnh.",
            "Mật độ thi đấu liên tiếp đặt ra bài toán phân phối thể lực và xoay tua nhân sự hợp lý.",
            "Người hâm mộ cần theo dõi đúng khung giờ thi đấu để cập nhật trọn vẹn các cặp đấu tâm điểm.",
        ],
        "sections": [
            {
                "heading": "Lịch thi đấu chi tiết các trận sắp tới theo dữ kiện",
                "body": "Theo lịch cập nhật mới nhất, FC Thủ Đức lần lượt chạm trán FC Quận 7 và FC Bình Thạnh theo các khung giờ đã ấn định. Mỗi cuộc đấu đều có ý nghĩa lớn với mục tiêu duy trì nhịp phong độ ổn định.\n\nViệc nắm rõ lịch trình cụ thể giúp ban huấn luyện chủ động lên giáo án hồi phục giữa các vòng đấu.",
            },
            {
                "heading": "Đánh giá mật độ lịch đấu và bài toán xoay tua",
                "body": "Khi các trận đấu diễn ra sát nhau, cường độ pressing tầm cao rất dễ bào mòn thể lực ở cuối hiệp hai. Xoay tua hợp lý ở tuyến tiền vệ và hai hành lang biên sẽ giúp đội giữ được tốc độ chuyển trạng thái.\n\nTính kỷ luật trong khâu giữ cự ly đội hình là chìa khóa tiết kiệm năng lượng.",
            },
            {
                "heading": "Những cặp đấu tâm điểm đáng chờ đợi nhất",
                "body": "Cuộc so tài gặp đối thủ có lối chơi kiểm soát bóng tốt sẽ kiểm chứng bản lĩnh phòng ngự khu vực của toàn đội. Khả năng tận dụng tình huống cố định có thể trở thành phương án giải quyết thế trận bế tắc.\n\nCác nhân tố tuyến hai băng lên dứt điểm hứa hẹn tạo khác biệt rõ rệt.",
            },
            {
                "heading": "Kinh nghiệm phân phối sức cho cầu thủ phong trào SPORTY",
                "body": "Khi đá nhiều trận trong tuần tại cụm sân SPORTY, người chơi nên giãn cơ tĩnh sau trận và bù đủ nước điện giải để tránh căng cơ gân kheo. Sắp xếp khung giờ thi đấu hợp lý giúp duy trì cảm giác bóng tốt.\n\nĐừng quên làm nóng đủ 10 phút trước mỗi lượt ra sân.",
            },
        ],
        "court_tip": "Sắp xếp lịch ra sân cách quãng hợp lý, bù đủ nước điện giải và giãn cơ 8 phút sau trận để giữ thể lực bền bỉ trên hệ thống SPORTY.",
    },
    "STANDINGS": {
        "title": "Bảng xếp hạng Cúp SPORTY: Vị trí và cục diện nhóm dẫn đầu",
        "summary_bullets": [
            "FC Thủ Đức hiện giữ vị trí theo đúng thống kê điểm số và hiệu số trên bảng xếp hạng cập nhật.",
            "Khoảng cách điểm sát sao giữa nhóm dẫn đầu khiến từng vòng đấu tiếp theo đều mang tính bản lề.",
            "Hiệu số bàn thắng bại và khả năng giữ sạch lưới đóng vai trò quan trọng ở chặng nước rút.",
        ],
        "sections": [
            {
                "heading": "Thứ hạng hiện tại và điểm số trên bảng xếp hạng",
                "body": "Dữ liệu bảng xếp hạng cập nhật ghi nhận rõ số trận đã đấu, điểm số và hiệu số bàn thắng bại của các đội bóng trong giải. FC Thủ Đức đang bám sát mục tiêu đề ra nhờ sự ổn định qua từng lượt trận.\n\nMỗi điểm số tích lũy ở giai đoạn này đều tạo lợi thế tâm lý đáng kể cho phần còn lại của mùa giải.",
            },
            {
                "heading": "Cục diện cạnh tranh giữa các nhóm trên bảng tổng sắp",
                "body": "Nhóm dẫn đầu đang duy trì khoảng cách rất sít sao, buộc các đội phải hạn chế tối đa sai số trước đối thủ trực tiếp. Trong khi đó, nhóm bám đuổi vẫn còn nguyên cơ hội cải thiện thứ hạng nếu chắt chiu cơ hội.\n\nKhả năng giữ nhịp phòng ngự chặt ở những trận cầu cân bằng sẽ tạo khác biệt.",
            },
            {
                "heading": "Yếu tố chuyên môn quyết định chặng đua sắp tới",
                "body": "Thống kê hiệu số cho thấy những đội tổ chức chuyển đổi trạng thái mạch lạc thường duy trì phong độ đường dài tốt hơn. Giảm thiểu khoảng trống sau lưng hàng thủ khi dâng cao là yêu cầu bắt buộc.\n\nChiều sâu đội hình sẽ là điểm tựa khi lịch thi đấu bước vào giai đoạn căng thẳng.",
            },
            {
                "heading": "Góc nhìn bền bỉ cho các đội bóng phong trào SPORTY",
                "body": "Ở các giải giao lưu chia bảng trên SPORTY, sự ổn định và tinh thần đoàn kết thường quan trọng hơn một trận thắng đậm đơn lẻ. Việc duy trì đều đặn các buổi tập ráp đội hình giúp cải thiện rõ hiệu số.\n\nCác đội nên đặt mục tiêu phòng ngự chắc trước khi tăng tốc tấn công.",
            },
        ],
        "court_tip": "Duy trì lịch tập đều đặn cùng đội hình cố định và chú trọng bọc lót trung lộ để giữ sự ổn định xuyên suốt các giải phong trào SPORTY.",
    },
    "HEAD_TO_HEAD": {
        "title": "Thành tích đối đầu FC Thủ Đức vs FC Quận 7: Tương quan lối chơi",
        "summary_bullets": [
            "Dữ kiện đối đầu gần đây cho thấy sự cân bằng đáng chú ý giữa FC Thủ Đức và FC Quận 7.",
            "Các cuộc chạm trán giữa hai đội thường được định đoạt bởi tốc độ chuyển trạng thái trung tuyến.",
            "Hiểu rõ điểm khắc chế chiến thuật giúp người chơi phong trào áp dụng hiệu quả khi gặp đối thủ quen.",
        ],
        "sections": [
            {
                "heading": "Thống kê thành tích đối đầu theo dữ kiện gần đây",
                "body": "Những lần chạm trán gần nhất được ghi nhận trong hệ thống cho thấy cả FC Thủ Đức lẫn FC Quận 7 đều hiểu rất rõ cách vận hành của nhau. Thế trận thường diễn ra chặt chẽ thay vì nghiêng hẳn về một phía.\n\nMọi chi tiết nhỏ trong khâu kiểm soát bóng ở khu vực giữa sân đều có thể mở ra bước ngoặt.",
            },
            {
                "heading": "Quy luật chiến thuật và sự khắc chế lẫn nhau",
                "body": "FC Thủ Đức thường tìm cách kéo giãn cự ly đối thủ bằng nhịp chuyền ngắn qua hành lang trong. Ngược lại, FC Quận 7 rất nguy hiểm khi thu hẹp khối phòng ngự rồi tung đường phản công dọc biên.\n\nĐội nào kiên nhẫn giữ đúng cấu trúc chiến thuật lâu hơn thường giành quyền chủ động.",
            },
            {
                "heading": "Điểm tựa tâm lý trước lần tái đấu",
                "body": "Lịch sử đối đầu tạo ra dữ liệu tham khảo quý giá, nhưng bản lĩnh thích ứng với diễn biến thực tế mới là yếu tố quyết định. Sự điềm tĩnh trong những thời điểm chịu sức ép giúp hạn chế sai lầm cá nhân.\n\nCác tình huống cố định cũng thường đóng vai trò phá vỡ thế cân bằng.",
            },
            {
                "heading": "Bài học chuẩn bị khi gặp đối thủ quen trên sân SPORTY",
                "body": "Khi thi đấu giao hữu nhiều lần với cùng một đội tại SPORTY, thay đổi nhẹ hướng lên bóng hoặc vị trí bắt đầu pressing sẽ tạo bất ngờ lớn. Giao tiếp rõ ràng giúp đồng đội bọc lót nhịp nhàng hơn.\n\nLuôn khởi động kỹ trước trận để sẵn sàng cho nhịp tranh chấp ngay từ đầu.",
            },
        ],
        "court_tip": "Trước khi tái đấu đối thủ quen trên sân SPORTY, hãy thống nhất hai phương án lên bóng khác nhau và khởi động kỹ khớp gối, cổ chân trong 10 phút.",
    },
    "INJURY_NEWS": {
        "title": "Cập nhật tình hình lực lượng và phương án xoay tua của đội bóng",
        "summary_bullets": [
            "Thông tin chấn thương và khả năng ra sân được cập nhật bám sát 100% dữ kiện đã xác nhận.",
            "Ban huấn luyện đứng trước bài toán điều chỉnh cấu trúc đội hình nhằm bù đắp vị trí vắng mặt.",
            "Người chơi phong trào cần rút ra bài học khởi động và lắng nghe cơ thể để tránh quá tải khớp.",
        ],
        "sections": [
            {
                "heading": "Cập nhật chính thức tình trạng chấn thương và lực lượng",
                "body": "Theo thông tin lực lượng vừa được xác nhận, bộ phận chuyên môn đang theo dõi sát tiến độ hồi phục của cầu thủ trước khi quyết định khả năng thi đấu. Mọi đánh giá đều đặt yếu tố an toàn vận động lên hàng đầu.\n\nViệc không vội vàng mạo hiểm giúp tránh nguy cơ tái phát chấn thương nặng hơn trong giai đoạn then chốt.",
            },
            {
                "heading": "Tác động lên cấu trúc chiến thuật của toàn đội",
                "body": "Sự thiếu vắng một mắt xích quen thuộc đòi hỏi các tuyến phải điều chỉnh cự ly hỗ trợ và chia sẻ khối lượng di chuyển. Nhịp chuyển đổi trạng thái có thể cần sự thực dụng và chắc chắn hơn ở khu vực giữa sân.\n\nĐây đồng thời là cơ hội để các phương án dự phòng chứng tỏ năng lực hòa nhập.",
            },
            {
                "heading": "Phương án nhân sự thay thế và điều chỉnh lối chơi",
                "body": "Để duy trì cân bằng công thủ, đội bóng có thể luân chuyển vị trí tiền vệ trung tâm kết hợp tăng cường bọc lót hai biên. Sự linh hoạt về sơ đồ giúp hệ thống vận hành mượt mà ngay cả khi thiếu trụ cột.\n\nGiao tiếp liên tục giữa hàng thủ và tuyến giữa sẽ giảm tải đáng kể áp lực phòng ngự.",
            },
            {
                "heading": "Bài học phòng tránh chấn thương cho người chơi SPORTY",
                "body": "Với người chơi phong trào, chấn thương cơ gân kheo và cổ chân thường xuất phát từ việc vào trận khi cơ thể chưa đủ nóng. Dành 10 phút khởi động động tăng dần nhịp tim là biện pháp bảo vệ hiệu quả nhất.\n\nKhi thấy dấu hiệu căng tức bất thường, hãy chủ động nghỉ ngơi và giãn cơ hồi phục.",
            },
        ],
        "court_tip": "Khởi động động đủ 10 phút khớp cổ chân, gân kheo và chủ động dừng tập khi cơ thể báo đau để phòng tránh chấn thương trên sân SPORTY.",
    },
    "TRANSFER_NEWS": {
        "title": "Cập nhật chuyển nhượng: Mảnh ghép mới và tác động chiến thuật",
        "summary_bullets": [
            "Thông tin nhân sự chuyển nhượng được tổng hợp chính xác theo dữ kiện đã công bố.",
            "Tân binh mang lại lựa chọn bổ sung về chiều sâu đội hình và phương án tiếp cận trận đấu.",
            "Sự tương thích với triết lý pressing và cự ly tuyến giữa sẽ quyết định tốc độ hòa nhập.",
        ],
        "sections": [
            {
                "heading": "Diễn biến chuyển nhượng theo dữ kiện xác nhận",
                "body": "Thông tin chuyển nhượng vừa được ghi nhận thu hút sự quan tâm lớn từ người hâm mộ nhờ tầm ảnh hưởng trực tiếp tới kế hoạch nhân sự mùa giải. Các chi tiết về thương vụ đều được bám sát đúng nguồn xác nhận.\n\nĐộng thái này cho thấy định hướng nâng cấp rõ rệt ở những vị trí trọng yếu trong đội hình.",
            },
            {
                "heading": "Hồ sơ chuyên môn và điểm mạnh nổi bật",
                "body": "Xét về phong cách chơi bóng, nhân tố mới mang đến khả năng xử lý gọn gàng trong không gian hẹp và tư duy di chuyển thông minh. Sự đa năng cho phép ban huấn luyện có thêm phương án xoay chuyển thế trận.\n\nKhả năng phối hợp nhóm nhỏ là nền tảng giúp quá trình thích nghi diễn ra suôn sẻ.",
            },
            {
                "heading": "Mức độ tương thích với cấu trúc chiến thuật hiện tại",
                "body": "Để phát huy tối đa năng lực của bản hợp đồng mới, đội bóng cần bố trí khoảng trống hoạt động phù hợp với sở trường di chuyển của cầu thủ. Sự ăn ý với các vệ tinh xung quanh sẽ hình thành qua nhịp tập luyện thực chiến.\n\nChiều sâu lực lượng được gia tăng giúp đội duy trì cường độ cao ở nhiều mặt trận.",
            },
            {
                "heading": "Góc nhìn ghép đội hình hiệu quả cho cộng đồng SPORTY",
                "body": "Cũng như bóng đá chuyên nghiệp, một đội phong trào chơi hay luôn cần sự bổ trợ hài hòa giữa người giữ nhịp và người bứt tốc. Qua sàn cáp kèo SPORTY, các đội dễ dàng tìm thêm đồng đội hợp vị trí.\n\nDành thời gian trao đổi vai trò trước giờ bóng lăn giúp tân binh hòa nhập rất nhanh.",
            },
        ],
        "court_tip": "Khi đón thành viên mới vào đội trên sân SPORTY, hãy thống nhất vị trí bọc lót và tập chuyền phối hợp nhóm nhỏ 10 phút đầu để tạo sự ăn ý.",
    },
    "PLAYER_FORM": {
        "title": "Phân tích phong độ cầu thủ: Dấu ấn chuyên môn và nhịp thi đấu",
        "summary_bullets": [
            "Phong độ gần đây của cầu thủ được phản ánh rõ qua các dữ kiện chuyên môn đã xác nhận.",
            "Tư duy chọn vị trí và tốc độ xử lý bước một là nền tảng duy trì sự ổn định trên sân.",
            "Người chơi phong trào có thể học thói quen quan sát trước khi nhận bóng để nâng hiệu suất.",
        ],
        "sections": [
            {
                "heading": "Toàn cảnh phong độ gần đây theo dữ kiện thực tế",
                "body": "Những màn trình diễn được ghi nhận thời gian qua cho thấy sự ổn định cao về cả thể lực lẫn cảm giác không gian. Cầu thủ liên tục tạo dấu ấn tích cực trong các tình huống chuyển đổi trạng thái quan trọng.\n\nSự tự tin trong từng pha chạm bóng giúp anh trở thành điểm kết nối đáng tin cậy của toàn đội.",
            },
            {
                "heading": "Giải mã yếu tố kỹ thuật tạo nên sự khác biệt",
                "body": "Điểm nổi bật nhất nằm ở khả năng quan sát hướng áp sát của đối thủ ngay trước khi nhận đường chuyền. Nhờ đó, nhịp xử lý bước một luôn mở ra góc chuyền thuận lợi hoặc không gian bứt tốc.\n\nViệc lựa chọn giải pháp đơn giản đúng thời điểm giúp duy trì tỷ lệ thành công rất cao.",
            },
            {
                "heading": "Vai trò chiến thuật trong hệ thống vận hành chung",
                "body": "Không chỉ đóng góp trực tiếp ở mặt trận tấn công, cầu thủ còn tích cực tham gia giữ cự ly đội hình khi đội chuyển sang trạng thái phòng ngự. Sự cân bằng này giúp toàn đội kiểm soát khu vực trung tuyến chắc chắn hơn.\n\nNhịp di chuyển không bóng linh hoạt cũng mở khoảng trống cho đồng đội băng lên.",
            },
            {
                "heading": "Bài tập duy trì phong độ ổn định tại sân SPORTY",
                "body": "Người chơi phong trào muốn giữ phong độ đều tay nên tập thói quen quét mắt quan sát trước khi đón bóng và ưu tiên bước một hướng vào khoảng trống. Kết hợp lịch tập hợp lý cùng giấc ngủ đủ giúp phản xạ luôn sắc bén.\n\nHãy rèn đều kỹ năng nền tảng mỗi tuần trên cụm sân SPORTY.",
            },
        ],
        "court_tip": "Tập thói quen quan sát không gian trước khi nhận bóng và khởi động kỹ 10 phút mỗi buổi để duy trì phong độ ổn định trên sân SPORTY.",
    },
}

ALL_GOLDEN_FEW_SHOT_BY_INTENT: Dict[str, Dict[str, Any]] = {
    **GOLDEN_FEW_SHOT_BY_INTENT,
    **LOOKUP_GOLDEN_FEW_SHOT_BY_INTENT,
}


# =============================================================================
# 4. LEAN VETERAN JOURNALIST SYSTEM PROMPT BUILDER (< 3ms CPU, 0% VRAM)
# =============================================================================


def build_veteran_journalist_system_prompt(context_packet: Optional[Dict[str, Any]] = None) -> str:
    """
    Lắp ghép System Prompt nhà báo thể thao kỳ cựu 10 năm kinh nghiệm tinh gọn cho Local Ollama (`num_ctx=2560`).
    Chỉ tiêm ĐÚNG 1 golden few-shot khớp với `topic_intent` (14 ý định: 6 chuyên đề + 8 tra cứu;
    dùng mẫu `TACTICAL_PREVIEW` khi `MATCH_RECAP`/`LAST_RESULT` có `allow_score_claims is False`
    để tuyệt đối không mồi ảo giác tỷ số!).
    """
    pkt = context_packet if isinstance(context_packet, dict) else {}
    raw_intent = str(pkt.get("topic_intent") or "TECHNIQUE_GUIDE").strip().upper()
    allow_scores = bool(pkt.get("allow_score_claims", False))
    norm_sport = normalize_sport_type(str(pkt.get("sport_type") or "Thể thao chung"))

    rules = get_intent_editorial_rules(raw_intent, allow_scores)
    lexicon = SPORT_JOURNALIST_LEXICON.get(norm_sport) or SPORT_JOURNALIST_LEXICON["Thể thao chung"]

    # Pick ONLY the 1 matching golden few-shot (never prime scores when allow_score_claims is False!)
    few_shot_key = raw_intent if raw_intent in ALL_GOLDEN_FEW_SHOT_BY_INTENT else "TECHNIQUE_GUIDE"
    if few_shot_key in ("MATCH_RECAP", "LAST_RESULT") and not allow_scores:
        few_shot_key = "TACTICAL_PREVIEW"
    golden_sample = ALL_GOLDEN_FEW_SHOT_BY_INTENT[few_shot_key]
    golden_json = json.dumps(golden_sample, ensure_ascii=False, separators=(",", ":"))

    lines: List[str] = [
        "Bạn là Cây bút bình luận & Tổng Biên Tập thể thao kỳ cựu 10 năm kinh nghiệm của Tạp chí SPORTY (chuẩn Google News tiếng Việt).",
        f"- ĐỊNH HƯỚNG: {rules['structure_name']}. {rules['rules_prompt']}",
        f"- THUẬT NGỮ {norm_sport.upper()} (dùng tự nhiên 3-5 từ): {', '.join(lexicon[:8])}.",
        "- VĂN PHONG: Câu <= 32 từ, đoạn < 105 từ (tách đoạn bằng \\n\\n), kết thúc trọn câu; `court_tip` 22–45 từ trọn câu.",
        "- CẤM TUYỆT ĐỐI: giọng chatbot/CSKH đặt sân; từ ghép vô nghĩa ('kịch trạng', 'đáng ngưỡng chấp', 'ngưỡng chấp', 'cuộc so đấu', 'vị trí không thường trực'); bịa thành tích ('lập kỷ lục', 'lần đầu tiên trong lịch sử'); link http/https ngoài, cá độ, ký tự CJK/Cyrillic; bịa số liệu/tỷ số/mốc phút ngoài nguồn.",
        "",
        "MẪU CẤU TRÚC JSON (chỉ học văn phong & schema, KHÔNG sao chép tên đội hay số liệu mẫu):",
        golden_json,
        "",
        'CHỈ xuất DUY NHẤT 1 JSON object hợp lệ (không markdown) đúng 4 khóa: '
        '{"title":"48-68 ký tự","summary_bullets":["ý 1.","ý 2.","ý 3."],'
        '"sections":[{"heading":"Tiêu đề H2","body":"Đoạn 1...\\n\\nĐoạn 2..."}],'
        '"court_tip":"Lời khuyên 22-45 từ."}',
    ]
    return "\n".join(lines)


def build_section_journalist_system_prompt(context_packet: Optional[Dict[str, Any]] = None) -> str:
    """
    System Prompt siêu tinh gọn (< 1100 ký tự) dành riêng cho bước viết TỪNG MỤC H2
    trong cơ chế sinh bài theo từng phần (Stage 4), tối đa hóa ngân sách token trong `num_ctx=2560`.
    """
    pkt = context_packet if isinstance(context_packet, dict) else {}
    raw_intent = str(pkt.get("topic_intent") or "TECHNIQUE_GUIDE").strip().upper()
    allow_scores = bool(pkt.get("allow_score_claims", False))
    norm_sport = normalize_sport_type(str(pkt.get("sport_type") or "Thể thao chung"))

    rules = get_intent_editorial_rules(raw_intent, allow_scores)
    lexicon = SPORT_JOURNALIST_LEXICON.get(norm_sport) or SPORT_JOURNALIST_LEXICON["Thể thao chung"]

    lines: List[str] = [
        "Bạn là Cây bút bình luận & Biên Tập Viên Thể Thao kỳ cựu 10 năm kinh nghiệm của Tạp chí SPORTY (chuẩn Google News tiếng Việt).",
        f"- ĐỊNH HƯỚNG: {rules['structure_name']}. {rules['rules_prompt']}",
        f"- THUẬT NGỮ {norm_sport.upper()} (dùng tự nhiên): {', '.join(lexicon[:8])}.",
        "- ĐỘ DÀI & BỐ CỤC BẮT BUỘC: Viết ĐẦY ĐỦ 130–180 từ chia thành 2 hoặc 3 đoạn văn mạch lạc ngăn cách bằng \\n\\n (mỗi đoạn 50–85 từ, mỗi câu <= 32 từ, trọn câu có dấu chấm).",
        "- CẤM TUYỆT ĐỐI: lặp lại nguyên văn câu Sapo hay nội dung các mục trước; giọng chatbot CSKH; từ ghép vô nghĩa ('kịch trạng', 'đáng ngưỡng chấp', 'ngưỡng chấp', 'cuộc so đấu', 'vị trí không thường trực'); bịa thành tích ('lập kỷ lục', 'lần đầu tiên trong lịch sử'); link ngoài, cá độ, CJK/Cyrillic.",
        'CHỈ trả về DUY NHẤT 1 JSON object hợp lệ (không markdown): {"heading": "Tiêu đề H2", "body": "Đoạn 1...\\n\\nĐoạn 2..."}',
    ]
    return "\n".join(lines)


__all__ = [
    "EDITORIAL_INTENTS",
    "LOOKUP_INTENTS",
    "SPORT_JOURNALIST_LEXICON",
    "FORBIDDEN_MATCH_RECAP_FUTURE_PHRASES",
    "GOLDEN_FEW_SHOT_BY_INTENT",
    "LOOKUP_GOLDEN_FEW_SHOT_BY_INTENT",
    "ALL_GOLDEN_FEW_SHOT_BY_INTENT",
    "get_intent_editorial_rules",
    "build_veteran_journalist_system_prompt",
    "build_section_journalist_system_prompt",
]
