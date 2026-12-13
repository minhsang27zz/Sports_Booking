import json
import time
import datetime
import asyncio
from typing import Dict, Any, Optional, List, AsyncGenerator
from app.booking_agent.ollama_client import ollama_client
from app.booking_agent.extractor_prompts import VietnameseBookingNLU, SYSTEM_EXTRACTOR_PROMPT
from app.booking_agent.persona_prompts import build_system_prompt_4blocks
from app.booking_agent.guardrails import InputGuardrail, BusinessBounds, OutputValidatorAndSelfCorrector
from app.booking_agent.agent_tools import agent_tools
from app.booking_agent.booking_advisor import (
    booking_advisor,
    detect_tournament_intent,
    BRANCH_ID_TO_DISPLAY,
)
from app.booking_agent.json_schema_validator import AgentOutputValidator
from app.rag_engine.retriever import SportyKnowledgeRetriever
from app.router_cache.query_router import (
    SemanticQueryRouter,
    ROUTE_SMALL_TALK,
    ROUTE_FAQ_POLICY,
    ROUTE_BOOKING_ACTION,
    ROUTE_ANALYTICS_REPORT
)
from app.router_cache.semantic_cache import SemanticCache
from app.database.connection import execute_non_query, execute_query
from app.display_dates import format_booking_date
from app.mlops.tracer import AIObservabilityTracer, SpanTimer
from app.mlops.feedback_loop import ActiveLearningFeedbackLoop
import uuid

# Bộ nhớ tạm theo phiên hội thoại (In-memory session state)
_SESSION_STATES: Dict[str, Dict[str, Any]] = {}

class BookingAgent:
    """
    Trợ lý AI Đặt sân Thông minh cục bộ (Local LLM Booking Agent)
    Sử dụng Qwen2.5 3B Instruct bản lượng tử hóa Q4 qua Ollama.
    Tích hợp NLU Tiếng Việt chuyên sâu, kiểm soát JSON Schema, Rào chắn 3 lớp
    (Input Guardrail, Business Bounds, Output Self-Correction) và 3 Persona (user, staff, admin).
    """

    async def chat(
        self,
        user_message: str,
        session_id: str = "default_session",
        user_id: Optional[int] = None,
        user_role: Optional[str] = "user"
    ) -> Dict[str, Any]:
        session = _SESSION_STATES.setdefault(session_id, {
            "pending_confirmation": None,
            "pending_intent": None,
            "last_entities": {},
            "history": []
        })

        span_timer = SpanTimer()
        trace_id = str(uuid.uuid4())
        tracer = AIObservabilityTracer.get_instance()

        # -------------------------------------------------------------
        # BƯỚC 0: RÀO CHẮN ĐẦU VÀO LỚP 1 (INPUT GUARDRAIL - CPU < 5ms)
        # -------------------------------------------------------------
        t_start = time.time()
        span_timer.start("guardrail_ms")
        is_safe, violation_type, rejection_payload = InputGuardrail.inspect(user_message)
        dur_guard = span_timer.stop("guardrail_ms")

        if not is_safe and rejection_payload:
            # Chặn ngay từ vòng ngoài, không gọi GPU/Ollama
            masked_input = InputGuardrail.mask_pii_and_secrets(user_message)
            try:
                execute_non_query(
                    """
                    INSERT INTO ai_agent_conversations (session_id, user_id, role, content, intent, extracted_entities, created_at)
                    VALUES (%s, %s, 'user', %s, 'blocked_guardrail', %s, GETDATE())
                    """,
                    (session_id, user_id, masked_input, json.dumps({"violation": violation_type}))
                )
            except Exception:
                pass

            span_timer.record("total_e2e_ms", dur_guard)
            tracer.record_trace(
                session_id=session_id,
                user_role=user_role or "user",
                intent_route="GUARDRAIL_BLOCKED",
                cache_status="BYPASS",
                latencies=span_timer.get_all(),
                metadata={
                    "raw_query": user_message,
                    "raw_reply": rejection_payload.get("reply_message"),
                    "violation": violation_type
                },
                user_id=user_id,
                trace_id=trace_id,
                error_flag=False
            )

            res = dict(rejection_payload)
            res["reply"] = rejection_payload.get("reply_message")
            res["session_id"] = session_id
            res["user_role"] = user_role
            res["route"] = "GUARDRAIL_BLOCKED"
            res["cache_status"] = "BYPASS"
            res["trace_id"] = trace_id
            res["latency_ms"] = round((time.time() - t_start) * 1000, 2)
            return res

        # -------------------------------------------------------------
        # BƯỚC 0.5: ĐỊNH TUYẾN Ý ĐỊNH NGỮ NGHĨA 4 LUỒNG (TẦNG 7 - QUERY ROUTER < 10ms)
        # -------------------------------------------------------------
        span_timer.start("router_ms")
        tourn_nlu = detect_tournament_intent(user_message)
        if tourn_nlu.get("is_tournament_query"):
            route_name, route_conf, route_reason = ROUTE_BOOKING_ACTION, 1.0, "Live tournament intent bypass"
        else:
            router = SemanticQueryRouter.get_instance()
            route_name, route_conf, route_reason = router.route_query(
                raw_query=user_message,
                session_context=session,
                user_role=user_role or "user"
            )
        span_timer.stop("router_ms")
        cache_status = "BYPASS"

        # 0.5.1. LUỒNG CHÀO HỎI XÃ GIAO (SMALL_TALK - Phản hồi siêu tốc < 5ms, 0% GPU)
        if route_name == ROUTE_SMALL_TALK:
            reply_msg = router.get_static_small_talk_response(user_role=user_role or "user", query=user_message)
            sem_cache = SemanticCache.get_instance()
            sem_cache.stats["small_talk_count"] += 1
            sem_cache.stats["route_distribution"][ROUTE_SMALL_TALK] = sem_cache.stats["route_distribution"].get(ROUTE_SMALL_TALK, 0) + 1

            elapsed_ms = round((time.time() - t_start) * 1000, 2)
            span_timer.record("total_e2e_ms", elapsed_ms)
            tracer.record_trace(
                session_id=session_id,
                user_role=user_role or "user",
                intent_route=ROUTE_SMALL_TALK,
                cache_status="BYPASS",
                latencies=span_timer.get_all(),
                metadata={"raw_query": user_message, "raw_reply": reply_msg},
                user_id=user_id,
                trace_id=trace_id
            )

            return {
                "intent": "small_talk",
                "reply": reply_msg,
                "reply_message": reply_msg,
                "session_id": session_id,
                "user_role": user_role,
                "entities": session.get("last_entities", {}),
                "need_clarification": False,
                "requires_user_confirmation": False,
                "confirmation_payload": None,
                "proposed_booking": None,
                "executed_tool": None,
                "route": ROUTE_SMALL_TALK,
                "cache_status": "BYPASS",
                "trace_id": trace_id,
                "latency_ms": elapsed_ms,
                "suggestions": [
                    "Đặt sân bóng đá cỏ nhân tạo",
                    "Tìm sân cầu lông hôm nay",
                    "Hỏi chính sách hủy sân"
                ]
            }

        # 0.5.2. LUỒNG FAQ / CHÍNH SÁCH CHUNG (FAQ_POLICY - Kiểm tra Semantic Cache Cosine >= 0.92)
        if route_name == ROUTE_FAQ_POLICY:
            sem_cache = SemanticCache.get_instance()
            branch_id_val = int(session.get("last_entities", {}).get("branch_id") or 0)
            span_timer.start("cache_lookup_ms")
            is_hit, cached_payload, sim_score, lookup_ms = sem_cache.lookup(
                query=user_message,
                intent_route=ROUTE_FAQ_POLICY,
                persona_role=user_role or "user",
                branch_scope=branch_id_val
            )
            span_timer.stop("cache_lookup_ms")

            if is_hit and cached_payload:
                cached_res = dict(cached_payload)
                elapsed_ms = round((time.time() - t_start) * 1000, 2)
                span_timer.record("total_e2e_ms", elapsed_ms)
                tracer.record_trace(
                    session_id=session_id,
                    user_role=user_role or "user",
                    intent_route=ROUTE_FAQ_POLICY,
                    cache_status="HIT",
                    latencies=span_timer.get_all(),
                    metadata={
                        "raw_query": user_message,
                        "raw_reply": cached_res.get("reply") or cached_res.get("reply_message"),
                        "top_similarity_score": sim_score
                    },
                    user_id=user_id,
                    trace_id=trace_id
                )

                cached_res["session_id"] = session_id
                cached_res["user_role"] = user_role
                cached_res["route"] = ROUTE_FAQ_POLICY
                cached_res["cache_status"] = "HIT"
                cached_res["cache_similarity"] = sim_score
                cached_res["trace_id"] = trace_id
                cached_res["latency_ms"] = elapsed_ms
                return cached_res
            else:
                cache_status = "MISS"

        # 0.5.3. LUỒNG PHÂN TÍCH & BÁO CÁO (ANALYTICS_REPORT - RBAC Chặt chẽ)
        if route_name == ROUTE_ANALYTICS_REPORT:
            cache_status = "BYPASS"
            norm_role = str(user_role or "user").lower()
            if norm_role in ["user", "customer"]:
                reply_msg = (
                    "Dạ báo cáo tài chính, doanh thu nội bộ và phân tích dự báo nâng cao "
                    "chỉ dành riêng cho Quản trị viên và Nhân viên quản lý SPORTY. "
                    "Quý khách có thể xem bảng giá thuê sân hoặc các chương trình ưu đãi hiện có nhé!"
                )
                elapsed_ms = round((time.time() - t_start) * 1000, 2)
                span_timer.record("total_e2e_ms", elapsed_ms)
                tracer.record_trace(
                    session_id=session_id,
                    user_role=user_role or "user",
                    intent_route=ROUTE_ANALYTICS_REPORT,
                    cache_status="BYPASS",
                    latencies=span_timer.get_all(),
                    metadata={"raw_query": user_message, "raw_reply": reply_msg, "rbac_denied": True},
                    user_id=user_id,
                    trace_id=trace_id
                )

                return {
                    "intent": "analytics_denied",
                    "reply": reply_msg,
                    "reply_message": reply_msg,
                    "session_id": session_id,
                    "user_role": user_role,
                    "entities": session.get("last_entities", {}),
                    "need_clarification": False,
                    "requires_user_confirmation": False,
                    "confirmation_payload": None,
                    "proposed_booking": None,
                    "executed_tool": None,
                    "route": ROUTE_ANALYTICS_REPORT,
                    "cache_status": "BYPASS",
                    "trace_id": trace_id,
                    "latency_ms": elapsed_ms,
                    "suggestions": [
                        "Xem bảng giá sân",
                        "Xem ưu đãi khuyến mãi",
                        "Đặt sân bóng đá"
                    ]
                }

        # -------------------------------------------------------------
        # BƯỚC 1: TRÍCH XUẤT THỰC THỂ & KẾ THỪA NGỮ CẢNH ĐA LƯỢT (MULTI-TURN CONTEXT)
        # -------------------------------------------------------------
        nlu_result = VietnameseBookingNLU.extract_entities_rule_based(user_message, user_role=user_role or "user")
        intent = nlu_result["intent"]
        entities = nlu_result["entities"]

        # Cập nhật thông tin tích lũy từ phiên trước nếu người dùng bổ sung ở lượt sau
        last_entities = session.get("last_entities", {})
        has_new_entity = False
        for k, v in entities.items():
            if v is not None:
                last_entities[k] = v
                has_new_entity = True
        session["last_entities"] = last_entities

        # Nếu lượt trước đang hỏi làm rõ (pending_intent) và lượt này khách trả lời bổ sung thông tin
        if intent == "general_inquiry" and has_new_entity:
            if session.get("pending_intent"):
                intent = session["pending_intent"]
            elif last_entities.get("sport_type") and last_entities.get("start_time"):
                intent = "hold_slot"
            elif last_entities.get("sport_type") or last_entities.get("branch"):
                intent = "search_fields"

        # Kiểm tra lại điều kiện thiếu thông tin dựa trên BỘ THỰC THỂ ĐÃ HỢP NHẤT (last_entities)
        need_clarification = nlu_result["need_clarification"]
        clarification_question = nlu_result["clarification_question"]

        if intent == "hold_slot":
            missing = []
            if not last_entities.get("sport_type"):
                missing.append("môn thể thao")
            if not last_entities.get("date") and not last_entities.get("start_time"):
                missing.append("thời gian (ngày giờ)")
            if not missing:
                need_clarification = False
                clarification_question = None
            else:
                need_clarification = True
                if len(missing) == 1 and "môn thể thao" in missing[0]:
                    clarification_question = "Bạn muốn đặt sân cho môn thể thao nào ạ? (SPORTY có sân Bóng đá, Cầu lông, Tennis và Bóng rổ)."
                elif len(missing) == 1 and "thời gian" in missing[0]:
                    clarification_question = f"Bạn dự định đặt sân {last_entities.get('sport_type')} vào ngày nào và khung giờ mấy giờ ạ? (Ví dụ: 18h tối nay hoặc 19h ngày mai)."
                else:
                    clarification_question = "Để hỗ trợ bạn đặt sân nhanh nhất, vui lòng cho biết môn thể thao và thời gian dự kiến chơi nhé!"
        elif intent in ["search_fields", "check_availability"]:
            if last_entities.get("sport_type") or last_entities.get("branch"):
                need_clarification = False
                clarification_question = None

        # Ghi nhớ pending_intent nếu vẫn còn thiếu thông tin
        if tourn_nlu.get("is_tournament_query"):
            intent = "check_tournaments"
            need_clarification = False
            clarification_question = None

        session["pending_intent"] = intent if need_clarification else None

        llm_reply = None
        live_tournaments_payload: Optional[List[Dict[str, Any]]] = None
        cross_sell_payload: Optional[Dict[str, Any]] = None

        # -------------------------------------------------------------
        # BƯỚC 2: XỬ LÝ THEO Ý ĐỊNH & 3 PERSONA (INTENT DISPATCHER)
        # -------------------------------------------------------------

        # 2.0. TRA CỨU GIẢI ĐẤU TRỰC TIẾP (CHECK_TOURNAMENTS - 100% LIVE, ZERO HALLUCINATION, 0% GPU)
        if intent == "check_tournaments":
            span_timer.start("mcp_tool_ms")
            try:
                live_tournaments = await booking_advisor.resolve_tournaments_for_query(
                    tourn_nlu,
                    user_message=user_message,
                )
            except Exception:
                live_tournaments = []
            span_timer.stop("mcp_tool_ms")

            live_tournaments_payload = live_tournaments
            req_bid = tourn_nlu.get("branch_id")
            b_disp = BRANCH_ID_TO_DISPLAY.get(req_bid) if req_bid is not None else None
            reply = booking_advisor.format_tournaments_reply(
                live_tournaments,
                user_message=user_message,
                sport_type=tourn_nlu.get("sport_type"),
                branch_id=req_bid,
                branch_name=b_disp,
                want_rules=bool(tourn_nlu.get("want_rules")),
                want_early_bird=bool(tourn_nlu.get("want_early_bird")),
                want_prize=bool(tourn_nlu.get("want_prize")),
            )
            raw_output = {
                "intent": "check_tournaments",
                "entities": last_entities,
                "need_clarification": False,
                "clarification_question": None,
                "requires_user_confirmation": False,
                "confirmation_payload": None,
                "reply_message": reply,
                "suggestions": booking_advisor.build_context_suggestions({"intent": "check_tournaments"}),
            }

        # 2.1. NGƯỜI DÙNG XÁC NHẬN GIỮ CHỖ (CONFIRM HOLD)
        elif intent == "confirm_hold" or (session.get("pending_confirmation") and any(w in user_message.lower() for w in ["xác nhận", "đồng ý", "ok", "đặt đi", "chốt", "tiến hành"])):
            pending = session.get("pending_confirmation")
            if pending:
                field_id = pending.get("field_id", 1)
                date = pending.get("date")
                start_time = pending.get("time_slot", "18:00 - 19:00").split(" - ")[0]
                end_time = pending.get("time_slot", "18:00 - 19:00").split(" - ")[-1]

                # Gọi Tool tạo giữ chỗ vào 2-booking-service
                span_timer.start("mcp_tool_ms")
                hold_res = await agent_tools.create_booking_hold(
                    field_id=field_id,
                    date=date,
                    start_time=start_time,
                    end_time=end_time,
                    user_id=user_id or 9,
                    user_role=user_role
                )
                span_timer.stop("mcp_tool_ms")

                session["pending_confirmation"] = None  # Xóa trạng thái chờ

                if hold_res.get("success"):
                    try:
                        ActiveLearningFeedbackLoop.get_instance().record_booking_success_bonus(session_id, user_id)
                    except Exception:
                        pass
                    reply = (
                        f"🎉 **Xác nhận giữ chỗ thành công!**\n\n"
                        f"🏟️ Sân: **{pending.get('field_name')}**\n"
                        f"📅 Ngày: **{format_booking_date(date)}**\n"
                        f"⏰ Khung giờ: **{start_time} - {end_time}**\n"
                        f"💵 Tổng tiền: **{pending.get('price', 160000):,.0f}đ**\n"
                        f"⏱️ Khung giờ này được giữ riêng cho bạn trong **10 phút**.\n\n"
                        f"👉 Vui lòng hoàn tất thanh toán VietQR trên hệ thống để nhận mã QR Check-in vào sân!"
                    )
                    raw_output = {
                        "intent": "confirm_hold",
                        "entities": last_entities,
                        "need_clarification": False,
                        "clarification_question": None,
                        "requires_user_confirmation": False,
                        "confirmation_payload": None,
                        "reply_message": reply,
                        "suggestions": [
                            "Xem thông tin thanh toán VietQR",
                            "Đặt thêm sân khác",
                            "Xem lịch sử đặt sân"
                        ]
                    }
                else:
                    raw_output = {
                        "intent": "confirm_hold",
                        "entities": last_entities,
                        "need_clarification": False,
                        "clarification_question": None,
                        "requires_user_confirmation": False,
                        "confirmation_payload": None,
                        "reply_message": f"⚠️ Rất tiếc: {hold_res.get('message', 'Khung giờ này vừa có người khác đặt. Vui lòng chọn khung giờ khác!')}",
                        "suggestions": ["Chọn giờ khác hôm nay", "Tìm sân bóng khác"]
                    }
            else:
                raw_output = {
                    "intent": "general_inquiry",
                    "entities": last_entities,
                    "need_clarification": False,
                    "clarification_question": None,
                    "requires_user_confirmation": False,
                    "confirmation_payload": None,
                    "reply_message": "Hiện chưa có đơn đặt sân nào đang chờ xác nhận. Bạn muốn tìm sân môn gì để mình hỗ trợ nhé?",
                    "suggestions": ["Đặt sân bóng đá", "Đặt sân cầu lông"]
                }

        # 2.2. THIẾU THÔNG TIN CỐT LÕI -> HỎI LẠI (CLARIFICATION)
        elif need_clarification:
            raw_output = {
                "intent": intent,
                "entities": last_entities,
                "need_clarification": True,
                "clarification_question": clarification_question,
                "requires_user_confirmation": False,
                "confirmation_payload": None,
                "reply_message": clarification_question,
                "suggestions": [
                    "Sân bóng đá cỏ nhân tạo",
                    "Sân cầu lông tiêu chuẩn",
                    "Lúc 18h tối nay",
                    "Ở Quận 7"
                ]
            }

        # 2.3. YÊU CẦU ĐẶT / GIỮ SÂN -> BẮT BUỘC CHỜ NGƯỜI DÙNG XÁC NHẬN (LỚP 2 BUSINESS BOUNDS)
        elif intent == "hold_slot":
            sport = last_entities.get("sport_type") or "football"
            branch = last_entities.get("branch")
            date = last_entities.get("date") or datetime.date.today().strftime("%Y-%m-%d")
            start_time = last_entities.get("start_time") or "18:00"
            end_time = last_entities.get("end_time") or "19:00"

            span_timer.start("mcp_tool_ms")
            matching_fields = await agent_tools.find_available_fields(sport, branch, date=date, start_time=start_time, end_time=end_time)
            span_timer.stop("mcp_tool_ms")
            chosen_field = matching_fields[0] if matching_fields else {
                "id": 1,
                "name": f"Sân {sport.capitalize()} SPORTY",
                "price_per_hour": 160000
            }

            # Khóa cứng Business Bounds & Confirmation Rule
            raw_output = AgentOutputValidator.enforce_confirmation_rule(
                intent=intent,
                entities=last_entities,
                proposed_field=chosen_field
            )
            session["pending_confirmation"] = raw_output["confirmation_payload"]

        # 2.4. KIỂM TRA TÌNH TRẠNG TRỐNG / TÌM SÂN (SEARCH / AVAILABILITY)
        elif intent in ["search_fields", "check_availability"]:
            sport = last_entities.get("sport_type")
            branch = last_entities.get("branch")
            date = last_entities.get("date") or datetime.date.today().strftime("%Y-%m-%d")
            start_time = last_entities.get("start_time") or "18:00"
            end_time = last_entities.get("end_time") or "19:00"
            span_timer.start("mcp_tool_ms")
            fields = await agent_tools.find_available_fields(sport, branch, date=date, start_time=start_time, end_time=end_time)
            span_timer.stop("mcp_tool_ms")

            top_proposal = None
            if fields:
                field_names = []
                for f in fields[:4]:
                    eff_p = float(f.get("effective_price") or f.get("live_price") or f.get("price_per_hour", 160000))
                    f_note = ""
                    if f.get("is_dynamic_price") and f.get("change_percent"):
                        chg = float(f["change_percent"])
                        r_name = f.get("rule_name") or ("Giờ vàng" if chg > 0 else "Ưu đãi")
                        f_note = f" ({chg:+.0f}% {r_name})"
                    field_names.append(f"• **{f['name']}** ({f.get('branch_name', 'SPORTY')}) - Giá: **{eff_p:,.0f}đ/giờ**{f_note}")

                reply = (
                    f"SPORTY tìm thấy các sân đang còn trống ngày **{format_booking_date(date)}** ({start_time} - {end_time}):\n\n" +
                    "\n".join(field_names) +
                    f"\n\nBạn có thể nhấn **Xác nhận giữ chỗ (10p)** bên dưới hoặc nhắn khung giờ mong muốn nhé!"
                )
                top_f = fields[0]
                eff_p = float(top_f.get("effective_price") or top_f.get("live_price") or top_f.get("price_per_hour", 160000))
                base_price = float(top_f.get("base_price") or top_f.get("price_per_hour", 160000))
                clamped_price, was_clamped = BusinessBounds.clamp_price(eff_p, base_price)
                
                top_proposal = {
                    "field_id": top_f.get("id", 1),
                    "field_name": top_f.get("name", "Sân thể thao SPORTY"),
                    "branch": top_f.get("branch_name", "Cơ sở trung tâm"),
                    "date": date,
                    "time_slot": f"{start_time} - {end_time}",
                    "price": clamped_price,
                    "original_price": base_price,
                    "is_dynamic_price": bool(top_f.get("is_dynamic_price")),
                    "change_percent": top_f.get("change_percent", 0.0),
                }
                session["pending_confirmation"] = top_proposal
            else:
                reply = "Hiện chưa tìm thấy sân phù hợp với tiêu chí của bạn. Bạn có muốn xem danh sách sân tại chi nhánh khác không?"

            raw_output = {
                "intent": intent,
                "entities": last_entities,
                "need_clarification": False,
                "clarification_question": None,
                "requires_user_confirmation": False,
                "confirmation_payload": top_proposal,
                "reply_message": reply,
                "suggestions": [
                    "Xác nhận đặt sân",
                    "Kiểm tra khung giờ chiều mai",
                    "Xem sân ở Quận 7"
                ]
            }

        # 2.5. TRA CỨU GIÁ (CHECK PRICE) — LUÔN ĐỌC GIÁ LIVE TỪ 2-BOOKING-SERVICE (PORT 5002)
        elif intent == "check_price":
            sport = last_entities.get("sport_type")
            branch = last_entities.get("branch")
            date = last_entities.get("date") or datetime.date.today().strftime("%Y-%m-%d")
            start_time = last_entities.get("start_time")
            explicit_fid = last_entities.get("field_id")
            mentioned_hours = last_entities.get("mentioned_hours") or []

            def _fmt_vnd_dot(val: float) -> str:
                return f"{int(round(val)):,}".replace(",", ".") + "đ"

            span_timer.start("mcp_tool_ms")
            live_fields = await agent_tools.find_available_fields(
                sport if not explicit_fid else None,
                branch,
                date=date,
                start_time=start_time,
            )
            span_timer.stop("mcp_tool_ms")

            # Ưu tiên đúng sân khách gọi tên hoặc chỉ định ID (VD: "Mini C", "Sân #7", "Riverside", "Sky")
            msg_low = user_message.lower()
            matched_specific: List[Dict[str, Any]] = []
            for f in live_fields:
                fid = int(f.get("id") or f.get("field_id") or 0)
                fname_l = str(f.get("name") or "").lower()
                if explicit_fid and fid == int(explicit_fid):
                    matched_specific.append(f)
                    continue
                if fname_l:
                    if fname_l in msg_low:
                        matched_specific.append(f)
                        continue
                    tokens = [t for t in fname_l.split() if t]
                    if len(tokens) >= 2 and " ".join(tokens[-2:]) in msg_low:
                        matched_specific.append(f)
                        continue
                    # Kiểm tra từ phân biệt riêng (vd: "riverside", "sky", "đa năng")
                    distinctive = [t for t in tokens if len(t) >= 3 and t not in ["sân", "bóng", "đá", "cầu", "lông", "nhân", "tạo", "cỏ", "tennis", "rổ"]]
                    if distinctive and all(t in msg_low for t in distinctive):
                        matched_specific.append(f)

            target_fields = matched_specific if matched_specific else live_fields[:4]

            if target_fields:
                price_lines = []
                for f in target_fields[:4]:
                    base_p = float(f.get("base_price") or f.get("price_per_hour", 160000))
                    slot_map = f.get("live_slot_prices") or {}

                    if len(mentioned_hours) > 1 and slot_map:
                        sub_parts = []
                        for hr in mentioned_hours[:4]:
                            sk = f"{int(hr):02d}:00"
                            sp = slot_map.get(sk)
                            if sp:
                                ep = float(sp.get("effectivePrice") or base_p)
                                chg = float(sp.get("changePercent") or 0.0)
                                is_dyn = bool(sp.get("isDynamicPrice"))
                                badge = f" ({chg:+.0f}%)" if (is_dyn and abs(chg) > 0.01) else ""
                                sub_parts.append(f"{sk}: **{_fmt_vnd_dot(ep)}**{badge}")
                        if sub_parts:
                            price_lines.append(
                                f"• **{f['name']}** ({f.get('branch_name', 'SPORTY')}) — "
                                + " | ".join(sub_parts)
                                + f" (giá niêm yết: {_fmt_vnd_dot(base_p)})"
                            )
                            continue

                    eff_p = float(f.get("effective_price") or f.get("live_price") or base_p)
                    note = ""
                    if f.get("is_dynamic_price") and f.get("change_percent"):
                        chg = float(f["change_percent"])
                        r_lbl = f.get("rule_name") or ("Giờ vàng" if chg > 0 else "Ưu đãi")
                        note = f" ({chg:+.0f}% {r_lbl})"
                    elif not start_time and f.get("has_dynamic_pricing"):
                        min_p = float(f.get("min_effective_price") or base_p)
                        max_p = float(f.get("max_effective_price") or base_p)
                        if min_p != max_p:
                            note = f" (giá động trong ngày: {_fmt_vnd_dot(min_p)} – {_fmt_vnd_dot(max_p)})"

                    price_lines.append(
                        f"• **{f['name']}** ({f.get('branch_name', 'SPORTY')}): "
                        f"**{_fmt_vnd_dot(eff_p)}/giờ**{note} (giá niêm yết: {_fmt_vnd_dot(base_p)})"
                    )

                persona_footer = ""
                if user_role == "admin":
                    persona_footer = "\n\n📊 *Admin Persona: Rào chắn định giá động hiện khóa cứng ở Sàn 60% — Trần 110%.*"
                elif user_role == "staff":
                    persona_footer = "\n\n📋 *Staff Persona: Giá hiển thị đã đồng bộ Live với Lịch Nhân Viên & Trang Đặt Sân.*"

                reply = (
                    f"🏷️ **Bảng giá thực tế ngày {format_booking_date(date)}**" + (f" (khung {start_time})" if start_time else "") + ":\n\n"
                    + "\n".join(price_lines)
                    + "\n\n💡 *Giá được đồng bộ trực tiếp từ hệ thống định giá động SPORTY AI (khớp 100% Trang Đặt Sân Chính Thức)!*"
                    + persona_footer
                )
            elif user_role == "admin":
                reply = (
                    "📊 **Báo cáo Phân tích Giá & Doanh thu (Admin Persona)**:\n"
                    "- Khung giờ thấp điểm (06h-15h): Áp dụng Dynamic Pricing giảm giá kích cầu (Sàn cứng 60%).\n"
                    "- Giờ vàng (17h-21h): Nhu cầu cao, phụ thu tối đa +10% (Trần cứng 110%).\n"
                    "- Bạn có thể quản lý và duyệt bảng giá trong tab 'Dự báo & Định giá AI'."
                )
            elif user_role == "staff":
                reply = (
                    "📋 **Bảng Giá & Quy định Ca Trực (Staff Persona)**:\n"
                    "- Sân bóng đá 5: 160.000đ - 200.000đ/giờ • Sân 7: 250.000đ - 320.000đ/giờ.\n"
                    "- Cầu lông: 50.000đ - 90.000đ/giờ • Tennis: 150.000đ - 280.000đ/giờ.\n"
                    "- Lưu ý kiểm tra mã QR Check-in trước khi bàn giao sân và bóng cho khách."
                )
            else:
                reply = (
                    "Bảng giá thuê sân tiêu chuẩn tại SPORTY:\n"
                    "⚽ **Sân bóng đá 5 người**: 120.000đ - 180.000đ/giờ (Giờ vàng 17h-21h: tối đa +10%)\n"
                    "🏸 **Sân cầu lông thảm thi đấu**: 50.000đ - 90.000đ/giờ\n"
                    "🎾 **Sân tennis ngoài trời**: 150.000đ - 280.000đ/giờ\n"
                    "🏀 **Sân bóng rổ**: 80.000đ - 150.000đ/giờ\n\n"
                    "💡 *Mách nhỏ: Đặt sân qua AI được giữ chỗ 10 phút và khóa cứng mức giá ưu đãi!*"
                )

            raw_output = {
                "intent": "check_price",
                "entities": last_entities,
                "need_clarification": False,
                "clarification_question": None,
                "requires_user_confirmation": False,
                "confirmation_payload": None,
                "reply_message": reply,
                "suggestions": [
                    "Đặt sân bóng đá 18h tối nay",
                    "Đặt sân cầu lông ngày mai",
                    "Xem khuyến mãi hiện có"
                ]
            }

        # 2.6. CHÀO HỎI / CÂU HỎI CHUNG & TRUY VẤN TRI THỨC DOANH NGHIỆP RAG (TẦNG 3)
        else:
            system_prompt_4b = build_system_prompt_4blocks(user_role=user_role or "user")
            
            # Thực hiện tìm kiếm tri thức nghiệp vụ RAG trên CPU (< 80ms)
            rag_context = ""
            rag_sources = []
            span_timer.start("rag_retrieval_ms")
            try:
                retriever = SportyKnowledgeRetriever.get_instance()
                rag_context, retrieved_chunks = retriever.get_formatted_rag_context(
                    query=user_message,
                    top_k=3,
                    threshold=0.78
                )
                if retrieved_chunks:
                    rag_sources = [
                        {
                            "title": c["doc_title"],
                            "category": c["category"],
                            "score": c["score"]
                        }
                        for c in retrieved_chunks
                    ]
            except Exception as e:
                pass
            finally:
                span_timer.stop("rag_retrieval_ms")

            try:
                health = await ollama_client.check_health()
                if health.get("status") == "connected":
                    history_lines = "\n".join(session.get("history", [])[-4:])
                    ctx_str = f"Ngữ cảnh đã biết: {json.dumps(last_entities, ensure_ascii=False)}\n{history_lines}\n" if (last_entities or history_lines) else ""
                    
                    combined_prompt = f"{ctx_str}Người dùng nói: '{user_message}'."
                    if rag_context:
                        combined_prompt = f"{rag_context}\n\n{ctx_str}Người dùng hỏi: '{user_message}'. Hãy dựa vào Tri thức SPORTY ở trên để giải đáp chính xác, trích dẫn tên chính sách quy định."

                    span_timer.start("llm_total_ms")
                    llm_response = await ollama_client.generate_response(
                        prompt=combined_prompt,
                        system_prompt=system_prompt_4b
                    )
                    span_timer.stop("llm_total_ms")
                    if llm_response:
                        llm_reply = llm_response
            except Exception:
                span_timer.stop("llm_total_ms")

            # Nếu có dữ liệu RAG nhưng LLM không sinh được (hoặc offline), tổng hợp trực tiếp từ tri thức RAG
            if not llm_reply and rag_sources and retrieved_chunks:
                top_chunk = retrieved_chunks[0]
                llm_reply = (
                    f"📖 **Theo quy định của SPORTY** (Căn cứ: *{top_chunk['doc_title']}*):\n\n"
                    f"{top_chunk['content']}\n\n"
                    f"👉 Nếu cần thêm thông tin chi tiết hoặc hỗ trợ khẩn cấp, bạn có thể gọi Hotline **1900-SPORTY**."
                )

            default_reply = (
                llm_reply or
                "Xin chào! Tôi là **Trợ lý Đặt Sân Thông Minh SPORTY AI** (chạy trên mô hình Qwen2.5 3B Instruct cục bộ).\n"
                "Tôi có thể giúp bạn:\n"
                "1. Tìm sân bóng đá, cầu lông, tennis, bóng rổ còn trống.\n"
                "2. Kiểm tra khung giờ đẹp và khóa giá ưu đãi.\n"
                "3. Giữ chỗ sân tức thì trong 10 phút.\n\n"
                "Hôm nay bạn muốn chơi môn thể thao nào và vào thời gian nào ạ?"
            )
            raw_output = {
                "intent": "general_inquiry" if not rag_sources else "knowledge_faq",
                "entities": last_entities,
                "need_clarification": False,
                "clarification_question": None,
                "requires_user_confirmation": False,
                "confirmation_payload": None,
                "reply_message": default_reply,
                "rag_sources": rag_sources,
                "suggestions": [
                    "Tìm sân bóng đá Quận 1",
                    "Tìm sân cầu lông hôm nay",
                    "Hỏi giá thuê sân tennis"
                ]
            }

        # -------------------------------------------------------------
        # BƯỚC 2.7: GỢI Ý GIẢI ĐẤU THEO NGỮ CẢNH (MAX 1 LẦN / GIẢI / PHIÊN)
        # -------------------------------------------------------------
        if (
            intent in ["hold_slot", "search_fields", "check_availability", "check_price"]
            and not raw_output.get("need_clarification")
            and last_entities.get("sport_type")
            and raw_output.get("reply_message")
        ):
            try:
                cs = await booking_advisor.get_contextual_tournament_cross_sell(
                    session_id=session_id,
                    sport_type=last_entities.get("sport_type"),
                    branch_name=last_entities.get("branch"),
                    user_id=user_id,
                    history_texts=session.get("history", []),
                )
                if cs and cs.get("sentence"):
                    raw_output["reply_message"] = f"{str(raw_output['reply_message']).rstrip()}\n\n{cs['sentence']}"
                    cross_sell_payload = {
                        "slug": cs["slug"],
                        "title": cs["title"],
                        "url": cs["detail_url"],
                    }
            except Exception:
                pass

        # -------------------------------------------------------------
        # BƯỚC 3: KIỂM SOÁT ĐẦU RA BẰNG LỚP 3 OUTPUT VALIDATOR
        # -------------------------------------------------------------
        is_valid, validated_output, val_msg = AgentOutputValidator.validate_and_sanitize(raw_output)

        # -------------------------------------------------------------
        # BƯỚC 4: CHE GIẤU PII & LƯU LỊCH SỬ HỘI THOẠI VÀO CSDL
        # -------------------------------------------------------------
        masked_user_msg = InputGuardrail.mask_pii_and_secrets(user_message)
        masked_assistant_msg = InputGuardrail.mask_pii_and_secrets(validated_output.get("reply_message", ""))

        try:
            execute_non_query(
                """
                INSERT INTO ai_agent_conversations (session_id, user_id, role, content, intent, extracted_entities, created_at)
                VALUES (%s, %s, 'user', %s, %s, %s, GETDATE())
                """,
                (session_id, user_id, masked_user_msg, intent, json.dumps(entities))
            )
            execute_non_query(
                """
                INSERT INTO ai_agent_conversations (session_id, user_id, role, content, intent, extracted_entities, created_at)
                VALUES (%s, %s, 'assistant', %s, %s, %s, GETDATE())
                """,
                (session_id, user_id, masked_assistant_msg, intent, json.dumps(entities))
            )
        except Exception:
            pass

        # Lưu vào bộ nhớ lịch sử ngắn hạn của session
        hist = session.setdefault("history", [])
        hist.append(f"Khách: {masked_user_msg}")
        hist.append(f"AI: {masked_assistant_msg}")
        if len(hist) > 10:
            session["history"] = hist[-10:]

        result_payload = dict(validated_output)
        result_payload["reply"] = validated_output.get("reply_message")
        result_payload["proposed_booking"] = validated_output.get("confirmation_payload")
        
        executed_tool = None
        if intent == "check_tournaments":
            executed_tool = "get_live_tournaments"
        elif intent in ["search_fields", "check_availability"] and not validated_output.get("need_clarification"):
            executed_tool = "find_available_fields"
        elif intent == "confirm_hold" and not validated_output.get("need_clarification"):
            executed_tool = "create_booking_hold"
        elif intent == "check_price":
            executed_tool = "check_slot_and_pricing"
            
        result_payload["executed_tool"] = executed_tool
        result_payload["session_id"] = session_id
        result_payload["user_role"] = user_role
        if live_tournaments_payload is not None:
            result_payload["tournaments"] = live_tournaments_payload
        if cross_sell_payload is not None:
            result_payload["cross_sell_tournament"] = cross_sell_payload

        # Tầng 7: Tự động lưu vào Semantic Cache nếu là luồng FAQ_POLICY vừa sinh hợp lệ (Cache Miss -> Store)
        if route_name == ROUTE_FAQ_POLICY and cache_status == "MISS" and is_valid:
            try:
                SemanticCache.get_instance().store(
                    query=user_message,
                    response_payload=validated_output,
                    intent_route=ROUTE_FAQ_POLICY,
                    persona_role=user_role or "user",
                    branch_scope=int(last_entities.get("branch_id") or 0)
                )
            except Exception as e:
                pass

        elapsed_ms = round((time.time() - t_start) * 1000, 2)
        span_timer.record("total_e2e_ms", elapsed_ms)

        tracer.record_trace(
            session_id=session_id,
            user_role=user_role or "user",
            intent_route=route_name,
            cache_status=cache_status,
            latencies=span_timer.get_all(),
            metadata={
                "raw_query": user_message,
                "raw_reply": result_payload.get("reply_message") or result_payload.get("reply"),
                "mcp_tool_name": executed_tool,
                "mcp_status": "success" if executed_tool else None,
                "prompt_tokens_est": int(len(user_message) / 3.2),
                "completion_tokens_est": int(len(str(result_payload.get("reply", ""))) / 3.2),
                "model_name": "sporty-booking-agent:latest"
            },
            user_id=user_id,
            trace_id=trace_id,
            error_flag=not is_valid
        )

        result_payload["route"] = route_name
        result_payload["cache_status"] = cache_status
        result_payload["trace_id"] = trace_id
        result_payload["latency_ms"] = elapsed_ms
        return result_payload

    async def chat_stream(
        self,
        user_message: str,
        session_id: str = "default_session",
        user_id: Optional[int] = None,
        user_role: Optional[str] = "user"
    ) -> AsyncGenerator[Dict[str, Any], None]:
        """
        Xử lý hội thoại và truyền phát kết quả theo chuẩn SSE Streaming (Server-Sent Events)
        Tích hợp Semantic Cache Hit / Small Talk phát tức thì trong < 10ms (0% GPU).
        """
        # 1. Rào chắn Lớp 1: Input Guardrail
        is_safe, violation_type, rejection_payload = InputGuardrail.inspect(user_message)
        if not is_safe and rejection_payload:
            rejection_text = rejection_payload.get("reply_message", "")
            words = rejection_text.split(" ")
            for i, word in enumerate(words):
                token = word if i == 0 else " " + word
                yield {"token": token, "done": False}
                await asyncio.sleep(0.01)

            yield {
                "token": "",
                "done": True,
                "session_id": session_id,
                "blocked_by_guardrail": True,
                "violation_type": violation_type,
                "reply": rejection_text,
                "route": "GUARDRAIL_BLOCKED",
                "cache_status": "BYPASS",
                "suggestions": ["Đặt sân bóng đá", "Tìm sân cầu lông"]
            }
            return

        # 2. Xử lý logic và NLU thông thường kết hợp Router & Semantic Cache
        result_payload = await self.chat(
            user_message=user_message,
            session_id=session_id,
            user_id=user_id,
            user_role=user_role
        )

        full_reply = result_payload.get("reply_message") or result_payload.get("reply") or ""
        route_name = result_payload.get("route", ROUTE_BOOKING_ACTION)
        cache_stat = result_payload.get("cache_status", "BYPASS")
        
        # 3. Stream phản hồi
        # Nếu là Small Talk hoặc Cache Hit: Stream siêu nhanh (0.005s) vì đã có sẵn nội dung
        sleep_interval = 0.005 if (route_name == ROUTE_SMALL_TALK or cache_stat == "HIT") else 0.015
        words = full_reply.split(" ")
        for i, word in enumerate(words):
            token = word if i == 0 else " " + word
            yield {"token": token, "done": False}
            await asyncio.sleep(sleep_interval)

        # Event kết thúc (done: true) kèm đầy đủ metadata chuẩn Giai đoạn S3
        yield {
            "token": "",
            "done": True,
            "session_id": session_id,
            "intent": result_payload.get("intent"),
            "route": route_name,
            "cache_status": cache_stat,
            "trace_id": result_payload.get("trace_id"),
            "latency_ms": result_payload.get("latency_ms", 0.0),
            "entities": result_payload.get("entities"),
            "need_clarification": result_payload.get("need_clarification"),
            "requires_user_confirmation": result_payload.get("requires_user_confirmation"),
            "confirmation_payload": result_payload.get("confirmation_payload"),
            "proposed_booking": result_payload.get("proposed_booking"),
            "executed_tool": result_payload.get("executed_tool"),
            "rag_sources": result_payload.get("rag_sources"),
            "suggestions": result_payload.get("suggestions"),
            "reply": full_reply
        }

booking_agent = BookingAgent()
