"""
SPORTY - 60 Verified Vietnamese Sports Editorial Topic Seeds (100% Copyright-Free)
File: services/4-ai-service/app/extensions/editorial_topic_seeds.py

Ngân hàng 60 chủ đề gốc chuẩn biên tập cho Tòa soạn AI Tự động SPORTY:
- Phân bố đều tuyệt đối: 12 chủ đề × 5 bộ môn (Bóng đá, Cầu lông, Pickleball, Tennis, Bóng rổ) = 60 chủ đề.
- Phân bố đều 6 chuyên mục tạp chí: 2 chủ đề / chuyên mục / bộ môn = 10 chủ đề / chuyên mục.
- 100% chủ đề có `verified_facts` (>= 80 ký tự) neo sẵn thông số kỹ thuật & luật chơi chính thức
  (FIFA/IFAB, BWF, USA Pickleball, ITF, FIBA, khoa học thể thao) giúp Local LLM chống ảo giác tuyệt đối.
"""

from __future__ import annotations

from collections import Counter
from typing import Any, Dict, List, Tuple

CANONICAL_FIVE_SPORTS: Tuple[str, ...] = (
    "Bóng đá",
    "Cầu lông",
    "Pickleball",
    "Tennis",
    "Bóng rổ",
)

CANONICAL_SIX_CATEGORIES: Tuple[str, ...] = (
    "Sự kiện SPORTY",
    "Cẩm nang kỹ thuật",
    "Chiến thuật & Luật chơi",
    "Dụng cụ & Sân bãi",
    "Dinh dưỡng & Thể lực",
    "Nhịp đập cộng đồng",
)

EDITORIAL_TOPIC_SEEDS: List[Dict[str, Any]] = [
    # =========================================================================
    # 1. BÓNG ĐÁ (12 chủ đề: 2 × 6 chuyên mục)
    # =========================================================================
    {
        "sport_type": "Bóng đá",
        "category": "Sự kiện SPORTY",
        "topic_title": "Lộ trình chuẩn bị đội hình và thể lực trước giải bóng đá phong trào 7 người SPORTY",
        "editorial_angle": "Hướng dẫn đội trưởng lập kế hoạch ráp đội hình, phân bổ nhân sự dự bị và lịch tập 2 tuần trước ngày khai mạc giải đấu phong trào.",
        "target_tone": "HYPE",
        "verified_facts": (
            "Bóng đá phong trào sân 7 người thường thi đấu 2 hiệp, mỗi hiệp 25 đến 30 phút và nghỉ giữa hiệp 10 phút; "
            "mỗi đội nên đăng ký từ 10 đến 12 cầu thủ để xoay tua hợp lý. Khởi động động ít nhất 12 đến 15 phút trước trận "
            "giúp giảm rõ rệt nguy cơ căng cơ đùi sau và lật cổ chân khi nhập cuộc."
        ),
        "cta_label": "Khám phá giải đấu Bóng đá SPORTY",
        "cta_url": "/events",
        "cooldown_days": 30,
        "priority": 86,
    },
    {
        "sport_type": "Bóng đá",
        "category": "Sự kiện SPORTY",
        "topic_title": "Kinh nghiệm tổ chức giải giao hữu bóng đá doanh nghiệp cuối tuần gọn nhẹ và chuyên nghiệp",
        "editorial_angle": "Gợi ý quy trình chia bảng 4 đến 8 đội, xếp khung giờ sân liên tiếp và áp dụng thể thức loại trực tiếp hoặc vòng tròn.",
        "target_tone": "MAGAZINE",
        "verified_facts": (
            "Một giải giao hữu 4 đội đá vòng tròn một lượt cần tổng cộng 6 trận đấu, còn giải 8 đội chia 2 bảng đá bán kết và chung kết "
            "gồm 15 trận; mỗi trận sân 5 hoặc sân 7 phong trào kéo dài khoảng 40 đến 50 phút. Chuẩn bị sẵn tối thiểu 2 quả bóng đạt chuẩn "
            "size 4 cho sân 5 hoặc size 5 cho sân 7 giúp trận đấu không bị gián đoạn."
        ),
        "cta_label": "Xem lịch sự kiện & đặt sân nhóm",
        "cta_url": "/events",
        "cooldown_days": 30,
        "priority": 74,
    },
    {
        "sport_type": "Bóng đá",
        "category": "Cẩm nang kỹ thuật",
        "topic_title": "Kỹ thuật đỡ bước một bằng lòng bàn chân và gầm giày trên sân cỏ nhân tạo",
        "editorial_angle": "Phân tích sự khác biệt về độ nảy bóng trên cỏ nhân tạo và 3 bài tập tự luyện bước một mượt mà cho người chơi phong trào.",
        "target_tone": "BEGINNER",
        "verified_facts": (
            "Sân cỏ nhân tạo có độ ma sát bề mặt và độ nảy bóng cao hơn cỏ tự nhiên, vì vậy kỹ thuật hãm bóng bằng gầm giày (sole control) "
            "và thả lỏng cổ chân khi đón bóng bằng lòng bàn chân giúp giữ bóng sát chân trong phạm vi 0,5m. Giữ mắt quan sát không gian "
            "trước khi chạm bóng 1 đến 2 giây giúp rút ngắn thời gian xử lý bước hai."
        ),
        "cta_label": "Đặt sân Bóng đá tập luyện ngay",
        "cta_url": "/fields?sport=B%C3%B3ng%20%C4%91%C3%A1",
        "cooldown_days": 30,
        "priority": 82,
    },
    {
        "sport_type": "Bóng đá",
        "category": "Cẩm nang kỹ thuật",
        "topic_title": "Cách chuyền sệt căng chuẩn xác và dứt điểm mu chính diện bằng cả hai chân",
        "editorial_angle": "Hướng dẫn đặt chân trụ, góc khóa cổ chân và bài tập sút bóng vào tường tăng lực cổ chân cho cầu thủ phủi.",
        "target_tone": "MAGAZINE",
        "verified_facts": (
            "Khi thực hiện cú chuyền sệt hoặc sút mu chính diện, chân trụ cần đặt song song cách bóng khoảng 15 đến 20cm với mũi bàn chân "
            "hướng thẳng về mục tiêu, đồng thời khóa chặt khớp cổ chân đá để truyền lực ổn định. Dành 15 phút cuối buổi tập luyện riêng "
            "chân không thuận giúp tăng rõ rệt sự đa dạng góc sút trong không gian hẹp."
        ),
        "cta_label": "Đặt sân Bóng đá SPORTY ngay",
        "cta_url": "/fields?sport=B%C3%B3ng%20%C4%91%C3%A1",
        "cooldown_days": 30,
        "priority": 78,
    },
    {
        "sport_type": "Bóng đá",
        "category": "Chiến thuật & Luật chơi",
        "topic_title": "Chiến thuật sơ đồ 1-2-1 kim cương và xoay vòng vị trí trong bóng đá sân 5",
        "editorial_angle": "Giải thích vai trò Fixo, hai Ala và Pivot trong Futsal 5 người, cách mở khoảng trống bằng các pha di chuyển không bóng.",
        "target_tone": "MAGAZINE",
        "verified_facts": (
            "Trong bóng đá 5 người (Futsal), sơ đồ 1-2-1 gồm 1 hậu vệ trụ (Fixo), 2 cầu thủ chạy cánh (Ala) và 1 tiền đạo cắm (Pivot) "
            "giúp tạo tam giác chuyền bóng ở mọi khu vực trên mặt sân tiêu chuẩn rộng 15 đến 25m và dài 25 đến 42m. Theo luật Futsal FIFA, "
            "mỗi đội được thay người không giới hạn và cầu thủ đá biên có tối đa 4 giây để đưa bóng vào cuộc."
        ),
        "cta_label": "Đặt sân 5 thử chiến thuật ngay",
        "cta_url": "/fields?sport=B%C3%B3ng%20%C4%91%C3%A1",
        "cooldown_days": 30,
        "priority": 84,
    },
    {
        "sport_type": "Bóng đá",
        "category": "Chiến thuật & Luật chơi",
        "topic_title": "Sơ đồ 2-3-1 và nghệ thuật bọc lót phòng ngự khu vực trên sân bóng đá 7 người",
        "editorial_angle": "Cách giữ cự ly đội hình, pressing có tổ chức và chuyển đổi trạng thái nhanh từ phòng ngự sang phản công ở sân 7.",
        "target_tone": "MAGAZINE",
        "verified_facts": (
            "Sân bóng đá 7 người phong trào phổ biến có chiều dài khoảng 45 đến 60m và chiều rộng 30 đến 40m, khung thành rộng 6m và cao 2,1m. "
            "Sơ đồ 2-3-1 cân bằng giữa 2 trung vệ, 1 tiền vệ trung tâm, 2 biên và 1 trung phong giúp duy trì cự ly bọc lót 8 đến 12m giữa "
            "các tuyến và không áp dụng luật việt vị như sân 11 người."
        ),
        "cta_label": "Đặt sân 7 thi đấu cùng đồng đội",
        "cta_url": "/fields?sport=B%C3%B3ng%20%C4%91%C3%A1",
        "cooldown_days": 30,
        "priority": 79,
    },
    {
        "sport_type": "Bóng đá",
        "category": "Dụng cụ & Sân bãi",
        "topic_title": "Cách chọn giày đinh dăm TF so với đinh FG để bảo vệ gối trên sân cỏ nhân tạo",
        "editorial_angle": "So sánh cấu tạo đế giày TF, AG và FG, hướng dẫn đo chiều dài bàn chân chuẩn form và bảo quản giày sau khi đá trời mưa.",
        "target_tone": "BEGINNER",
        "verified_facts": (
            "Giày đinh dăm cao su TF (Turf) phân bổ hàng chục gai nhỏ cao khoảng 3 đến 5mm giúp bám sân đều, giảm lực xoắn khớp gối và "
            "hạn chế chấn thương lật cổ chân trên mặt cỏ nhân tạo cạn hơn hẳn so với giày đinh cao FG (Firm Ground) vốn thiết kế cho sân cỏ tự nhiên. "
            "Khi chọn giày, mũi chân nên dư khoảng 0,5cm để tránh tụ máu móng khi phanh gấp."
        ),
        "cta_label": "Chọn mặt sân cỏ nhân tạo chuẩn SPORTY",
        "cta_url": "/fields?sport=B%C3%B3ng%20%C4%91%C3%A1",
        "cooldown_days": 30,
        "priority": 88,
    },
    {
        "sport_type": "Bóng đá",
        "category": "Dụng cụ & Sân bãi",
        "topic_title": "Tiêu chuẩn mặt cỏ nhân tạo, hệ thống đèn LED và áp suất bóng cho trận đấu tối",
        "editorial_angle": "Những yếu tố quyết định trải nghiệm thi đấu bóng đá buổi tối: độ êm hạt cao su, ánh sáng không chói mắt và độ căng bóng.",
        "target_tone": "MAGAZINE",
        "verified_facts": (
            "Mặt cỏ nhân tạo đạt chất lượng thi đấu phong trào thường có sợi cỏ cao 40 đến 50mm kết hợp lớp cát và hạt cao su đàn hồi giúp "
            "giảm chấn khớp khi tiếp đất. Bóng đá size 5 tiêu chuẩn FIFA có chu vi 68 đến 70cm, trọng lượng 410 đến 450g và áp suất bơm "
            "từ 0,6 đến 1,1 atm giúp quỹ đạo bóng bay ổn định dưới ánh đèn sân tối."
        ),
        "cta_label": "Xem danh sách sân Bóng đá SPORTY",
        "cta_url": "/fields?sport=B%C3%B3ng%20%C4%91%C3%A1",
        "cooldown_days": 30,
        "priority": 70,
    },
    {
        "sport_type": "Bóng đá",
        "category": "Dinh dưỡng & Thể lực",
        "topic_title": "Chiến lược bù nước, điện giải và bữa ăn nhẹ trước giờ đá bóng buổi tối",
        "editorial_angle": "Hướng dẫn ăn gì trước trận 90 phút, cách uống nước chia nhỏ từng ngụm và thực phẩm phục hồi cơ bắp sau trận.",
        "target_tone": "BEGINNER",
        "verified_facts": (
            "Trong một trận bóng đá cường độ cao dưới thời tiết nóng ẩm, cơ thể cần bổ sung khoảng 150 đến 200ml nước lọc hoặc dung dịch "
            "điện giải sau mỗi 15 đến 20 phút vận động để hạn chế mất nước và chuột rút. Bữa ăn nhẹ giàu tinh bột dễ tiêu trước giờ bóng lăn "
            "khoảng 60 đến 90 phút giúp duy trì đường huyết ổn định xuyên suốt hai hiệp đấu."
        ),
        "cta_label": "Đặt lịch ra sân Bóng đá cuối tuần",
        "cta_url": "/fields?sport=B%C3%B3ng%20%C4%91%C3%A1",
        "cooldown_days": 30,
        "priority": 85,
    },
    {
        "sport_type": "Bóng đá",
        "category": "Dinh dưỡng & Thể lực",
        "topic_title": "Bài khởi động FIFA 11+ rút gọn 10 phút giúp phòng tránh rách cơ và lật cổ chân",
        "editorial_angle": "Quy trình làm nóng 3 giai đoạn từ chạy nhẹ, nâng cao đùi, xoay hông đến bật nhảy tiếp đất mềm cho dân đá bóng phong trào.",
        "target_tone": "MAGAZINE",
        "verified_facts": (
            "Chương trình khởi động FIFA 11+ được thiết kế nhằm tăng sức mạnh cơ lõi, độ ổn định khớp gối và khớp cổ chân, giúp giảm đáng kể "
            "tỷ lệ chấn thương dây chằng và căng cơ gân kheo ở cầu thủ phong trào. Dành 10 đến 15 phút khởi động động trước trận và 5 đến 8 phút "
            "giãn cơ tĩnh sau trận giúp cơ bắp phục hồi nhanh hơn rõ rệt."
        ),
        "cta_label": "Đặt sân Bóng đá rèn thể lực ngay",
        "cta_url": "/fields?sport=B%C3%B3ng%20%C4%91%C3%A1",
        "cooldown_days": 30,
        "priority": 81,
    },
    {
        "sport_type": "Bóng đá",
        "category": "Nhịp đập cộng đồng",
        "topic_title": "Văn hóa Fair-Play và bí quyết xây dựng đội bóng đá phong trào duy trì đều đặn quanh năm",
        "editorial_angle": "Cách chia tiền sân minh bạch, chốt quân số sớm và giữ tinh thần đá bóng an toàn, tôn trọng đối thủ trên sân phủi.",
        "target_tone": "HYPE",
        "verified_facts": (
            "Tinh thần Fair-Play trên sân bóng đá phong trào thể hiện qua việc hạn chế vào bóng bằng gầm giày, tôn trọng quyết định trọng tài "
            "và duy trì đúng giờ nhận sân. Việc cố định 1 đến 2 khung giờ mỗi tuần kết hợp chia tiền sân minh bạch giúp các đội bóng văn phòng "
            "và cộng đồng duy trì tỷ lệ tham gia ổn định dài lâu."
        ),
        "cta_label": "Tìm kèo giao lưu Bóng đá trên SPORTY",
        "cta_url": "/matchmaking?sport=B%C3%B3ng%20%C4%91%C3%A1",
        "cooldown_days": 30,
        "priority": 76,
    },
    {
        "sport_type": "Bóng đá",
        "category": "Nhịp đập cộng đồng",
        "topic_title": "Kinh nghiệm ghép kèo bóng đá cân trình ELO khi đội thiếu người vào giờ chót",
        "editorial_angle": "Cách đăng bài tìm đối thủ rõ ràng trình độ, số lượng vị trí cần bổ sung và quy tắc chia đều chi phí sân bãi minh bạch.",
        "target_tone": "BEGINNER",
        "verified_facts": (
            "Khi đăng tin cáp kèo bóng đá sân 5 hoặc sân 7, cung cấp đủ 4 thông tin gồm cơ sở sân, khung giờ, trình độ ELO mục tiêu và "
            "số vị trí còn thiếu giúp tìm được đồng đội tương đồng nhanh chóng. Chốt quân số trước giờ bóng lăn tối thiểu 2 giờ giúp cả hai đội "
            "chủ động sắp xếp đội hình và thi đấu cân bằng, hào hứng."
        ),
        "cta_label": "Vào sàn cáp kèo Bóng đá ngay",
        "cta_url": "/matchmaking?sport=B%C3%B3ng%20%C4%91%C3%A1",
        "cooldown_days": 30,
        "priority": 75,
    },

    # =========================================================================
    # 2. CẦU LÔNG (12 chủ đề: 2 × 6 chuyên mục)
    # =========================================================================
    {
        "sport_type": "Cầu lông",
        "category": "Sự kiện SPORTY",
        "topic_title": "Cách chuẩn bị chiến thuật đánh đôi nam nữ và thể lực cho giải cầu lông phong trào",
        "editorial_angle": "Hướng dẫn làm quen ánh sáng nhà thi đấu, chọn cầu thử tốc độ và chiến lược giữ nhịp 3 set đấu trong ngày giải.",
        "target_tone": "HYPE",
        "verified_facts": (
            "Theo luật thi đấu BWF, một trận cầu lông diễn ra theo thể thức thắng 2 trong 3 ván (Best of 3), mỗi ván tính đến 21 điểm và "
            "cách biệt tối thiểu 2 điểm (tối đa 30 điểm khi hòa 29 đều). Giữa các ván có 2 phút nghỉ và mỗi ván có 1 phút nghỉ kỹ thuật khi "
            "một bên chạm mốc 11 điểm để vận động viên điều chỉnh chiến thuật."
        ),
        "cta_label": "Xem giải đấu Cầu lông đang mở",
        "cta_url": "/events",
        "cooldown_days": 30,
        "priority": 87,
    },
    {
        "sport_type": "Cầu lông",
        "category": "Sự kiện SPORTY",
        "topic_title": "Bí quyết vượt qua tâm lý hồi hộp ở những điểm quyết định trong giải cầu lông mở rộng",
        "editorial_angle": "Kỹ thuật điều hòa nhịp thở, nghi thức giao cầu ổn định và giao tiếp động viên đồng đội ở các loạt điểm giằng co 18-18.",
        "target_tone": "MAGAZINE",
        "verified_facts": (
            "Trong thi đấu cầu lông chính thức theo chuẩn BWF, khi tỷ số hòa 20 đều, bên nào dẫn trước 2 điểm sẽ thắng ván đấu; "
            "nếu kéo dài tới 29 đều thì bên ghi điểm thứ 30 giành chiến thắng. Thực hiện nhịp thở sâu 4 giây trước mỗi quả giao cầu thấp "
            "giúp ổn định nhịp tim và giảm lỗi giao cầu hỏng dưới áp lực khán đài."
        ),
        "cta_label": "Đăng ký giải đấu Cầu lông SPORTY",
        "cta_url": "/events",
        "cooldown_days": 30,
        "priority": 73,
    },
    {
        "sport_type": "Cầu lông",
        "category": "Cẩm nang kỹ thuật",
        "topic_title": "Kỹ thuật cầm vợt số 0, phát cầu trái tay và điều cầu sâu cuối sân cho người mới",
        "editorial_angle": "Giải thích cách cầm vợt thả lỏng ngón cái, kiểm soát điểm tiếp xúc cầu và bài tập phông cầu cao sâu không đau vai.",
        "target_tone": "BEGINNER",
        "verified_facts": (
            "Cách cầm vợt thuận tay cơ bản (Forehand Grip) tạo hình chữ V giữa ngón cái và ngón trỏ dọc sống cán vợt, đồng thời giữ cổ tay "
            "thả lỏng và chỉ siết chặt ngay thời điểm mặt vợt chạm đế cầu. Theo luật BWF hiện hành, khi giao cầu toàn bộ quả cầu phải nằm "
            "dưới chiều cao 1,15m tính từ mặt sân tại thời điểm mặt vợt tiếp xúc cầu."
        ),
        "cta_label": "Đặt sân Cầu lông trong nhà ngay",
        "cta_url": "/fields?sport=C%E1%BA%A7u%20l%C3%B4ng",
        "cooldown_days": 30,
        "priority": 84,
    },
    {
        "sport_type": "Cầu lông",
        "category": "Cẩm nang kỹ thuật",
        "topic_title": "Bộ di chuyển 6 góc sân cầu lông và bước tách chân (Split Step) tiết kiệm thể lực",
        "editorial_angle": "Cách đứng vị trí trung tâm, thực hiện bước nhún Split Step đúng thời điểm đối thủ chạm cầu và thu chân về gọn gàng.",
        "target_tone": "MAGAZINE",
        "verified_facts": (
            "Mặt sân cầu lông chuẩn BWF có chiều dài 13,4m, chiều rộng đánh đơn 5,18m và chiều rộng đánh đôi 6,1m, đòi hỏi bước di chuyển "
            "từ tâm sân ra 6 góc chỉ trong 2 đến 3 bước. Thực hiện bước tách chân Split Step ngay khoảnh khắc đối thủ vung vợt giúp tăng tốc "
            "độ xuất phát đầu tiên và giảm áp lực lên khớp gối khi phanh đột ngột."
        ),
        "cta_label": "Đặt sân Cầu lông tập di chuyển",
        "cta_url": "/fields?sport=C%E1%BA%A7u%20l%C3%B4ng",
        "cooldown_days": 30,
        "priority": 80,
    },
    {
        "sport_type": "Cầu lông",
        "category": "Chiến thuật & Luật chơi",
        "topic_title": "Chiến thuật luân chuyển Công trước – Thủ ngang trong đánh đôi cầu lông hiện đại",
        "editorial_angle": "Khi nào cần đứng trước-sau để tấn công dồn ép và khi nào chuyển ngay sang đứng song song hai bên để hóa giải cú đập.",
        "target_tone": "MAGAZINE",
        "verified_facts": (
            "Trong đánh đôi cầu lông trên sân chuẩn BWF rộng 6,1m và dài 13,4m, đội hình tấn công đứng trước-sau giúp người sau liên tục "
            "đập cầu trong khi người trước áp sát vạch giao cầu ngắn (cách lưới 1,98m) để chụp lưới. Ngay khi phải bung cầu cao về cuối sân "
            "đối phương, hai đồng đội cần lập tức tách ngang song song chia đôi mặt sân để phòng thủ chắc chắn."
        ),
        "cta_label": "Đặt sân Cầu lông luyện đánh đôi",
        "cta_url": "/fields?sport=C%E1%BA%A7u%20l%C3%B4ng",
        "cooldown_days": 30,
        "priority": 86,
    },
    {
        "sport_type": "Cầu lông",
        "category": "Chiến thuật & Luật chơi",
        "topic_title": "Hiểu chuẩn luật giao cầu, đường biên đơn – đôi và chiều cao lưới cầu lông BWF",
        "editorial_angle": "Tổng hợp các lỗi giao cầu và bắt biên thường gây tranh cãi nhất trong các trận cầu lông phong trào để chơi đúng luật.",
        "target_tone": "BEGINNER",
        "verified_facts": (
            "Theo chuẩn Liên đoàn Cầu lông Thế giới BWF, lưới cầu lông cao 1,55m ở hai cột biên và 1,524m tại điểm chính giữa; "
            "sân đánh đôi rộng 6,1m × 13,4m còn sân đánh đơn rộng 5,18m × 13,4m. Khi giao cầu đánh đôi, cầu phải rơi qua vạch ngắn 1,98m "
            "và nằm trước vạch giao cầu dài phía trong (cách đường biên cuối 0,76m)."
        ),
        "cta_label": "Đặt sân Cầu lông chuẩn thi đấu",
        "cta_url": "/fields?sport=C%E1%BA%A7u%20l%C3%B4ng",
        "cooldown_days": 30,
        "priority": 83,
    },
    {
        "sport_type": "Cầu lông",
        "category": "Dụng cụ & Sân bãi",
        "topic_title": "Hướng dẫn chọn mức căng cước vợt cầu lông và trọng lượng 3U – 4U – 5U theo lực tay",
        "editorial_angle": "Phân biệt vợt nhẹ đầu, cân bằng, nặng đầu và cách chọn dây cước bền hay trợ lực phù hợp người mới lẫn bán chuyên.",
        "target_tone": "BEGINNER",
        "verified_facts": (
            "Vợt cầu lông ký hiệu 4U có trọng lượng tiêu chuẩn khoảng 80 đến 84g, 3U từ 85 đến 89g và 5U từ 75 đến 79g. "
            "Người chơi phong trào và người mới nên căng cước ở mức 9,5kg đến 11kg (tương đương 21 đến 24 lbs) để tối ưu vùng điểm ngọt "
            "trợ lực và bảo vệ khớp cổ tay, tránh căng quá cao gây nhanh mỏi hoặc chấn thương khuỷu tay."
        ),
        "cta_label": "Đặt sân Cầu lông thử cảm giác vợt",
        "cta_url": "/fields?sport=C%E1%BA%A7u%20l%C3%B4ng",
        "cooldown_days": 30,
        "priority": 90,
    },
    {
        "sport_type": "Cầu lông",
        "category": "Dụng cụ & Sân bãi",
        "topic_title": "Cách chọn giày cầu lông đế cao su bám sàn PVC và thay quấn cán chống trượt mồ hôi",
        "editorial_angle": "Vì sao không nên mang giày chạy bộ vào sân cầu lông, dấu hiệu nhận biết đế giày mòn và cách chọn quấn cán vợt êm tay.",
        "target_tone": "MAGAZINE",
        "verified_facts": (
            "Sân cầu lông trong nhà sử dụng thảm PVC tiêu chuẩn dày khoảng 4,5 đến 5mm kết hợp giày cầu lông đế cao su tự nhiên (gum rubber) "
            "không để lại vệt đen giúp tối ưu độ bám khi đổi hướng ngang đột ngột. Giày chạy bộ có phần đế gót dày dễ gây lật cổ chân "
            "khi thực hiện bước chùng dài (lunge) cứu cầu sát lưới."
        ),
        "cta_label": "Khám phá sân Cầu lông thảm PVC SPORTY",
        "cta_url": "/fields?sport=C%E1%BA%A7u%20l%C3%B4ng",
        "cooldown_days": 30,
        "priority": 77,
    },
    {
        "sport_type": "Cầu lông",
        "category": "Dinh dưỡng & Thể lực",
        "topic_title": "Bài tập tăng sức mạnh cổ tay, xoay vai và phòng viêm gân khuỷu tay cho dân cầu lông",
        "editorial_angle": "Chuỗi bài tập nhẹ với dây kháng lực và chai nước 500ml giúp đập cầu gọn lực mà không gây đau khớp vai hay khuỷu tay.",
        "target_tone": "MAGAZINE",
        "verified_facts": (
            "Động tác đập cầu và phông cầu lặp lại cường độ cao dễ gây quá tải nhóm cơ xoay vai (rotator cuff) và gân duỗi cổ tay "
            "nếu bỏ qua bước làm nóng. Dành 8 đến 10 phút khởi động xoay khớp vai, khớp cổ tay cùng 2 đến 3 hiệp tập dây kháng lực nhẹ "
            "mỗi tuần giúp ổn định khớp và cải thiện lực phát cổ tay bền vững."
        ),
        "cta_label": "Đặt sân Cầu lông duy trì lịch tập",
        "cta_url": "/fields?sport=C%E1%BA%A7u%20l%C3%B4ng",
        "cooldown_days": 30,
        "priority": 81,
    },
    {
        "sport_type": "Cầu lông",
        "category": "Dinh dưỡng & Thể lực",
        "topic_title": "Bổ sung năng lượng nhanh giữa các ván cầu lông và phục hồi bắp chân sau 2 giờ đánh",
        "editorial_angle": "Gợi ý đồ uống điện giải, chuối chín và bài giãn cơ bắp chân, gân kheo giúp không bị căng cứng vào sáng hôm sau.",
        "target_tone": "BEGINNER",
        "verified_facts": (
            "Một buổi đánh cầu lông phong trào kéo dài 90 đến 120 phút trong nhà thi đấu kín khiến cơ thể tiêu hao lượng lớn mồ hôi "
            "và muối khoáng natri, kali. Uống từng ngụm 100 đến 150ml nước điện giải trong giờ nghỉ giữa ván kết hợp giãn cơ bắp chân và "
            "đùi sau 5 đến 10 phút sau buổi chơi giúp ngăn ngừa chuột rút hiệu quả."
        ),
        "cta_label": "Đặt sân Cầu lông cuối tuần ngay",
        "cta_url": "/fields?sport=C%E1%BA%A7u%20l%C3%B4ng",
        "cooldown_days": 30,
        "priority": 74,
    },
    {
        "sport_type": "Cầu lông",
        "category": "Nhịp đập cộng đồng",
        "topic_title": "Văn hóa vãng lai cầu lông văn minh: cách chia cầu, luân phiên đánh đôi và giữ lịch sự trên sân",
        "editorial_angle": "Những nguyên tắc bất thành văn giúp hội nhóm cầu lông vãng lai luôn vui vẻ, ai cũng được đánh đều và muốn quay lại mỗi tuần.",
        "target_tone": "HYPE",
        "verified_facts": (
            "Trong một buổi giao lưu cầu lông vãng lai 2 giờ với 6 đến 8 người trên 1 sân, việc xoay vòng cặp đấu sau mỗi ván 21 điểm "
            "giúp mọi thành viên đều có thời gian nghỉ hợp lý và cọ xát nhiều lối đánh khác nhau. Chủ động trả cầu qua lưới bằng cách "
            "đẩy nhẹ dưới lưới và báo điểm rõ ràng thể hiện phong cách thi đấu văn minh của cộng đồng."
        ),
        "cta_label": "Tham gia kèo giao lưu Cầu lông",
        "cta_url": "/matchmaking?sport=C%E1%BA%A7u%20l%C3%B4ng",
        "cooldown_days": 30,
        "priority": 79,
    },
    {
        "sport_type": "Cầu lông",
        "category": "Nhịp đập cộng đồng",
        "topic_title": "Cách tổ chức nhóm cầu lông theo trình độ ELO để mỗi set đấu đều kịch tính và bổ ích",
        "editorial_angle": "Lợi ích của việc phân nhóm trình độ tương đồng khi cáp kèo vãng lai, giúp người mới không bị ngợp và người đánh tốt luôn hào hứng.",
        "target_tone": "MAGAZINE",
        "verified_facts": (
            "Ghép cặp đánh đôi cầu lông dựa trên mức điểm trình độ ELO tương đương giúp thu hẹp chênh lệch kỹ thuật và tăng số pha cầu "
            "giằng co dài trên 10 chạm. Nhóm cầu lông cố định 2 đến 3 buổi mỗi tuần có sự phân chia trình độ rõ ràng thường duy trì "
            "tỷ lệ gắn bó cao và tiến bộ kỹ thuật đồng đều hơn."
        ),
        "cta_label": "Xem BXH & cáp kèo Cầu lông SPORTY",
        "cta_url": "/leaderboard",
        "cooldown_days": 30,
        "priority": 72,
    },

    # =========================================================================
    # 3. PICKLEBALL (12 chủ đề: 2 × 6 chuyên mục)
    # =========================================================================
    {
        "sport_type": "Pickleball",
        "category": "Sự kiện SPORTY",
        "topic_title": "Hành trang tham dự giải Pickleball phong trào đầu tiên: luật tính điểm và chiến thuật ghép đôi",
        "editorial_angle": "Hướng dẫn chi tiết thể thức thi đấu đôi 11 điểm, cách gọi điểm 3 số và chiến lược giữ sự ăn ý cùng đồng đội lần đầu đánh giải.",
        "target_tone": "HYPE",
        "verified_facts": (
            "Theo luật USA Pickleball, trận đấu phong trào phổ biến đánh tới 11 điểm (thắng cách biệt 2 điểm), đội giao bóng đọc 3 con số "
            "gồm điểm đội mình, điểm đối thủ và thứ tự người giao bóng (1 hoặc 2). Cú giao bóng phải thực hiện dưới tay (underhand serve) "
            "và bắt buộc tuân thủ quy tắc Hai Lần Nảy (Two-Bounce Rule) trước khi bất kỳ bên nào được đánh vô-lê."
        ),
        "cta_label": "Xem giải đấu Pickleball SPORTY",
        "cta_url": "/events",
        "cooldown_days": 30,
        "priority": 89,
    },
    {
        "sport_type": "Pickleball",
        "category": "Sự kiện SPORTY",
        "topic_title": "Bí quyết giữ phong độ ổn định suốt ngày thi đấu Pickleball thể thức vòng bảng và loại trực tiếp",
        "editorial_angle": "Cách phân phối sức qua 5 đến 6 trận trong một buổi, giữ ấm cơ giữa giờ chờ và điều chỉnh độ cao bóng khi đổi sân có gió.",
        "target_tone": "MAGAZINE",
        "verified_facts": (
            "Tại các giải Pickleball phong trào thể thức chia bảng kết hợp loại trực tiếp, vận động viên thường thi đấu nhiều trận ngắn "
            "11 hoặc 15 điểm trong cùng một ngày. Trên mặt sân dài 13,41m và rộng 6,1m, việc duy trì nhịp ăn nhẹ, bù nước đều đặn và "
            "thử cảm giác bóng 3 phút khi đổi mặt sân giúp hạn chế tối đa lỗi tự đánh hỏng."
        ),
        "cta_label": "Đăng ký giải đấu Pickleball ngay",
        "cta_url": "/events",
        "cooldown_days": 30,
        "priority": 76,
    },
    {
        "sport_type": "Pickleball",
        "category": "Cẩm nang kỹ thuật",
        "topic_title": "Kỹ thuật đánh Dink mềm tay và làm chủ khu vực Kitchen 7 feet trong Pickleball",
        "editorial_angle": "Cách hạ trọng tâm, mở mặt vợt nhẹ và đẩy lực từ vai để kiểm soát các pha dink chéo sân đầy kiên nhẫn sát lưới.",
        "target_tone": "BEGINNER",
        "verified_facts": (
            "Trong Pickleball, khu vực không đánh vô-lê (Non-Volley Zone hay còn gọi là Kitchen) có chiều dài chuẩn 7 feet (2,13m) "
            "tính từ lưới về mỗi phía, còn lưới cao 36 inch (91,4cm) ở hai cột biên và 34 inch (86,4cm) tại điểm chính giữa. "
            "Người chơi không được chạm chân vào vạch Kitchen khi đánh bóng sống trên không mà chỉ được bước vào sau khi bóng đã nảy."
        ),
        "cta_label": "Đặt sân Pickleball luyện cú Dink",
        "cta_url": "/fields?sport=Pickleball",
        "cooldown_days": 30,
        "priority": 90,
    },
    {
        "sport_type": "Pickleball",
        "category": "Cẩm nang kỹ thuật",
        "topic_title": "Làm chủ cú đánh thứ ba thả rơi (Third Shot Drop) để tiến lên lưới an toàn",
        "editorial_angle": "So sánh Third Shot Drop và Third Shot Drive, hướng dẫn quỹ đạo vòng cung rơi gọn vào vùng bếp giúp hóa giải ưu thế lưới.",
        "target_tone": "MAGAZINE",
        "verified_facts": (
            "Cú đánh thứ ba (Third Shot) diễn ra ngay sau khi đội giao bóng để bóng trả giao nảy một lần theo luật Two-Bounce Rule "
            "trên sân Pickleball dài 13,41m. Một cú Third Shot Drop chuẩn có quỹ đạo mềm rơi sát vạch Non-Volley Zone dài 7 feet (2,13m), "
            "tạo đủ thời gian để cả hai đồng đội di chuyển đồng bộ lên sát mép lưới tranh quyền kiểm soát."
        ),
        "cta_label": "Đặt sân Pickleball thực hành ngay",
        "cta_url": "/fields?sport=Pickleball",
        "cooldown_days": 30,
        "priority": 85,
    },
    {
        "sport_type": "Pickleball",
        "category": "Chiến thuật & Luật chơi",
        "topic_title": "Luật Two-Bounce Rule, giao bóng dưới tay và các lỗi phạm vạch Kitchen người mới hay mắc",
        "editorial_angle": "Giải thích dễ nhớ 5 quy tắc quan trọng nhất của Pickleball giúp người mới ra sân tự tin thi đấu đúng luật ngay buổi đầu.",
        "target_tone": "BEGINNER",
        "verified_facts": (
            "Theo luật chuẩn USA Pickleball, người giao bóng phải đánh bóng theo hướng từ dưới lên (underhand serve) với điểm tiếp xúc "
            "dưới eo và thực hiện Two-Bounce Rule: bóng giao phải nảy 1 lần bên sân nhận và bóng trả giao cũng phải nảy 1 lần bên sân giao "
            "trước khi đánh vô-lê. Cả quán tính bước chân đè vạch Kitchen 7 feet (2,13m) sau cú vô-lê đều bị tính lỗi mất điểm."
        ),
        "cta_label": "Đặt sân Pickleball SPORTY ngay",
        "cta_url": "/fields?sport=Pickleball",
        "cooldown_days": 30,
        "priority": 88,
    },
    {
        "sport_type": "Pickleball",
        "category": "Chiến thuật & Luật chơi",
        "topic_title": "Chiến thuật di chuyển đồng bộ như nối dây và cách phòng thủ vùng trung tâm trong đánh đôi",
        "editorial_angle": "Bí quyết bịt kín khe hở giữa hai đồng đội, quy tắc người thuận tay nhận bóng giữa sân và thời điểm tăng tốc đánh Speed-up.",
        "target_tone": "MAGAZINE",
        "verified_facts": (
            "Sân Pickleball đánh đôi có chiều rộng chuẩn 20 feet (6,1m) và chiều dài 44 feet (13,41m), lưới giữa cao 34 inch (86,4cm) "
            "nên khoảng trống chính giữa hai người chơi là khu vực thường bị khai thác nhất. Di chuyển ngang đồng bộ theo quỹ đạo bóng "
            "và thống nhất ưu tiên tay thuận bao bọc trục giữa giúp giảm rõ rệt các pha nhường bóng gây mất điểm."
        ),
        "cta_label": "Đặt sân Pickleball đánh đôi ngay",
        "cta_url": "/fields?sport=Pickleball",
        "cooldown_days": 30,
        "priority": 82,
    },
    {
        "sport_type": "Pickleball",
        "category": "Dụng cụ & Sân bãi",
        "topic_title": "Cách chọn vợt Pickleball lõi 14mm so với 16mm và mặt sợi Carbon cho người chơi phong trào",
        "editorial_angle": "Phân tích sự khác nhau giữa độ dày lõi 14mm thiên lực và 16mm thiên kiểm soát, chọn trọng lượng vợt phù hợp cổ tay.",
        "target_tone": "BEGINNER",
        "verified_facts": (
            "Vợt Pickleball phổ biến có trọng lượng trung bình từ 210g đến 240g (khoảng 7,5 đến 8,5 oz) với hai độ dày lõi tổ ong "
            "chính là 14mm (phản hồi nhanh, thiên sức mạnh) và 16mm (hấp thụ xung chấn tốt, tối ưu kiểm soát cú Dink và Reset). "
            "Mặt vợt sợi carbon nhám (Raw Carbon Fiber) hỗ trợ tạo độ xoáy ổn định hơn cho cả cú giao bóng lẫn cú thả rơi."
        ),
        "cta_label": "Đặt sân Pickleball thử vợt ngay",
        "cta_url": "/fields?sport=Pickleball",
        "cooldown_days": 30,
        "priority": 87,
    },
    {
        "sport_type": "Pickleball",
        "category": "Dụng cụ & Sân bãi",
        "topic_title": "Phân biệt bóng Pickleball trong nhà 26 lỗ và ngoài trời 40 lỗ cùng cách chọn giày bám sân",
        "editorial_angle": "Vì sao bóng ngoài trời cứng và nặng hơn, cách chọn giày sân cứng (court shoes) chống trượt ngang hiệu quả.",
        "target_tone": "MAGAZINE",
        "verified_facts": (
            "Bóng Pickleball ngoài trời tiêu chuẩn thường có 40 lỗ nhỏ với vỏ nhựa cứng hơn để kháng gió tốt, còn bóng trong nhà có "
            "26 lỗ lớn hơn giúp bay êm và bám sàn gỗ hoặc sàn tổng hợp. Giày chuyên dụng mặt sân cứng có gia cố má ngoài giúp bàn chân "
            "ổn định khi di chuyển ngang dọc theo vạch Kitchen dài 7 feet (2,13m)."
        ),
        "cta_label": "Khám phá hệ thống sân Pickleball SPORTY",
        "cta_url": "/fields?sport=Pickleball",
        "cooldown_days": 30,
        "priority": 78,
    },
    {
        "sport_type": "Pickleball",
        "category": "Dinh dưỡng & Thể lực",
        "topic_title": "Chuỗi khởi động 10 phút bảo vệ gối, cổ chân và vai trước khi bước vào trận Pickleball",
        "editorial_angle": "Bài làm nóng chuyên biệt cho động tác chùng gối thấp gần lưới và phản xạ nhanh giúp chơi 2 giờ không đau mỏi lưng dưới.",
        "target_tone": "BEGINNER",
        "verified_facts": (
            "Pickleball đòi hỏi tư thế hạ trọng tâm kéo dài quanh vạch Non-Volley Zone và nhiều bước đảo hướng ngang tốc độ cao, "
            "dễ tạo áp lực lên gân Achilles, khớp gối và vùng thắt lưng nếu ra sân ngay khi cơ còn nguội. Dành 10 phút xoay khớp cổ chân, "
            "bước chùng động và xoay vai giúp tăng biên độ vận động và phòng chấn thương rõ rệt."
        ),
        "cta_label": "Đặt sân Pickleball rèn sức khỏe",
        "cta_url": "/fields?sport=Pickleball",
        "cooldown_days": 30,
        "priority": 80,
    },
    {
        "sport_type": "Pickleball",
        "category": "Dinh dưỡng & Thể lực",
        "topic_title": "Bù nước, chống nắng và phục hồi cơ thể khi đánh Pickleball ngoài trời cuối tuần",
        "editorial_angle": "Hướng dẫn chọn khung giờ sáng sớm hoặc chiều mát, bổ sung điện giải và giãn cơ cẳng tay sau các trận đấu kéo dài.",
        "target_tone": "MAGAZINE",
        "verified_facts": (
            "Thi đấu Pickleball ngoài trời trong điều kiện nắng nóng cần uống bổ sung 150 đến 200ml nước hoặc điện giải mỗi 20 phút "
            "và ưu tiên khung giờ sáng 06:00 đến 08:30 hoặc chiều từ 16:30 trở đi để tránh sốc nhiệt. Sau trận, thực hiện giãn cơ cẳng tay, "
            "bắp chân và hông trong 5 đến 8 phút giúp cơ thể phục hồi linh hoạt hơn."
        ),
        "cta_label": "Chọn giờ đẹp đặt sân Pickleball",
        "cta_url": "/fields?sport=Pickleball",
        "cooldown_days": 30,
        "priority": 74,
    },
    {
        "sport_type": "Pickleball",
        "category": "Nhịp đập cộng đồng",
        "topic_title": "Vì sao Pickleball trở thành môn thể thao kết nối mọi thế hệ tại cộng đồng SPORTY?",
        "editorial_angle": "Phân tích sức hút dễ tiếp cận trong 30 phút đầu nhưng giàu chiều sâu chiến thuật, phù hợp cả gia đình lẫn dân văn phòng.",
        "target_tone": "HYPE",
        "verified_facts": (
            "Kích thước sân Pickleball gọn gàng 6,1m × 13,41m cùng lưới cao 34 inch (86,4cm) ở giữa và luật giao bóng dưới tay giúp "
            "người mới làm quen nhanh chỉ sau một buổi hướng dẫn cơ bản. Tính chất đánh đôi thiên về sự khéo léo, phối hợp và giao lưu "
            "biến Pickleball thành cầu nối thể thao lý tưởng cho bạn bè, đồng nghiệp và gia đình."
        ),
        "cta_label": "Tham gia cộng đồng Pickleball SPORTY",
        "cta_url": "/matchmaking?sport=Pickleball",
        "cooldown_days": 30,
        "priority": 83,
    },
    {
        "sport_type": "Pickleball",
        "category": "Nhịp đập cộng đồng",
        "topic_title": "Cách tham gia Open Play và ghép kèo Pickleball theo trình độ ELO cho người mới",
        "editorial_angle": "Hướng dẫn quy tắc xếp vợt luân phiên sân, tinh thần tôn trọng quyết định bóng trong/ngoài và nâng điểm ELO cộng đồng.",
        "target_tone": "BEGINNER",
        "verified_facts": (
            "Tại các buổi giao lưu Open Play Pickleball, người chơi thường luân phiên theo từng ván 11 điểm để mọi thành viên đều có "
            "cơ hội ghép cặp và cọ xát đa dạng. Phân nhóm trình độ minh bạch theo điểm ELO giúp người mới tự tin trải nghiệm các pha bóng "
            "giằng co vừa sức, trong khi nhóm trình độ cao có những trận đánh tốc độ chất lượng."
        ),
        "cta_label": "Tìm kèo Pickleball trên sàn cáp kèo",
        "cta_url": "/matchmaking?sport=Pickleball",
        "cooldown_days": 30,
        "priority": 77,
    },

    # =========================================================================
    # 4. TENNIS (12 chủ đề: 2 × 6 chuyên mục)
    # =========================================================================
    {
        "sport_type": "Tennis",
        "category": "Sự kiện SPORTY",
        "topic_title": "Chuẩn bị tâm lý và chiến thuật loạt Tie-break trước giải đấu Tennis phong trào",
        "editorial_angle": "Phân tích cách giữ tỷ lệ giao bóng một cao, lựa chọn phương án trả giao an toàn và quản lý cảm xúc ở loạt Tie-break 7 điểm.",
        "target_tone": "HYPE",
        "verified_facts": (
            "Theo luật Liên đoàn Quần vợt Quốc tế ITF, loạt Tie-break tiêu chuẩn được áp dụng khi hai bên hòa 6-6 trong một set đấu; "
            "bên nào đạt 7 điểm trước và dẫn cách biệt tối thiểu 2 điểm sẽ thắng set. Trong giải phong trào đánh 1 set chạm 6 game, "
            "tỷ lệ vào sân của quả giao bóng một trên 60% tạo lợi thế tâm lý rất lớn."
        ),
        "cta_label": "Xem giải đấu Tennis đang mở",
        "cta_url": "/events",
        "cooldown_days": 30,
        "priority": 85,
    },
    {
        "sport_type": "Tennis",
        "category": "Sự kiện SPORTY",
        "topic_title": "Kinh nghiệm đánh đôi giải Tennis phong trào: giữ năng lượng và chọn điểm rơi thông minh",
        "editorial_angle": "Cách phối hợp dấu hiệu tay trước khi giao bóng, khai thác cú trả bóng thấp vào chân người đứng lưới và giữ sức giữa các vòng.",
        "target_tone": "MAGAZINE",
        "verified_facts": (
            "Sân Tennis đánh đôi chuẩn ITF có chiều dài 23,77m và chiều rộng 10,97m (rộng hơn sân đơn 8,23m nhờ hai hành lang biên đôi "
            "rộng 1,37m mỗi bên), lưới ở tâm cao 0,914m. Giữa các game lẻ, vận động viên có 90 giây đổi sân để bù nước và trao đổi "
            "chiến thuật giao bóng – bắt lưới cùng đồng đội."
        ),
        "cta_label": "Đăng ký sự kiện Tennis SPORTY",
        "cta_url": "/events",
        "cooldown_days": 30,
        "priority": 74,
    },
    {
        "sport_type": "Tennis",
        "category": "Cẩm nang kỹ thuật",
        "topic_title": "Cải thiện độ ổn định quả giao bóng một và cú giao bóng xoáy Kick Serve trong Tennis",
        "editorial_angle": "Bí quyết tung bóng cố định cùng một điểm, phối hợp lực đạp chân – xoay hông và cách cầm vợt Continental đúng chuẩn.",
        "target_tone": "MAGAZINE",
        "verified_facts": (
            "Trong Tennis, cách cầm vợt Continental là nền tảng cho cả cú giao bóng phẳng lẫn giao bóng xoáy (Slice và Kick Serve) "
            "giúp cổ tay phát lực gập tự nhiên qua lưới cao 0,914m tại chính giữa. Điểm tung bóng ổn định phía trước vạch cuối sân "
            "khoảng 30 đến 45cm quyết định hơn một nửa độ chính xác của quả giao bóng vào ô giao bóng dài 6,4m."
        ),
        "cta_label": "Đặt sân Tennis luyện giao bóng",
        "cta_url": "/fields?sport=Tennis",
        "cooldown_days": 30,
        "priority": 86,
    },
    {
        "sport_type": "Tennis",
        "category": "Cẩm nang kỹ thuật",
        "topic_title": "Hoàn thiện cú thuận tay Forehand xoáy lên (Topspin) và động tác xoay vai đúng kỹ thuật",
        "editorial_angle": "Hướng dẫn đưa vợt gọn gàng, đánh bóng từ thấp lên cao tạo độ xoáy an toàn qua lưới và kết thúc vung vợt qua vai.",
        "target_tone": "BEGINNER",
        "verified_facts": (
            "Cú Forehand tạo xoáy lên (Topspin) nhờ đường vung vợt từ thấp lên cao giúp bóng bay cao qua lưới chuẩn 0,914m khoảng 0,5 đến 1m "
            "nhưng vẫn cắm nhanh trong đường biên cuối sân dài 23,77m. Sử dụng lực xoay hông và thân trên thay vì chỉ dùng sức cánh tay "
            "vừa tăng lực bóng vừa bảo vệ khớp cổ tay và khuỷu tay."
        ),
        "cta_label": "Đặt sân Tennis tập luyện ngay",
        "cta_url": "/fields?sport=Tennis",
        "cooldown_days": 30,
        "priority": 82,
    },
    {
        "sport_type": "Tennis",
        "category": "Chiến thuật & Luật chơi",
        "topic_title": "Chiến thuật đánh đôi Tennis hiện đại: làm chủ lưới và nghệ thuật cắt bóng (Poaching)",
        "editorial_angle": "Khi nào người đứng lưới nên chủ động lao ngang cắt bóng, cách đồng đội chạy bọc lót và giữ áp lực lên đội trả giao.",
        "target_tone": "MAGAZINE",
        "verified_facts": (
            "Trên sân Tennis đánh đôi chuẩn ITF kích thước 23,77m × 10,97m, đội kiểm soát khu vực gần lưới thường giành tỷ lệ thắng điểm "
            "cao hơn rõ rệt nhờ rút ngắn thời gian phản xạ của đối thủ. Động tác cắt bóng chủ động (Poaching) đạt hiệu quả tối đa khi "
            "người giao bóng đưa bóng sâu vào trục chữ T và hai đồng đội đã thống nhất tín hiệu đổi vị trí."
        ),
        "cta_label": "Đặt sân Tennis đánh đôi ngay",
        "cta_url": "/fields?sport=Tennis",
        "cooldown_days": 30,
        "priority": 81,
    },
    {
        "sport_type": "Tennis",
        "category": "Chiến thuật & Luật chơi",
        "topic_title": "Nắm vững kích thước sân ITF, cách tính điểm game – set và luật bóng chạm lưới trong Tennis",
        "editorial_angle": "Cẩm nang hệ thống tính điểm 15-30-40-Deuce, luật Let khi giao bóng chạm mép lưới và quy tắc đổi sân chuẩn quốc tế.",
        "target_tone": "BEGINNER",
        "verified_facts": (
            "Theo quy chuẩn ITF, sân Tennis có chiều dài 23,77m, chiều rộng sân đơn 8,23m, chiều rộng sân đôi 10,97m và chiều cao lưới "
            "0,914m ở giữa (1,07m tại hai cột lưới). Một game tính theo bậc 0, 15, 30, 40 và cần thắng cách biệt 2 điểm khi hòa 40 đều (Deuce), "
            "còn quả giao bóng chạm mép trên lưới rơi đúng ô quy định sẽ được phát lại (Let)."
        ),
        "cta_label": "Đặt sân Tennis tiêu chuẩn SPORTY",
        "cta_url": "/fields?sport=Tennis",
        "cooldown_days": 30,
        "priority": 84,
    },
    {
        "sport_type": "Tennis",
        "category": "Dụng cụ & Sân bãi",
        "topic_title": "Cách chọn trọng lượng vợt Tennis 270g – 295g và dây cước êm tay phòng Tennis Elbow",
        "editorial_angle": "Hướng dẫn chọn mặt vợt 100 sq.in, trọng lượng phù hợp thể trạng người Việt và so sánh dây Multifilament với Polyester.",
        "target_tone": "BEGINNER",
        "verified_facts": (
            "Người chơi Tennis phong trào nên ưu tiên khung vợt chưa đan nặng từ 270g đến 295g với diện tích mặt vợt khoảng 100 inch vuông "
            "để cân bằng giữa khả năng vung nhanh và độ ổn định, hỗ trợ phòng ngừa hội chứng viêm gân khuỷu tay (Tennis Elbow). "
            "Chọn dây Multifilament êm tay hoặc mức căng vừa phải khoảng 22 đến 24kg (48 đến 53 lbs) giúp giảm rung chấn truyền lên cánh tay."
        ),
        "cta_label": "Đặt sân Tennis SPORTY trải nghiệm",
        "cta_url": "/fields?sport=Tennis",
        "cooldown_days": 30,
        "priority": 89,
    },
    {
        "sport_type": "Tennis",
        "category": "Dụng cụ & Sân bãi",
        "topic_title": "Hiểu đặc tính sân cứng (Hard Court) và cách chọn giày Tennis chống mài mòn mũi chân",
        "editorial_angle": "Phân tích tốc độ nảy bóng trên mặt sân cứng Acrylic phổ biến tại Việt Nam và tiêu chí chọn đế xương cá đa năng.",
        "target_tone": "MAGAZINE",
        "verified_facts": (
            "Mặt sân cứng phủ nhựa Acrylic có độ nảy bóng đều và tốc độ trung bình nhanh, là loại mặt sân phổ biến nhất tại các cụm sân "
            "Tennis phong trào. Giày Tennis chuyên dụng cho sân cứng được gia cố cao su chống mài mòn ở mũi giày và đế rãnh xương cá "
            "giúp bám sân tốt, bảo vệ khớp cổ chân khi trượt dừng trên đường biên dài 23,77m."
        ),
        "cta_label": "Xem cụm sân Tennis chuẩn tại SPORTY",
        "cta_url": "/fields?sport=Tennis",
        "cooldown_days": 30,
        "priority": 75,
    },
    {
        "sport_type": "Tennis",
        "category": "Dinh dưỡng & Thể lực",
        "topic_title": "Phòng ngừa hội chứng Tennis Elbow và bài tập tăng cường cơ cẳng tay – vai hiệu quả",
        "editorial_angle": "Nhận diện sớm dấu hiệu đau mặt ngoài khuỷu tay, điều chỉnh kỹ thuật chạm bóng trước thân người và bài giãn cẳng tay đúng cách.",
        "target_tone": "MAGAZINE",
        "verified_facts": (
            "Hội chứng Tennis Elbow (viêm mỏm trên lồi cầu ngoài xương cánh tay) thường xuất phát từ việc đánh bóng muộn sau thân người, "
            "siết cán vợt quá cứng hoặc dùng khung vợt quá nặng vượt sức cổ tay (trên 300g với người mới). Kết hợp chọn vợt 270g đến 295g, "
            "khởi động kỹ cổ tay 10 phút và tập giãn cơ duỗi cẳng tay sau buổi chơi giúp bảo vệ khớp bền lâu."
        ),
        "cta_label": "Đặt sân Tennis luyện tập an toàn",
        "cta_url": "/fields?sport=Tennis",
        "cooldown_days": 30,
        "priority": 83,
    },
    {
        "sport_type": "Tennis",
        "category": "Dinh dưỡng & Thể lực",
        "topic_title": "Dinh dưỡng bền bỉ cho trận Tennis 2 giờ: cách nạp điện giải và carb đúng thời điểm",
        "editorial_angle": "Gợi ý chuẩn bị nước điện giải, trái cây khô hoặc chuối tại ghế nghỉ đổi sân và bữa ăn phục hồi sau trận tối.",
        "target_tone": "BEGINNER",
        "verified_facts": (
            "Một trận Tennis kéo dài 90 đến 120 phút đòi hỏi nhiều pha bứt tốc ngắn lặp lại, tiêu hao đáng kể glycogen cơ và điện giải. "
            "Tận dụng mỗi lần nghỉ đổi sân 90 giây để uống 150 đến 200ml nước điện giải và bổ sung nhẹ tinh bột hấp thu nhanh giúp "
            "giữ sự tỉnh táo và tốc độ bước chân ổn định đến game cuối cùng."
        ),
        "cta_label": "Đặt sân Tennis sáng sớm & chiều tối",
        "cta_url": "/fields?sport=Tennis",
        "cooldown_days": 30,
        "priority": 72,
    },
    {
        "sport_type": "Tennis",
        "category": "Nhịp đập cộng đồng",
        "topic_title": "Văn hóa ứng xử trên sân Tennis: nhặt bóng gọn, gọi bóng minh bạch và giữ yên tĩnh khi giao",
        "editorial_angle": "Những thói quen chuẩn mực quốc tế giúp mọi buổi giao lưu Tennis phong trào trở nên đẳng cấp, thân thiện và đầy hào hứng.",
        "target_tone": "MAGAZINE",
        "verified_facts": (
            "Phép lịch sự cơ bản trên sân Tennis gồm không đi ngang phía sau sân bên cạnh khi họ đang trong pha bóng, luôn kiểm tra "
            "đối thủ sẵn sàng trước khi giao bóng và tôn trọng quyết định gọi bóng trong/ngoài của bên sân mà bóng rơi xuống. "
            "Thói quen chúc mừng pha bóng đẹp và bắt tay sau trận tạo nên sức hút văn minh của cộng đồng Tennis."
        ),
        "cta_label": "Kết nối kèo giao lưu Tennis SPORTY",
        "cta_url": "/matchmaking?sport=Tennis",
        "cooldown_days": 30,
        "priority": 76,
    },
    {
        "sport_type": "Tennis",
        "category": "Nhịp đập cộng đồng",
        "topic_title": "Cách tìm bạn tập và ghép kèo Tennis cân bằng điểm trình độ tại hệ thống SPORTY",
        "editorial_angle": "Lợi ích của việc luân phiên giữa buổi đánh tập đều bóng (rally) và buổi đánh set tính điểm cùng đối thủ ngang trình.",
        "target_tone": "HYPE",
        "verified_facts": (
            "Việc ghép kèo Tennis theo điểm ELO tương đồng giúp duy trì nhịp đánh qua lại ổn định từ 6 đến 10 chạm mỗi điểm, "
            "tối ưu hiệu quả rèn kỹ thuật hơn hẳn các trận đấu quá chênh lệch. Kết hợp 1 buổi tập bài bản cùng 1 buổi giao lưu đánh set "
            "mỗi tuần là lộ trình hiệu quả giúp người chơi phong trào tiến bộ rõ rệt."
        ),
        "cta_label": "Tham gia sàn cáp kèo Tennis ngay",
        "cta_url": "/matchmaking?sport=Tennis",
        "cooldown_days": 30,
        "priority": 73,
    },

    # =========================================================================
    # 5. BÓNG RỔ (12 chủ đề: 2 × 6 chuyên mục)
    # =========================================================================
    {
        "sport_type": "Bóng rổ",
        "category": "Sự kiện SPORTY",
        "topic_title": "Kinh nghiệm chinh phục giải bóng rổ 3x3 phong trào: tốc độ, thể lực và luật 12 giây",
        "editorial_angle": "Giải mã nhịp độ dồn dập của bóng rổ 3x3, cách xoay tua 4 cầu thủ hợp lý và chiến thuật tận dụng điểm ném ngoài vòng cung.",
        "target_tone": "HYPE",
        "verified_facts": (
            "Theo luật bóng rổ 3x3 của FIBA, trận đấu diễn ra trên nửa sân với 1 bảng rổ cao chuẩn 3,05m, mỗi đội gồm 3 cầu thủ trên sân "
            "và 1 dự bị, thời gian tấn công mỗi lượt chỉ vỏn vẹn 12 giây. Đội nào chạm mốc 21 điểm trước hoặc dẫn điểm sau 10 phút "
            "thi đấu sẽ thắng, với cú ném trong vòng cung tính 1 điểm và ngoài vòng cung 6,75m tính 2 điểm."
        ),
        "cta_label": "Xem giải đấu Bóng rổ SPORTY",
        "cta_url": "/events",
        "cooldown_days": 30,
        "priority": 88,
    },
    {
        "sport_type": "Bóng rổ",
        "category": "Sự kiện SPORTY",
        "topic_title": "Chuẩn bị đội hình và bài chạy chiến thuật cho giải đấu bóng rổ 5x5 phong trào",
        "editorial_angle": "Hướng dẫn phân vai 5 vị trí PG, SG, SF, PF, C, kiểm soát lỗi cá nhân và giữ nhịp luân chuyển bóng trong 24 giây.",
        "target_tone": "MAGAZINE",
        "verified_facts": (
            "Theo luật FIBA cho bóng rổ 5x5, trận đấu gồm 4 hiệp (mỗi hiệp 10 phút), chiều cao vành rổ tiêu chuẩn là 3,05m và "
            "mỗi đội có 24 giây kiểm soát bóng để thực hiện cú ném chạm vành (đặt lại 14 giây khi giành được rebound tấn công). "
            "Cầu thủ phạm đủ 5 lỗi cá nhân sẽ rời sân, nên đội hình có chiều sâu dự bị luôn nắm ưu thế lớn ở hiệp 4."
        ),
        "cta_label": "Đăng ký sự kiện Bóng rổ SPORTY",
        "cta_url": "/events",
        "cooldown_days": 30,
        "priority": 77,
    },
    {
        "sport_type": "Bóng rổ",
        "category": "Cẩm nang kỹ thuật",
        "topic_title": "Kỹ thuật ném rổ chuẩn form BEEF và nâng tỷ lệ thành công từ vạch 3 điểm 6,75m",
        "editorial_angle": "Phân tích 4 bước Thăng bằng – Mắt – Khuỷu tay – Vẩy cổ tay theo bóng giúp quỹ đạo bóng bổng đẹp và ổn định hơn.",
        "target_tone": "BEGINNER",
        "verified_facts": (
            "Nguyên tắc ném rổ kinh điển BEEF (Balance – Eyes – Elbow – Follow-through) giúp đồng bộ lực đạp từ mũi chân lên đầu ngón tay "
            "hướng tới vành rổ cao chuẩn FIBA 3,05m. Đường ném 3 điểm theo chuẩn FIBA cách tâm rổ 6,75m ở chính diện và 6,60m ở hai góc biên, "
            "đòi hỏi góc phóng bóng khoảng 45 đến 50 độ để mở rộng tiết diện rơi vào vành rổ."
        ),
        "cta_label": "Đặt sân Bóng rổ tập ném ngay",
        "cta_url": "/fields?sport=B%C3%B3ng%20r%E1%BB%95",
        "cooldown_days": 30,
        "priority": 86,
    },
    {
        "sport_type": "Bóng rổ",
        "category": "Cẩm nang kỹ thuật",
        "topic_title": "Cải thiện kỹ năng dẫn bóng hai tay, đổi hướng Crossover và lên rổ hai bước Lay-up",
        "editorial_angle": "Chuỗi bài tập cảm giác bóng 15 phút mỗi buổi giúp ngẩng đầu quan sát sân khi dẫn bóng và dứt điểm gọn bằng cả tay trái.",
        "target_tone": "BEGINNER",
        "verified_facts": (
            "Kỹ thuật dẫn bóng hiệu quả yêu cầu dùng phần đệm đầu ngón tay điều khiển bóng thay vì đập cả lòng bàn tay, đồng thời giữ "
            "trọng tâm hông thấp để bảo vệ bóng trước áp lực truy cản. Theo luật bước chạy FIBA, cầu thủ có bước 0 (gather step) khi bắt bóng "
            "đang di chuyển rồi thực hiện 2 bước tiếp theo để lên rổ (Lay-up) hợp lệ mà không bị thổi lỗi chạy bước."
        ),
        "cta_label": "Đặt sân Bóng rổ SPORTY tập luyện",
        "cta_url": "/fields?sport=B%C3%B3ng%20r%E1%BB%95",
        "cooldown_days": 30,
        "priority": 81,
    },
    {
        "sport_type": "Bóng rổ",
        "category": "Chiến thuật & Luật chơi",
        "topic_title": "Giải mã bài đánh Pick-and-Roll và cách phá phòng ngự khu vực 2-3 trong bóng rổ 5x5",
        "editorial_angle": "Cách đặt màn chắn (screen) hợp lệ không phạm lỗi di chuyển, đọc phản ứng hậu vệ và chuyền bóng xuống khu vực ném phạt.",
        "target_tone": "MAGAZINE",
        "verified_facts": (
            "Bài đánh phối hợp Yểm trợ – Cắt vào (Pick-and-Roll) là vũ khí tấn công cốt lõi giúp tạo khoảng trống trong giới hạn đồng hồ "
            "tấn công 24 giây của luật FIBA (hoặc 14 giây sau rebound tấn công). Để phá phòng ngự khu vực 2-3, đội tấn công cần đưa bóng "
            "vào đỉnh vạch ném phạt (high post) rồi kéo giãn đối thủ ra vòng cung 3 điểm 6,75m và hai góc 6,60m."
        ),
        "cta_label": "Đặt sân Bóng rổ ráp bài chiến thuật",
        "cta_url": "/fields?sport=B%C3%B3ng%20r%E1%BB%95",
        "cooldown_days": 30,
        "priority": 85,
    },
    {
        "sport_type": "Bóng rổ",
        "category": "Chiến thuật & Luật chơi",
        "topic_title": "Hiểu rõ luật đồng hồ 24 giây, 14 giây rebound tấn công và lỗi 3 giây khu vực hình thang FIBA",
        "editorial_angle": "Tổng hợp các quy định thời gian cốt lõi trong luật bóng rổ FIBA giúp cầu thủ phong trào đọc tình huống sắc bén hơn.",
        "target_tone": "BEGINNER",
        "verified_facts": (
            "Luật bóng rổ FIBA quy định mỗi đội có 8 giây đưa bóng qua vạch giữa sân, 24 giây để dứt điểm chạm vành rổ và đồng hồ chỉ "
            "đặt lại 14 giây khi đội tấn công bắt được bóng bật bảng (offensive rebound). Cầu thủ tấn công không được đứng quá 3 giây liên tục "
            "trong khu vực hình thang dưới bảng rổ đối phương khi đội nhà đang kiểm soát bóng sống."
        ),
        "cta_label": "Đặt sân Bóng rổ thi đấu chuẩn luật",
        "cta_url": "/fields?sport=B%C3%B3ng%20r%E1%BB%95",
        "cooldown_days": 30,
        "priority": 82,
    },
    {
        "sport_type": "Bóng rổ",
        "category": "Dụng cụ & Sân bãi",
        "topic_title": "Cách chọn bóng rổ size 6 – size 7 và giày bóng rổ đệm êm bảo vệ khớp gối, cổ chân",
        "editorial_angle": "Phân biệt bóng cao su ngoài trời với bóng da PU trong nhà và các tiêu chí chọn giày bóng rổ có khung chống lật tốt.",
        "target_tone": "BEGINNER",
        "verified_facts": (
            "Theo tiêu chuẩn FIBA, bóng rổ nam sử dụng size 7 (chu vi 74,9 đến 78cm, nặng 567 đến 650g), còn bóng rổ nữ và bóng rổ 3x3 "
            "dùng size 6 (chu vi 72,4 đến 73,7cm; riêng bóng 3x3 có trọng lượng tương đương size 7). Giày bóng rổ đạt chuẩn cần phần đế "
            "có gờ chống lật má ngoài (outrigger) và bộ đệm giảm chấn êm khi tiếp đất từ vành rổ cao 3,05m."
        ),
        "cta_label": "Khám phá sân Bóng rổ đạt chuẩn SPORTY",
        "cta_url": "/fields?sport=B%C3%B3ng%20r%E1%BB%95",
        "cooldown_days": 30,
        "priority": 84,
    },
    {
        "sport_type": "Bóng rổ",
        "category": "Dụng cụ & Sân bãi",
        "topic_title": "So sánh mặt sân bóng rổ trong nhà và sân phủ Acrylic ngoài trời khi lên lịch tập luyện",
        "editorial_angle": "Đánh giá độ nảy, độ bám giày và ưu điểm của việc chơi bóng rổ trong nhà vào mùa mưa so với sân ngoài trời thoáng gió.",
        "target_tone": "MAGAZINE",
        "verified_facts": (
            "Sân bóng rổ tiêu chuẩn FIBA có kích thước 28m × 15m với chiều cao vành rổ 3,05m và vạch 3 điểm 6,75m (6,60m ở hai góc biên). "
            "Mặt sân gỗ hoặc thảm tổng hợp trong nhà hấp thụ xung lực tiếp đất êm hơn và không bị ảnh hưởng bởi mưa trơn trượt, trong khi "
            "sân phủ Acrylic ngoài trời đòi hỏi giày đế cao su đặc bền ma sát."
        ),
        "cta_label": "Chọn sân Bóng rổ SPORTY ngay",
        "cta_url": "/fields?sport=B%C3%B3ng%20r%E1%BB%95",
        "cooldown_days": 30,
        "priority": 73,
    },
    {
        "sport_type": "Bóng rổ",
        "category": "Dinh dưỡng & Thể lực",
        "topic_title": "Kỹ thuật bật nhảy, tiếp đất mềm và bài tập cổ chân tránh chấn thương khi tranh Rebound",
        "editorial_angle": "Hướng dẫn tiếp đất bằng mũi chân chuyển gót, chùng gối hấp thụ lực và bài tập tăng sức mạnh cơ mông – đùi bảo vệ dây chằng.",
        "target_tone": "MAGAZINE",
        "verified_facts": (
            "Mỗi pha bật nhảy tranh bóng bật bảng dưới vành rổ 3,05m tạo áp lực gấp nhiều lần trọng lượng cơ thể lên khớp gối và cổ chân "
            "nếu tiếp đất bằng chân duỗi thẳng. Tập luyện tư thế tiếp đất mềm bằng hai chân với đầu gối chùng thẳng hướng mũi chân, "
            "kết hợp 10 phút khởi động khớp cổ chân trước trận giúp giảm rõ rệt nguy cơ bong gân."
        ),
        "cta_label": "Đặt sân Bóng rổ luyện tập ngay",
        "cta_url": "/fields?sport=B%C3%B3ng%20r%E1%BB%95",
        "cooldown_days": 30,
        "priority": 83,
    },
    {
        "sport_type": "Bóng rổ",
        "category": "Dinh dưỡng & Thể lực",
        "topic_title": "Dinh dưỡng bù điện giải và bữa ăn phục hồi cơ bắp sau các trận bóng rổ cường độ cao",
        "editorial_angle": "Cách nạp nước đều giữa các hiệp đấu, chọn bữa ăn cân bằng protein – carb trong 45 phút sau trận và giãn cơ tĩnh 8 phút.",
        "target_tone": "BEGINNER",
        "verified_facts": (
            "Bóng rổ là môn vận động ngắt quãng cường độ cao tiêu tốn nhiều mồ hôi và dự trữ glycogen cơ bắp qua 4 hiệp đấu. "
            "Bổ sung 150 đến 200ml nước điện giải mỗi 15 đến 20 phút trên sân cùng bữa ăn phục hồi chứa đạm nạc và tinh bột tốt "
            "trong vòng 45 đến 60 phút sau trận giúp cơ bắp tái tạo nhanh và giảm đau mỏi."
        ),
        "cta_label": "Đặt lịch đánh Bóng rổ cuối tuần",
        "cta_url": "/fields?sport=B%C3%B3ng%20r%E1%BB%95",
        "cooldown_days": 30,
        "priority": 75,
    },
    {
        "sport_type": "Bóng rổ",
        "category": "Nhịp đập cộng đồng",
        "topic_title": "Văn hóa bóng rổ đường phố và nguyên tắc giao lưu Pickup Game 3x3 – 5x5 văn minh",
        "editorial_angle": "Cách xếp lượt đội chờ (Next Up), tự gọi lỗi công tâm khi không có trọng tài và giữ không khí giao lưu cháy hết mình nhưng an toàn.",
        "target_tone": "HYPE",
        "verified_facts": (
            "Trong các buổi giao lưu bóng rổ tự do (Pickup Game) thể thức 3x3 chạm 11 hoặc 21 điểm, việc tuân thủ luật tôn trọng người "
            "đang bật nhảy (không đưa chân vào vùng tiếp đất), tự nhận lỗi rõ ràng và luân phiên đội chờ công bằng giúp sân chơi luôn "
            "văn minh, hạn chế chấn thương và kết nối cộng đồng yêu bóng rổ bền chặt."
        ),
        "cta_label": "Tham gia cộng đồng Bóng rổ SPORTY",
        "cta_url": "/matchmaking?sport=B%C3%B3ng%20r%E1%BB%95",
        "cooldown_days": 30,
        "priority": 79,
    },
    {
        "sport_type": "Bóng rổ",
        "category": "Nhịp đập cộng đồng",
        "topic_title": "Cách xây dựng lịch tập bóng rổ cuối tuần và tìm kèo 5x5 ngang trình trên sàn cáp kèo",
        "editorial_angle": "Bí quyết duy trì đội hình đủ 10 người đá full-court cuối tuần, chia kèo công bằng và theo dõi tiến bộ qua BXH cộng đồng.",
        "target_tone": "MAGAZINE",
        "verified_facts": (
            "Một trận giao lưu bóng rổ 5x5 full-court trên sân dài 28m × 15m cần tối thiểu 10 đến 12 người chơi để duy trì nhịp chạy "
            "phản công liên tục trong 90 phút. Đăng tin tìm đồng đội sớm trên sàn cáp kèo SPORTY kèm yêu cầu vị trí và trình độ ELO "
            "giúp gom đủ quân số nhanh chóng và tạo nên những trận đấu kịch tính."
        ),
        "cta_label": "Tìm kèo Bóng rổ trên sàn cáp kèo",
        "cta_url": "/matchmaking?sport=B%C3%B3ng%20r%E1%BB%95",
        "cooldown_days": 30,
        "priority": 76,
    },
]


def get_topic_seed_distribution() -> Dict[str, Any]:
    """Trả về thống kê phân bố chính xác của bộ 60 chủ đề theo bộ môn và chuyên mục."""
    by_sport = dict(Counter(item["sport_type"] for item in EDITORIAL_TOPIC_SEEDS))
    by_category = dict(Counter(item["category"] for item in EDITORIAL_TOPIC_SEEDS))
    min_facts_len = min(len(str(item.get("verified_facts") or "")) for item in EDITORIAL_TOPIC_SEEDS) if EDITORIAL_TOPIC_SEEDS else 0
    return {
        "total": len(EDITORIAL_TOPIC_SEEDS),
        "by_sport": by_sport,
        "by_category": by_category,
        "min_verified_facts_length": min_facts_len,
    }
