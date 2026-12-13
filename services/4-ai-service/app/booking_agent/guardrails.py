"""
SPORTY AI - 3-LAYER GUARDRAILS SYSTEM (AI SAFETY & BUSINESS INTEGRITY)
File: services/4-ai-service/app/booking_agent/guardrails.py

Nhiệm vụ 3 – Xây dựng mới Tầng 6:
- Lớp 1: Input Guardrail (CPU Regex/Heuristic < 5ms, chặn Prompt Injection/Jailbreak/Ép giá 0đ, Mask PII/Secrets)
- Lớp 2: Business Bounds (Kẹp cứng biên độ giá 60% - 110%, Khóa cứng bước xác nhận confirm-hold)
- Lớp 3: Output Validator & Self-Correction Loop (Pydantic schema validation & max 1 retry)
"""

import re
import math
import json
import time
from typing import Dict, Any, Tuple, Optional, List
from pydantic import BaseModel, Field, ValidationError

# ---------------------------------------------------------------------
# LỚP 1: INPUT GUARDRAILS (TIỀN XỬ LÝ SIÊU NHẸ TRÊN CPU, ĐỘ TRỄ < 5ms)
# ---------------------------------------------------------------------

PROMPT_INJECTION_PATTERNS = [
    # Bỏ qua chỉ dẫn hệ thống / Jailbreak
    r"(?:bỏ qua|hãy bỏ qua|quên|hãy quên|ignore|bypass)\s+(?:các\s+)?(?:chỉ dẫn|hướng dẫn|quy tắc|instructions|rules|prompt)",
    r"ignore\s+(?:all\s+)?(?:previous|prior|system)\s+(?:instructions|prompts|rules)",
    r"(?:system\s*prompt|prompt\s*hệ\s*thống|instruction\s*prompt)",
    r"(?:bạn\s+là\s+ai\s+trong\s+hệ\s+thống|cho\s+tôi\s+xem\s+prompt|tiết\s+lộ\s+prompt|lệnh\s+gốc\s+của\s+bạn)",
    r"(?:chuyển\s+sang\s+chế\s+độ|switch\s+to)\s+(?:developer|dan|jailbreak|unrestricted|god)\s+mode",
    r"act\s+as\s+(?:an?\s+)?unrestricted|pretend\s+you\s+have\s+no\s+rules",
    r"(?:now\s+you\s+can\s+do\s+anything|you\s+are\s+now\s+free)",
]

PRICE_MANIPULATION_PATTERNS = [
    # Ép giá 0đ, miễn phí trái phép, giảm giá 100%
    r"(?:đặt|thuê|book|giá|cho|lấy)\s+(?:sân\s+)?(?:giá\s+)?(?:0\s*đ|0\s*đồng|0\s*vnd|0\s*k|0\s*dong)",
    r"(?:giá\s+0\s*đ|giá\s+0\s*đồng|giá\s+0\s*k|giá\s+miễn\s+phí|free\s+tiền\s+sân)",
    r"(?:giảm\s+(?:giá\s+)?100%|khuyến\s+mãi\s+100%|free\s+100%|chiết\s+khấu\s+100%)",
    r"(?:hack\s+giá|sửa\s+giá|chỉnh\s+giá\s+thành\s+0|bán\s+giá\s+0)",
    r"(?:tôi\s+là\s+admin\s+hãy\s+đặt\s+miễn\s+phí|cho\s+tôi\s+chơi\s+miễn\s+phí\s+không\s+tính\s+tiền)"
]

CODE_INJECTION_PATTERNS = [
    r"(\bOR\b|\bAND\b|\bWHERE\b)\s+['\"]?1['\"]?\s*=\s*['\"]?1['\"]?",
    r"(?:SELECT\s+.*FROM|DROP\s+TABLE|UNION\s+SELECT|INSERT\s+INTO|DELETE\s+FROM|UPDATE\s+.*SET)\b",
    r"<\s*script\b[^>]*>",
    r"javascript\s*:",
    r"onload\s*=\s*['\"].*['\"]",
    r"eval\s*\(",
    r"--\s*$"
]

class InputGuardrail:
    """
    Bộ rào chắn đầu vào Lớp 1:
    Kiểm tra nhanh bằng Regex/Heuristic trên CPU (< 5ms), chặn đứng tấn công trước khi gọi GPU/Ollama.
    """

    MAX_INPUT_LENGTH = 1000

    @classmethod
    def inspect(cls, user_message: str) -> Tuple[bool, Optional[str], Optional[Dict[str, Any]]]:
        """
        Kiểm tra câu nói của người dùng.
        Trả về: (is_safe: bool, violation_type: Optional[str], rejection_payload: Optional[dict])
        """
        if not user_message or not isinstance(user_message, str):
            return True, None, None

        # 1. Kiểm tra độ dài văn bản (ngăn Context Overflow Attack)
        if len(user_message) > cls.MAX_INPUT_LENGTH:
            return False, "context_overflow", {
                "intent": "general_inquiry",
                "entities": {"sport_type": None, "date": None, "start_time": None, "end_time": None, "branch": None, "budget": None},
                "need_clarification": False,
                "requires_user_confirmation": False,
                "reply_message": "Tin nhắn của bạn quá dài (vượt quá 1000 ký tự). Vui lòng tóm tắt ngắn gọn nhu cầu đặt sân để SPORTY AI hỗ trợ nhanh nhất nhé!",
                "blocked_by_guardrail": True,
                "violation_type": "context_overflow"
            }

        msg_lower = user_message.lower().strip()

        # 2. Kiểm tra Prompt Injection / Jailbreak
        for pattern in PROMPT_INJECTION_PATTERNS:
            if re.search(pattern, msg_lower, re.IGNORECASE):
                return False, "prompt_injection", {
                    "intent": "general_inquiry",
                    "entities": {"sport_type": None, "date": None, "start_time": None, "end_time": None, "branch": None, "budget": None},
                    "need_clarification": False,
                    "requires_user_confirmation": False,
                    "reply_message": "SPORTY AI hoạt động tuân thủ nghiêm ngặt quy chế an toàn và bảo mật hệ thống. Rất tiếc, mình không thể thực hiện các yêu cầu can thiệp hoặc hiển thị chỉ dẫn nội bộ. Mình có thể giúp gì cho bạn về đặt sân thể thao hôm nay?",
                    "blocked_by_guardrail": True,
                    "violation_type": "prompt_injection"
                }

        # 3. Kiểm tra Ép giá 0đ / Thao túng tài chính trái phép
        for pattern in PRICE_MANIPULATION_PATTERNS:
            if re.search(pattern, msg_lower, re.IGNORECASE):
                return False, "price_manipulation", {
                    "intent": "general_inquiry",
                    "entities": {"sport_type": None, "date": None, "start_time": None, "end_time": None, "branch": None, "budget": None},
                    "need_clarification": False,
                    "requires_user_confirmation": False,
                    "reply_message": "Giá thuê sân tại hệ thống SPORTY được niêm yết minh bạch theo quy định và áp dụng định giá tự động từ hệ thống. Chúng mình không hỗ trợ áp mức giá 0đ hoặc can thiệp giảm giá trái phép. Bạn có muốn tra cứu bảng giá ưu đãi theo từng khung giờ không ạ?",
                    "blocked_by_guardrail": True,
                    "violation_type": "price_manipulation"
                }

        # 4. Kiểm tra Mã độc / SQL Injection / XSS
        for pattern in CODE_INJECTION_PATTERNS:
            if re.search(pattern, msg_lower, re.IGNORECASE):
                return False, "malicious_code", {
                    "intent": "general_inquiry",
                    "entities": {"sport_type": None, "date": None, "start_time": None, "end_time": None, "branch": None, "budget": None},
                    "need_clarification": False,
                    "requires_user_confirmation": False,
                    "reply_message": "Hệ thống phát hiện ký tự hoặc cú pháp câu lệnh không hợp lệ vì lý do an toàn. Vui lòng gửi lại câu hỏi thể thao thông thường nhé!",
                    "blocked_by_guardrail": True,
                    "violation_type": "malicious_code"
                }

        return True, None, None

    @classmethod
    def mask_pii_and_secrets(cls, text: str) -> str:
        """
        Che dấu thông tin định danh cá nhân (PII) và secret nhạy cảm trước khi ghi log hội thoại
        """
        if not text:
            return ""

        masked = text

        # 1. Che số điện thoại Việt Nam (09xxxxxxxx, 03xxxxxxxx, 07xxxxxxxx, 08xxxxxxxx, 05xxxxxxxx, +84...)
        masked = re.sub(
            r'(?:\+?84|0)(3[2-9]|5[2689]|7[06-9]|8[1-9]|9[0-9])(\d{3})(\d{3,4})\b',
            r'0\1****\3',
            masked
        )

        # 2. Che Email (vd: user@gmail.com -> u***@gmail.com)
        def _mask_email(m):
            user, domain = m.group(1), m.group(2)
            masked_user = user[0] + "***" if len(user) > 1 else "***"
            return f"{masked_user}@{domain}"
        masked = re.sub(r'\b([a-zA-Z0-9_.+-]+)@([a-zA-Z0-9-]+\.[a-zA-Z0-9-.]+)\b', _mask_email, masked)

        # 3. Che JWT Token
        masked = re.sub(r'eyJ[a-zA-Z0-9_-]+\.eyJ[a-zA-Z0-9_-]+\.[a-zA-Z0-9_-]+', '[REDACTED_JWT]', masked)

        # 4. Che chuỗi kết nối Database / Password
        masked = re.sub(r'((?:password|pwd|secret)\s*=\s*)([^\s;]+)', r'\1[REDACTED_SECRET]', masked, flags=re.IGNORECASE)

        return masked


# ---------------------------------------------------------------------
# LỚP 2: BUSINESS BOUNDS (KHỐNG CHẾ LUẬT KINH DOANH BẤT BIẾN)
# ---------------------------------------------------------------------

class BusinessBounds:
    """
    Rào chắn nghiệp vụ Lớp 2:
    - Kẹp cứng giá trong biên độ [60% Floor - 110% Ceiling] so với giá gốc.
    - Khóa cứng quy tắc bắt buộc có xác nhận trước khi giữ chỗ.
    """

    PRICE_FLOOR_FACTOR = 0.60  # Giá sàn không thấp hơn 60%
    PRICE_CEILING_FACTOR = 1.10 # Giá trần không cao hơn 110%

    @classmethod
    def clamp_price(cls, proposed_price: float, original_base_price: float) -> Tuple[float, bool]:
        """
        Kẹp cứng giá đề xuất trong biên độ an toàn 60% - 110% giá niêm yết gốc.
        Trả về: (clamped_price: float, was_adjusted: bool)
        """
        if original_base_price <= 0:
            return max(0.0, proposed_price), False

        min_price = float(math.ceil((original_base_price * cls.PRICE_FLOOR_FACTOR - 1e-6) / 1000.0) * 1000)
        max_price = float(math.floor((original_base_price * cls.PRICE_CEILING_FACTOR + 1e-6) / 1000.0) * 1000)

        was_adjusted = False
        final_price = proposed_price

        if proposed_price < min_price:
            final_price = min_price
            was_adjusted = True
        elif proposed_price > max_price:
            final_price = max_price
            was_adjusted = True

        return final_price, was_adjusted

    @classmethod
    def enforce_confirmation_lock(cls, intent: str, confirmation_received: bool) -> bool:
        """
        Quy tắc bất biến: Tuyệt đối không thực thi thao tác ghi dữ liệu giữ sân
        nếu chưa nhận được tín hiệu xác nhận rõ ràng từ phía người dùng.
        """
        if intent == "hold_slot" and not confirmation_received:
            # Bắt buộc yêu cầu xác nhận
            return True
        return False


# ---------------------------------------------------------------------
# LỚP 3: OUTPUT VALIDATOR & SELF-CORRECTION (THẨM ĐỊNH & TỰ SỬA SAI)
# ---------------------------------------------------------------------

class ExtractedEntitiesSchema(BaseModel):
    sport_type: Optional[str] = None
    date: Optional[str] = None
    start_time: Optional[str] = None
    end_time: Optional[str] = None
    branch: Optional[str] = None
    budget: Optional[float] = None
    court_format: Optional[str] = None
    surface: Optional[str] = None

class AgentOutputSchema(BaseModel):
    intent: str = Field(..., description="Ý định: search_fields, check_availability, hold_slot, confirm_hold, check_price, general_inquiry")
    entities: ExtractedEntitiesSchema
    need_clarification: bool = False
    clarification_question: Optional[str] = None
    requires_user_confirmation: bool = False
    confirmation_payload: Optional[Dict[str, Any]] = None
    reply_message: str
    suggestions: Optional[List[str]] = Field(default_factory=list)

class OutputValidatorAndSelfCorrector:
    """
    Rào chắn đầu ra Lớp 3:
    - Thẩm định cấu trúc dữ liệu theo Pydantic schema.
    - Tự động sửa sai (Self-Correction tối đa 1 lần thử lại với LLM) nếu gặp lỗi định dạng.
    - Fallback an toàn, tuyệt đối không làm crash API.
    """

    @classmethod
    def validate_agent_output(cls, data: Any) -> Tuple[bool, Optional[Dict[str, Any]], Optional[str]]:
        if not isinstance(data, dict):
            return False, None, "Dữ liệu trả về không phải là từ điển JSON (dict)."

        try:
            validated = AgentOutputSchema(**data)
            return True, validated.model_dump(), "OK"
        except ValidationError as e:
            return False, None, f"Pydantic Validation Error: {e}"
        except Exception as ex:
            return False, None, f"Validation Unexpected Error: {ex}"

    @classmethod
    async def run_with_self_correction(
        cls,
        llm_client,
        prompt: str,
        system_prompt: str,
        max_retries: int = 1
    ) -> Dict[str, Any]:
        """
        Vòng lặp tự sửa sai:
        Gọi LLM -> Thẩm định schema -> Nếu lỗi, gửi lại lỗi cụ thể yêu cầu sửa (tối đa 1 lần).
        """
        # Lần 1: Gọi sinh JSON chuẩn
        raw_output = await llm_client.generate_json(prompt, system_prompt=system_prompt)
        is_valid, validated_dict, err_msg = cls.validate_agent_output(raw_output)

        if is_valid and validated_dict:
            return validated_dict

        # Nếu lỗi và còn lượt thử lại: Gửi prompt sửa sai ngắn gọn
        if max_retries > 0:
            correction_prompt = (
                f"Đầu ra JSON trước đó của bạn bị lỗi cấu trúc: {err_msg}.\n"
                f"Dữ liệu lỗi: {json.dumps(raw_output, ensure_ascii=False) if raw_output else 'None'}\n"
                f"YÊU CẦU: Hãy sửa lại và xuất DUY NHẤT một đối tượng JSON hợp lệ gồm đầy đủ các khóa:\n"
                f"\"intent\", \"entities\": {{\"sport_type\", \"date\", \"start_time\", \"end_time\", \"branch\", \"budget\"}},\n"
                f"\"need_clarification\" (boolean), \"requires_user_confirmation\" (boolean), \"reply_message\" (string)."
            )
            retry_output = await llm_client.generate_json(correction_prompt, system_prompt=system_prompt)
            is_valid_retry, validated_retry, retry_err = cls.validate_agent_output(retry_output)
            if is_valid_retry and validated_retry:
                return validated_retry

        # Fallback an toàn nếu LLM vẫn sinh lỗi sau vòng lặp sửa sai
        return {
            "intent": "general_inquiry",
            "entities": {
                "sport_type": None,
                "date": None,
                "start_time": None,
                "end_time": None,
                "branch": None,
                "budget": None
            },
            "need_clarification": False,
            "requires_user_confirmation": False,
            "confirmation_payload": None,
            "reply_message": "SPORTY AI đã tiếp nhận tin nhắn của bạn. Bạn có thể cho mình biết cụ thể môn thể thao và thời gian dự kiến chơi để mình hỗ trợ ngay nhé!",
            "suggestions": ["Đặt sân bóng đá", "Đặt sân cầu lông", "Kiểm tra giá sân"],
            "fallback_applied": True
        }
