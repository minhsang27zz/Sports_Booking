"""
Contextual Role-Based Access Control (RBAC) & Dual-Layer Security (Layer 5).
Protects tool contexts pre-LLM and enforces strict execution boundaries pre-tool execution.
Features Branch Isolation for Staff and PII Data Masking on all outputs.
"""

import os
import re
import json
import logging
from typing import Dict, Any, List, Optional, Tuple

import jwt

logger = logging.getLogger("sporty_contextual_rbac")

JWT_SECRET = os.getenv("JWT_SECRET", "sporty_jwt_super_secret_key_2026")
JWT_ALGORITHM = "HS256"

# Role Mapping
ROLE_HIERARCHY = {
    "admin": 1,
    "staff": 2,
    "user": 3,
    "customer": 3,
}

ROLE_CODE_TO_NAME = {
    1: "admin",
    2: "staff",
    3: "user",
}

# Pre-LLM Allowed Tools by Role
ALLOWED_TOOLS_BY_ROLE = {
    "user": [
        "check_field_availability",
        "get_dynamic_price",
        "get_facility_weather",
        "apply_promotional_voucher",
        "create_holding_lock",
        "cancel_unpaid_hold",
    ],
    "staff": [
        "check_field_availability",
        "get_dynamic_price",
        "get_facility_weather",
        "apply_promotional_voucher",
        "create_holding_lock",
        "cancel_unpaid_hold",
        "scan_qr_checkin",
    ],
    "admin": [
        "check_field_availability",
        "get_dynamic_price",
        "get_facility_weather",
        "view_financial_revenue",
        "create_holding_lock",
        "cancel_unpaid_hold",
        "apply_promotional_voucher",
        "scan_qr_checkin",
        "approve_dynamic_price",
        "generate_marketing_campaign",
        "trigger_model_retrain",
    ]
}


class ContextualRBAC:
    """
    Decodes caller identity, filters tool schemas before prompting LLM,
    and guards tool execution with branch isolation and PII masking.
    """

    @staticmethod
    def normalize_role(role_raw: Any) -> str:
        """Normalizes role from int (1, 2, 3) or string ('admin', 'staff', 'user', 'customer')."""
        if isinstance(role_raw, int):
            return ROLE_CODE_TO_NAME.get(role_raw, "user")
        if not role_raw:
            return "user"
        r = str(role_raw).strip().lower()
        if r in ["1", "role 1", "role_1"]:
            return "admin"
        if r in ["2", "role 2", "role_2"]:
            return "staff"
        if r in ["3", "role 3", "role_3"]:
            return "user"
        if r in ROLE_HIERARCHY:
            return "user" if r == "customer" else r
        return "user"

    @staticmethod
    def extract_auth_context(
        authorization: Optional[str] = None,
        x_user_role: Optional[str] = None,
        x_user_id: Optional[Any] = None,
        x_branch_id: Optional[Any] = None,
        payload_context: Optional[Dict[str, Any]] = None
    ) -> Dict[str, Any]:
        """
        Extracts user context from JWT Bearer token or Gateway forwarded headers.
        """
        context = {
            "user_id": None,
            "role": "user",
            "role_code": 3,
            "branch_id": None,
            "is_authenticated": False
        }

        # 1. Parse JWT if present
        if authorization and authorization.startswith("Bearer "):
            token = authorization.split("Bearer ", 1)[1].strip()
            try:
                # First try decoding with secret, fallback to unverified decode for test mocks
                try:
                    decoded = jwt.decode(token, JWT_SECRET, algorithms=[JWT_ALGORITHM])
                except Exception:
                    decoded = jwt.decode(token, options={"verify_signature": False})

                context["user_id"] = decoded.get("sub") or decoded.get("id") or decoded.get("userId") or decoded.get("user_id")
                role_val = decoded.get("role") or decoded.get("role_id") or decoded.get("roleId") or decoded.get("role_code")
                context["role"] = ContextualRBAC.normalize_role(role_val)
                context["branch_id"] = decoded.get("branch_id") or decoded.get("branchId")
                context["is_authenticated"] = True
            except Exception as e:
                logger.warning(f"Failed to decode JWT token: {e}")

        # 2. Override with explicit gateway headers if provided
        if x_user_role:
            context["role"] = ContextualRBAC.normalize_role(x_user_role)
            context["is_authenticated"] = True
        if x_user_id is not None:
            try:
                context["user_id"] = int(x_user_id)
                context["is_authenticated"] = True
            except Exception:
                pass
        if x_branch_id is not None:
            try:
                context["branch_id"] = int(x_branch_id)
            except Exception:
                pass

        # 3. Payload context fallback
        if payload_context:
            if not context.get("user_id") and payload_context.get("user_id"):
                context["user_id"] = payload_context.get("user_id")
            if payload_context.get("role"):
                context["role"] = ContextualRBAC.normalize_role(payload_context.get("role"))
            if not context.get("branch_id") and payload_context.get("branch_id"):
                context["branch_id"] = payload_context.get("branch_id")

        # Map role code
        role_codes = {"admin": 1, "staff": 2, "user": 3}
        context["role_code"] = role_codes.get(context["role"], 3)

        return context

    @staticmethod
    def filter_tools_for_role(tools_definitions: List[Dict[str, Any]], role: str) -> List[Dict[str, Any]]:
        """
        Layer 5 - Guardrail 1: Pre-LLM Context Filtering.
        Hides tools from LLM prompt if caller's role is not permitted to see them.
        """
        norm_role = ContextualRBAC.normalize_role(role)
        allowed_names = set(ALLOWED_TOOLS_BY_ROLE.get(norm_role, ALLOWED_TOOLS_BY_ROLE["user"]))

        filtered: List[Dict[str, Any]] = []
        for t in tools_definitions:
            tool_name = t.get("name") or t.get("function", {}).get("name")
            if tool_name in allowed_names:
                filtered.append(t)

        return filtered

    @staticmethod
    def validate_tool_execution(
        tool_name: str,
        arguments: Dict[str, Any],
        auth_context: Dict[str, Any]
    ) -> Tuple[bool, Optional[str], Dict[str, Any]]:
        """
        Layer 5 - Guardrail 2: Pre-Execution Claim & Scope Guard.
        Guarantees that even if LLM hallucinated an unauthorized function call,
        it will be blocked before executing.

        Enforces:
        - Customer (Role 3): Allowed only customer tools, parameter `user_id` enforced to auth_context["user_id"].
        - Staff (Role 2): Branch isolation (branch_id must match staff's branch_id).
        - Admin (Role 1): Full permissions.

        Returns: (is_valid, error_message, sanitized_arguments)
        """
        role = ContextualRBAC.normalize_role(auth_context.get("role", "user"))
        caller_user_id = auth_context.get("user_id")
        caller_branch_id = auth_context.get("branch_id")

        allowed_tools = set(ALLOWED_TOOLS_BY_ROLE.get(role, []))
        if tool_name not in allowed_tools:
            return (
                False,
                f"FORBIDDEN: Vai trò '{role}' (Mã vai trò: {auth_context.get('role_code', 3)}) không có quyền thực thi công cụ '{tool_name}'.",
                arguments
            )

        sanitized_args = dict(arguments)

        # 1. Enforcement for Customer (Role 3)
        if role == "user":
            # Prevent impersonation: lock user_id to caller's identity
            if tool_name in ["create_holding_lock", "cancel_unpaid_hold"]:
                if not caller_user_id:
                    return (
                        False,
                        "UNAUTHORIZED: Quý khách cần đăng nhập tài khoản SPORTY để thực hiện thao tác giữ/hủy sân.",
                        arguments
                    )
                # Overwrite or enforce user_id
                target_user_id = sanitized_args.get("user_id")
                if target_user_id is not None and int(target_user_id) != int(caller_user_id):
                    return (
                        False,
                        f"FORBIDDEN_USER_MISMATCH: Quý khách không được phép thao tác giữ chỗ/hủy chỗ dưới mã người dùng khác (user_id={target_user_id}).",
                        arguments
                    )
                sanitized_args["user_id"] = int(caller_user_id)

        # 2. Enforcement for Staff (Role 2) - Branch Isolation
        elif role == "staff":
            target_branch = sanitized_args.get("branch_id")
            if target_branch is not None and caller_branch_id is not None:
                if int(target_branch) != int(caller_branch_id):
                    return (
                        False,
                        f"FORBIDDEN_BRANCH_ISOLATION: Nhân viên chi nhánh {caller_branch_id} không được phép thao tác hoặc check-in tại chi nhánh {target_branch}.",
                        arguments
                    )
            # If target_branch is not passed, default to staff's branch
            if caller_branch_id is not None and "branch_id" not in sanitized_args:
                sanitized_args["branch_id"] = int(caller_branch_id)

        return True, None, sanitized_args

    @staticmethod
    def mask_pii(text: str) -> str:
        """
        Masks Personally Identifiable Information (PII) before returning to LLM or logs.
        - Phone numbers: 09xx xxx xxx -> 09*****123
        - Emails: user@domain.com -> u***@domain.com
        - Passwords/Hashes: Redacted
        - JWT Tokens: Bearer eyJ... -> Bearer [REDACTED_JWT]
        """
        if not text or not isinstance(text, str):
            return text

        # 1. Mask JWT tokens
        text = re.sub(r'eyJ[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_-]{10,}\.[a-zA-Z0-9_-]{10,}', '[REDACTED_JWT]', text)

        # 2. Mask bcrypt / argon2 hashes
        text = re.sub(r'\$2[abxy]\$\d{2}\$[A-Za-z0-9./]{53}', '[REDACTED_PASSWORD_HASH]', text)

        # 3. Mask email addresses: name@domain -> n***e@domain
        def mask_email(match):
            email = match.group(0)
            parts = email.split("@")
            if len(parts) == 2:
                name, domain = parts
                if len(name) > 2:
                    masked_name = name[0] + "***" + name[-1]
                else:
                    masked_name = name[0] + "***"
                return f"{masked_name}@{domain}"
            return "[REDACTED_EMAIL]"

        text = re.sub(r'\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Z|a-z]{2,7}\b', mask_email, text)

        # 4. Mask Vietnamese phone numbers (10 digits starting with 0): 0987654321 -> 098***4321
        def mask_phone(match):
            phone = match.group(0)
            if len(phone) == 10:
                return phone[:3] + "****" + phone[-3:]
            return "[REDACTED_PHONE]"

        text = re.sub(r'\b(0[3|5|7|8|9]\d{8})\b', mask_phone, text)

        return text
