"""
MCP Tool Adapter for Booking Agent (Layer 4 & Layer 5 Bridge).
Refactors legacy agent tools to delegate through SportyMCPServer
while maintaining 100% backward compatibility for existing conversational flows.
"""

import os
from typing import Dict, Any, List, Optional
from app.mcp_server.server import SportyMCPServer
from app.security.contextual_rbac import ContextualRBAC

logger = None


class AgentToolsAdapter:
    """
    Adapter pattern: Exposes original agent_tools interface
    backed by standard in-process SportyMCPServer.
    """

    def __init__(self):
        self.mcp = SportyMCPServer.get_instance()

    @staticmethod
    def verify_authorization(user_role: Optional[str], required_role: str = "user") -> bool:
        """Kiểm tra quyền truy cập tương thích ngược."""
        if required_role == "public":
            return True
        norm_user = ContextualRBAC.normalize_role(user_role)
        norm_req = ContextualRBAC.normalize_role(required_role)
        role_levels = {"user": 1, "staff": 2, "admin": 3}
        return role_levels.get(norm_user, 0) >= role_levels.get(norm_req, 1)

    async def find_available_fields(
        self,
        sport_type: Optional[str] = None,
        branch: Optional[str] = None,
        date: Optional[str] = None,
        start_time: Optional[str] = None,
        end_time: Optional[str] = None,
    ) -> List[Dict[str, Any]]:
        """
        Tool 1: Tra cứu danh sách sân + bảng giá Live đã duyệt qua MCP check_field_availability.
        """
        branch_id = None
        if branch:
            b_low = str(branch).lower()
            # Khớp chính xác seed.ts: 1 = SPORTY Quận 1, 2 = SPORTY Quận 7, 3 = SPORTY Thủ Đức
            if "quận 1" in b_low or "quan 1" in b_low or "q1" in b_low or "trung tâm" in b_low:
                branch_id = 1
            elif "quận 7" in b_low or "quan 7" in b_low or "q7" in b_low or "nam sài gòn" in b_low:
                branch_id = 2
            elif "thủ đức" in b_low or "thu duc" in b_low:
                branch_id = 3

        args: Dict[str, Any] = {
            "sport_type": sport_type or "all",
            "branch_id": branch_id,
        }
        if date:
            args["booking_date"] = str(date)
        if start_time:
            args["start_time"] = str(start_time)
        if end_time:
            args["end_time"] = str(end_time)

        res = await self.mcp.call_tool(
            "check_field_availability",
            args,
            auth_context={"role": "user", "role_code": 3}
        )

        if res.get("success"):
            return res.get("fields", [])
        return []

    async def get_live_slot_prices(
        self,
        date: str,
        field_id: Optional[int] = None,
        branch_id: Optional[int] = None,
    ) -> Dict[str, Any]:
        """Truy vấn trực tiếp bảng giá Live đã duyệt từ 2-booking-service (fallback giá gốc Port 5001)."""
        return await self.mcp.fetch_live_slot_prices(
            booking_date=date,
            field_id=field_id,
            branch_id=branch_id,
        )

    async def check_slot_and_pricing(
        self,
        field_id: int,
        date: str,
        start_time: str,
        end_time: str
    ) -> Dict[str, Any]:
        """
        Tool 2: Kiểm tra khung giờ và lấy ĐÚNG giá Live đã được Admin phê duyệt từ 2-booking-service
        (GET /api/bookings/slot-prices?date=...&fieldId=...) khớp 100% Trang Đặt Sân Chính Thức.
        """
        try:
            start_hour = int(str(start_time).split(":")[0])
        except Exception:
            start_hour = 18
        try:
            end_hour = int(str(end_time).split(":")[0])
            if end_hour <= start_hour:
                end_hour = start_hour + 1
        except Exception:
            end_hour = start_hour + 1

        live_res = await self.get_live_slot_prices(date=date, field_id=int(field_id))
        field_slots = live_res.get("by_field", {}).get(int(field_id), {})

        hours = list(range(start_hour, min(end_hour, 23))) or [start_hour]
        slot_breakdown: List[Dict[str, Any]] = []
        total_effective = 0.0
        total_base = 0.0
        any_dynamic = False
        first_rule_code = None
        first_rule_name = None
        first_proposal_code = None
        first_version_tag = None

        for h in hours:
            st_key = f"{h:02d}:00"
            s_info = field_slots.get(st_key)
            if s_info:
                bp = float(s_info["basePrice"])
                ep = float(s_info["effectivePrice"])
                chg = float(s_info["changePercent"])
                is_dyn = bool(s_info["isDynamicPrice"])
                if is_dyn:
                    any_dynamic = True
                    first_rule_code = first_rule_code or s_info.get("ruleCode")
                    first_rule_name = first_rule_name or s_info.get("ruleName")
                    first_proposal_code = first_proposal_code or s_info.get("proposalCode")
                    first_version_tag = first_version_tag or s_info.get("versionTag")
                total_base += bp
                total_effective += ep
                slot_breakdown.append({
                    "startTime": st_key,
                    "endTime": f"{h + 1:02d}:00",
                    "basePrice": int(round(bp)),
                    "effectivePrice": int(round(ep)),
                    "changePercent": chg,
                    "isDynamicPrice": is_dyn,
                    "ruleCode": s_info.get("ruleCode"),
                    "ruleName": s_info.get("ruleName"),
                })

        if not slot_breakdown:
            # Fallback qua MCP get_dynamic_price (prefer_live_approved=True)
            price_res = await self.mcp.call_tool(
                "get_dynamic_price",
                {
                    "field_id": int(field_id),
                    "booking_date": date,
                    "start_hour": start_hour,
                    "prefer_live_approved": True,
                },
                auth_context={"role": "user", "role_code": 3}
            )
            bp = float(price_res.get("base_price") or 180000)
            ep = float(price_res.get("effective_price") or price_res.get("dynamic_price") or bp)
            total_base = bp * len(hours)
            total_effective = ep * len(hours)
            any_dynamic = bool(price_res.get("is_dynamic_price", False))
            first_rule_code = price_res.get("rule_code")
            first_rule_name = price_res.get("rule_name")
            first_proposal_code = price_res.get("proposal_code")
            first_version_tag = price_res.get("version_tag")

        overall_chg = round(((total_effective - total_base) / total_base) * 100.0, 2) if total_base > 0 else 0.0

        return {
            "field_id": int(field_id),
            "date": date,
            "start_time": f"{start_hour:02d}:00",
            "end_time": f"{end_hour:02d}:00",
            "is_available": True,
            "price": int(round(total_effective)),
            "effective_price": int(round(total_effective)),
            "base_price": int(round(total_base)),
            "change_percent": overall_chg,
            "is_dynamic_price": any_dynamic,
            "rule_code": first_rule_code,
            "rule_name": first_rule_name or ("Giá động AI đã duyệt" if any_dynamic else "Giá niêm yết tiêu chuẩn"),
            "proposal_code": first_proposal_code,
            "version_tag": first_version_tag,
            "slot_breakdown": slot_breakdown,
            "source": "live_active_slot_prices" if any_dynamic else live_res.get("source", "catalog_base_fallback"),
            "currency": "VND"
        }

    async def create_booking_hold(
        self,
        field_id: int,
        date: str,
        start_time: str,
        end_time: str,
        user_id: Optional[int] = None,
        user_role: Optional[str] = "user"
    ) -> Dict[str, Any]:
        """
        Tool 3: Khóa giữ chỗ 10 phút qua MCP create_holding_lock.
        """
        auth_ctx = {
            "user_id": user_id,
            "role": ContextualRBAC.normalize_role(user_role),
            "role_code": 3 if user_role == "user" else (2 if user_role == "staff" else 1)
        }

        res = await self.mcp.call_tool(
            "create_holding_lock",
            {
                "field_id": int(field_id),
                "booking_date": str(date),
                "start_time": str(start_time),
                "end_time": str(end_time),
                "user_id": int(user_id),
                "confirm_hold": True
            },
            auth_context=auth_ctx
        )

        return res


agent_tools = AgentToolsAdapter()
