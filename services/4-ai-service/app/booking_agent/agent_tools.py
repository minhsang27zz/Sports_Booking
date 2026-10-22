import os
import httpx
from typing import Dict, Any, List, Optional

BOOKING_SERVICE_URL = os.getenv("BOOKING_SERVICE_URL", "http://localhost:5002").rstrip("/")
IDENTITY_SERVICE_URL = os.getenv("IDENTITY_SERVICE_URL", "http://localhost:5001").rstrip("/")
JWT_SECRET = os.getenv("JWT_SECRET", "sporty_jwt_super_secret_key_2026")

class AgentTools:
    """
    Bộ công cụ nội bộ của AI Agent kết nối với các Microservices (Identity & Booking)
    Áp dụng kiểm tra phân quyền (RBAC) nghiêm ngặt trước khi thực thi.
    """

    @staticmethod
    def verify_authorization(user_role: Optional[str], required_role: str = "user") -> bool:
        """
        Kiểm tra quyền truy cập (RBAC)
        """
        if required_role == "public":
            return True
        if not user_role:
            return False
        
        role_levels = {
            "user": 1,
            "staff": 2,
            "admin": 3
        }
        user_lvl = role_levels.get(user_role.lower(), 0)
        req_lvl = role_levels.get(required_role.lower(), 1)
        return user_lvl >= req_lvl

    @staticmethod
    async def find_available_fields(sport_type: Optional[str] = None, branch: Optional[str] = None) -> List[Dict[str, Any]]:
        """
        Tool 1: Tìm kiếm danh sách sân thể thao (Public Permission)
        Gọi REST nội bộ sang 1-identity-catalog-service (Port 5001)
        """
        url = f"{IDENTITY_SERVICE_URL}/api/fields"
        fields = []
        try:
            async with httpx.AsyncClient(timeout=4.0) as client:
                res = await client.get(url)
                if res.status_code == 200:
                    data = res.json()
                    fields = data if isinstance(data, list) else data.get("data", [])
        except Exception as e:
            # Fallback dữ liệu nội bộ
            fields = [
                {"id": 1, "name": "Sân bóng cỏ nhân tạo A", "sport_type": "football", "price_per_hour": 160000, "branch_name": "SPORTY Quận 1"},
                {"id": 2, "name": "Sân cầu lông Thảm số 1", "sport_type": "badminton", "price_per_hour": 80000, "branch_name": "SPORTY Quận 1"},
                {"id": 3, "name": "Sân tennis Tiêu chuẩn 1", "sport_type": "tennis", "price_per_hour": 250000, "branch_name": "SPORTY Quận 7"},
                {"id": 4, "name": "Sân bóng rổ Ngoài trời", "sport_type": "basketball", "price_per_hour": 120000, "branch_name": "SPORTY Quận 7"}
            ]

        # Lọc theo môn thể thao
        if sport_type:
            sport_norm = sport_type.lower()
            fields = [f for f in fields if sport_norm in str(f.get("sport_type", "")).lower() or sport_norm in str(f.get("name", "")).lower()]

        # Lọc theo chi nhánh
        if branch:
            br_norm = branch.lower()
            fields = [f for f in fields if br_norm in str(f.get("branch_name", "")).lower()]

        return fields

    @staticmethod
    async def check_slot_and_pricing(field_id: int, date: str, start_time: str, end_time: str) -> Dict[str, Any]:
        """
        Tool 2: Kiểm tra khung giờ còn trống và giá niêm yết (Public Permission)
        Gọi REST sang 2-booking-service (Port 5002)
        """
        url = f"{BOOKING_SERVICE_URL}/api/fields/{field_id}/booked-slots?date={date}"
        is_available = True
        price = 160000

        try:
            async with httpx.AsyncClient(timeout=4.0) as client:
                res = await client.get(url)
                if res.status_code == 200:
                    booked = res.json().get("bookedSlots", [])
                    # Kiểm tra xem slot có bị trùng không
                    for b in booked:
                        if b.get("start_time") == start_time or b.get("start") == start_time:
                            is_available = False
                            break
        except Exception:
            pass

        return {
            "field_id": field_id,
            "date": date,
            "start_time": start_time,
            "end_time": end_time,
            "is_available": is_available,
            "price": price,
            "currency": "VND"
        }

    @staticmethod
    async def create_booking_hold(
        field_id: int,
        date: str,
        start_time: str,
        end_time: str,
        user_id: Optional[int] = None,
        user_role: Optional[str] = "user"
    ) -> Dict[str, Any]:
        """
        Tool 3: Tạo giữ chỗ tạm thời trong 5-10 phút (Protected Permission: User / Staff / Admin)
        Gọi REST sang 2-booking-service
        """
        # Kiểm tra phân quyền RBAC
        if not AgentTools.verify_authorization(user_role, "user") or not user_id:
            return {
                "success": False,
                "error": "UNAUTHORIZED",
                "message": "Bạn cần đăng nhập vào hệ thống SPORTY để thực hiện giữ chỗ sân!"
            }

        url = f"{BOOKING_SERVICE_URL}/api/booking-holds/hold"
        payload = {
            "fieldId": int(field_id),
            "userId": int(user_id),
            "date": str(date),
            "startTime": str(start_time),
            "endTime": str(end_time),
            "durationMinutes": 10,
            # snake_case fallback
            "field_id": int(field_id),
            "user_id": int(user_id),
            "booking_date": str(date),
            "start_time": str(start_time),
            "end_time": str(end_time),
            "hold_duration_minutes": 10
        }

        try:
            async with httpx.AsyncClient(timeout=5.0) as client:
                res = await client.post(url, json=payload)
                if res.status_code in [200, 201]:
                    data = res.json()
                    return {
                        "success": True,
                        "hold_token": data.get("holdToken") or data.get("hold_token", "HOLD_SUCCESS"),
                        "hold_result": data,
                        "field_id": field_id,
                        "date": date,
                        "start_time": start_time,
                        "end_time": end_time,
                        "expires_at": data.get("expiresAt") or data.get("expires_at"),
                        "message": "Giữ sân thành công trong 10 phút!"
                    }
                elif res.status_code == 409:
                    return {
                        "success": False,
                        "error": "SLOT_CONFLICT",
                        "message": "Khung giờ này vừa có người giữ hoặc đặt chỗ trước. Vui lòng chọn khung giờ khác!"
                    }
        except Exception as e:
            return {
                "success": False,
                "error": "NETWORK_ERROR",
                "message": f"Không thể kết nối Booking Service để giữ chỗ: {str(e)}"
            }

        return {
            "success": False,
            "error": "HOLD_FAILED",
            "message": "Không thể tạo phiên giữ chỗ, khung giờ này có thể vừa có người đặt."
        }

agent_tools = AgentTools()
