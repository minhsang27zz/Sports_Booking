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
        "name": "generate_marketing_campaign",
        "description": "Kích hoạt tạo bản nháp chiến dịch Voucher khuyến mãi kích cầu giờ thấp điểm (Chỉ Quản trị viên).",
        "read_only": False,
        "required_roles": ["admin"],
        "parameters": {
            "type": "object",
            "properties": {
                "campaign_name": {
                    "type": "string",
                    "description": "Tên chiến dịch khuyến mãi."
                },
                "discount_percentage": {
                    "type": "integer",
                    "minimum": 5,
                    "maximum": 50,
                    "description": "Tỷ lệ phần trăm giảm giá (5% - 50%)."
                },
                "target_sport": {
                    "type": "string",
                    "description": "Môn thể thao mục tiêu."
                },
                "valid_until": {
                    "type": "string",
                    "format": "date",
                    "description": "Thời hạn hiệu lực chiến dịch YYYY-MM-DD."
                }
            },
            "required": ["campaign_name", "discount_percentage"]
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
    }
]
