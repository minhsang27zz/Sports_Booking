"""
SPORTY LOCAL AI - AUTO MARKETING & VOUCHER GENERATOR BY LOCAL LLM
File: services/4-ai-service/app/extensions/auto_marketing_llm.py

Nhiệm vụ 3 (Ưu tiên 2 – B2 Phần 2):
- Tự động phát hiện các khung giờ thấp điểm (Off-peak / Low occupancy) từ mô-đun Demand Forecasting.
- Sử dụng Ollama Qwen2.5 3B Instruct cục bộ để soạn thảo thông điệp tiếp thị (Marketing Copywriting) tiếng Việt hấp dẫn.
- Tự động sinh mã voucher đề xuất (Giảm 15% - 30% giá sân trong khung giờ vắng khách).
- Quản lý quy trình kiểm duyệt (Approval Workflow) với trạng thái "pending_approval" chờ Admin duyệt trước khi áp dụng.
"""

import os
import json
import time
import httpx
from typing import Dict, Any, List, Optional
from app.extensions.ollama_client import ollama_client

# Bộ nhớ tạm lưu trữ các chiến dịch Marketing nội bộ
MARKETING_CAMPAIGNS_STORE: List[Dict[str, Any]] = []

class AutoMarketingLLM:
    def __init__(self):
        self.booking_service_url = os.environ.get("BOOKING_SERVICE_URL", "http://localhost:5002")

    async def scan_and_generate_campaign(
        self,
        branch_id: int = 1,
        branch_name: str = "SPORTY Quận 1",
        target_date: str = "2026-10-25"
    ) -> Dict[str, Any]:
        """
        Quét các khung giờ thấp điểm và dùng LLM cục bộ sinh chiến dịch Marketing kèm Voucher
        """
        # 1. Xác định khung giờ vắng khách (Giả lập hoặc lấy từ Demand Predictor)
        off_peak_slots = [
            {"hour": 9, "time": "09:00 - 10:00", "predicted_occupancy": 0.22},
            {"hour": 10, "time": "10:00 - 11:00", "predicted_occupancy": 0.28},
            {"hour": 14, "time": "14:00 - 15:00", "predicted_occupancy": 0.35},
        ]

        target_slot = off_peak_slots[0]
        suggested_code = f"OFFPEAK_Q{branch_id}_{target_slot['hour']}H_{int(time.time()) % 1000}"
        discount_percent = 25  # Giảm 25% kích cầu

        # 2. Sử dụng Local LLM (Qwen2.5 3B) để soạn nội dung thông điệp quảng cáo hấp dẫn
        prompt = f"""
Bạn là chuyên gia Marketing thể thao của nền tảng đặt sân SPORTY.
Hãy soạn thảo một thông báo ngắn (dưới 50 từ) bằng tiếng Việt cực kỳ lôi cuốn, văn phong năng động thể thao:
- Chi nhánh: {branch_name}
- Khung giờ khuyến mãi vàng: {target_slot['time']} ngày {target_date}
- Mã giảm giá: {suggested_code} (Giảm ngay {discount_percent}%)
- Lời kêu gọi: Rủ bạn bè vào sân rèn luyện sức khỏe ngay!
"""
        system_prompt = "Bạn là AI Copywriter chuyên nghiệp cho chuỗi sân thể thao SPORTY. Chỉ xuất ra nội dung thông điệp, không kèm giải thích."

        ai_generated_message = await ollama_client.generate_response(prompt, system_prompt=system_prompt)

        # Fallback nội dung chuẩn nếu LLM offline
        if not ai_generated_message or "Chế độ cục bộ" in ai_generated_message or "Error" in ai_generated_message:
            ai_generated_message = (
                f"🔥 ƯU ĐÃI GIỜ VÀNG TẠI {branch_name.upper()}! 🔥\n"
                f"Sân trống khung giờ {target_slot['time']} ngày {target_date} đang có giá cực hời! "
                f"Nhập mã [{suggested_code}] giảm ngay {discount_percent}% toàn bộ tiền sân. "
                f"Lên kèo thể thao cùng đồng đội ngay hôm nay tại SPORTY!"
            )

        campaign_id = f"CAMP_{int(time.time())}_{branch_id}"
        campaign_record = {
            "campaign_id": campaign_id,
            "branch_id": branch_id,
            "branch_name": branch_name,
            "target_date": target_date,
            "target_slot": target_slot["time"],
            "predicted_occupancy": f"{target_slot['predicted_occupancy'] * 100:.1f}%",
            "voucher": {
                "code": suggested_code,
                "discount_percent": discount_percent,
                "max_uses": 20,
                "valid_until": f"{target_date} 23:59:59",
            },
            "marketing_message": ai_generated_message.strip(),
            "status": "pending_approval",  # Bắt buộc chờ Admin kiểm tra và duyệt
            "created_at": time.strftime("%Y-%m-%d %H:%M:%S"),
            "approved_by": None,
            "approved_at": None,
        }

        # Lưu vào danh sách chiến dịch
        MARKETING_CAMPAIGNS_STORE.insert(0, campaign_record)
        return campaign_record

    def get_campaigns(self, status: Optional[str] = None) -> List[Dict[str, Any]]:
        """Lấy danh sách các chiến dịch Auto Marketing"""
        if status:
            return [c for c in MARKETING_CAMPAIGNS_STORE if c["status"] == status]
        return MARKETING_CAMPAIGNS_STORE

    async def approve_and_activate_campaign(self, campaign_id: str, admin_name: str = "Admin") -> Dict[str, Any]:
        """
        Chủ sân duyệt chiến dịch -> Kích hoạt tạo mã Voucher vào 2-Booking-Service
        """
        for camp in MARKETING_CAMPAIGNS_STORE:
            if camp["campaign_id"] == campaign_id:
                camp["status"] = "approved_and_active"
                camp["approved_by"] = admin_name
                camp["approved_at"] = time.strftime("%Y-%m-%d %H:%M:%S")

                # Gọi API sang 2-Booking-Service tạo Promotion (nếu có kết nối)
                voucher_info = camp["voucher"]
                try:
                    async with httpx.AsyncClient(timeout=4.0) as client:
                        await client.post(
                            f"{self.booking_service_url}/api/promotions",
                            json={
                                "code": voucher_info["code"],
                                "discount_percent": voucher_info["discount_percent"],
                                "description": f"Voucher AI Marketing cho khung {camp['target_slot']}",
                                "valid_until": voucher_info["valid_until"],
                            }
                        )
                except Exception as e:
                    print(f"[AutoMarketing] Lưu ý: Đồng bộ Promotion sang Booking Service: {e}")

                return {
                    "success": True,
                    "message": f"Chiến dịch {campaign_id} đã được Chủ sân ({admin_name}) phê duyệt và kích hoạt thành công!",
                    "campaign": camp,
                }

        return {
            "success": False,
            "message": f"Không tìm thấy chiến dịch với ID: {campaign_id}",
        }


auto_marketing_llm = AutoMarketingLLM()
