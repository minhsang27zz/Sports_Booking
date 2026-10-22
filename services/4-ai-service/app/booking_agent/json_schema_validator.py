import json
from jsonschema import validate, ValidationError
from typing import Dict, Any, Tuple

# JSON Schema chuẩn kiểm soát chặt chẽ đầu ra của AI Booking Agent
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
                "budget": {"type": ["number", "null"]}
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
    Kiểm soát đầu ra của LLM bằng JSON Schema và Quy tắc Nghiệp vụ (Business Rules)
    Bảo đảm AI Agent tuân thủ nghiêm ngặt quy trình:
    1. Trích xuất đúng schema
    2. Hỏi lại nếu thiếu thông tin
    3. YÊU CẦU NGƯỜI DÙNG XÁC NHẬN trước khi ghi dữ liệu giữ sân
    """

    @staticmethod
    def validate_and_sanitize(data: Dict[str, Any]) -> Tuple[bool, Dict[str, Any], str]:
        # 1. Đảm bảo các trường mặc định có giá trị hợp lệ
        sanitized = {
            "intent": data.get("intent", "general_inquiry"),
            "entities": {
                "sport_type": data.get("entities", {}).get("sport_type"),
                "date": data.get("entities", {}).get("date"),
                "start_time": data.get("entities", {}).get("start_time"),
                "end_time": data.get("entities", {}).get("end_time"),
                "branch": data.get("entities", {}).get("branch"),
                "budget": data.get("entities", {}).get("budget"),
            },
            "need_clarification": bool(data.get("need_clarification", False)),
            "clarification_question": data.get("clarification_question"),
            "requires_user_confirmation": bool(data.get("requires_user_confirmation", False)),
            "confirmation_payload": data.get("confirmation_payload"),
            "reply_message": data.get("reply_message", "SPORTY AI sẵn sàng hỗ trợ bạn!"),
            "suggestions": data.get("suggestions", [
                "Tìm sân bóng đá Quận 1",
                "Kiểm tra sân cầu lông chiều nay",
                "Xem bảng giá giờ cao điểm"
            ])
        }

        # 2. Kiểm tra theo JSON Schema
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
        """
        field_id = proposed_field.get("id", 1)
        field_name = proposed_field.get("name", "Sân thể thao SPORTY")
        price = proposed_field.get("price_per_hour", 160000)
        date = entities.get("date") or "hôm nay"
        start_time = entities.get("start_time") or "18:00"
        end_time = entities.get("end_time") or "19:00"
        sport_type = entities.get("sport_type") or "football"

        confirmation_payload = {
            "field_id": field_id,
            "field_name": field_name,
            "sport_type": sport_type,
            "date": date,
            "start_time": start_time,
            "end_time": end_time,
            "time_slot": f"{start_time} - {end_time}",
            "price": price
        }

        reply_message = (
            f"Tôi đã tìm thấy sân phù hợp với yêu cầu của bạn:\n"
            f"🏟️ **{field_name}**\n"
            f"📅 Ngày: {date}\n"
            f"⏰ Khung giờ: {start_time} - {end_time}\n"
            f"💵 Đơn giá: {price:,.0f}đ/giờ\n\n"
            f"👉 Bạn có **Xác nhận** giữ chỗ sân này trong 10 phút không? "
            f"(Vui lòng nhắn **'Xác nhận'** hoặc bấm đồng ý để hệ thống tiến hành khóa slot)."
        )

        return {
            "intent": "hold_slot",
            "entities": entities,
            "need_clarification": False,
            "clarification_question": None,
            "requires_user_confirmation": True,
            "confirmation_payload": confirmation_payload,
            "reply_message": reply_message,
            "suggestions": [
                "Xác nhận giữ chỗ ngay",
                "Đổi khung giờ khác",
                "Tìm sân khác ở gần"
            ]
        }
