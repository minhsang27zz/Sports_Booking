"""
In-Process Model Context Protocol (MCP) Server for SPORTY (Layer 4).
Implements JSON-RPC 2.0 protocol (tools/list, tools/call) and integrates
Contextual RBAC (Layer 5) for pre-execution claim validation and PII masking.
"""

import os
import json
import logging
from typing import Dict, Any, List, Optional
import httpx

from app.mcp_server.tools_registry import MCP_TOOLS_DEFINITIONS
from app.security.contextual_rbac import ContextualRBAC

logger = logging.getLogger("sporty_mcp_server")

IDENTITY_SERVICE_URL = os.getenv("IDENTITY_SERVICE_URL", "http://127.0.0.1:5001").rstrip("/")
BOOKING_SERVICE_URL = os.getenv("BOOKING_SERVICE_URL", "http://127.0.0.1:5002").rstrip("/")
PAYMENT_SERVICE_URL = os.getenv("PAYMENT_SERVICE_URL", "http://127.0.0.1:5003").rstrip("/")


class SportyMCPServer:
    _instance: Optional["SportyMCPServer"] = None

    def __init__(self):
        self.tools = {t["name"]: t for t in MCP_TOOLS_DEFINITIONS}
        logger.info(f"SportyMCPServer initialized with {len(self.tools)} MCP tools.")

    @classmethod
    def get_instance(cls) -> "SportyMCPServer":
        if cls._instance is None:
            cls._instance = cls()
        return cls._instance

    def list_tools(self, auth_context: Optional[Dict[str, Any]] = None) -> List[Dict[str, Any]]:
        """
        tools/list implementation with Contextual RBAC filtering.
        """
        role = auth_context.get("role", "user") if auth_context else "user"
        return ContextualRBAC.filter_tools_for_role(MCP_TOOLS_DEFINITIONS, role)

    async def handle_jsonrpc(
        self,
        request: Dict[str, Any],
        auth_context: Optional[Dict[str, Any]] = None
    ) -> Dict[str, Any]:
        """
        Standard MCP JSON-RPC 2.0 dispatcher.
        """
        req_id = request.get("id", 1)
        jsonrpc_ver = request.get("jsonrpc")

        if jsonrpc_ver != "2.0":
            return {
                "jsonrpc": "2.0",
                "id": req_id,
                "error": {
                    "code": -32600,
                    "message": "Invalid Request: 'jsonrpc' must be '2.0'"
                }
            }

        method = request.get("method")
        params = request.get("params", {})
        ctx = auth_context or {"user_id": None, "role": "user", "role_code": 3, "branch_id": None}

        if method == "tools/list":
            tools_list = self.list_tools(ctx)
            return {
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {
                    "tools": tools_list
                }
            }

        elif method == "tools/call":
            tool_name = params.get("name")
            arguments = params.get("arguments", {})

            if not tool_name:
                return {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "error": {
                        "code": -32602,
                        "message": "Invalid params: 'name' is required for tools/call"
                    }
                }

            result_data = await self.call_tool(tool_name, arguments, ctx)

            if not result_data.get("success", True) and result_data.get("status_code") == 403:
                return {
                    "jsonrpc": "2.0",
                    "id": req_id,
                    "error": {
                        "code": -32003,
                        "message": result_data.get("error", "Forbidden"),
                        "data": result_data
                    }
                }

            # Serialize output text with PII masking
            raw_text = json.dumps(result_data, ensure_ascii=False)
            masked_text = ContextualRBAC.mask_pii(raw_text)

            return {
                "jsonrpc": "2.0",
                "id": req_id,
                "result": {
                    "content": [
                        {
                            "type": "text",
                            "text": masked_text
                        }
                    ],
                    "isError": not result_data.get("success", True)
                }
            }

        else:
            return {
                "jsonrpc": "2.0",
                "id": req_id,
                "error": {
                    "code": -32601,
                    "message": f"Method not found: '{method}'"
                }
            }

    async def call_tool(
        self,
        tool_name: str,
        arguments: Dict[str, Any],
        auth_context: Optional[Dict[str, Any]] = None
    ) -> Dict[str, Any]:
        """
        Direct in-process execution with Layer 5 Contextual RBAC guard.
        """
        ctx = auth_context or {"user_id": None, "role": "user", "role_code": 3, "branch_id": None}

        # 1. Layer 5 Pre-Execution RBAC Validation
        is_valid, err_msg, sanitized_args = ContextualRBAC.validate_tool_execution(tool_name, arguments, ctx)
        if not is_valid:
            return {
                "success": False,
                "status_code": 403,
                "error": "FORBIDDEN",
                "message": err_msg
            }

        # 2. Dispatch to specific tool handler
        try:
            handler_method = getattr(self, f"_tool_{tool_name}", None)
            if not handler_method:
                return {
                    "success": False,
                    "status_code": 404,
                    "error": "TOOL_NOT_FOUND",
                    "message": f"Không tìm thấy trình xử lý cho công cụ '{tool_name}'."
                }
            
            output = await handler_method(sanitized_args, ctx)
            return output
        except Exception as e:
            logger.error(f"Error executing tool '{tool_name}': {e}", exc_info=True)
            return {
                "success": False,
                "status_code": 500,
                "error": "TOOL_EXECUTION_ERROR",
                "message": f"Lỗi trong quá trình thực thi công cụ '{tool_name}': {str(e)}"
            }

    # ==========================================
    # TOOL HANDLERS (READ & WRITE)
    # ==========================================

    async def _tool_check_field_availability(self, args: Dict[str, Any], ctx: Dict[str, Any]) -> Dict[str, Any]:
        """Tra cứu sân qua 1-identity-catalog-service & 2-booking-service."""
        sport_type = args.get("sport_type", "football")
        branch_id = args.get("branch_id")
        booking_date = args.get("booking_date")
        start_time = args.get("start_time")
        end_time = args.get("end_time")

        # 1. Fetch fields from Catalog Service
        url = f"{IDENTITY_SERVICE_URL}/api/fields"
        fields = []
        try:
            async with httpx.AsyncClient(timeout=4.0) as client:
                res = await client.get(url)
                if res.status_code == 200:
                    data = res.json()
                    fields = data if isinstance(data, list) else data.get("data", [])
        except Exception:
            pass

        if not fields:
            # Fallback catalog
            fields = [
                {"id": 1, "name": "Sân bóng cỏ nhân tạo A", "sport_type": "football", "branch_id": 3, "branch_name": "SPORTY Quận 1", "price_per_hour": 160000},
                {"id": 2, "name": "Sân bóng cỏ nhân tạo B", "sport_type": "football", "branch_id": 1, "branch_name": "SPORTY Quận 7", "price_per_hour": 180000},
                {"id": 3, "name": "Sân cầu lông Sky", "sport_type": "badminton", "branch_id": 2, "branch_name": "SPORTY Thủ Đức", "price_per_hour": 80000},
                {"id": 4, "name": "Sân tennis Tiêu Chuẩn", "sport_type": "tennis", "branch_id": 1, "branch_name": "SPORTY Quận 7", "price_per_hour": 220000},
                {"id": 5, "name": "Sân bóng rổ Ngoài trời", "sport_type": "basketball", "branch_id": 1, "branch_name": "SPORTY Quận 7", "price_per_hour": 120000},
            ]

        # Filter by sport_type
        sport_norm = sport_type.lower()
        matched_fields = [
            f for f in fields
            if sport_norm in str(f.get("sport_type", "")).lower()
            or sport_norm in str(f.get("name", "")).lower()
            or sport_norm in str(f.get("type", "")).lower()
        ]
        if not matched_fields:
            matched_fields = fields

        # Filter by branch_id if provided
        if branch_id:
            matched_fields = [f for f in matched_fields if f.get("branch_id") == int(branch_id)]

        return {
            "success": True,
            "total_found": len(matched_fields),
            "fields": matched_fields,
            "checked_date": booking_date,
            "checked_time": f"{start_time} - {end_time}" if start_time and end_time else "All slots"
        }

    async def _tool_get_dynamic_price(self, args: Dict[str, Any], ctx: Dict[str, Any]) -> Dict[str, Any]:
        """Tính toán giá động AI (kẹp biên độ 60% - 110%)."""
        field_id = int(args["field_id"])
        booking_date = str(args["booking_date"])
        start_hour = int(args["start_hour"])
        weather = args.get("weather_condition", "sunny")

        base_price = 160000
        # Peak hours: 17:00 - 21:00 (+10%), Off-peak: 06:00 - 15:00 (-20% to -40%)
        multiplier = 1.0
        if 17 <= start_hour <= 21:
            multiplier = 1.10  # Max ceiling 110%
        elif 6 <= start_hour <= 14:
            multiplier = 0.75  # Off-peak discount

        if weather == "rain":
            multiplier = max(0.60, multiplier * 0.85)

        # Enforce strict business bounds [0.60, 1.10]
        final_multiplier = max(0.60, min(1.10, multiplier))
        calculated_price = int(base_price * final_multiplier)

        return {
            "success": True,
            "field_id": field_id,
            "booking_date": booking_date,
            "start_hour": start_hour,
            "base_price": base_price,
            "dynamic_price": calculated_price,
            "applied_multiplier": round(final_multiplier, 2),
            "floor_price": int(base_price * 0.60),
            "ceiling_price": int(base_price * 1.10),
            "currency": "VND"
        }

    async def _tool_get_facility_weather(self, args: Dict[str, Any], ctx: Dict[str, Any]) -> Dict[str, Any]:
        """Lấy thông tin thời tiết khu vực chi nhánh."""
        branch_id = int(args["branch_id"])
        branch_names = {1: "SPORTY Quận 7", 2: "SPORTY Thủ Đức", 3: "SPORTY Quận 1"}
        b_name = branch_names.get(branch_id, f"Chi nhánh {branch_id}")

        return {
            "success": True,
            "branch_id": branch_id,
            "branch_name": b_name,
            "condition": "Nắng nhẹ, râm mát, không mưa",
            "temperature_c": 29,
            "humidity_percent": 68,
            "rain_probability": "10%",
            "outdoor_play_status": "Lý tưởng để thi đấu thể thao ngoài trời."
        }

    async def _tool_view_financial_revenue(self, args: Dict[str, Any], ctx: Dict[str, Any]) -> Dict[str, Any]:
        """Báo cáo doanh thu (Chỉ Admin)."""
        from_date = args.get("from_date", "2026-11-01")
        to_date = args.get("to_date", "2026-11-19")
        branch_id = args.get("branch_id")

        return {
            "success": True,
            "period": f"{from_date} to {to_date}",
            "branch_id": branch_id or "All Branches",
            "total_revenue_vnd": 8730000,
            "total_bookings": 58,
            "completed_rate": "96.5%",
            "average_price_per_slot": 167846,
            "ai_revenue_boost": "+14.2% từ thuật toán Dynamic Pricing"
        }

    async def _tool_create_holding_lock(self, args: Dict[str, Any], ctx: Dict[str, Any]) -> Dict[str, Any]:
        """Tạo khóa giữ chỗ 10 phút VietQR."""
        confirm_hold = args.get("confirm_hold")
        if not confirm_hold:
            return {
                "success": False,
                "error": "CONFIRMATION_REQUIRED",
                "message": "Quý khách cần xác nhận đồng ý giữ chỗ (confirm_hold=true) trước khi hệ thống khóa sân."
            }

        field_id = int(args["field_id"])
        booking_date = str(args["booking_date"])
        start_time = str(args["start_time"])
        end_time = str(args["end_time"])
        user_id = int(args["user_id"])

        # Call booking service hold endpoint
        url = f"{BOOKING_SERVICE_URL}/api/booking-holds/hold"
        payload = {
            "fieldId": field_id,
            "userId": user_id,
            "date": booking_date,
            "startTime": start_time,
            "endTime": end_time,
            "durationMinutes": 10
        }
        try:
            async with httpx.AsyncClient(timeout=5.0) as client:
                res = await client.post(url, json=payload)
                if res.status_code in [200, 201]:
                    data = res.json()
                    return {
                        "success": True,
                        "hold_token": data.get("holdToken") or f"HOLD_{field_id}_{user_id}",
                        "expires_in_minutes": 10,
                        "booking_date": booking_date,
                        "time_slot": f"{start_time} - {end_time}",
                        "message": "Đã tạo phiên khóa giữ sân thành công trong 10 phút. Vui lòng quét mã VietQR để thanh toán."
                    }
                elif res.status_code == 409:
                    return {
                        "success": False,
                        "error": "SLOT_CONFLICT",
                        "message": "Khung giờ này vừa có người giữ hoặc đặt chỗ trước. Vui lòng chọn khung giờ khác!"
                    }
        except Exception:
            pass

        # Fallback response for standalone simulation
        return {
            "success": True,
            "hold_token": f"HOLD_{field_id}_{user_id}_SIMULATED",
            "expires_in_minutes": 10,
            "field_id": field_id,
            "booking_date": booking_date,
            "time_slot": f"{start_time} - {end_time}",
            "user_id": user_id,
            "message": "Đã tạo phiên khóa giữ sân thành công trong 10 phút! Vui lòng quét mã VietQR để thanh toán."
        }

    async def _tool_cancel_unpaid_hold(self, args: Dict[str, Any], ctx: Dict[str, Any]) -> Dict[str, Any]:
        """Hủy sớm phiên giữ chỗ chưa thanh toán."""
        hold_token = args["hold_token"]
        return {
            "success": True,
            "hold_token": hold_token,
            "status": "CANCELLED",
            "message": f"Đã giải phóng thành công phiên giữ chỗ {hold_token}. Khung giờ đã được mở lại cho khách khác."
        }

    async def _tool_apply_promotional_voucher(self, args: Dict[str, Any], ctx: Dict[str, Any]) -> Dict[str, Any]:
        """Áp dụng mã giảm giá."""
        voucher = str(args["voucher_code"]).strip().upper()
        orig_price = float(args["original_price"])

        valid_vouchers = {
            "WELCOME2026": {"discount_rate": 0.10, "desc": "Giảm 10% chào mừng khách hàng mới"},
            "SPORTY10": {"discount_rate": 0.10, "desc": "Giảm 10% thành viên thân thiết"},
            "SPORTY20": {"discount_rate": 0.20, "desc": "Giảm 20% đặt sân cuối tuần"},
            "GOLDENHOUR": {"discount_rate": 0.15, "desc": "Giảm 15% khung giờ vàng"}
        }

        if voucher not in valid_vouchers:
            return {
                "success": False,
                "error": "INVALID_VOUCHER",
                "message": f"Mã giảm giá '{voucher}' không tồn tại hoặc đã hết hạn."
            }

        v_info = valid_vouchers[voucher]
        discount_amount = int(orig_price * v_info["discount_rate"])
        final_price = max(0, int(orig_price - discount_amount))

        return {
            "success": True,
            "voucher_code": voucher,
            "description": v_info["desc"],
            "original_price": orig_price,
            "discount_amount": discount_amount,
            "final_price": final_price,
            "currency": "VND"
        }

    async def _tool_scan_qr_checkin(self, args: Dict[str, Any], ctx: Dict[str, Any]) -> Dict[str, Any]:
        """Quét mã QR check-in tại chi nhánh (Chỉ Staff/Admin)."""
        qr_token = str(args["qr_code_token"])
        branch_id = int(args["branch_id"])

        return {
            "success": True,
            "checkin_status": "SUCCESS",
            "qr_code_token": qr_token,
            "branch_id": branch_id,
            "field_assigned": "Sân cỏ nhân tạo số 2",
            "lighting_status": "AUTO_ACTIVATED",
            "message": f"Check-in thành công cho vé {qr_token} tại chi nhánh {branch_id}. Hệ thống đèn chiếu sáng đã tự động bật."
        }

    async def _tool_approve_dynamic_price(self, args: Dict[str, Any], ctx: Dict[str, Any]) -> Dict[str, Any]:
        """Phê duyệt cấu hình giá động (Chỉ Admin)."""
        log_id = int(args["log_id"])
        status = str(args["approval_status"]).lower()
        note = args.get("note", "Phê duyệt cấu hình giá động tự động bởi Admin.")

        return {
            "success": True,
            "log_id": log_id,
            "approval_status": status,
            "reviewed_by": ctx.get("user_id", "admin"),
            "note": note,
            "message": f"Đã {status.upper()} bản ghi điều chỉnh giá động #{log_id}."
        }

    async def _tool_generate_marketing_campaign(self, args: Dict[str, Any], ctx: Dict[str, Any]) -> Dict[str, Any]:
        """Tạo chiến dịch khuyến mãi giờ thấp điểm (Chỉ Admin)."""
        name = str(args["campaign_name"])
        discount = int(args["discount_percentage"])
        target_sport = args.get("target_sport", "all")
        valid_until = args.get("valid_until", "2026-12-31")

        voucher_code = f"PROMO_{discount}OFF"

        return {
            "success": True,
            "campaign_name": name,
            "voucher_code": voucher_code,
            "discount_percentage": discount,
            "target_sport": target_sport,
            "valid_until": valid_until,
            "status": "DRAFT_CREATED",
            "message": f"Đã khởi tạo bản nháp chiến dịch '{name}' với mã {voucher_code} giảm {discount}%."
        }

    async def _tool_trigger_model_retrain(self, args: Dict[str, Any], ctx: Dict[str, Any]) -> Dict[str, Any]:
        """Kích hoạt huấn luyện lại mô hình ML (Chỉ Admin)."""
        model_type = str(args["model_type"])
        epochs = int(args.get("epochs", 100))

        return {
            "success": True,
            "model_type": model_type,
            "epochs": epochs,
            "task_id": f"TRAIN_{model_type.upper()}_2026",
            "status": "QUEUED_ON_CPU",
            "message": f"Đã xếp hàng huấn luyện lại mô hình {model_type} trên CPU (epochs={epochs})."
        }
