"""Holdout probes for raw Ollama NLU, rule-only NLU and the deployed hybrid."""
import argparse
import asyncio
from statistics import median
from time import monotonic

from app.booking_agent.customer_booking import booking_chat, fallback_nlu

CASES = [
    ("Bên q7 còn sân rổ 20 giờ tới 22 giờ ngày kia không?", {}, "search",
     {"sport": "basketball", "branch": "quan 7", "start": "20:00", "end": "22:00"}),
    ("Chơi quần vợt lần đầu nên mang giày gì?", {}, "sports", {}),
    ("Nếu hủy sát giờ thì có mất phí không?", {}, "policy", {}),
    ("Bãi giữ xe ở chi nhánh có quy định gì?", {}, "policy", {}),
    ("Không ở Thủ Đức, tìm qua q7 giùm", {"sport": "badminton"}, "search", {"branch": "quan 7"}),
    ("Chuyển sang 21h nhé", {"start": "18:00", "end": "20:00"}, "search", {"start": "21:00"}),
    ("Chọn sân số 2 nhé", {}, "select", {"selection": 2}),
    ("Tìm sân cỏ nhân tạo 7 người tối thứ 7, tối đa 400k", {}, "search",
     {"sport": "football", "court_format": 7, "surface": "co nhan tao", "budget": 400000}),
    ("Kiếm chỗ đánh cầu mai 18–20h", {}, "search", {"sport": "badminton", "start": "18:00", "end": "20:00"}),
    ("max 120k cho cả buổi", {"sport": "badminton"}, "search", {"budget": 120000}),
    ("Tôi muốn nấu cơm", {}, "other", {}),
    ("Tim san pikleball o Quan 1 tu 8h den 10h sang mai", {}, "search",
     {"sport": "pickleball", "branch": "quan 1", "start": "08:00", "end": "10:00"}),
]


HELD_OUT_CASES = [
    ("Mình cần sân bóng đá nhân tạo 5 người q7 từ 19 tới 21h", {}, "search",
     {"sport": "football", "court_format": 5, "branch": "quan 7", "start": "19:00", "end": "21:00"}),
    ("Tra giúp giá thuê sân tennis Thủ Đức 9h đến 11h sáng mai", {}, "price",
     {"sport": "tennis", "branch": "thu duc", "start": "09:00", "end": "11:00"}),
    ("Cách giao bóng trong tennis cho người mới?", {}, "sports", {}),
    ("Tôi đã bị trừ tiền nhưng vẫn chưa thấy trạng thái thanh toán", {}, "policy", {}),
    ("Giữ mức tối đa 0,45 triệu, đổi sang 20h", {"sport": "football", "start": "19:00", "end": "21:00"},
     "search", {"budget": 450000, "start": "20:00"}),
    ("Lấy sân thứ 2", {}, "select", {"selection": 2}),
    ("Mình chỉ đánh 2 tiếng thôi", {"sport": "badminton", "start": "18:00"}, "search", {"duration_minutes": 120}),
    ("Giá thuê sân sao nếu đổi sang tối mai?", {"sport": "badminton"}, "price", {}),
    ("Tôi đang đọc báo", {}, "other", {}),
]


async def main(model=None, holdout=False):
    if model:
        booking_chat.model = model
    print(f"Model requested: {booking_chat.model}", flush=True)
    cases = HELD_OUT_CASES if holdout else CASES
    durations = []
    scores = {name: [0, 0] for name in ("rule", "ollama_raw", "hybrid")}
    tool_scores = {name: [0, 0] for name in scores}
    tool_cases = sum(action in {"search", "price"} for _, _, action, _ in cases)
    failed = 0
    for index, (message, context, action, expected) in enumerate(cases, 1):
        rules = fallback_nlu(message)
        start = monotonic()
        try:
            model = await booking_chat.classify_model(message, context)
        except Exception:
            failed += 1
            model = None
        elapsed = monotonic() - start
        durations.append(elapsed)
        hybrid = booking_chat.merge_nlu(message, rules, model) if model else rules
        for name, value in (("rule", rules), ("ollama_raw", model), ("hybrid", hybrid)):
            prediction = value.model_dump(mode="json", exclude_none=True) if value else {}
            scores[name][0] += prediction.get("action") == action
            exact = prediction.get("action") == action and all(prediction.get(k) == v for k, v in expected.items())
            scores[name][1] += exact
            if action in {"search", "price"}:
                tool_scores[name][0] += prediction.get("action") in {"search", "price"}
                tool_scores[name][1] += exact
        print(index, round(elapsed, 3), rules.action, model.action if model else "error", hybrid.action, flush=True)
    for name, (routing, params) in scores.items():
        print(f"{name}: route={routing}/{len(cases)} route_and_expected_params={params}/{len(cases)}")
    for name, (tool, args) in tool_scores.items():
        print(f"{name}: search_tool={tool}/{tool_cases}, search_tool_and_params={args}/{tool_cases}")
    print(f"Ollama schema/http failures={failed}, median={median(durations):.3f}s, max={max(durations):.3f}s")


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--model")
    parser.add_argument("--holdout", action="store_true")
    args = parser.parse_args()
    asyncio.run(main(args.model, args.holdout))
