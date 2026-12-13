import json
import tempfile
import unittest
from pathlib import Path

from app.booking_agent.customer_booking import fallback_nlu, policy_answer


class BookingFaqTests(unittest.TestCase):
    def test_common_paraphrases_use_grounded_sources(self):
        for question, document, evidence in (
            ("Giu san duoc may phut?", "POLICY_HOLD_TIME", "10 phút"),
            ("Tôi được giữ chỗ bao lâu trước khi thanh toán?", "POLICY_HOLD_TIME", "10 phút"),
            ("Hủy sát giờ có mất phí không?", "POLICY_CANCEL_ADVANCE", "2 tiếng"),
            ("Đã chuyển tiền nhưng chưa thấy xác nhận, làm sao?", "POLICY_PAYMENT_FAILED_RETRY", "biên lai"),
            ("Tôi đã bị trừ tiền nhưng hệ thống chưa xác nhận thanh toán.", "POLICY_PAYMENT_FAILED_RETRY", "biên lai"),
            ("Sau khi hoàn cọc bao lâu tiền mới về tài khoản?", "POLICY_REFUND_TIMELINE", "24 giờ"),
            ("Q7 gui xe may co ton tien ko?", "BRANCH_Q7_PARKING", "miễn phí"),
            ("Thủ Đức mấy giờ mở cửa?", "BRANCH_THUDUC_HOURS", "05:30"),
            ("Mỗi đơn áp dụng được mấy mã giảm giá?", "POLICY_VOUCHER_USAGE_RULE", "01 mã"),
            ("Đến muộn có được bù giờ không?", "POLICY_LATE_CHECKIN", "không thể tự động bù giờ"),
        ):
            with self.subTest(question=question):
                answer, sources = policy_answer(question)
                self.assertEqual(fallback_nlu(question).action, "policy")
                self.assertEqual([source["id"] for source in sources], [document])
                self.assertIn(evidence, answer)

    def test_unanswerable_and_cross_scope_questions_are_not_cited(self):
        for question in (
            "Gửi xe máy ở Quận 4 có tốn phí không?",
            "Quận 7 có hỗ trợ hội viên dùng bãi giữ xe đạp điện không?",
            "Sân có quầy lễ tân nhận bưu kiện không?",
            "Chính sách hoàn tiền nha khoa có cần thời gian hoàn tiền không?",
            "Tôi có thể thanh toán bằng điểm thưởng hãng bay không?",
            "Tôi chưa bị trừ tiền nhưng đã thấy xác nhận",
            "Thứ bảy tối mai 18h tìm sân ở Quận 7",
            "Sân Quận 7 có sân Tennis và Bóng rổ không, giá thuê thế nào?",
        ):
            with self.subTest(question=question):
                _, sources = policy_answer(question)
                self.assertEqual(sources, [])

    def test_parking_question_requires_a_branch(self):
        question = "Gửi xe máy có tốn phí không?"
        answer, sources = policy_answer(question)
        self.assertEqual(fallback_nlu(question).action, "policy")
        self.assertIn("chi nhánh", answer)
        self.assertEqual(sources, [])

    def test_live_prices_and_booking_edits_keep_search_intent(self):
        for question in ("Giá thuê sân tennis Quận 7 một giờ bao nhiêu?", "Đổi giờ chơi sang 19h nhé"):
            self.assertNotEqual(fallback_nlu(question).action, "policy")

    def test_catalogue_tolerates_malformed_document(self):
        from app.booking_agent.booking_faq import policy_answer as answer_from_source

        question = "Tổng đài hỗ trợ SPORTY ở đâu?"
        with tempfile.TemporaryDirectory() as directory:
            source = Path(directory)
            (source / "bad.json").write_text("{", encoding="utf-8")
            (source / "invalid_shape.json").write_text("{}", encoding="utf-8")
            (source / "valid.json").write_text(json.dumps([
                {"id": "TEST_HOTLINE", "title": "Tổng đài SPORTY",
                 "question": question, "answer": "Thông tin nội bộ kiểm thử."}
            ]), encoding="utf-8")
            answer, citations = answer_from_source(question, source)
            self.assertEqual(answer, "Thông tin nội bộ kiểm thử.")
            self.assertEqual(citations[0]["id"], "TEST_HOTLINE")
