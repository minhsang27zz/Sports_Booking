"""
SPORTY AI - JSON SCHEMA VALIDATOR & BUSINESS INTEGRITY ENFORCER
File: services/4-ai-service/app/booking_agent/json_schema_validator.py

Tích hợp Pydantic Schema Validator, Rào chắn biên độ giá (Business Bounds)
và cơ chế Bắt buộc Xác nhận (Confirmation Lock).
"""

import json
from typing import Dict, Any, Tuple, Optional
from jsonschema import validate, ValidationError
from app.booking_agent.guardrails import (
    BusinessBounds,
    InputGuardrail,
    OutputValidatorAndSelfCorrector,
    AgentOutputSchema,
    ExtractedEntitiesSchema
)

AGENT_RESPONSE_SCHEMA = {
    "type": "object",
    "properties": {
        "intent": {
            "type": "string",
            "enum": ["search_fields", "check_availability", "hold_slot", "confirm_hold", "check_price", "general_inquiry"]
        },
        "entities": {
            "type": "object",
            "properties": {
                "sport_type": {"type": ["string", "null"]},
                "date": {"type": ["string", "null"]},
                "start_time": {"type": ["string", "null"]},
                "end_time": {"type": ["string", "null"]},
                "branch": {"type": ["string", "null"]},
                "budget": {"type": ["number", "null"]},
                "court_format": {"type": ["string", "null"]},
                "surface": {"type": ["string", "null"]}
            },
            "required": ["sport_type", "date", "start_time", "end_time"]
        },
        "need_clarification": {"type": "boolean"},
        "clarification_question": {"type": ["string", "null"]},
        "requires_user_confirmation": {"type": "boolean"},
        "confirmation_payload": {
            "type": ["object", "null"],
            "properties": {
                "field_id": {"type": "integer"},
                "field_name": {"type": "string"},
                "sport_type": {"type": ["string", "null"]},
                "date": {"type": "string"},
                "start_time": {"type": "string"},
                "end_time": {"type": "string"},
                "time_slot": {"type": "string"},
                "price": {"type": "number"}
            }
        },
        "reply_message": {"type": "string"},
        "suggestions": {
            "type": "array",
            "items": {"type": "string"}
        }
    },
    "required": ["intent", "entities", "need_clarification", "requires_user_confirmation", "reply_message"]
}

class AgentOutputValidator:
    """
    Kiểm soát đầu ra của LLM bằng Pydantic Schema, JSON Schema và Quy tắc Nghiệp vụ (Business Rules).
    """

    @staticmethod
    def validate_and_sanitize(data: Dict[str, Any]) -> Tuple[bool, Dict[str, Any], str]:
        # 1. Thẩm định qua Pydantic schema của Tầng 6
        is_pydantic_valid, pydantic_dict, pydantic_err = OutputValidatorAndSelfCorrector.validate_agent_output(data)
        if is_pydantic_valid and pydantic_dict:
            return True, pydantic_dict, "Validation passed (Pydantic)"

        # 2. Dự phòng với JSON Schema
        sanitized = {
            "intent": data.get("intent", "general_inquiry") if isinstance(data, dict) else "general_inquiry",
            "entities": {
                "sport_type": data.get("entities", {}).get("sport_type") if isinstance(data, dict) else None,
                "date": data.get("entities", {}).get("date") if isinstance(data, dict) else None,
                "start_time": data.get("entities", {}).get("start_time") if isinstance(data, dict) else None,
                "end_time": data.get("entities", {}).get("end_time") if isinstance(data, dict) else None,
                "branch": data.get("entities", {}).get("branch") if isinstance(data, dict) else None,
                "budget": data.get("entities", {}).get("budget") if isinstance(data, dict) else None,
                "court_format": data.get("entities", {}).get("court_format") if isinstance(data, dict) else None,
                "surface": data.get("entities", {}).get("surface") if isinstance(data, dict) else None,
            },
            "need_clarification": bool(data.get("need_clarification", False)) if isinstance(data, dict) else False,
            "clarification_question": data.get("clarification_question") if isinstance(data, dict) else None,
            "requires_user_confirmation": bool(data.get("requires_user_confirmation", False)) if isinstance(data, dict) else False,
            "confirmation_payload": data.get("confirmation_payload") if isinstance(data, dict) else None,
            "reply_message": data.get("reply_message", "SPORTY AI sẵn sàng hỗ trợ bạn!") if isinstance(data, dict) else "SPORTY AI sẵn sàng hỗ trợ bạn!",
            "suggestions": data.get("suggestions", [
                "Tìm sân bóng đá Quận 1",
                "Kiểm tra sân cầu lông chiều nay",
                "Xem bảng giá giờ cao điểm"
            ]) if isinstance(data, dict) else []
        }

        try:
            validate(instance=sanitized, schema=AGENT_RESPONSE_SCHEMA)
            return True, sanitized, "Validation passed"
        except ValidationError as e:
            return False, sanitized, f"JSON Schema Validation Error: {e.message}"

    @staticmethod
    def enforce_confirmation_rule(
        intent: str,
        entities: Dict[str, Any],
        proposed_field: Dict[str, Any]
    ) -> Dict[str, Any]:
        """
        Quy tắc nghiệp vụ cốt lõi:
        Khi khách muốn đặt sân (hold_slot), AI KHÔNG ĐƯỢC TỰ Ý GHI DỮ LIỆU.
        AI phải tạo đề xuất và YÊU CẦU NGƯỜI DÙNG XÁC NHẬN.
        Đồng thời kẹp biên độ giá trong khoảng [60% - 110%] so với giá gốc.
        """
        base_price = float(proposed_field.get("price") or proposed_field.get("base_price") or 200000)
        proposed_price = float(proposed_field.get("current_price") or base_price)
        
        # Áp dụng kẹp cứng biên độ giá nghiệp vụ (Business Bounds)
        clamped_price, was_clamped = BusinessBounds.clamp_price(proposed_price, base_price)

        field_name = proposed_field.get("name") or proposed_field.get("field_name") or "Sân thể thao SPORTY"
        date_str = entities.get("date") or "hôm nay"
        time_slot = f"{entities.get('start_time', '18:00')} - {entities.get('end_time', '19:00')}"
        
        confirmation_payload = {
            "field_id": proposed_field.get("id") or proposed_field.get("field_id") or 1,
            "field_name": field_name,
            "sport_type": entities.get("sport_type"),
            "date": date_str,
            "start_time": entities.get("start_time", "18:00"),
            "end_time": entities.get("end_time", "19:00"),
            "time_slot": time_slot,
            "price": clamped_price,
            "original_price": base_price,
            "price_clamped": was_clamped,
            "hold_duration_minutes": 10
        }

        reply_message = (
            f"SPORTY gợi ý cho bạn: **{field_name}** trống vào khung giờ **{time_slot}** ngày **{date_str}**.\n"
            f"Giá thuê: **{clamped_price:,.0f} đ** (giữ chỗ trong 10 phút để bạn hoàn tất thanh toán).\n\n"
            f"👉 Bạn có xác nhận muốn giữ sân này không ạ? (Vui lòng bấm 'Xác nhận' hoặc nhắn 'Đồng ý' nhé)."
        )

        return {
            "intent": "hold_slot",
            "entities": entities,
            "need_clarification": False,
            "clarification_question": None,
            "requires_user_confirmation": True,
            "confirmation_payload": confirmation_payload,
            "reply_message": reply_message,
            "suggestions": ["Xác nhận giữ sân", "Đổi khung giờ khác", "Xem sân khác"]
        }
