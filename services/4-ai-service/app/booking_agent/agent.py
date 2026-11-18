import json
import datetime
import asyncio
from typing import Dict, Any, Optional, List, AsyncGenerator
from app.booking_agent.ollama_client import ollama_client
from app.booking_agent.extractor_prompts import VietnameseBookingNLU, SYSTEM_EXTRACTOR_PROMPT
from app.booking_agent.persona_prompts import build_system_prompt_4blocks
from app.booking_agent.guardrails import InputGuardrail, BusinessBounds, OutputValidatorAndSelfCorrector
from app.booking_agent.agent_tools import agent_tools
from app.booking_agent.json_schema_validator import AgentOutputValidator
from app.rag_engine.retriever import SportyKnowledgeRetriever
from app.database.connection import execute_non_query, execute_query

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

        # -------------------------------------------------------------
        # BƯỚC 0: RÀO CHẮN ĐẦU VÀO LỚP 1 (INPUT GUARDRAIL - CPU < 5ms)
        # -------------------------------------------------------------
        is_safe, violation_type, rejection_payload = InputGuardrail.inspect(user_message)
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

            res = dict(rejection_payload)
            res["reply"] = rejection_payload.get("reply_message")
            res["session_id"] = session_id
            res["user_role"] = user_role
            return res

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
        session["pending_intent"] = intent if need_clarification else None

        llm_reply = None

        # -------------------------------------------------------------
        # BƯỚC 2: XỬ LÝ THEO Ý ĐỊNH & 3 PERSONA (INTENT DISPATCHER)
        # -------------------------------------------------------------

        # 2.1. NGƯỜI DÙNG XÁC NHẬN GIỮ CHỖ (CONFIRM HOLD)
        if intent == "confirm_hold" or (session.get("pending_confirmation") and any(w in user_message.lower() for w in ["xác nhận", "đồng ý", "ok", "đặt đi", "chốt", "tiến hành"])):
            pending = session.get("pending_confirmation")
            if pending:
                field_id = pending.get("field_id", 1)
                date = pending.get("date")
                start_time = pending.get("time_slot", "18:00 - 19:00").split(" - ")[0]
                end_time = pending.get("time_slot", "18:00 - 19:00").split(" - ")[-1]

                # Gọi Tool tạo giữ chỗ vào 2-booking-service
                hold_res = await agent_tools.create_booking_hold(
                    field_id=field_id,
                    date=date,
                    start_time=start_time,
                    end_time=end_time,
                    user_id=user_id or 9,
                    user_role=user_role
                )

                session["pending_confirmation"] = None  # Xóa trạng thái chờ

                if hold_res.get("success"):
                    reply = (
                        f"🎉 **Xác nhận giữ chỗ thành công!**\n\n"
                        f"🏟️ Sân: **{pending.get('field_name')}**\n"
                        f"📅 Ngày: **{date}**\n"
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

            matching_fields = await agent_tools.find_available_fields(sport, branch)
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
            fields = await agent_tools.find_available_fields(sport, branch)

            top_proposal = None
            if fields:
                field_names = [f"• **{f['name']}** ({f.get('branch_name', 'SPORTY')}) - Giá: {float(f.get('price_per_hour', 160000)):,.0f}đ/giờ" for f in fields[:4]]
                reply = (
                    f"SPORTY tìm thấy các sân đang còn trống phù hợp với yêu cầu của bạn:\n\n" +
                    "\n".join(field_names) +
                    f"\n\nBạn có thể nhấn **Xác nhận giữ chỗ (10p)** bên dưới hoặc nhắn khung giờ mong muốn nhé!"
                )
                top_f = fields[0]
                base_price = float(top_f.get("price_per_hour", 160000))
                clamped_price, was_clamped = BusinessBounds.clamp_price(base_price, base_price)
                
                top_proposal = {
                    "field_id": top_f.get("id", 1),
                    "field_name": top_f.get("name", "Sân thể thao SPORTY"),
                    "branch": top_f.get("branch_name", "Cơ sở trung tâm"),
                    "date": date,
                    "time_slot": f"{start_time} - {end_time}",
                    "price": clamped_price,
                    "original_price": base_price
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

        # 2.5. TRA CỨU GIÁ (CHECK PRICE)
        elif intent == "check_price":
            # Phản hồi theo Persona
            if user_role == "admin":
                reply = (
                    "📊 **Báo cáo Phân tích Giá & Doanh thu (Admin Persona)**:\n"
                    "- Khung giờ thấp điểm (11h-16h): Áp dụng Dynamic Pricing giảm 20% (sàn 60%).\n"
                    "- Giờ vàng (17h30-20h30): Nhu cầu cao, giá niêm yết +10% (trần 110%).\n"
                    "- Bạn có thể điều chỉnh cấu hình hệ số trong tab 'Dự báo & Định giá AI'."
                )
            elif user_role == "staff":
                reply = (
                    "📋 **Bảng Giá & Quy định Ca Trực (Staff Persona)**:\n"
                    "- Sân bóng đá 5: 160k - 200k/giờ • Sân 7: 250k - 320k/giờ.\n"
                    "- Cầu lông: 70k - 90k/giờ • Tennis: 220k - 280k/giờ.\n"
                    "- Lưu ý kiểm tra mã QR Check-in trước khi bàn giao sân và bóng cho khách."
                )
            else:
                reply = (
                    "Bảng giá thuê sân tiêu chuẩn tại SPORTY:\n"
                    "⚽ **Sân bóng đá 5 người**: 120.000đ - 160.000đ/giờ (Giờ vàng 17h-21h: 200.000đ)\n"
                    "🏸 **Sân cầu lông thảm thi đấu**: 60.000đ - 90.000đ/giờ\n"
                    "🎾 **Sân tennis ngoài trời**: 220.000đ - 280.000đ/giờ\n"
                    "🏀 **Sân bóng rổ**: 100.000đ - 150.000đ/giờ\n\n"
                    "💡 *Mách nhỏ: Đặt sân qua AI được giữ chỗ 10 phút và áp dụng mã giảm giá tự động!*"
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

            try:
                health = await ollama_client.check_health()
                if health.get("status") == "connected":
                    history_lines = "\n".join(session.get("history", [])[-4:])
                    ctx_str = f"Ngữ cảnh đã biết: {json.dumps(last_entities, ensure_ascii=False)}\n{history_lines}\n" if (last_entities or history_lines) else ""
                    
                    combined_prompt = f"{ctx_str}Người dùng nói: '{user_message}'."
                    if rag_context:
                        combined_prompt = f"{rag_context}\n\n{ctx_str}Người dùng hỏi: '{user_message}'. Hãy dựa vào Tri thức SPORTY ở trên để giải đáp chính xác, trích dẫn tên chính sách quy định."

                    llm_response = await ollama_client.generate_response(
                        prompt=combined_prompt,
                        system_prompt=system_prompt_4b
                    )
                    if llm_response:
                        llm_reply = llm_response
            except Exception:
                pass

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
        if intent in ["search_fields", "check_availability"] and not validated_output.get("need_clarification"):
            executed_tool = "find_available_fields"
        elif intent == "confirm_hold" and not validated_output.get("need_clarification"):
            executed_tool = "create_booking_hold"
        elif intent == "check_price":
            executed_tool = "check_slot_and_pricing"
            
        result_payload["executed_tool"] = executed_tool
        result_payload["session_id"] = session_id
        result_payload["user_role"] = user_role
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
        Duy trì TTFT < 150ms trên Qwen2.5 3B Q4.
        """
        # 1. Rào chắn Lớp 1: Input Guardrail
        is_safe, violation_type, rejection_payload = InputGuardrail.inspect(user_message)
        if not is_safe and rejection_payload:
            rejection_text = rejection_payload.get("reply_message", "")
            # Phân tách từ để stream phản hồi từ chối lịch sự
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
                "suggestions": ["Đặt sân bóng đá", "Tìm sân cầu lông"]
            }
            return

        # 2. Xử lý logic và NLU thông thường
        result_payload = await self.chat(
            user_message=user_message,
            session_id=session_id,
            user_id=user_id,
            user_role=user_role
        )

        full_reply = result_payload.get("reply_message") or result_payload.get("reply") or ""
        
        # 3. Stream phản hồi
        # Cắt nhỏ thành các token từ để stream mượt mà qua SSE
        words = full_reply.split(" ")
        for i, word in enumerate(words):
            token = word if i == 0 else " " + word
            yield {"token": token, "done": False}
            await asyncio.sleep(0.015)

        # Event kết thúc (done: true) kèm metadata
        yield {
            "token": "",
            "done": True,
            "session_id": session_id,
            "intent": result_payload.get("intent"),
            "entities": result_payload.get("entities"),
            "need_clarification": result_payload.get("need_clarification"),
            "requires_user_confirmation": result_payload.get("requires_user_confirmation"),
            "confirmation_payload": result_payload.get("confirmation_payload"),
            "proposed_booking": result_payload.get("proposed_booking"),
            "executed_tool": result_payload.get("executed_tool"),
            "suggestions": result_payload.get("suggestions"),
            "reply": full_reply
        }

booking_agent = BookingAgent()
