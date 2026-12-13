"""Prompt formats shared by the customer router and its SFT dataset."""

import json


def decision_messages(message, criteria, today, *, semantic=False):
    context = {key: value for key, value in criteria.items() if key != "voucher"}
    return [
        {
            "role": "system",
            "content": (
                f"Ngày tại Việt Nam: {today}. "
                "Trả JSON gồm action và các thông tin thực sự có trong câu mới. "
                "Các action hợp lệ: search (tìm sân, kiểm tra lịch, sửa điều kiện), price (hỏi giá thuê), "
                "select (chọn rõ sân số mấy), policy (quy định/chính sách SPORTY), sports (luật chơi, kỹ thuật), "
                "consult_recommend (nhu cầu mở cần tư vấn sân, rẻ hơn, có mái che), "
                "compare_options (so sánh các sân đang gợi ý), check_promotions (hỏi mã giảm giá/voucher/ưu đãi), "
                "weather_check (hỏi thời tiết/mưa), matchmaking_hint (tìm đối/ghép kèo/chia tiền), "
                "cancel_or_modify (hủy giữ chỗ/đổi điều kiện), other (chủ đề còn lại). "
                "Giữ ngày, giờ và loại sân trống nếu câu mới không nhắc. "
                "Không suy luận mặt sân, voucher, ngân sách hoặc số người mặc định. "
                "Không xác nhận giao dịch. Giá là số VND, giờ HH:MM và ngày YYYY-MM-DD."
                + (
                    " Ghi intent riêng: find (tìm nơi chơi), availability (kiểm tra lịch), booking_request (yêu cầu đặt), "
                    "revision (sửa yêu cầu trong phiên) đều đi với action=search. quote đi với price. "
                    "decline (từ chối) và confirmation (đồng ý đề xuất) đi với other và không thực hiện giao dịch. "
                    "Các ý định còn lại dùng intent giống action."
                    if semantic else ""
                )
            ),
        },
        {"role": "user", "content": json.dumps({"booking_context": context, "message": message}, ensure_ascii=False)},
    ]


def sports_messages(message):
    return [
        {
            "role": "system",
            "content": (
                "Trả lời ngắn gọn 3–4 câu tiếng Việt (tối đa 4 gạch đầu dòng, không lặp ý) về kiến thức thể thao phổ thông. "
                "Không cung cấp dữ liệu SPORTY, giá tiền, lịch trống hoặc trạng thái giao dịch. "
                "Nếu đề bài yêu cầu các dữ liệu đó, hướng dẫn tra cứu qua mục tìm sân."
            ),
        },
        {"role": "user", "content": message},
    ]


def advice_messages(message, context_json):
    return [
        {
            "role": "system",
            "content": (
                "Bạn là chuyên viên tư vấn đặt sân thể thao SPORTY thân thiện, viết 2–3 câu tiếng Việt tự nhiên, súc tích. "
                "CHỈ nêu đúng tên sân, chi nhánh, ngày, khung giờ, giá thuê hiện tại, thời tiết và kết luận hệ thống có trong [VERIFIED_CONTEXT]. "
                "Chỉ dùng đúng con số và giờ có sẵn trong [VERIFIED_CONTEXT], không tự suy đoán hay thêm thông tin ngoài ngữ cảnh. "
                "Kết thúc bằng câu mời khách bấm chọn sân hoặc đổi điều kiện ngay bên dưới."
            ),
        },
        {"role": "user", "content": f"[VERIFIED_CONTEXT]\n{context_json}\n\n[USER_QUESTION]\n{message}"},
    ]
