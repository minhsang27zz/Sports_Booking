"""
MCP Tools Registry for SPORTY Enterprise AI (Layer 4).
Defines schemas for all 11 MCP Tools (4 Read Tools, 7 Write Actions)
with strict JSON Schema typing, read_only flags, and role requirements.
"""

from typing import Dict, Any, List

MCP_TOOLS_DEFINITIONS: List[Dict[str, Any]] = [
    # ==========================================
    # READ TOOLS (Safe, Read-Only, No Side Effect)
    # ==========================================
    {
        "name": "check_field_availability",
        "description": "Tra cứu danh sách sân thể thao và kiểm tra lịch sân còn trống theo thời gian thực tại các chi nhánh SPORTY.",
        "read_only": True,
        "required_roles": ["user", "staff", "admin"],
        "parameters": {
            "type": "object",
            "properties": {
                "sport_type": {
                    "type": "string",
                    "description": "Môn thể thao cần tra cứu: 'football' (bóng đá), 'badminton' (cầu lông), 'tennis', 'basketball' (bóng rổ), 'pickleball'."
                },
                "booking_date": {
                    "type": "string",
                    "format": "date",
                    "description": "Ngày muốn kiểm tra sân định dạng YYYY-MM-DD (Ví dụ: 2026-11-20)."
                },
                "branch_id": {
                    "type": "integer",
                    "description": "ID chi nhánh muốn tra cứu: 1 (SPORTY Quận 7), 2 (SPORTY Thủ Đức), 3 (SPORTY Quận 1 - Trung Tâm)."
                },
                "start_time": {
                    "type": "string",
                    "pattern": r"^\d{2}:00$",
                    "description": "Khung giờ bắt đầu định dạng HH:00 (Ví dụ: 18:00)."
                },
                "end_time": {
                    "type": "string",
                    "pattern": r"^\d{2}:00$",
                    "description": "Khung giờ kết thúc định dạng HH:00 (Ví dụ: 19:00 hoặc 20:00)."
                }
            },
            "required": ["sport_type"]
        }
    },
    {
        "name": "get_dynamic_price",
        "description": "Truy vấn mức giá đề xuất theo thuật toán AI Dynamic Pricing dựa trên khung giờ, nhu cầu dự báo và điều kiện thời tiết (kẹp biên độ an toàn 60% - 110%).",
        "read_only": True,
        "required_roles": ["user", "staff", "admin"],
        "parameters": {
            "type": "object",
            "properties": {
                "field_id": {
                    "type": "integer",
                    "description": "Mã định danh sân thể thao."
                },
                "booking_date": {
                    "type": "string",
                    "format": "date",
                    "description": "Ngày đặt sân định dạng YYYY-MM-DD."
                },
                "start_hour": {
                    "type": "integer",
                    "minimum": 6,
                    "maximum": 23,
                    "description": "Giờ bắt đầu thi đấu từ 6 đến 23."
                },
                "weather_condition": {
                    "type": "string",
                    "description": "Điều kiện thời tiết tùy chọn: 'sunny' (nắng đẹp), 'rain' (mưa), 'cloudy' (râm mát)."
                }
            },
            "required": ["field_id", "booking_date", "start_hour"]
        }
    },
    {
        "name": "get_facility_weather",
        "description": "Lấy thông tin dự báo thời tiết thực tế tại khu vực địa lý của chi nhánh thể thao để cảnh báo rủi ro mưa ngập sân ngoài trời.",
        "read_only": True,
        "required_roles": ["user", "staff", "admin"],
        "parameters": {
            "type": "object",
            "properties": {
                "branch_id": {
                    "type": "integer",
                    "description": "Mã chi nhánh: 1 (Quận 7), 2 (Thủ Đức), 3 (Quận 1)."
                }
            },
            "required": ["branch_id"]
        }
    },
    {
        "name": "view_financial_revenue",
        "description": "Truy vấn báo cáo tổng hợp doanh thu, tỷ lệ lấp đầy sân và thống kê hiệu quả mô hình AI Dynamic Pricing (Chỉ Quản trị viên).",
        "read_only": True,
        "required_roles": ["admin"],
        "parameters": {
            "type": "object",
            "properties": {
                "from_date": {
                    "type": "string",
                    "format": "date",
                    "description": "Ngày bắt đầu kỳ báo cáo YYYY-MM-DD."
                },
                "to_date": {
                    "type": "string",
                    "format": "date",
                    "description": "Ngày kết thúc kỳ báo cáo YYYY-MM-DD."
                },
                "branch_id": {
                    "type": "integer",
                    "description": "ID chi nhánh cần xem báo cáo (để trống nếu xem toàn hệ thống)."
                }
            }
        }
    },

    # ==========================================
    # WRITE ACTIONS (State Mutating, Explicit Conditions)
    # ==========================================
    {
        "name": "create_holding_lock",
        "description": "Thực hiện khóa giữ chỗ tạm thời 10 phút để người dùng quét mã VietQR thanh toán. BẮT BUỘC người dùng đã xác nhận rõ ràng (confirm_hold=True).",
        "read_only": False,
        "required_roles": ["user", "staff", "admin"],
        "parameters": {
            "type": "object",
            "properties": {
                "field_id": {
                    "type": "integer",
                    "description": "Mã định danh sân thể thao."
                },
                "booking_date": {
                    "type": "string",
                    "pattern": r"^\d{4}-\d{2}-\d{2}$",
                    "description": "Ngày giữ chỗ định dạng YYYY-MM-DD."
                },
                "start_time": {
                    "type": "string",
                    "pattern": r"^\d{2}:00$",
                    "description": "Giờ bắt đầu định dạng HH:00 (Ví dụ: 18:00)."
                },
                "end_time": {
                    "type": "string",
                    "pattern": r"^\d{2}:00$",
                    "description": "Giờ kết thúc định dạng HH:00 (Ví dụ: 19:00)."
                },
                "user_id": {
                    "type": "integer",
                    "description": "Mã khách hàng thực hiện giữ chỗ (bắt buộc khớp với tài khoản đăng nhập)."
                },
                "confirm_hold": {
                    "type": "boolean",
                    "description": "Cờ xác nhận đồng ý giữ chỗ từ khách hàng (bắt buộc true)."
                }
            },
            "required": ["field_id", "booking_date", "start_time", "end_time", "user_id", "confirm_hold"]
        }
    },
    {
        "name": "cancel_unpaid_hold",
        "description": "Giải phóng sớm phiên giữ chỗ chưa thanh toán để mở lại khung giờ trống cho khách hàng khác.",
        "read_only": False,
        "required_roles": ["user", "staff", "admin"],
        "parameters": {
            "type": "object",
            "properties": {
                "hold_token": {
                    "type": "string",
                    "description": "Mã token phiên giữ chỗ hoặc ID giữ chỗ."
                },
                "user_id": {
                    "type": "integer",
                    "description": "Mã định danh khách hàng sở hữu phiên giữ chỗ."
                },
                "reason": {
                    "type": "string",
                    "description": "Lý do hủy giữ chỗ sớm."
                }
            },
            "required": ["hold_token"]
        }
    },
    {
        "name": "apply_promotional_voucher",
        "description": "Kiểm tra tính hợp lệ và áp dụng mã Voucher giảm giá cho phiên đặt sân.",
        "read_only": False,
        "required_roles": ["user", "staff", "admin"],
        "parameters": {
            "type": "object",
            "properties": {
                "voucher_code": {
                    "type": "string",
                    "description": "Mã giảm giá (Ví dụ: WELCOME2026, SPORTY10)."
                },
                "field_id": {
                    "type": "integer",
                    "description": "Mã sân thể thao."
                },
                "original_price": {
                    "type": "number",
                    "description": "Giá gốc của khung giờ trước khi giảm."
                }
            },
            "required": ["voucher_code", "original_price"]
        }
    },
    {
        "name": "scan_qr_checkin",
        "description": "Xác thực quét mã vé điện tử QR Code tại cổng check-in chi nhánh để nhận sân (Chỉ Nhân viên và Quản trị viên).",
        "read_only": False,
        "required_roles": ["staff", "admin"],
        "parameters": {
            "type": "object",
            "properties": {
                "qr_code_token": {
                    "type": "string",
                    "description": "Chuỗi mã hóa vé QR của khách hàng."
                },
                "branch_id": {
                    "type": "integer",
                    "description": "Mã chi nhánh nơi nhân viên đang thực hiện quét nhận sân."
                }
            },
            "required": ["qr_code_token", "branch_id"]
        }
    },
    {
        "name": "approve_dynamic_price",
        "description": "Phê duyệt hoặc từ chối áp dụng cấu hình bảng giá động đề xuất từ AI Pricing Logs (Chỉ Quản trị viên).",
        "read_only": False,
        "required_roles": ["admin"],
        "parameters": {
            "type": "object",
            "properties": {
                "log_id": {
                    "type": "integer",
                    "description": "ID bản ghi đề xuất định giá trong PricingLogs."
                },
                "approval_status": {
                    "type": "string",
                    "enum": ["approved", "rejected"],
                    "description": "Trạng thái phê duyệt: 'approved' hoặc 'rejected'."
                },
                "note": {
                    "type": "string",
                    "description": "Ghi chú lý do phê duyệt/từ chối."
                }
            },
            "required": ["log_id", "approval_status"]
        }
    },
    {
        "name": "scan_low_occupancy_slots",
        "description": "Quét 18.360 bản ghi historical_simulated_bookings.csv kết hợp Random Forest Demand Predictor và danh sách sân Port 5001 để phát hiện các khung giờ thấp điểm (< 45% lấp đầy) kèm thời tiết thực tế (Chỉ Quản trị viên).",
        "read_only": True,
        "required_roles": ["admin"],
        "parameters": {
            "type": "object",
            "properties": {
                "target_date": {
                    "type": "string",
                    "format": "date",
                    "description": "Ngày cần quét khung giờ vắng khách định dạng YYYY-MM-DD."
                },
                "occupancy_threshold": {
                    "type": "number",
                    "default": 45.0,
                    "description": "Ngưỡng tỷ lệ lấp đầy tối đa (%) để đưa vào Radar (mặc định 45%)."
                },
                "branch_id": {
                    "type": "integer",
                    "description": "Lọc theo mã chi nhánh tùy chọn (1: Quận 1, 2: Quận 7, 3: Thủ Đức)."
                }
            }
        }
    },
    {
        "name": "enrich_campaign_context",
        "description": "Làm giàu ngữ cảnh chiến dịch Marketing từ thời tiết chi nhánh, giá động Guardrails 60%-110%, đánh giá tích cực trong facility_reviews_labeled.csv + ChromaDB RAG và từ lóng thể thao Việt Nam (Chỉ Quản trị viên).",
        "read_only": True,
        "required_roles": ["admin"],
        "parameters": {
            "type": "object",
            "properties": {
                "branch_id": {
                    "type": "integer",
                    "description": "Mã chi nhánh (1: Quận 1, 2: Quận 7, 3: Thủ Đức)."
                },
                "branch_name": {
                    "type": "string",
                    "description": "Tên chi nhánh thể thao SPORTY."
                },
                "sport_type": {
                    "type": "string",
                    "description": "Môn thể thao mục tiêu (Bóng đá, Cầu lông, Tennis, Bóng rổ)."
                },
                "target_slot": {
                    "type": "string",
                    "description": "Khung giờ mục tiêu (Ví dụ: 08:00 - 11:00)."
                },
                "target_date": {
                    "type": "string",
                    "format": "date",
                    "description": "Ngày triển khai chiến dịch YYYY-MM-DD."
                },
                "field_id": {
                    "type": "integer",
                    "description": "ID sân đại diện."
                }
            }
        }
    },
    {
        "name": "generate_marketing_campaign",
        "description": "Sử dụng Local Ollama Qwen2.5 + RAG ChromaDB + 8-Layer Guardrails (Floor 60% / Chống ảo giác) để biên soạn bài đăng quảng cáo thể thao tiếng Việt, hashtags và mã Voucher kích cầu (Chỉ Quản trị viên).",
        "read_only": False,
        "required_roles": ["admin"],
        "parameters": {
            "type": "object",
            "properties": {
                "campaign_name": {
                    "type": "string",
                    "description": "Tên chiến dịch khuyến mãi (tùy chọn)."
                },
                "branch_id": {
                    "type": "integer",
                    "description": "Mã chi nhánh (1, 2, 3)."
                },
                "branch_name": {
                    "type": "string",
                    "description": "Tên chi nhánh (VD: SPORTY Quận 1)."
                },
                "sport_type": {
                    "type": "string",
                    "description": "Môn thể thao mục tiêu."
                },
                "target_sport": {
                    "type": "string",
                    "description": "Alias môn thể thao mục tiêu."
                },
                "target_slot": {
                    "type": "string",
                    "description": "Khung giờ khuyến mãi (VD: 08:00 - 11:00)."
                },
                "target_date": {
                    "type": "string",
                    "format": "date",
                    "description": "Ngày áp dụng YYYY-MM-DD."
                },
                "discount_percent": {
                    "type": "integer",
                    "minimum": 5,
                    "maximum": 40,
                    "description": "Tỷ lệ giảm giá an toàn trong rào chắn (5% - 40%, tương ứng Sàn 60%)."
                },
                "discount_percentage": {
                    "type": "integer",
                    "minimum": 5,
                    "maximum": 40,
                    "description": "Alias tỷ lệ phần trăm giảm giá."
                },
                "voucher_code": {
                    "type": "string",
                    "description": "Mã Voucher tùy chọn."
                },
                "tone": {
                    "type": "string",
                    "description": "Phong cách nội dung (Sôi động thể thao, Bắt trend GenZ, Chuyên nghiệp)."
                },
                "custom_prompt": {
                    "type": "string",
                    "description": "Yêu cầu bổ sung từ Admin."
                },
                "valid_until": {
                    "type": "string",
                    "format": "date",
                    "description": "Thời hạn hiệu lực chiến dịch YYYY-MM-DD."
                }
            }
        }
    },
    {
        "name": "render_campaign_poster_image",
        "description": "Kết xuất ảnh Poster Marketing dọc chuẩn .PNG (720x1040) phía máy chủ bằng Pillow kèm nền sân thật, badge giảm giá, tiện ích RAG và mã QR Code đặt sân (Chỉ Quản trị viên).",
        "read_only": False,
        "required_roles": ["admin"],
        "parameters": {
            "type": "object",
            "properties": {
                "campaign_id": {
                    "type": "string",
                    "description": "Mã chiến dịch."
                },
                "branch_id": {
                    "type": "integer",
                    "description": "Mã chi nhánh."
                },
                "branch_name": {
                    "type": "string",
                    "description": "Tên chi nhánh."
                },
                "sport_type": {
                    "type": "string",
                    "description": "Môn thể thao."
                },
                "target_slot": {
                    "type": "string",
                    "description": "Khung giờ khuyến mãi."
                },
                "target_date": {
                    "type": "string",
                    "description": "Ngày áp dụng."
                },
                "discount_percent": {
                    "type": "integer",
                    "description": "Phần trăm giảm giá (5-40)."
                },
                "voucher_code": {
                    "type": "string",
                    "description": "Mã voucher hiển thị trên Poster & QR."
                },
                "layout": {
                    "type": "string",
                    "enum": ["emerald-stadium", "cyan-neon", "amber-night", "midnight-glass"],
                    "description": "Bố cục màu sắc Poster."
                },
                "rag_highlight": {
                    "type": "string",
                    "description": "Điểm nổi bật tiện ích thực tế từ RAG."
                },
                "weather_summary": {
                    "type": "string",
                    "description": "Tóm tắt thời tiết chi nhánh."
                },
                "base_price": {
                    "type": "number",
                    "description": "Giá niêm yết gốc."
                },
                "discounted_price": {
                    "type": "number",
                    "description": "Giá sau giảm."
                }
            }
        }
    },
    {
        "name": "publish_promotional_voucher",
        "description": "Đồng bộ và phát hành mã Voucher khuyến mãi sang 2-booking-service (Port 5002 -> sporty_booking_db.promotions), phát Socket.io 'marketing:updated' và lưu nhật ký SYNCED (Chỉ Quản trị viên).",
        "read_only": False,
        "required_roles": ["admin"],
        "parameters": {
            "type": "object",
            "properties": {
                "campaign_id": {
                    "type": "string",
                    "description": "Mã chiến dịch cần phát hành."
                },
                "voucher_code": {
                    "type": "string",
                    "description": "Mã Voucher cần đồng bộ."
                },
                "discount_percent": {
                    "type": "integer",
                    "minimum": 5,
                    "maximum": 40,
                    "description": "Mức giảm giá (5-40%)."
                },
                "marketing_copy": {
                    "type": "string",
                    "description": "Nội dung bài đăng cuối cùng đã duyệt."
                },
                "approved_by": {
                    "type": "string",
                    "description": "Tên Quản trị viên phê duyệt."
                }
            },
            "required": ["campaign_id"]
        }
    },
    {
        "name": "trigger_model_retrain",
        "description": "Kích hoạt tái huấn luyện và cập nhật trọng số mô hình dự báo nhu cầu hoặc định giá ML (Chỉ Quản trị viên).",
        "read_only": False,
        "required_roles": ["admin"],
        "parameters": {
            "type": "object",
            "properties": {
                "model_type": {
                    "type": "string",
                    "enum": ["demand", "pricing"],
                    "description": "Loại mô hình cần huấn luyện lại: 'demand' (dự báo lượng khách) hoặc 'pricing' (giá động)."
                },
                "epochs": {
                    "type": "integer",
                    "default": 100,
                    "description": "Số epoch huấn luyện."
                }
            },
            "required": ["model_type"]
        }
    },

    # =========================================================================
    # PHASE 1 ENTERPRISE MARKETING CO-PILOT 5-STAGE MCP TOOLS (ADMIN ONLY)
    # =========================================================================
    {
        "name": "mcp_get_admin_or_low_occupancy_context",
        "description": "MCP Stage 1 (Read - Admin): Quét khung giờ thấp điểm (< 45%) từ Forecasts + 18.360 dòng CSV + RandomForest kèm cảnh báo bảo trì cơ sở vật chất (AUTO_DATASET), hoặc phân tích ý tưởng sự kiện của Admin kèm rào chắn InputGuardrail & Business Bounds (ADMIN_IDEA_COPILOT).",
        "read_only": True,
        "required_roles": ["admin"],
        "parameters": {
            "type": "object",
            "properties": {
                "source_mode": {
                    "type": "string",
                    "enum": ["AUTO_DATASET", "ADMIN_IDEA_COPILOT"],
                    "default": "ADMIN_IDEA_COPILOT",
                    "description": "Chế độ khởi tạo ngữ cảnh chiến dịch."
                },
                "admin_idea_prompt": {
                    "type": "string",
                    "description": "Mô tả ý tưởng sự kiện / lễ hội tự nhiên của Quản trị viên."
                },
                "branch_id": {
                    "type": "integer",
                    "description": "Mã chi nhánh (1: Quận 1, 2: Quận 7, 3: Thủ Đức)."
                },
                "branch_name": {
                    "type": "string",
                    "description": "Tên chi nhánh SPORTY."
                },
                "sport_types": {
                    "type": "string",
                    "description": "Danh sách môn thể thao (VD: 'Bóng đá, Cầu lông')."
                },
                "applicable_time_window": {
                    "type": "string",
                    "description": "Khung giờ áp dụng (VD: '08:00-11:00')."
                },
                "start_at": {
                    "type": "string",
                    "description": "Thời gian bắt đầu hiệu lực (ISO datetime)."
                },
                "end_at": {
                    "type": "string",
                    "description": "Thời gian kết thúc hiệu lực (ISO datetime, bắt buộc > start_at)."
                },
                "discount_percent": {
                    "type": "number",
                    "description": "Tỷ lệ giảm giá (%) tuân thủ sàn 60% (tối đa 40% trừ khi allow_floor_override=true)."
                },
                "bonus_perks": {
                    "type": "array",
                    "items": {"type": "string"},
                    "description": "Danh sách quà tặng kèm (VD: ['Miễn phí nước uống'])."
                },
                "price_floor_pct": {
                    "type": "number",
                    "default": 60.0,
                    "description": "Tỷ lệ giá sàn an toàn (%)."
                },
                "allow_floor_override": {
                    "type": "boolean",
                    "default": False,
                    "description": "Cho phép Admin chủ động phê duyệt mức giảm vượt sàn 60%."
                },
                "target_date": {
                    "type": "string",
                    "description": "Ngày quét cơ hội YYYY-MM-DD."
                },
                "occupancy_threshold": {
                    "type": "number",
                    "default": 45.0,
                    "description": "Ngưỡng tỷ lệ lấp đầy tối đa (%)."
                }
            }
        }
    },
    {
        "name": "mcp_enrich_marketing_context",
        "description": "MCP Stage 2 (Read - Admin): Làm giàu ngữ cảnh chiến dịch từ thời tiết thực tế (BYPASS cache), ChromaDB CPU RAG, đánh giá tích cực & kiểm tra an toàn cơ sở vật chất từ facility_reviews_labeled.csv và từ lóng thể thao Việt Nam.",
        "read_only": True,
        "required_roles": ["admin"],
        "parameters": {
            "type": "object",
            "properties": {
                "branch_id": {
                    "type": "integer",
                    "description": "Mã chi nhánh SPORTY."
                },
                "branch_name": {
                    "type": "string",
                    "description": "Tên chi nhánh SPORTY."
                },
                "sport_types": {
                    "type": "string",
                    "description": "Các môn thể thao áp dụng."
                },
                "applicable_time_window": {
                    "type": "string",
                    "description": "Khung giờ áp dụng ưu đãi."
                },
                "start_at": {
                    "type": "string",
                    "description": "Thời gian bắt đầu chiến dịch."
                }
            }
        }
    },
    {
        "name": "mcp_generate_campaign_content",
        "description": "MCP Stage 3 (Write Draft - Admin): Biên soạn nội dung chiến dịch đa kênh (social post, homepage banner, hashtags, selling points) bằng Qwen2.5 Stateful Draft Merge 4 khối, kiểm soát Pydantic Schema + Chống lặp/mâu thuẫn + 1 vòng Self-Correction và chấm điểm Ragas Faithfulness.",
        "read_only": False,
        "required_roles": ["admin"],
        "parameters": {
            "type": "object",
            "properties": {
                "admin_idea_prompt": {
                    "type": "string",
                    "description": "Ý tưởng gốc của Admin."
                },
                "latest_revision_note": {
                    "type": "string",
                    "description": "Ghi chú chỉnh sửa mới nhất của Admin cho lần tái sinh."
                },
                "branch_id": {"type": "integer"},
                "branch_name": {"type": "string"},
                "sport_types": {"type": "string"},
                "applicable_time_window": {"type": "string"},
                "start_at": {"type": "string"},
                "end_at": {"type": "string"},
                "discount_percent": {"type": "number"},
                "voucher_code": {"type": "string"},
                "bonus_perks": {
                    "type": "array",
                    "items": {"type": "string"}
                },
                "target_placements": {
                    "type": "array",
                    "items": {"type": "string"}
                },
                "top_rag_facts": {
                    "type": "array",
                    "items": {"type": "string"}
                },
                "slang_terms": {
                    "type": "array",
                    "items": {"type": "string"}
                },
                "weather_summary": {"type": "string"},
                "source_mode": {"type": "string"}
            }
        }
    },
    {
        "name": "mcp_render_campaign_poster_png",
        "description": "MCP Stage 4 (Write Asset - Admin): Kết xuất ảnh Poster Marketing tiếng Việt chuẩn .PNG (720x1040) trên CPU (< 500ms, 0% GPU VRAM) kèm Bonus Perks pill và Dynamic QR Code lưu tại services/4-ai-service/data/posters/.",
        "read_only": False,
        "required_roles": ["admin"],
        "parameters": {
            "type": "object",
            "properties": {
                "campaign_code": {"type": "string"},
                "version_no": {"type": "integer", "default": 1},
                "branch_id": {"type": "integer", "default": 1},
                "branch_name": {"type": "string"},
                "sport_types": {"type": "string"},
                "applicable_time_window": {"type": "string"},
                "start_at": {"type": "string"},
                "end_at": {"type": "string"},
                "discount_percent": {"type": "number"},
                "voucher_code": {"type": "string"},
                "bonus_perks": {
                    "type": "array",
                    "items": {"type": "string"}
                },
                "campaign_title": {"type": "string"},
                "event_label": {"type": "string"},
                "poster_theme": {
                    "type": "string",
                    "description": "Chủ đề Poster: emerald_stadium, festival_gold, midnight_glass, cyan_neon, amber_night."
                },
                "rag_highlight": {"type": "string"},
                "weather_summary": {"type": "string"},
                "base_price": {"type": "number"}
            },
            "required": ["campaign_code"]
        }
    },
    {
        "name": "mcp_stage_campaign_for_publish",
        "description": "MCP Stage 5 (Write Publish - Admin): Phê duyệt chiến dịch, đóng gói Promotion & Homepage Banner Sync Payload chuẩn hóa, đồng bộ không gián đoạn sang 2-booking-service và cập nhật trạng thái trong MSSQL sporty_ai_db.dbo.MarketingCampaigns.",
        "read_only": False,
        "required_roles": ["admin"],
        "parameters": {
            "type": "object",
            "properties": {
                "campaign_code": {
                    "type": "string",
                    "description": "Mã chiến dịch Marketing cần duyệt và đồng bộ."
                },
                "approved_by": {
                    "type": "string",
                    "description": "Tên Quản trị viên phê duyệt."
                },
                "max_uses": {
                    "type": "integer",
                    "default": 50,
                    "description": "Giới hạn số lượt sử dụng mã Voucher."
                }
            },
            "required": ["campaign_code"]
        }
    }
]
