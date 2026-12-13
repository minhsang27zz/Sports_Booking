import { INestApplication } from '@nestjs/common';
import { DocumentBuilder, SwaggerModule } from '@nestjs/swagger';

export function setupSwagger(app: INestApplication) {
  const config = new DocumentBuilder()
    .setTitle('SPORTY - Central API Gateway & Microservices Platform')
    .setDescription(
      `Hệ thống Đặt sân và Quản trị Sân thể thao Thông minh SPORTY (SPORTY_Booking)
      Kiến trúc Microservices gồm:
      - 1. Identity & Catalog Service (Port 5001): Quản lý Users, RBAC, Branches, Fields, Reviews, Matchmaking.
      - 2. Booking Service (Port 5002): Quản lý Đơn đặt sân, Giữ chỗ Real-time (Socket.io), Check-in QR, Pricing Lock, Báo cáo doanh thu.
      - 3. Payment Service (Port 5003): Tích hợp VietQR, Webhook SePay ngân hàng tự động, Đối soát tài chính.
      - 4. AI Service (Port 5004): Trợ lý AI Ollama LLM, Dự báo nhu cầu đặt sân, Thuật toán định giá động Dynamic Pricing.`
    )
    .setVersion('1.0.0')
    .addBearerAuth(
      {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
        name: 'Authorization',
        description: 'Nhập JWT Token xác thực',
        in: 'header',
      },
      'bearer-auth'
    )
    .addTag('System & Health', 'Endpoint kiểm tra trạng thái hoạt động của Gateway')
    .addTag('Auth', 'Đăng ký, Đăng nhập, Profile (Identity Service)')
    .addTag('Admin - Users & Staff', 'Quản lý Người dùng, Phân quyền Nhân viên (Identity Service)')
    .addTag('Branches', 'Quản lý Chi nhánh Sân thể thao (Catalog Service)')
    .addTag('Fields', 'Quản lý Sân bóng, Sân cầu lông, Tennis (Catalog Service)')
    .addTag('Bookings', 'Đặt sân, Duyệt đơn, Lịch sử đặt (Booking Service)')
    .addTag('Booking Holds', 'Giữ chỗ tạm thời chống trùng slot Real-time (Booking Service)')
    .addTag('Promotions & Vouchers', 'Quản lý mã giảm giá và áp dụng voucher (Booking Service)')
    .addTag('Pricing Lock', 'Khóa giá động do AI đề xuất (Booking Service)')
    .addTag('Check-Ins', 'Điểm danh vào sân bằng mã QR (Booking Service)')
    .addTag('Admin - Reports', 'Báo cáo doanh thu, lượt đặt, hiệu suất (Booking Service)')
    .addTag('Payment & Webhook', 'Thanh toán tự động VietQR, SePay Webhook (Payment Service)')
    .addTag('Payment Reconciliation', 'Đối soát tài chính giao dịch ngân hàng (Payment Service)')
    .addTag('Matchmaking & Split Bill', 'Ghép đội thông minh theo ELO & Haversine, chia tiền sân tự động (B1)')
    .addTag('AI - Booking Assistant', 'Trợ lý AI Đặt sân Thông minh cục bộ Ollama (AI Service)')
    .addTag('AI - Speech-to-Text', 'Nhận diện giọng nói tiếng Việt cục bộ Whisper & Đặt sân bằng giọng nói (B2)')
    .addTag('AI - Auto Marketing', 'Tự động đề xuất Voucher giờ thấp điểm & Soạn nội dung tiếp thị bằng LLM chờ duyệt (B2)')
    .addTag(
      'AI - Marketing Co-Pilot (Phase 1)',
      'Trợ lý Chiến dịch Marketing AI đa kịch bản: Quét cơ hội, Soạn thảo/Tạo lại đa phiên bản (MCP 5-Stage + Qwen2.5), Render Poster PNG/QR & Phê duyệt đồng bộ'
    )
    .addTag('AI - Demand & Dynamic Pricing', 'Dự báo Nhu cầu & Định giá Động (AI Service)')
    .addTag('AI - Dynamic Pricing Proposals (HITL)', 'Quy trình MCP Auto-Analyze -> Đàm phán nhiều vòng -> Admin Phê duyệt & Đồng bộ Booking Service')
    .addTag('AI - Review Sentiment & Alerts', 'Phân loại sắc thái đánh giá, trích xuất 3 khía cạnh cơ sở hạ tầng & Cảnh báo đỏ (B3)')
    .addTag('AI - RAG & MCP Protocol', 'Động cơ tri thức ChromaDB & Giao thức MCP JSON-RPC 2.0 (S2)')
    .addTag('AI - Semantic Cache & Router', 'Bộ nhớ đệm ngữ nghĩa SQLite & Bộ định tuyến 4 luồng tối ưu độ trễ < 20ms (S3)')
    .addTag('AI - MLOps & Tracing', 'Giám sát vết thực thi 8 tầng, đo lường độ trễ P50/P95/P99 & Phát hiện Data Drift (S4)')
    .addTag('AI - Ragas Evaluation', 'Đánh giá tự động chất lượng RAG & Agent theo 4 thước đo Ragas trên CPU (S4)')
    .addTag('AI - Active Learning & Feedback', 'Vòng lặp thu thập phản hồi, hàng đợi kiểm duyệt & xuất dữ liệu Fine-tuning QLoRA (S4)')
    .build();

  const document = SwaggerModule.createDocument(app, config);

  // Đăng ký tài liệu Swagger cho các Proxy Routes của 4-ai-service (Pricing Proposals HITL)
  document.paths = {
    ...(document.paths || {}),
    '/api/ai/pricing-proposals/auto-analyze': {
      post: {
        tags: ['AI - Dynamic Pricing Proposals (HITL)'],
        summary: '[Admin] AI tự động chạy 4 MCP Read Tools & khởi tạo Bản dự kiến v1 (PENDING_REVIEW)',
        security: [{ 'bearer-auth': [] }],
        requestBody: {
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  target_date: { type: 'string', example: '2026-11-19' },
                  force_new: { type: 'boolean', example: false },
                  weather_override: { type: 'string', enum: ['sunny', 'cloudy', 'rainy'] },
                },
              },
            },
          },
        },
        responses: {
          200: { description: 'Trả về Proposal Session v1 cùng mảng mcp_execution_steps chi tiết' },
          403: { description: 'Chỉ Admin (Role 1) mới có quyền truy cập' },
        },
      },
    },
    '/api/ai/pricing-proposals/{proposal_id}/negotiate': {
      post: {
        tags: ['AI - Dynamic Pricing Proposals (HITL)'],
        summary: '[Admin] Hỏi đáp (EXPLAIN) & Chỉnh sửa bảng dự kiến nhiều vòng (REVISE_DRAFT sinh v2, v3...)',
        security: [{ 'bearer-auth': [] }],
        parameters: [
          { name: 'proposal_id', in: 'path', required: true, schema: { type: 'string' } },
        ],
        requestBody: {
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  message: { type: 'string', example: 'Giữ giá buổi sáng tối thiểu 175k' },
                  current_version: { type: 'integer', example: 1 },
                  inline_override: {
                    type: 'object',
                    properties: {
                      item_id: { type: 'string', example: 'F7_H18' },
                      new_price: { type: 'number', example: 195000 },
                    },
                  },
                },
              },
            },
          },
        },
        responses: {
          200: { description: 'Trả về phản hồi AI, loại hành động (EXPLAIN|REVISE_DRAFT) và Proposal mới nhất' },
        },
      },
    },
    '/api/ai/pricing-proposals/{proposal_id}/approve': {
      post: {
        tags: ['AI - Dynamic Pricing Proposals (HITL)'],
        summary: '[Admin] Phê duyệt bảng giá -> MCP approve_dynamic_price + PricingLogs MSSQL + Đồng bộ 2-booking-service',
        security: [{ 'bearer-auth': [] }],
        parameters: [
          { name: 'proposal_id', in: 'path', required: true, schema: { type: 'string' } },
        ],
        requestBody: {
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  selected_item_ids: { type: 'array', items: { type: 'string' } },
                  version: { type: 'integer', example: 2 },
                  note: { type: 'string', example: 'Duyệt áp dụng bảng giá ngày hôm nay' },
                },
              },
            },
          },
        },
        responses: {
          200: { description: 'Phê duyệt thành công, lưu PricingLogs và đồng bộ Socket.io sang Booking Service' },
        },
      },
    },
    '/api/ai/pricing-proposals/model-analytics': {
      get: {
        tags: ['AI - Dynamic Pricing Proposals (HITL)'],
        summary: '[Admin] Dữ liệu Heatmap Live, đối chiếu Linear Regression vs Random Forest & mô phỏng 3.060 khung giờ',
        security: [{ 'bearer-auth': [] }],
        responses: {
          200: { description: 'Trả về heatmap, model_comparison và simulation_3060' },
        },
      },
    },
    '/api/ai/pricing/approve': {
      post: {
        tags: ['AI - Dynamic Pricing Proposals (HITL)'],
        summary: '[Admin] Phê duyệt bảng giá động AI & đồng bộ live sang Booking Service (ActiveSlotPrices)',
        security: [{ 'bearer-auth': [] }],
        responses: {
          200: { description: 'Đồng bộ thành công (sync_status: SYNCED)' },
          403: { description: 'Chỉ Admin (Role 1) mới có quyền truy cập' },
        },
      },
    },
    '/api/ai/pricing/revoke': {
      post: {
        tags: ['AI - Dynamic Pricing Proposals (HITL)'],
        summary: '[Admin] Khôi phục giá niêm yết gốc (thu hồi bảng giá động đang kích hoạt)',
        security: [{ 'bearer-auth': [] }],
        responses: {
          200: { description: 'Thu hồi thành công & phát sự kiện Socket.io pricing:updated (action: revoke)' },
          403: { description: 'Chỉ Admin (Role 1) mới có quyền truy cập' },
        },
      },
    },
    '/api/ai/pricing/logs': {
      get: {
        tags: ['AI - Dynamic Pricing Proposals (HITL)'],
        summary: '[Admin] Tra cứu nhật ký bảng giá đã duyệt & trạng thái đồng bộ Live (PricingLogs)',
        security: [{ 'bearer-auth': [] }],
        responses: {
          200: { description: 'Danh sách PricingLogs kèm sync_status, synced_slots_count, synced_at' },
          403: { description: 'Chỉ Admin (Role 1) mới có quyền truy cập' },
        },
      },
    },
    '/api/admin/auto-marketing/vacant-slots': {
      get: {
        tags: ['AI - Auto Marketing'],
        summary: '[Admin] Quét khung giờ trống thấp điểm (<45%) từ Random Forest + 3 bộ dữ liệu thực & trả về MCP trace + Sync Logs',
        security: [{ 'bearer-auth': [] }],
        responses: {
          200: {
            description:
              'Trả về vacant_slots, datasets_meta, weather_context, guardrails (60%-110%), mcp_steps, active_campaign và campaigns_logs',
          },
          403: { description: 'Chỉ Admin (Role 1) đã xác thực JWT mới có quyền truy cập' },
        },
      },
    },
    '/api/admin/auto-marketing/campaign/generate': {
      post: {
        tags: ['AI - Auto Marketing'],
        summary: '[Admin] Chạy pipeline 4 bước MCP (Scan -> Enrich RAG -> Qwen2.5 Copy + 8-Layer Eval -> Render Poster .PNG)',
        security: [{ 'bearer-auth': [] }],
        requestBody: {
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  branch_id: { type: 'integer', example: 1 },
                  branch_name: { type: 'string', example: 'SPORTY Quận 1' },
                  sport_type: { type: 'string', example: 'Bóng đá' },
                  target_slot: { type: 'string', example: '08:00 - 11:00' },
                  target_date: { type: 'string', example: '2026-11-23' },
                  discount_percent: { type: 'integer', minimum: 5, maximum: 40, example: 25 },
                  voucher_code: { type: 'string', example: 'OFFPEAK_Q1_25' },
                  tone: { type: 'string', example: 'Năng động thể thao' },
                  layout: {
                    type: 'string',
                    enum: ['emerald-stadium', 'cyan-neon', 'amber-night', 'midnight-glass'],
                    example: 'emerald-stadium',
                  },
                  custom_prompt: { type: 'string' },
                },
              },
            },
          },
        },
        responses: {
          200: {
            description:
              'Trả về campaign, poster_image_base64 (data:image/png;base64,...), mcp_steps, json_rpc_trace và eight_layer_trace',
          },
          403: { description: 'Chỉ Admin (Role 1) đã xác thực JWT mới có quyền truy cập' },
        },
      },
    },
    '/api/admin/auto-marketing/campaign/publish': {
      post: {
        tags: ['AI - Auto Marketing'],
        summary: '[Admin] Phê duyệt & Phát hành Voucher -> Đồng bộ sang 2-booking-service (Promotions) & phát Socket.io marketing:updated',
        security: [{ 'bearer-auth': [] }],
        requestBody: {
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['campaign_id'],
                properties: {
                  campaign_id: { type: 'string', example: 'CAMP_20261123_Q1' },
                  voucher_code: { type: 'string', example: 'OFFPEAK_Q1_25' },
                  marketing_copy: { type: 'string' },
                  discount_percent: { type: 'integer', minimum: 5, maximum: 40, example: 25 },
                  approved_by: { type: 'string', example: 'Admin' },
                },
              },
            },
          },
        },
        responses: {
          200: {
            description:
              'Phát hành thành công (sync_status: SYNCED), đồng bộ bảng promotions tại Booking Service và broadcast marketing:updated',
          },
          403: { description: 'Chỉ Admin (Role 1) đã xác thực JWT mới có quyền truy cập' },
        },
      },
    },
    '/api/admin/auto-marketing/logs': {
      get: {
        tags: ['AI - Auto Marketing'],
        summary: '[Admin] Tra cứu nhật ký đồng bộ chiến dịch Auto-Marketing kèm lượt dùng & doanh thu thực từ Booking Service',
        security: [{ 'bearer-auth': [] }],
        responses: {
          200: { description: 'Trả về { success: true, logs: [...] } kèm usage_count, revenue và sync_status' },
          403: { description: 'Chỉ Admin (Role 1) đã xác thực JWT mới có quyền truy cập' },
        },
      },
    },
    '/api/ai/marketing/opportunities': {
      get: {
        tags: ['AI - Marketing Co-Pilot (Phase 1)'],
        summary: '[Admin] Quét cơ hội khung giờ thấp điểm (<45%) từ Random Forest & dữ liệu lịch sử kèm cảnh báo chất lượng cơ sở vật chất',
        security: [{ 'bearer-auth': [] }],
        parameters: [
          { name: 'branch_id', in: 'query', required: false, schema: { type: 'integer', example: 1 } },
          { name: 'target_date', in: 'query', required: false, schema: { type: 'string', example: '2026-11-24' } },
          { name: 'sport_type', in: 'query', required: false, schema: { type: 'string', example: 'Bóng đá' } },
        ],
        responses: {
          200: { description: 'Danh sách cơ hội giờ vắng, trạng thái an toàn sân bãi từ facility_reviews_labeled.csv và MCP Stage 1 trace' },
          403: { description: 'Chỉ Admin (Role 1) đã xác thực JWT mới có quyền truy cập' },
        },
      },
    },
    '/api/ai/marketing/campaigns/draft': {
      post: {
        tags: ['AI - Marketing Co-Pilot (Phase 1)'],
        summary: '[Admin] Khởi tạo bản nháp chiến dịch Marketing Co-Pilot v1 (MCP Stages 1->4: Context -> RAG -> Qwen2.5 + Guardrails -> Poster PNG/QR)',
        security: [{ 'bearer-auth': [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  source_mode: {
                    type: 'string',
                    enum: ['ADMIN_IDEA_COPILOT', 'AUTO_DATASET'],
                    example: 'ADMIN_IDEA_COPILOT',
                  },
                  admin_idea_prompt: {
                    type: 'string',
                    example:
                      'Sắp đến ngày 24/11/2026 có ngày lễ hội văn hóa tại Quận 1, tôi muốn tổ chức chiến dịch bóng đá & cầu lông giờ vắng, giảm 25%, kèm quà tặng nước uống miễn phí cho các đội đặt ca sáng',
                  },
                  branch_id: { type: 'integer', example: 1 },
                  branch_name: { type: 'string', example: 'SPORTY Quận 1' },
                  sport_types: { type: 'string', example: 'Bóng đá, Cầu lông' },
                  applicable_time_window: { type: 'string', example: '08:00-11:00' },
                  start_at: { type: 'string', format: 'date-time', example: '2026-11-23T08:00:00' },
                  end_at: { type: 'string', format: 'date-time', example: '2026-11-25T22:00:00' },
                  discount_percent: { type: 'number', minimum: 1, maximum: 40, example: 25 },
                  allow_floor_override: { type: 'boolean', example: false },
                  voucher_code: { type: 'string', example: 'LHVH_Q1_25' },
                  bonus_perks: {
                    type: 'array',
                    items: { type: 'string' },
                    example: ['Miễn phí nước uống'],
                  },
                  target_placements: {
                    type: 'array',
                    items: { type: 'string' },
                    example: ['HOMEPAGE_BANNER', 'COURT_GRID'],
                  },
                  poster_theme: {
                    type: 'string',
                    enum: ['emerald_stadium', 'festival_gold', 'midnight_glass'],
                    example: 'festival_gold',
                  },
                },
              },
            },
          },
        },
        responses: {
          200: {
            description:
              'Trả về chiến dịch v1 (social_post_content, homepage_banner_headline, homepage_banner_subtext, poster_image_path, ragas_faithfulness, guardrail_status, mcp_stages_trace, trace_id)',
          },
          400: { description: 'Bị chặn bởi InputGuardrail (Prompt Injection) hoặc vi phạm Business Bounds (start_at >= end_at, discount > 40%)' },
          403: { description: 'Chỉ Admin (Role 1) đã xác thực JWT mới có quyền truy cập' },
        },
      },
    },
    '/api/ai/marketing/campaigns/{campaign_code}/regenerate': {
      post: {
        tags: ['AI - Marketing Co-Pilot (Phase 1)'],
        summary: '[Admin] Tạo lại phiên bản chiến dịch v2/v3... theo phạm vi FULL | CONTENT_ONLY | POSTER_ONLY (<500ms CPU) & lưu Active Learning',
        security: [{ 'bearer-auth': [] }],
        parameters: [
          { name: 'campaign_code', in: 'path', required: true, schema: { type: 'string', example: 'MKT_20261124_Q1' } },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  regenerate_scope: {
                    type: 'string',
                    enum: ['FULL', 'CONTENT_ONLY', 'POSTER_ONLY'],
                    example: 'CONTENT_ONLY',
                  },
                  revision_note: {
                    type: 'string',
                    example: 'Nhấn mạnh thêm ưu đãi đặt nhóm từ 2 đội trở lên và không khí sôi động ngày hội',
                  },
                  poster_theme: {
                    type: 'string',
                    enum: ['emerald_stadium', 'festival_gold', 'midnight_glass'],
                    example: 'midnight_glass',
                  },
                  discount_percent: { type: 'number', minimum: 1, maximum: 40 },
                  bonus_perks: { type: 'array', items: { type: 'string' } },
                },
              },
            },
          },
        },
        responses: {
          200: { description: 'Trả về phiên bản mới tăng version_no kèm poster_image_path, mcp_stages_trace và trace_id' },
          400: { description: 'Vi phạm InputGuardrail hoặc Business Bounds' },
          403: { description: 'Chỉ Admin (Role 1) đã xác thực JWT mới có quyền truy cập' },
          404: { description: 'Không tìm thấy campaign_code' },
        },
      },
    },
    '/api/ai/marketing/campaigns/{campaign_code}': {
      put: {
        tags: ['AI - Marketing Co-Pilot (Phase 1)'],
        summary: '[Admin] Chỉnh sửa thủ công nội dung, banner, mã voucher hoặc thông số chiến dịch & ghi nhận cặp Active Learning',
        security: [{ 'bearer-auth': [] }],
        parameters: [
          { name: 'campaign_code', in: 'path', required: true, schema: { type: 'string', example: 'MKT_20261124_Q1' } },
        ],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  campaign_title: { type: 'string' },
                  social_post_content: { type: 'string' },
                  homepage_banner_headline: { type: 'string' },
                  homepage_banner_subtext: { type: 'string' },
                  hashtags: { type: 'array', items: { type: 'string' } },
                  voucher_code: { type: 'string' },
                  discount_percent: { type: 'number', minimum: 1, maximum: 40 },
                  bonus_perks: { type: 'array', items: { type: 'string' } },
                  target_placements: { type: 'array', items: { type: 'string' } },
                  poster_theme: { type: 'string', enum: ['emerald_stadium', 'festival_gold', 'midnight_glass'] },
                  applicable_time_window: { type: 'string' },
                  start_at: { type: 'string', format: 'date-time' },
                  end_at: { type: 'string', format: 'date-time' },
                },
              },
            },
          },
        },
        responses: {
          200: { description: 'Cập nhật thành công bản ghi trong MSSQL MarketingCampaigns và trả về phiên bản mới nhất' },
          400: { description: 'Dữ liệu chỉnh sửa vi phạm Guardrail hoặc Business Bounds' },
          403: { description: 'Chỉ Admin (Role 1) đã xác thực JWT mới có quyền truy cập' },
          404: { description: 'Không tìm thấy campaign_code' },
        },
      },
    },
    '/api/ai/marketing/campaigns/{campaign_code}/approve': {
      post: {
        tags: ['AI - Marketing Co-Pilot (Phase 1)'],
        summary: '[Admin] MCP Stage 5: Phê duyệt chiến dịch, đóng gói Promotion & Banner Sync Payload và đồng bộ sang 2-booking-service',
        security: [{ 'bearer-auth': [] }],
        parameters: [
          { name: 'campaign_code', in: 'path', required: true, schema: { type: 'string', example: 'MKT_20261124_Q1' } },
        ],
        requestBody: {
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  approved_by: { type: 'string', example: 'Admin' },
                  note: { type: 'string', example: 'Duyệt phát hành chiến dịch Lễ hội Văn hóa 24/11' },
                  sync_to_booking: { type: 'boolean', example: true },
                },
              },
            },
          },
        },
        responses: {
          200: { description: 'Phê duyệt thành công, cập nhật status/sync_status=SYNCED_BOOKING_SERVICE và trả về Promotion & Homepage Banner Sync Payload' },
          403: { description: 'Chỉ Admin (Role 1) đã xác thực JWT mới có quyền truy cập' },
          404: { description: 'Không tìm thấy campaign_code' },
        },
      },
    },
    '/api/ai/marketing/campaigns/{campaign_code}/revoke': {
      post: {
        tags: ['AI - Marketing Co-Pilot (Phase 1)'],
        summary: '[Admin] Thu hồi chiến dịch Marketing đang phát hành & đồng bộ hủy kích hoạt (REVOKED) sang 2-booking-service',
        security: [{ 'bearer-auth': [] }],
        parameters: [
          { name: 'campaign_code', in: 'path', required: true, schema: { type: 'string', example: 'CAMP_20261124_LHVH' } },
        ],
        requestBody: {
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  revoked_by: { type: 'string', example: 'Admin' },
                  reason: { type: 'string', example: 'Kết thúc sớm chương trình ưu đãi' },
                },
              },
            },
          },
        },
        responses: {
          200: { description: 'Thu hồi thành công (status: REVOKED, sync_status: REVOKED) và phát Socket.io marketing:campaign_expired' },
          403: { description: 'Chỉ Admin (Role 1) đã xác thực JWT mới có quyền truy cập' },
          404: { description: 'Không tìm thấy campaign_code' },
        },
      },
    },
    '/api/ai/marketing/campaigns': {
      get: {
        tags: ['AI - Marketing Co-Pilot (Phase 1)'],
        summary: '[Admin] Tra cứu danh sách chiến dịch Marketing Co-Pilot từ MSSQL sporty_ai_db kèm live metrics (used_count, revenue_generated) từ 2-booking-service',
        security: [{ 'bearer-auth': [] }],
        parameters: [
          { name: 'status', in: 'query', required: false, schema: { type: 'string', enum: ['DRAFT', 'APPROVED', 'SYNCED', 'EXPIRED', 'REVOKED'] } },
          { name: 'branch_id', in: 'query', required: false, schema: { type: 'integer' } },
          { name: 'source_mode', in: 'query', required: false, schema: { type: 'string', enum: ['ADMIN_IDEA_COPILOT', 'AUTO_DATASET'] } },
          { name: 'limit', in: 'query', required: false, schema: { type: 'integer', default: 50 } },
        ],
        responses: {
          200: { description: 'Danh sách chiến dịch MarketingCampaigns kèm lịch sử phiên bản, poster và chỉ số doanh thu thực tế' },
          403: { description: 'Chỉ Admin (Role 1) đã xác thực JWT mới có quyền truy cập' },
        },
      },
    },
    '/api/ai/marketing/posters/{filename}': {
      get: {
        tags: ['AI - Marketing Co-Pilot (Phase 1)'],
        summary: '[Public] Tải ảnh Poster Marketing PNG độ phân giải cao kèm mã QR động (Không yêu cầu JWT cho Homepage Banner & thẻ <img>)',
        parameters: [
          { name: 'filename', in: 'path', required: true, schema: { type: 'string', example: 'MKT_20261124_Q1_v1.png' } },
        ],
        responses: {
          200: {
            description: 'Tệp nhị phân ảnh PNG hợp lệ (Content-Type: image/png)',
            content: {
              'image/png': {
                schema: { type: 'string', format: 'binary' },
              },
            },
          },
          400: { description: 'Tên tệp không hợp lệ (chặn path traversal)' },
          404: { description: 'Không tìm thấy tệp poster' },
        },
      },
    },
    '/api/promotions/active-banners': {
      get: {
        tags: ['Promotions & Vouchers'],
        summary: '[Public] Lấy danh sách Banner chiến dịch Marketing đang hiệu lực (<50ms, đọc trực tiếp từ 2-booking-service, không yêu cầu JWT)',
        parameters: [
          { name: 'branchId', in: 'query', required: false, schema: { type: 'integer', example: 1 } },
          { name: 'sportType', in: 'query', required: false, schema: { type: 'string', example: 'Bóng đá' } },
          { name: 'placement', in: 'query', required: false, schema: { type: 'string', enum: ['HOMEPAGE_BANNER', 'COURT_GRID'] } },
        ],
        responses: {
          200: { description: 'Trả về { success: true, count, banners: [...], data: [...] } kèm posterImageUrl, voucherCode, bonusPerks, startAt, endAt' },
        },
      },
    },
    '/api/promotions/available': {
      get: {
        tags: ['Promotions & Vouchers'],
        summary: '[Public] Tra cứu danh sách mã khuyến mãi & chiến dịch đang mở áp dụng (Không yêu cầu JWT)',
        responses: {
          200: { description: 'Danh sách khuyến mãi đang hiệu lực và còn lượt sử dụng' },
        },
      },
    },
    '/api/promotions/validate': {
      post: {
        tags: ['Promotions & Vouchers'],
        summary: '[Auth JWT] Kiểm tra điều kiện Voucher 2 lớp thời gian (start_at..end_at + khung giờ chơi) & Guardrail sàn giá 60% chống giảm giá kép',
        security: [{ 'bearer-auth': [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['voucherCode'],
                properties: {
                  voucherCode: { type: 'string', example: 'LHVH_Q1_25' },
                  fieldId: { type: 'integer', example: 1 },
                  branchId: { type: 'integer', example: 1 },
                  sportType: { type: 'string', example: 'Bóng đá' },
                  bookingDate: { type: 'string', example: '2026-11-24' },
                  slots: {
                    type: 'array',
                    items: {
                      type: 'object',
                      properties: {
                        startTime: { type: 'string', example: '09:00' },
                        endTime: { type: 'string', example: '10:00' },
                        basePrice: { type: 'number', example: 200000 },
                        effectivePrice: { type: 'number', example: 150000 },
                      },
                    },
                  },
                },
              },
            },
          },
        },
        responses: {
          200: { description: 'Trả về chi tiết từng slot (voucherApplied, floorClamped, finalPrice), tổng voucherDiscountAmount và danh sách bonusPerks' },
          400: { description: 'Voucher hết hạn, không khớp khung giờ/chi nhánh hoặc hết lượt sử dụng' },
          401: { description: 'Chưa đăng nhập hoặc Bearer JWT không hợp lệ' },
        },
      },
    },
    '/api/promotions/campaign-metrics': {
      get: {
        tags: ['Promotions & Vouchers'],
        summary: '[Admin] Thống kê live lượt sử dụng thực tế (usedCount) & doanh thu sinh ra (revenueGenerated) theo từng campaignCode',
        security: [{ 'bearer-auth': [] }],
        parameters: [
          { name: 'campaignCodes', in: 'query', required: false, schema: { type: 'string', example: 'CAMP_20261124_LHVH,MKT_20261124_Q1' } },
        ],
        responses: {
          200: { description: 'Trả về { success: true, metrics: { [campaignCode]: { usedCount, revenueGenerated, lifecycleStatus, ... } } }' },
          403: { description: 'Chỉ Quản trị viên (Admin - Role 1) đã xác thực JWT mới có quyền truy cập' },
        },
      },
    },
    '/api/bookings/slot-prices': {
      get: {
        tags: ['Bookings'],
        summary: '[Public] Tra cứu bảng giá thực tế từng khung giờ (06:00..22:00) theo ngày/chi nhánh/sân',
        parameters: [
          { name: 'date', in: 'query', required: false, schema: { type: 'string', example: '2026-11-23' } },
          { name: 'branchId', in: 'query', required: false, schema: { type: 'integer' } },
          { name: 'fieldId', in: 'query', required: false, schema: { type: 'integer' } },
        ],
        responses: {
          200: { description: 'Trả về slots, slotMap và activeDynamicCount (fallback giá gốc nếu không có giá AI)' },
        },
      },
    },
    '/api/booking-holds/hold': {
      post: {
        tags: ['Booking Holds'],
        summary: '[Auth JWT] Giữ chỗ tạm thời (5-10 phút) cho 1 hoặc nhiều khung giờ, áp Voucher từng slot với Guardrail sàn 60% & khóa giá In-Flight',
        security: [{ 'bearer-auth': [] }],
        requestBody: {
          content: {
            'application/json': {
              schema: {
                type: 'object',
                properties: {
                  fieldId: { type: 'integer', example: 1 },
                  date: { type: 'string', example: '2026-11-24' },
                  voucherCode: { type: 'string', example: 'LHVH_Q1_25' },
                  slots: {
                    type: 'array',
                    items: {
                      type: 'object',
                      properties: {
                        startTime: { type: 'string', example: '09:00' },
                        endTime: { type: 'string', example: '10:00' },
                      },
                    },
                  },
                },
              },
            },
          },
        },
        responses: {
          200: { description: 'Trả về holdToken, lockToken, lockedPrice, baseTotalPrice, voucherDiscountAmount, floorClamped, bonusPerks, slotBreakdown, isPriceLocked: true' },
          400: { description: 'Mã khuyến mãi hết hạn hoặc không hợp lệ' },
          401: { description: 'Chưa đăng nhập hoặc Bearer JWT không hợp lệ' },
          409: { description: 'Khung giờ đã có người đặt hoặc đang được giữ chỗ' },
        },
      },
    },
    '/api/booking-holds/verify': {
      get: {
        tags: ['Booking Holds'],
        summary: 'Xác thực phiên giữ chỗ & ảnh chụp giá đã khóa (không bị đổi khi ActiveSlotPrices hoặc chiến dịch hết hạn)',
        parameters: [
          { name: 'holdToken', in: 'query', required: false, schema: { type: 'string' } },
          { name: 'lockToken', in: 'query', required: false, schema: { type: 'string' } },
        ],
        responses: {
          200: { description: 'Trả về valid, lockedPrice, baseTotalPrice, appliedVoucherCode, bonusPerks, slotBreakdown, isPriceLocked' },
        },
      },
    },
    '/api/check-ins': {
      get: {
        tags: ['Check-Ins'],
        summary: '[Staff/Admin] Tra cứu danh sách lượt Check-in QR kèm trạng thái phát quà tặng kèm (bonusPerks, perksDelivered)',
        security: [{ 'bearer-auth': [] }],
        responses: {
          200: { description: 'Danh sách check-in kèm thông tin chiến dịch và trạng thái giao quà' },
          401: { description: 'Chưa đăng nhập hoặc JWT không hợp lệ' },
          403: { description: 'Chỉ Nhân viên (Staff - Role 2) hoặc Quản trị viên (Admin - Role 1) mới có quyền truy cập' },
        },
      },
    },
    '/api/check-ins/scan': {
      post: {
        tags: ['Check-Ins'],
        summary: '[Staff/Admin] Quét mã QR Check-in 1 lần (chống dùng lại) & kích hoạt cảnh báo phát quà tặng chiến dịch (campaignReward)',
        security: [{ 'bearer-auth': [] }],
        requestBody: {
          required: true,
          content: {
            'application/json': {
              schema: {
                type: 'object',
                required: ['token'],
                properties: {
                  token: { type: 'string', example: 'CHK_9f8a7b6c5d4e' },
                  notes: { type: 'string', example: 'Khách đã nhận 1 thùng nước uống miễn phí' },
                },
              },
            },
          },
        },
        responses: {
          200: { description: 'Điểm danh thành công (is_used=1), trả về checkInData & campaignReward (hasBonusPerks, bonusPerks, perksDelivered, staffAlertMessage)' },
          400: { description: 'Mã QR không hợp lệ hoặc đã được sử dụng trước đó (Anti-fraud)' },
          401: { description: 'Chưa đăng nhập hoặc JWT không hợp lệ' },
          403: { description: 'Khách hàng (Role 3) không được phép quét mã Check-in' },
        },
      },
    },
    '/api/check-ins/verify': {
      post: {
        tags: ['Check-Ins'],
        summary: '[Staff/Admin] Xác minh trước thông tin mã QR Check-in và quà tặng kèm chiến dịch',
        security: [{ 'bearer-auth': [] }],
        responses: {
          200: { description: 'Trả về thông tin đơn đặt sân, trạng thái mã QR và danh sách bonusPerks' },
          401: { description: 'Chưa đăng nhập hoặc JWT không hợp lệ' },
          403: { description: 'Chỉ Nhân viên (Staff - Role 2) hoặc Quản trị viên (Admin - Role 1) mới có quyền truy cập' },
        },
      },
    },
    '/api/check-ins/{id}/deliver-perks': {
      patch: {
        tags: ['Check-Ins'],
        summary: '[Staff/Admin] Xác nhận đã bàn giao quà tặng chiến dịch (perks_delivered = 1) cho khách hàng tại sân',
        security: [{ 'bearer-auth': [] }],
        parameters: [
          { name: 'id', in: 'path', required: true, schema: { type: 'integer', example: 101 } },
        ],
        responses: {
          200: { description: 'Đã xác nhận bàn giao quà tặng kèm perksDeliveredAt & perksDeliveredBy' },
          401: { description: 'Chưa đăng nhập hoặc JWT không hợp lệ' },
          403: { description: 'Chỉ Nhân viên (Staff - Role 2) hoặc Quản trị viên (Admin - Role 1) mới có quyền truy cập' },
          404: { description: 'Không tìm thấy bản ghi Check-in' },
        },
      },
    },
    '/api/check-ins/booking/{bookingId}': {
      get: {
        tags: ['Check-Ins'],
        summary: '[Customer/Staff/Admin] Tra cứu mã QR Check-in và quyền lợi quà tặng theo ID đơn đặt sân',
        security: [{ 'bearer-auth': [] }],
        parameters: [
          { name: 'bookingId', in: 'path', required: true, schema: { type: 'integer', example: 501 } },
        ],
        responses: {
          200: { description: 'Trả về token QR Check-in, trạng thái sử dụng và danh sách bonusPerks' },
        },
      },
    },
  };

  SwaggerModule.setup('api/docs', app, document, {
    customSiteTitle: 'SPORTY API Documentation',
    customCss: '.swagger-ui .topbar { display: block; background-color: #1e293b; }',
  });
}
