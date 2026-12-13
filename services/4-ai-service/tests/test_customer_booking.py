import unittest
from unittest.mock import AsyncMock, Mock, patch

import httpx
import jwt

from app.booking_agent.customer_booking import BookingChat, IntentDecision, NLU, confirmation, fallback_nlu, policy_answer, redact
from app.security.contextual_rbac import ContextualRBAC


class BookingChatTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        advisor = patch("app.booking_agent.customer_booking._get_booking_advisor", return_value=None)
        advisor.start()
        self.addCleanup(advisor.stop)
        feedback = patch("app.booking_agent.customer_booking.ActiveLearningFeedbackLoop")
        feedback.start()
        self.addCleanup(feedback.stop)
        self.chat = self.make_chat()
        self.chat.classify = AsyncMock(side_effect=lambda message, _: (fallback_nlu(message), "rule_fallback", 0.0))
        self.courts = [{"fieldId": 3, "fieldName": "Sân kiểm thử A", "branchName": "SPORTY Thủ Đức"}]
        self.chat.search_consultative = AsyncMock(side_effect=self.fixture_search)
        self.chat.create_hold = AsyncMock(return_value={
            "holdToken": "HOLD_AI_" + "F" * 32, "lockToken": "PLOCK_AI_" + "A" * 32, "expiresAt": "2099-01-01T00:00:00Z",
            "lockedPrice": 100000,
        })
        self.owner = {"user_id": 9, "role": "user"}

    @staticmethod
    def make_chat():
        chat = BookingChat()
        chat._persist_turn_async = AsyncMock()
        chat._restore_session_from_db = Mock(return_value=None)
        chat._record_trace = Mock(return_value=None)
        chat._get_catalog_fields = AsyncMock(return_value=([], {}, ["Cầu lông", "Tennis"]))
        chat.infer = AsyncMock(side_effect=httpx.ConnectError("Ollama unavailable"))
        return chat

    async def fixture_search(self, criteria, session, windows, **_):
        start, end = windows[0]
        return [
            {**row, "date": criteria["date"], "startTime": start, "endTime": end,
             "total": 100000, "quoteVersion": "a" * 64}
            for row in self.courts if row["fieldId"] not in session.excluded
        ], {}

    async def test_multiturn_and_stale_confirmation(self):
        first = await self.chat.turn("Tìm sân cầu lông Thủ Đức tối mai", self.owner)
        sid = first["session_id"]
        result = await self.chat.turn("Từ 18h đến 20h, tổng dưới 150 nghìn", self.owner, sid)
        proposal = result["proposal"]
        self.assertEqual(proposal["total"], 100000)
        criteria = self.chat.search_consultative.await_args.args[0]
        self.assertEqual((criteria["sport"], criteria["start"], criteria["end"], criteria["budget"]),
                         ("badminton", "18:00", "20:00", 150000))
        await self.chat.turn("Đổi sang 19h nhé", self.owner, sid)
        self.assertEqual(self.chat.search_consultative.await_args.args[2], [("19:00", "21:00")])
        with self.assertRaises(Exception) as err:
            await self.chat.confirm(self.owner, sid, proposal["id"], "token")
        self.assertEqual(err.exception.status_code, 409)
        self.chat.create_hold.assert_not_called()

    async def test_negation_owner_and_retry(self):
        first = await self.chat.turn("Tìm sân cầu lông Thủ Đức ngày mai 18h-20h", self.owner)
        sid = first["session_id"]
        with self.assertRaises(Exception) as err:
            self.chat.history({"user_id": 10, "role": "user"}, sid)
        self.assertEqual(err.exception.status_code, 404)
        await self.chat.turn("Không đồng ý", self.owner, sid)
        self.chat.create_hold.assert_not_called()
        next_turn = await self.chat.turn("Tìm sân cầu lông Thủ Đức ngày mai 18h-20h", self.owner, sid)
        pid = next_turn["proposal"]["id"]
        one = await self.chat.confirm(self.owner, sid, pid, "token")
        two = await self.chat.confirm(self.owner, sid, pid, "token")
        self.assertEqual(one["hold"], two["hold"])
        self.chat.create_hold.assert_awaited_once()

    async def test_quote_and_hold_use_display_date_without_rewriting_api_fields(self):
        result = await self.chat.turn("Tìm sân cầu lông Thủ Đức ngày 09/04/26 từ 18h đến 20h", self.owner)
        proposal = result["proposal"]
        self.assertEqual(proposal["date"], "2026-04-09")
        self.assertIn("09/04/26", result["reply_message"])
        self.assertEqual(proposal["startTime"], "18:00")
        confirmed = await self.chat.confirm(self.owner, result["session_id"], proposal["id"], "token")
        self.assertEqual(confirmed["proposal"]["date"], "2026-04-09")
        self.assertEqual(confirmed["hold"]["expiresAt"], "2099-01-01T00:00:00Z")
        self.assertIn("09/04/26", confirmed["reply_message"])

    def test_rules_never_treat_negation_as_confirmation(self):
        for message in ["Không đồng ý", "đừng đặt", "chưa đặt", "đổi giờ khác", "đừng giữ sân"]:
            self.assertFalse(confirmation(message))
        self.assertEqual(fallback_nlu("Tôi mới tập tennis, nên chuẩn bị gì cho buổi chơi đầu tiên?").action, "sports")
        self.assertEqual(fallback_nlu("Chỉ mình cách phát cầu thuận tay cho người mới").action, "sports")
        self.assertEqual(fallback_nlu("Cách giao bóng trong tennis cho người mới?").action, "sports")
        with self.assertRaises(ValueError):
            NLU(action="confirm_hold")

    async def test_model_failure_uses_rules_without_fake_result(self):
        agent = self.make_chat()
        agent.model_first = True
        agent.search_consultative = AsyncMock(side_effect=httpx.ConnectError("Booking unavailable"))
        result = await agent.turn("Tim san cau long Thu Duc mai 18h-20h duoi 150k", self.owner)
        self.assertEqual(result["nlu_source"], "rule_fallback")
        self.assertEqual(result["error"]["code"], "BOOKING_UNAVAILABLE")
        self.assertIsNone(result["proposal"])
        self.assertNotIn("hold", result)

    async def test_hold_service_failure_and_confirmation_without_version(self):
        proposal = await self.chat.turn("Tìm sân cầu lông Thủ Đức ngày mai 18h-20h", self.owner)
        sid = proposal["session_id"]
        await self.chat.turn("Đồng ý", self.owner, sid, "token")
        self.chat.create_hold.assert_not_called()
        self.chat.create_hold.return_value = {"success": True, "holdToken": "HOLD_SIMULATED"}
        with self.assertRaises(Exception) as err:
            await self.chat.confirm(self.owner, sid, proposal["proposal"]["id"], "token")
        self.assertEqual(err.exception.status_code, 502)

    def test_policy_source_and_insufficient_evidence(self):
        answer, citations = policy_answer("Tôi có thể hủy lịch đặt sân trước bao lâu và có bị mất phí không?")
        self.assertEqual(fallback_nlu("Tôi có thể hủy lịch đặt sân trước bao lâu và có bị mất phí không?").action, "policy")
        self.assertIn("2 tiếng", answer)
        self.assertEqual(citations[0]["id"], "POLICY_CANCEL_ADVANCE")
        answer, citations = policy_answer("SPORTY có chính sách trợ cấp chi phí nha khoa không?")
        self.assertFalse(citations)
        self.assertIn("chưa tìm thấy", answer)

    def test_no_hallucinated_booking_filters_and_pii(self):
        new = "Tìm sân cầu lông Thủ Đức tối mai"
        model = NLU(action="search", surface="tham", court_format=7, budget=20000, voucher="ABC")
        chosen = BookingChat.merge_nlu(new, fallback_nlu(new), model)
        self.assertEqual(chosen.sport, "badminton")
        self.assertIsNone(chosen.budget)
        self.assertIsNone(chosen.surface)
        self.assertIsNone(chosen.court_format)
        self.assertIsNone(chosen.voucher)
        cleaned = redact("Email sporty@example.org, điện thoại 0901234567")
        self.assertNotIn("sporty@example.org", cleaned)
        self.assertNotIn("0901234567", cleaned)

    async def test_end_time_answer_keeps_start(self):
        for answer in ("9h kết thúc", "9h"):
            first = await self.chat.turn("Tìm sân cầu lông Thủ Đức ngày mai lúc 19h", self.owner)
            self.assertEqual(first["route"], "CONSULT_CLARIFY")
            await self.chat.turn(answer, self.owner, first["session_id"])
            criteria = self.chat.search_consultative.await_args.args[0]
            self.assertEqual((criteria["start"], criteria["end"]), ("19:00", "21:00"))
        self.assertEqual(fallback_nlu("hôm nay 7 đến 9 giờ tối").start, "19:00")

    def test_natural_booking_inputs(self):
        from datetime import date
        saturday = date(2026, 11, 28)
        self.assertEqual(fallback_nlu("san cau long thu bay tuan nay", today=saturday).date, saturday)
        self.assertEqual(fallback_nlu("sân bóng đá thứ bảy tuần sau", today=saturday).date, date(2026, 12, 5))
        self.assertEqual(fallback_nlu("sân cầu lông thứ sáu tuần này", today=saturday).date, date(2026, 11, 27))
        nlu = fallback_nlu("Tim san cau lnog Thu Duc tu 7 den 9 toi mai, tong duoi 150.000d")
        self.assertEqual((nlu.sport, nlu.start, nlu.end, nlu.budget), ("badminton", "19:00", "21:00", 150000))
        self.assertEqual(fallback_nlu("tối đa 0,5 triệu").budget, 500000)
        explicit_date = fallback_nlu("Tìm sân ngày 2029-01-15 từ 18h đến 20h")
        self.assertEqual((explicit_date.start, explicit_date.end), ("18:00", "20:00"))
        self.assertEqual(fallback_nlu("Tôi muốn đánh cầu từ 8 tới 10 sáng").start, "08:00")

    async def test_duration_and_natural_correction_cancel_old_quote(self):
        first = await self.chat.turn("Tìm sân cầu lông Thủ Đức ngày mai 18h", self.owner)
        sid = first["session_id"]
        quote = await self.chat.turn("Chơi 2 tiếng thôi", self.owner, sid)
        self.assertEqual(self.chat.search_consultative.await_args.args[2], [("18:00", "20:00")])
        old_id = quote["proposal"]["id"]
        await self.chat.turn("Không phải cầu lông, đổi sang tennis Quận 1, tối đa 300k", self.owner, sid)
        criteria = self.chat.search_consultative.await_args.args[0]
        self.assertEqual((criteria["sport"], criteria["branch"], criteria["budget"]), ("tennis", "quan 1", 300000))
        with self.assertRaises(Exception) as err:
            await self.chat.confirm(self.owner, sid, old_id, "token")
        self.assertEqual(err.exception.status_code, 409)
        self.chat.create_hold.assert_not_called()

    async def test_decline_and_request_another_field(self):
        first = await self.chat.turn("Tìm sân cầu lông Thủ Đức ngày mai 18h-20h", self.owner)
        sid = first["session_id"]
        old_id = first["proposal"]["id"]
        self.courts = [dict(self.courts[0], fieldId=4)]
        next_turn = await self.chat.turn("Không đồng ý, tìm sân khác", self.owner, sid, "token", old_id)
        self.assertEqual(next_turn["proposal"]["fieldId"], 4)
        self.assertEqual(self.chat.search_consultative.await_args.args[1].excluded, {3})
        self.chat.create_hold.assert_not_called()

    async def test_price_lookup_can_become_explicit_booking(self):
        lookup = await self.chat.turn("Giá sân cầu lông Thủ Đức ngày mai 18h-20h bao nhiêu?", self.owner)
        self.assertFalse(lookup["proposal"])
        self.assertEqual(lookup["options"][0]["total"], 100000)
        selected = await self.chat.turn("Lấy sân thứ 1", self.owner, lookup["session_id"])
        self.assertEqual(selected["proposal"]["fieldId"], 3)
        self.chat.create_hold.assert_not_called()

    async def test_duration_can_precede_the_start_time(self):
        first = await self.chat.turn("Tìm sân cầu lông Thủ Đức ngày mai, chơi 2 tiếng", self.owner)
        final = await self.chat.turn("Lúc 18h", self.owner, first["session_id"])
        self.assertEqual((final["proposal"]["startTime"], final["proposal"]["endTime"]), ("18:00", "20:00"))

    async def test_evening_scope_is_kept_for_unqualified_hours(self):
        first = await self.chat.turn("Tìm sân cầu lông Thủ Đức tối mai", self.owner)
        final = await self.chat.turn("7 đến 9", self.owner, first["session_id"])
        self.assertEqual((final["proposal"]["startTime"], final["proposal"]["endTime"]), ("19:00", "21:00"))
        changed = await self.chat.turn("Đổi sang sáng mai", self.owner, first["session_id"])
        self.assertIsNone(changed["proposal"])
        self.assertTrue(changed["options"])
        self.assertLess(changed["options"][0]["startTime"], "12:00")

    async def test_select_second_and_decline_the_current_quote(self):
        self.courts.append(dict(self.courts[0], fieldId=4, fieldName="Sân kiểm thử B"))
        result = await self.chat.turn("Tìm sân cầu lông Thủ Đức ngày mai 18h-20h", self.owner)
        sid = result["session_id"]
        selected = await self.chat.turn("Chọn sân thứ hai", self.owner, sid)
        self.assertEqual(selected["proposal"]["fieldId"], result["options"][1]["fieldId"])
        pid = selected["proposal"]["id"]
        declined = await self.chat.turn("Đừng giữ sân", self.owner, sid, "test-token", pid)
        self.assertIsNone(declined.get("hold"))
        self.assertIsNone(declined["proposal"])
        with self.assertRaises(Exception) as stale:
            await self.chat.confirm(self.owner, sid, pid, "test-token")
        self.assertEqual(stale.exception.status_code, 409)
        self.chat.create_hold.assert_not_called()

    async def test_model_first_is_used_on_a_structured_turn(self):
        agent = self.make_chat()
        agent.model_first = True
        agent.classify_model = AsyncMock(return_value=NLU(action="sports"))
        value, source, _ = await agent.classify("Tôi mới tập tennis, cần chuẩn bị gì?", {})
        self.assertEqual((value.action, source), ("sports", "model_nlu"))
        agent.classify_model.assert_awaited_once()

    async def test_model_approval_cannot_authorize_a_hold(self):
        agent = self.make_chat()
        agent.model_first = True
        agent.classify_model = AsyncMock(return_value=IntentDecision(action="other", intent="confirmation"))
        agent.create_hold = AsyncMock()
        sid, session = agent.session(self.owner)
        session.proposal = {"id": "current-fixture"}
        result = await agent.turn("Vậy em làm luôn cho chị nhé", self.owner, sid, "test-token", "current-fixture")
        self.assertEqual(result["route"], "BOOKING_CONFIRM_HINT")
        self.assertIsNone(result.get("hold"))
        agent.create_hold.assert_not_called()

    async def test_no_availability_has_no_proposal(self):
        self.chat.search_consultative.side_effect = None
        self.chat.search_consultative.return_value = ([], {})
        result = await self.chat.turn("Tìm sân cầu lông Thủ Đức ngày mai 18h-20h", self.owner)
        self.assertIn("chưa còn sân", result["reply_message"])
        self.assertFalse(result.get("options"))
        self.assertIsNone(result.get("proposal"))

    def test_expired_customer_token_cannot_authenticate(self):
        secret = "test-only-key-for-expired-customer-token"
        with patch.dict("os.environ", {"JWT_SECRET": secret}):
            token = jwt.encode({"sub": "9", "role": "user", "exp": 1}, secret, algorithm="HS256")
            ctx = ContextualRBAC.extract_auth_context(authorization=f"Bearer {token}")
        self.assertFalse(ctx["is_authenticated"])

    def test_quote_requires_each_hour_and_authoritative_total(self):
        query = {"fieldId": 3, "date": "2027-01-10", "startTime": "18:00", "endTime": "20:00"}
        slots = [
            {"startTime": "18:00", "endTime": "19:00", "finalSlotPrice": 50000},
            {"startTime": "19:00", "endTime": "20:00", "finalSlotPrice": 55000},
        ]
        valid = {**query, "available": True, "quoteVersion": "a" * 64, "total": 105000, "slotBreakdown": slots}
        self.chat.validate_quote(valid, query)
        for broken in ({"total": 100000}, {"slotBreakdown": slots[:1]}, {"endTime": "21:00"}, {"fieldId": 7}):
            with self.subTest(broken=broken), self.assertRaises(ValueError):
                self.chat.validate_quote({**valid, **broken}, query)
