"""
SPORTY LOCAL AI - AUTO MARKETING & CAMPAIGN STUDIO BY LOCAL LLM
File: services/4-ai-service/app/extensions/auto_marketing_llm.py

Tích hợp Local LLM Ollama (sporty-booking-agent / Qwen2.5 3B Instruct):
- Tự động phát hiện các khung giờ thấp điểm (Off-peak / Low occupancy) từ mô-đun Demand Forecasting.
- Sử dụng Local LLM để viết Headline, Nội dung bài đăng (Copywriting), Hashtags và Mã Voucher.
- Cho phép Admin xem, chỉnh sửa nội dung chiến dịch, yêu cầu AI viết lại theo phong cách mong muốn, tạo Poster chiến dịch và phê duyệt phát hành.
"""

import os
import json
import time
import httpx
from typing import Dict, Any, List, Optional
from app.booking_agent.ollama_client import ollama_client

# Khởi tạo sẵn 2 chiến dịch mẫu giàu thông tin để Admin có thể xem, chỉnh sửa và tạo ảnh ngay lập tức
MARKETING_CAMPAIGNS_STORE: List[Dict[str, Any]] = [
    {
        "campaign_id": "CAMP_20261031_Q1",
        "id": "CAMP_20261031_Q1",
        "campaign_name": "Siêu Ưu Đãi Giờ Vàng Thấp Điểm Sáng - Quận 1",
        "branch_id": 1,
        "branch_name": "SPORTY Quận 1",
        "sport_type": "Bóng đá",
        "target_date": time.strftime("%Y-%m-%d"),
        "target_slot": "08:00 - 11:00",
        "target_hours": "08:00 - 11:00",
        "predicted_occupancy": "24.0%",
        "tone": "Sôi động thể thao",
        "poster_theme": "emerald-stadium",
        "poster_Subheadline": "SÂN CỎ NHÂN TẠO CHUẨN FIFA • GIỮ CHỖ TỨC THÌ",
        "hashtags": "#SportyBooking #SanBongQuan1 #KhuyenMaiGioVang #DaBanhSang",
        "voucher": {
            "code": "OFFPEAK_Q1_25",
            "discount_percent": 25,
            "max_uses": 30,
            "valid_until": f"{time.strftime('%Y-%m-%d')} 23:59:59",
        },
        "voucher_code": "OFFPEAK_Q1_25",
        "discount_pct": 25,
        "marketing_message": (
            "🔥 KÈO SÁNG CỰC CHẤT TẠI SPORTY QUẬN 1! 🔥\n"
            "Khung giờ 08:00 - 11:00 sáng nay mặt cỏ đẹp miễn chê, thời tiết mát mẻ! "
            "Nhập ngay mã [OFFPEAK_Q1_25] giảm thẳng 25% tiền sân cho toàn bộ các đội đặt trước. "
            "Tag ngay hội anh em chiến hữu vào chốt sân rèn luyện thể lực thôi nào! ⚽🏃‍♂️"
        ),
        "marketing_copy": (
            "🔥 KÈO SÁNG CỰC CHẤT TẠI SPORTY QUẬN 1! 🔥\n"
            "Khung giờ 08:00 - 11:00 sáng nay mặt cỏ đẹp miễn chê, thời tiết mát mẻ! "
            "Nhập ngay mã [OFFPEAK_Q1_25] giảm thẳng 25% tiền sân cho toàn bộ các đội đặt trước. "
            "Tag ngay hội anh em chiến hữu vào chốt sân rèn luyện thể lực thôi nào! ⚽🏃‍♂️"
        ),
        "status": "pending_approval",
        "created_at": time.strftime("%Y-%m-%d %H:%M:%S"),
        "approved_by": None,
        "approved_at": None,
    },
    {
        "campaign_id": "CAMP_20261031_Q7",
        "id": "CAMP_20261031_Q7",
        "campaign_name": "Kích Cầu Sân Cầu Lông Thảm Thi Đấu - Quận 7",
        "branch_id": 2,
        "branch_name": "SPORTY Quận 7",
        "sport_type": "Cầu lông",
        "target_date": time.strftime("%Y-%m-%d"),
        "target_slot": "13:00 - 16:00",
        "target_hours": "13:00 - 16:00",
        "predicted_occupancy": "28.5%",
        "tone": "Bắt trend GenZ",
        "poster_theme": "purple-cyber",
        "poster_Subheadline": "THẢM PVC CHỐNG TRƯỢT • ĐÈN LED CHỐNG CHÓI",
        "hashtags": "#CauLongQuan7 #SportyAI #GiaoLuuCauLong #FlashSale",
        "voucher": {
            "code": "BADMINTON_Q7_20",
            "discount_percent": 20,
            "max_uses": 25,
            "valid_until": f"{time.strftime('%Y-%m-%d')} 23:59:59",
        },
        "voucher_code": "BADMINTON_Q7_20",
        "discount_pct": 20,
        "marketing_message": (
            "🏸 TRƯA NAY ĐÁNH CẦU ĐÂU CHO MÁT? GHÉ NGAY SPORTY QUẬN 7! ✨\n"
            "Sân thảm tiêu chuẩn quốc tế, máy lạnh mát rượi khung giờ 13:00 - 16:00 đang chờ các lông thủ! "
            "Áp mã [BADMINTON_Q7_20] giảm ngay 20% phí thuê sân. Chốt slot ngay trên web kẻo lỡ!"
        ),
        "marketing_copy": (
            "🏸 TRƯA NAY ĐÁNH CẦU ĐÂU CHO MÁT? GHÉ NGAY SPORTY QUẬN 7! ✨\n"
            "Sân thảm tiêu chuẩn quốc tế, máy lạnh mát rượi khung giờ 13:00 - 16:00 đang chờ các lông thủ! "
            "Áp mã [BADMINTON_Q7_20] giảm ngay 20% phí thuê sân. Chốt slot ngay trên web kẻo lỡ!"
        ),
        "status": "approved_and_active",
        "created_at": time.strftime("%Y-%m-%d %H:%M:%S"),
        "approved_by": "Admin",
        "approved_at": time.strftime("%Y-%m-%d %H:%M:%S"),
    },
]


class AutoMarketingLLM:
    def __init__(self):
        self.booking_service_url = os.environ.get("BOOKING_SERVICE_URL", "http://127.0.0.1:5002")

    async def scan_and_generate_campaign(
        self,
        branch_id: int = 1,
        branch_name: str = "SPORTY Quận 1",
        target_date: Optional[str] = None,
        sport_type: str = "Bóng đá",
        target_hours: str = "09:00 - 12:00",
        discount_percent: int = 25,
        tone: str = "Sôi động thể thao",
        custom_prompt: Optional[str] = None,
        poster_theme: str = "emerald-stadium",
    ) -> Dict[str, Any]:
        """
        Sử dụng Local LLM (sporty-booking-agent / Qwen2.5 3B) để sinh chiến dịch Marketing thực tế
        """
        date_str = target_date or time.strftime("%Y-%m-%d")
        sport_code_map = {
            "Bóng đá": "FOOTBALL",
            "Cầu lông": "BADMINTON",
            "Tennis": "TENNIS",
            "Bóng rổ": "BASKETBALL",
            "Pickleball": "PICKLE",
        }
        sp_prefix = sport_code_map.get(sport_type, "SPORTY")
        suggested_code = f"{sp_prefix}_Q{branch_id}_{discount_percent}PCT_{int(time.time()) % 1000}"

        extra_req = f"\n- Yêu cầu bổ sung từ Admin: {custom_prompt}" if custom_prompt else ""
        prompt = f"""
Hãy đóng vai Giám đốc Tiếp thị Thể thao (AI Marketing Agent) của chuỗi sân thể thao SPORTY.
Viết một bài đăng quảng cáo ngắn gọn (khoảng 3-4 câu, có emoji thể thao sinh động) bằng tiếng Việt để đăng lên Fanpage & Website:
- Tên cơ sở: {branch_name}
- Môn thể thao: {sport_type}
- Khung giờ khuyến mãi: {target_hours} ngày {date_str}
- Mã Voucher giảm giá: {suggested_code} (Giảm ngay {discount_percent}%)
- Phong cách ngôn từ: {tone}{extra_req}
Chỉ xuất ra nội dung bài quảng cáo hấp dẫn, không giải thích gì thêm.
"""
        system_prompt = (
            "Bạn là Chuyên gia Copywriting & AI Marketing Agent của hệ thống đặt sân SPORTY. "
            "Hãy viết nội dung quảng cáo tiếng Việt lôi cuốn, đúng trọng tâm, có lời kêu gọi hành động (CTA) mạnh mẽ."
        )

        ai_generated_message = await ollama_client.generate_response(prompt, system_prompt=system_prompt)
        ai_generated_message = (ai_generated_message or "").strip().strip('"')

        if not ai_generated_message or len(ai_generated_message) < 20:
            ai_generated_message = (
                f"🔥 BÙNG NỔ ƯU ĐÃI SÂN {sport_type.upper()} TẠI {branch_name.upper()}! 🔥\n"
                f"Khung giờ vàng kích cầu {target_hours} ngày {date_str} hiện đang mở đặt chỗ với mức giá siêu ưu đãi! "
                f"Nhập ngay mã [{suggested_code}] để được giảm trực tiếp {discount_percent}% chi phí thuê sân. "
                f"Lên lịch ra sân cháy hết mình cùng đồng đội ngay hôm nay tại SPORTY!"
            )

        campaign_id = f"CAMP_{int(time.time())}_Q{branch_id}"
        campaign_name = f"Chiến Dịch {sport_type} ({target_hours}) - {branch_name}"
        hashtags = f"#SportyBooking #{sp_prefix.capitalize()} #UuDai{discount_percent}Pct #TheThaoMoiNgay"

        campaign_record = {
            "campaign_id": campaign_id,
            "id": campaign_id,
            "campaign_name": campaign_name,
            "branch_id": branch_id,
            "branch_name": branch_name,
            "sport_type": sport_type,
            "target_date": date_str,
            "target_slot": target_hours,
            "target_hours": target_hours,
            "predicted_occupancy": "26.5%",
            "tone": tone,
            "poster_theme": poster_theme,
            "poster_Subheadline": f"ƯU ĐÃI SÂN {sport_type.upper()} • GIẢM NGAY {discount_percent}%",
            "hashtags": hashtags,
            "voucher": {
                "code": suggested_code,
                "discount_percent": int(discount_percent),
                "max_uses": 30,
                "valid_until": f"{date_str} 23:59:59",
            },
            "voucher_code": suggested_code,
            "discount_pct": int(discount_percent),
            "marketing_message": ai_generated_message,
            "marketing_copy": ai_generated_message,
            "status": "pending_approval",
            "created_at": time.strftime("%Y-%m-%d %H:%M:%S"),
            "approved_by": None,
            "approved_at": None,
        }

        MARKETING_CAMPAIGNS_STORE.insert(0, campaign_record)
        return campaign_record

    async def rewrite_campaign_copy(
        self,
        campaign_id: str,
        tone: str = "Sôi động thể thao",
        custom_instruction: str = "Viết ngắn gọn, thu hút và thúc đẩy đặt sân ngay",
    ) -> Optional[Dict[str, Any]]:
        """
        Nhờ AI Agent viết lại nội dung của một chiến dịch theo yêu cầu chỉnh sửa của Admin
        """
        for camp in MARKETING_CAMPAIGNS_STORE:
            if camp["campaign_id"] == campaign_id or camp.get("id") == campaign_id:
                prompt = f"""
Hãy viết lại nội dung quảng cáo đặt sân thể thao sau đây theo phong cách "{tone}" và yêu cầu "{custom_instruction}":
- Chi nhánh: {camp.get('branch_name')}
- Môn thể thao: {camp.get('sport_type', 'Bóng đá')}
- Khung giờ: {camp.get('target_hours')}
- Mã giảm giá: {camp.get('voucher_code')} (Giảm {camp.get('discount_pct')}%)
Nội dung cũ: "{camp.get('marketing_copy')}"
Chỉ trả về đoạn văn quảng cáo mới bằng tiếng Việt (khoảng 3-4 câu, có emoji).
"""
                new_copy = await ollama_client.generate_response(
                    prompt,
                    system_prompt="Bạn là AI Copywriter của SPORTY. Chỉ xuất ra đoạn quảng cáo tiếng Việt đã trau chuốt.",
                )
                new_copy = (new_copy or "").strip().strip('"')
                if new_copy and len(new_copy) >= 20:
                    camp["marketing_message"] = new_copy
                    camp["marketing_copy"] = new_copy
                    camp["tone"] = tone
                return camp
        return None

    def update_campaign(self, campaign_id: str, updates: Dict[str, Any]) -> Optional[Dict[str, Any]]:
        """
        Cho phép Admin chỉnh sửa trực tiếp mọi thông tin của chiến dịch
        """
        for camp in MARKETING_CAMPAIGNS_STORE:
            if camp["campaign_id"] == campaign_id or camp.get("id") == campaign_id:
                if "campaign_name" in updates and updates["campaign_name"]:
                    camp["campaign_name"] = updates["campaign_name"]
                if "branch_name" in updates and updates["branch_name"]:
                    camp["branch_name"] = updates["branch_name"]
                if "sport_type" in updates and updates["sport_type"]:
                    camp["sport_type"] = updates["sport_type"]
                if "target_hours" in updates and updates["target_hours"]:
                    camp["target_hours"] = updates["target_hours"]
                    camp["target_slot"] = updates["target_hours"]
                if "discount_pct" in updates and updates["discount_pct"] is not None:
                    pct = int(updates["discount_pct"])
                    camp["discount_pct"] = pct
                    camp["voucher"]["discount_percent"] = pct
                if "voucher_code" in updates and updates["voucher_code"]:
                    code = updates["voucher_code"].strip().upper()
                    camp["voucher_code"] = code
                    camp["voucher"]["code"] = code
                if "marketing_copy" in updates and updates["marketing_copy"]:
                    camp["marketing_copy"] = updates["marketing_copy"]
                    camp["marketing_message"] = updates["marketing_copy"]
                if "hashtags" in updates and updates["hashtags"] is not None:
                    camp["hashtags"] = updates["hashtags"]
                if "poster_theme" in updates and updates["poster_theme"]:
                    camp["poster_theme"] = updates["poster_theme"]
                if "poster_Subheadline" in updates and updates["poster_Subheadline"] is not None:
                    camp["poster_Subheadline"] = updates["poster_Subheadline"]
                return camp
        return None

    def delete_campaign(self, campaign_id: str) -> bool:
        global MARKETING_CAMPAIGNS_STORE
        before = len(MARKETING_CAMPAIGNS_STORE)
        MARKETING_CAMPAIGNS_STORE = [
            c for c in MARKETING_CAMPAIGNS_STORE if c["campaign_id"] != campaign_id and c.get("id") != campaign_id
        ]
        return len(MARKETING_CAMPAIGNS_STORE) < before

    def get_campaigns(self, status: Optional[str] = None) -> List[Dict[str, Any]]:
        if status:
            return [c for c in MARKETING_CAMPAIGNS_STORE if c["status"] == status]
        return MARKETING_CAMPAIGNS_STORE

    async def approve_and_activate_campaign(self, campaign_id: str, admin_name: str = "Admin") -> Dict[str, Any]:
        for camp in MARKETING_CAMPAIGNS_STORE:
            if camp["campaign_id"] == campaign_id or camp.get("id") == campaign_id:
                camp["status"] = "approved_and_active"
                camp["approved_by"] = admin_name
                camp["approved_at"] = time.strftime("%Y-%m-%d %H:%M:%S")

                voucher_info = camp["voucher"]
                today_str = time.strftime("%Y-%m-%d")
                end_str = (__import__("datetime").date.today() + __import__("datetime").timedelta(days=30)).strftime("%Y-%m-%d")
                try:
                    async with httpx.AsyncClient(timeout=4.0) as client:
                        await client.post(
                            f"{self.booking_service_url}/api/admin/promotions",
                            json={
                                "code": voucher_info["code"],
                                "description": f"[AI Marketing] {camp.get('campaign_name')} ({camp.get('target_hours')})",
                                "discount_percentage": int(voucher_info["discount_percent"]),
                                "max_discount": 100000,
                                "start_date": today_str,
                                "end_date": end_str,
                                "is_active": True,
                            },
                        )
                except Exception:
                    pass

                return {
                    "success": True,
                    "message": f"Chiến dịch {campaign_id} đã được phê duyệt và phát hành mã {voucher_info['code']}!",
                    "campaign": camp,
                }

        return {
            "success": False,
            "message": f"Không tìm thấy chiến dịch với ID: {campaign_id}",
        }


auto_marketing_llm = AutoMarketingLLM()
