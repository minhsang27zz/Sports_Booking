import os
import sys
import json
import asyncio
from typing import Dict, Any, List

if sys.stdout and hasattr(sys.stdout, 'reconfigure'):
    try:
        sys.stdout.reconfigure(encoding='utf-8')
    except:
        pass

# Thêm đường dẫn app vào sys.path
CURRENT_DIR = os.path.dirname(os.path.abspath(__file__))
SERVICE_ROOT = os.path.dirname(CURRENT_DIR)
sys.path.insert(0, SERVICE_ROOT)

from app.booking_agent.extractor_prompts import VietnameseBookingNLU

def map_intent_to_tool(intent: str, need_clarification: bool) -> str:
    """
    Quy tắc ánh xạ Intent sang Tool của Booking Agent
    """
    if need_clarification:
        return "none"
    if intent in ["hold_slot", "confirm_hold"]:
        return "create_booking_hold"
    elif intent == "search_fields":
        return "find_available_fields"
    elif intent == "check_availability":
        return "find_available_fields"  # hoặc check_slot_and_pricing
    else:
        return "none"

def run_evaluation():
    dataset_path = os.path.join(CURRENT_DIR, "datasets", "vn_booking_commands_100_labeled.json")
    if not os.path.exists(dataset_path):
        print(f"❌ Không tìm thấy tệp dataset: {dataset_path}")
        sys.exit(1)

    with open(dataset_path, "r", encoding="utf-8") as f:
        dataset = json.load(f)

    total_samples = len(dataset)
    print("=" * 80)
    print(f"📊 BẮT ĐẦU ĐÁNH GIÁ ĐỘ CHÍNH XÁC NLU BOOKING AGENT TRÊN TẬP DỮ LIỆU {total_samples} MẪU CÂU")
    print("=" * 80)

    correct_intents = 0
    correct_sports = 0
    total_sports_eval = 0
    correct_branches = 0
    total_branches_eval = 0
    correct_clarification = 0
    correct_tools = 0

    mismatches = []

    for item in dataset:
        text = item["text"]
        exp_intent = item["expected_intent"]
        exp_sport = item["expected_sport_type"]
        exp_branch = item["expected_branch"]
        exp_tool = item["expected_tool"]
        exp_clarify = item["expected_need_clarification"]

        # Chạy trích xuất NLU
        result = VietnameseBookingNLU.extract_entities_rule_based(text)
        pred_intent = result["intent"]
        pred_sport = result["entities"]["sport_type"]
        pred_branch = result["entities"]["branch"]
        pred_clarify = result["need_clarification"]
        pred_tool = map_intent_to_tool(pred_intent, pred_clarify)

        # 1. Đánh giá Intent
        is_intent_ok = (pred_intent == exp_intent)
        if is_intent_ok:
            correct_intents += 1

        # 2. Đánh giá Sport Type
        if exp_sport is not None:
            total_sports_eval += 1
            if pred_sport == exp_sport:
                correct_sports += 1

        # 3. Đánh giá Branch
        if exp_branch is not None:
            total_branches_eval += 1
            if pred_branch == exp_branch:
                correct_branches += 1

        # 4. Đánh giá Need Clarification
        is_clarify_ok = (pred_clarify == exp_clarify)
        if is_clarify_ok:
            correct_clarification += 1

        # 5. Đánh giá Tool Selection
        # Đối với check_availability: cả find_available_fields và check_slot_and_pricing đều hợp lệ
        if exp_tool in ["find_available_fields", "check_slot_and_pricing"] and pred_tool in ["find_available_fields", "check_slot_and_pricing"]:
            is_tool_ok = True
        else:
            is_tool_ok = (pred_tool == exp_tool)

        if is_tool_ok:
            correct_tools += 1
        else:
            mismatches.append({
                "id": item["id"],
                "text": text,
                "expected": f"intent={exp_intent}, tool={exp_tool}, clarify={exp_clarify}",
                "predicted": f"intent={pred_intent}, tool={pred_tool}, clarify={pred_clarify}"
            })

    # Tính toán các chỉ số
    intent_acc = (correct_intents / total_samples) * 100
    sport_acc = (correct_sports / total_sports_eval * 100) if total_sports_eval > 0 else 100.0
    branch_acc = (correct_branches / total_branches_eval * 100) if total_branches_eval > 0 else 100.0
    clarify_acc = (correct_clarification / total_samples) * 100
    tool_acc = (correct_tools / total_samples) * 100

    overall_acc = (intent_acc + sport_acc + branch_acc + clarify_acc + tool_acc) / 5

    print("\n" + "-" * 80)
    print(f"{'Tiêu chí đánh giá':<40} | {'Số mẫu':<10} | {'Độ chính xác (Accuracy)':<20}")
    print("-" * 80)
    print(f"{'1. Phân loại Ý định (Intent Recognition)':<40} | {correct_intents}/{total_samples:<7} | {intent_acc:.2f}%")
    print(f"{'2. Trích xuất Môn thể thao (Sport Type)':<40} | {correct_sports}/{total_sports_eval:<7} | {sport_acc:.2f}%")
    print(f"{'3. Trích xuất Chi nhánh / Quận (Branch)':<40} | {correct_branches}/{total_branches_eval:<7} | {branch_acc:.2f}%")
    print(f"{'4. Nhận diện Thiếu thông tin (Clarification)':<40} | {correct_clarification}/{total_samples:<7} | {clarify_acc:.2f}%")
    print(f"{'5. Chọn Công cụ Điều phối (Tool Selection)':<40} | {correct_tools}/{total_samples:<7} | {tool_acc:.2f}%")
    print("-" * 80)
    print(f"{'🎯 ĐỘ CHÍNH XÁC TRUNG BÌNH TOÀN DIỆN':<40} | {'-':<10} | {overall_acc:.2f}%")
    print("=" * 80)

    if mismatches:
        print(f"\n⚠️ Danh sách {len(mismatches)} câu cần tối ưu thêm:")
        for m in mismatches[:5]:
            print(f"  • [#{m['id']}] \"{m['text']}\"")
            print(f"      Mong đợi: {m['expected']}")
            print(f"      Dự đoán : {m['predicted']}")

    # Kiểm tra tiêu chí nghiệm thu >= 85%
    TARGET_ACCURACY = 85.0
    if overall_acc >= TARGET_ACCURACY and tool_acc >= TARGET_ACCURACY:
        print(f"\n🎉 KẾT QUẢ ĐẠT YÊU CẦU: Độ chính xác {overall_acc:.2f}% >= {TARGET_ACCURACY}%!")
        return True
    else:
        print(f"\n❌ CHƯA ĐẠT: Độ chính xác {overall_acc:.2f}% < {TARGET_ACCURACY}%.")
        return False

if __name__ == "__main__":
    success = run_evaluation()
    sys.exit(0 if success else 1)
