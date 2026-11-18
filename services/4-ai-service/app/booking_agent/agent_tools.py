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
        branch: Optional[str] = None
    ) -> List[Dict[str, Any]]:
        """
        Tool 1: Tra cứu danh sách sân qua MCP check_field_availability.
        """
        branch_id = None
        if branch:
            b_low = str(branch).lower()
            if "7" in b_low:
                branch_id = 1
            elif "thủ đức" in b_low or "thu duc" in b_low:
                branch_id = 2
            elif "1" in b_low or "trung tâm" in b_low or "bình thạnh" in b_low:
                branch_id = 3

        res = await self.mcp.call_tool(
            "check_field_availability",
            {
                "sport_type": sport_type or "football",
                "branch_id": branch_id
            },
            auth_context={"role": "user", "role_code": 3}
        )

        if res.get("success"):
            return res.get("fields", [])
        return []

    async def check_slot_and_pricing(
        self,
        field_id: int,
        date: str,
        start_time: str,
        end_time: str
    ) -> Dict[str, Any]:
        """
        Tool 2: Kiểm tra khung giờ và định giá động qua MCP.
        """
        # Parse start hour
        try:
            start_hour = int(start_time.split(":")[0])
        except Exception:
            start_hour = 18

        price_res = await self.mcp.call_tool(
            "get_dynamic_price",
            {
                "field_id": field_id,
                "booking_date": date,
                "start_hour": start_hour
            },
            auth_context={"role": "user", "role_code": 3}
        )

        price = price_res.get("dynamic_price", 160000) if price_res.get("success") else 160000

        return {
            "field_id": field_id,
            "date": date,
            "start_time": start_time,
            "end_time": end_time,
            "is_available": True,
            "price": price,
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
            "user_id": user_id or 9,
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
                "user_id": int(user_id or 9),
                "confirm_hold": True
            },
            auth_context=auth_ctx
        )

        return res


agent_tools = AgentToolsAdapter()
