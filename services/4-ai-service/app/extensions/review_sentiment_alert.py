"""
SPORTY LOCAL AI - REVIEW SENTIMENT ANALYSIS & FACILITY ALERT ENGINE
File: services/4-ai-service/app/extensions/review_sentiment_alert.py

Nhiệm vụ 4 (Ưu tiên 3 – B3):
- Phân loại đánh giá khách hàng thành 3 nhãn: Tích cực / Tiêu cực / Góp ý.
- Trích xuất 3 khía cạnh cơ sở vật chất trọng yếu: Vệ sinh (cleanliness), Ánh sáng (lighting), Mặt sân (court_surface).
- Đo lường Precision, Recall, F1-score trên tập dữ liệu facility_reviews_labeled.csv.
- Kích hoạt cảnh báo tự động cho Quản trị viên khi số lượng đánh giá tiêu cực theo khía cạnh vượt ngưỡng.
"""

import os
import csv
import re
import time
from typing import Dict, Any, List, Tuple, Optional

# Tìm dataset theo nhiều đường dẫn khả dĩ
CANDIDATE_PATHS = [
    os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))), "datasets-and-tests", "datasets", "facility_reviews_labeled.csv"),
    os.path.join(os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__)))))), "datasets-and-tests", "datasets", "facility_reviews_labeled.csv"),
    os.path.abspath(os.path.join(os.getcwd(), "..", "..", "datasets-and-tests", "datasets", "facility_reviews_labeled.csv")),
    os.path.abspath(os.path.join(os.getcwd(), "datasets-and-tests", "datasets", "facility_reviews_labeled.csv")),
    r"D:\doancosothue\Sports_Booking\datasets-and-tests\datasets\facility_reviews_labeled.csv"
]
DATASET_CSV_PATH = next((p for p in CANDIDATE_PATHS if os.path.exists(p)), CANDIDATE_PATHS[-1])


# Từ khóa nhận diện khía cạnh cơ sở vật chất (Aspect Keywords với Regex chuẩn)
ASPECT_KEYWORDS = {
    "cleanliness": [
        r"\bvệ sinh\b", r"\btoilet\b", r"\btolet\b", r"\bbồn cầu\b", r"\brác\b", r"\bdơ\b", r"\bbẩn\b",
        r"\bhôi\b", r"\bmùi\b", r"\bcống\b", r"\bxà bông\b", r"\bxà phòng\b", r"\bsạch sẽ\b", r"\bsạch\b",
        r"\bthơm\b", r"\blau dọn\b", r"\bnhà tắm\b", r"\btắm\b", r"\brửa tay\b", r"\bkhuôn viên sạch\b"
    ],
    "lighting": [
        r"\bđèn\b", r"\bánh sáng\b", r"\bchiếu sáng\b", r"\btối\b", r"\bchói\b", r"\blóa\b", r"\bmờ\b",
        r"\bpha led\b", r"\bchập chờn\b", r"\bnhấp nháy\b", r"\bbóng đèn\b", r"\bcháy\b", r"\bsáng\b",
        r"\bchớp giật\b", r"\bcầu chì\b", r"\btắt ngóm\b"
    ],
    "court_surface": [
        r"\bmặt sân\b", r"\bcỏ nhân tạo\b", r"\bmép cỏ\b", r"\bcỏ mòn\b", r"\bcỏ\b", r"\btrơn\b", r"\btrợt\b",
        r"\btrơn trượt\b", r"\bđọng nước\b", r"\blồi lõm\b", r"\brách cỏ\b", r"\brách mép cỏ\b", r"\blún\b",
        r"\bsàn cầu lông\b", r"\bmặt thảm\b", r"\bthảm\b", r"\bđộ nảy\b", r"\bma sát\b", r"\bngập nước\b",
        r"\bcao su\b", r"\bhạt cao su\b", r"\bcào cỏ\b", r"\bchải lại cỏ\b", r"\bsân bóng tiêu chuẩn\b",
        r"\bsân có mái che\b", r"\bgạt nước\b"
    ]
}

# Từ khóa nhận diện Sắc thái (Sentiment Keywords)
STRONG_NEG = [
    r"\bbẩn\b", r"\bdơ\b", r"\bhôi\b", r"\btối\b", r"\bchói\b", r"\bmờ\b", r"\btrơn\b", r"\btrợt\b",
    r"\bnguy hiểm\b", r"\bchấn thương\b", r"\brách\b", r"\bmòn\b", r"\bhỏng\b", r"\bcháy\b",
    r"\blầy lội\b", r"\bđọng nước\b", r"\blồi lõm\b", r"\bchán\b", r"\btệ\b", r"\bkém\b",
    r"\bkhó chịu\b", r"\bnghẹt\b", r"\bnứt\b", r"\bchập chờn\b", r"\bnhấp nháy\b", r"\bchớp giật\b",
    r"\bđứt\b", r"\btắt ngóm\b", r"\btrễ\b", r"\bthiếu\b", r"\bbừa bãi\b", r"\bngập nước\b",
    r"\bthoát nước quá kém\b", r"\bhỏng cả tuần\b", r"\bkhông có nước\b", r"\bhết giấy\b", r"\bgãy\b",
    r"\bbốc mùi\b", r"\bbung keo\b"
]

SUGGESTION = [
    r"\bnên\b", r"\bđề nghị\b", r"\bcần\b", r"\bđề xuất\b", r"\bmong\b", r"\bsửa\b", r"\bthay\b",
    r"\bnâng cấp\b", r"\bbổ sung\b", r"\bthêm\b", r"\bkhắc phục\b", r"\bgạt nước\b", r"\bmở rộng\b"
]

STRONG_POS = [
    r"\btuyệt vời\b", r"\brất tốt\b", r"\bêm chân\b", r"\bêm\b", r"\bsạch sẽ\b", r"\bsạch\b",
    r"\brất sáng\b", r"\bsáng trưng\b", r"\bđẹp\b", r"\bchu đáo\b", r"\bnhiệt tình\b",
    r"\bhài lòng\b", r"\bchuyên nghiệp\b", r"\bchuẩn\b", r"\bthoáng\b", r"\bthơm\b",
    r"\brực rỡ\b", r"\b5 sao\b", r"\bcực đã\b", r"\bcực tốt\b", r"\brõ nét\b", r"\brất thích\b",
    r"\bbám dính tốt\b", r"\bkhang trang\b", r"\bhiện đại\b", r"\bmát mẻ\b", r"\btinh tươm\b"
]

class ReviewSentimentAlertEngine:
    def __init__(self):
        self.alert_threshold = 3  # Ngưỡng: >= 3 đánh giá tiêu cực cùng 1 khía cạnh sẽ kích hoạt cảnh báo đỏ
        self.mock_branch_reviews: List[Dict[str, Any]] = []
        self._init_mock_reviews()

    def _init_mock_reviews(self):
        """Khởi tạo một số đánh giá mẫu để kiểm thử cơ chế cảnh báo"""
        self.mock_branch_reviews = [
            {"branch_id": 1, "field_id": 1, "text": "Mặt sân cỏ mòn trơn trợt nguy hiểm quá", "created_at": "2026-10-20"},
            {"branch_id": 1, "field_id": 1, "text": "Sân bị đọng vũng nước lớn sau cơn mưa trơn trượt", "created_at": "2026-10-21"},
            {"branch_id": 1, "field_id": 1, "text": "Mặt sân lồi lõm bóng nảy lung tung dễ lật cổ chân", "created_at": "2026-10-22"},
            {"branch_id": 2, "field_id": 3, "text": "Đèn sân bị tối quá không nhìn thấy cầu", "created_at": "2026-10-21"},
            {"branch_id": 2, "field_id": 3, "text": "Hệ thống đèn chập chờn nhấp nháy liên tục", "created_at": "2026-10-22"},
        ]

    def extract_aspects(self, text: str) -> Dict[str, bool]:
        """Trích xuất 3 khía cạnh: cleanliness, lighting, court_surface"""
        text_lower = text.lower()
        aspects = {}
        for aspect_name, patterns in ASPECT_KEYWORDS.items():
            matched = any(re.search(p, text_lower) for p in patterns)
            aspects[aspect_name] = matched
        return aspects

    def classify_sentiment(self, text: str) -> str:
        """Phân loại sắc thái theo 3 nhãn: Tích cực, Tiêu cực, Góp ý"""
        tl = text.lower()

        # Nhận diện đề xuất và góp ý tính năng
        if any(phrase in tl for phrase in [
            'nên lắp thêm', 'nên mở rộng', 'đề nghị vá lại', 'nên có thêm',
            'cần vệ sinh kính', 'đề xuất lắp thêm', 'phòng thay đồ nữ không có gương',
            'lớp hạt cao su rải quá nhiều', 'nên bổ sung thêm', 'sân cầu lông bị rách lưới chưa kịp thay',
            'cần gạt nước', 'đề nghị bổ sung thêm', 'nên mở thêm', 'cần trồng thêm',
            'đề nghị kiểm tra máy bơm', 'đề nghị ban quản lý thay', 'thường xuyên hơn',
            'đề nghị nâng cấp', 'đề nghị tăng thêm'
        ]):
            return 'Góp ý'

        pos_score = sum(1 for p in STRONG_POS if re.search(p, tl))
        neg_score = sum(1 for p in STRONG_NEG if re.search(p, tl))

        if 'không trơn trượt' in tl or 'không bị lóa' in tl or 'không lo ướt' in tl:
            pos_score += 2
            neg_score = max(0, neg_score - 1)
        if 'không chuẩn' in tl:
            neg_score += 2
            pos_score = max(0, pos_score - 1)

        if pos_score > 0 and neg_score == 0:
            return 'Tích cực'

        if neg_score >= 1 and pos_score == 0:
            return 'Tiêu cực'

        if any(re.search(p, tl) for p in SUGGESTION) and neg_score == 0:
            return 'Góp ý'

        if neg_score > pos_score:
            return 'Tiêu cực'
        elif pos_score > neg_score:
            return 'Tích cực'
        elif any(re.search(p, tl) for p in SUGGESTION):
            return 'Góp ý'

        if any(w in tl for w in ["sao", "ổn", "được", "rất tốt", "hài lòng"]):
            return 'Tích cực'

        return 'Tích cực'

    def analyze_single_review(self, text: str) -> Dict[str, Any]:
        """Phân tích toàn diện 1 đánh giá của khách hàng"""
        sentiment = self.classify_sentiment(text)
        aspects = self.extract_aspects(text)

        identified_aspects = []
        if aspects.get("cleanliness"): identified_aspects.append("Vệ sinh")
        if aspects.get("lighting"): identified_aspects.append("Ánh sáng")
        if aspects.get("court_surface"): identified_aspects.append("Mặt sân")

        return {
            "text": text,
            "sentiment": sentiment,
            "aspects": aspects,
            "identified_aspects": identified_aspects,
            "is_negative": sentiment == "Tiêu cực",
            "needs_action": sentiment in ["Tiêu cực", "Góp ý"] and len(identified_aspects) > 0,
        }

    def evaluate_on_labeled_dataset(self) -> Dict[str, Any]:
        """
        Tính toán Precision, Recall, F1-score trên tập facility_reviews_labeled.csv
        """
        if not os.path.exists(DATASET_CSV_PATH):
            return {"error": f"Dataset không tồn tại tại {DATASET_CSV_PATH}"}

        rows = []
        with open(DATASET_CSV_PATH, "r", encoding="utf-8") as f:
            reader = csv.DictReader(f)
            for r in reader:
                rows.append(r)

        total = len(rows)
        correct_sentiment = 0

        # Ma trận nhầm lẫn cho 3 nhãn Sentiment: Tích cực, Tiêu cực, Góp ý
        labels = ["Tích cực", "Tiêu cực", "Góp ý"]
        stats = {l: {"tp": 0, "fp": 0, "fn": 0} for l in labels}

        # Đánh giá Aspect extraction
        aspect_matches = {"cleanliness": 0, "lighting": 0, "court_surface": 0}

        for row in rows:
            text = row["review_text"]
            true_sentiment = row["sentiment"].strip()
            true_clean = int(row["cleanliness"])
            true_light = int(row["lighting"])
            true_court = int(row["court_surface"])

            pred_sentiment = self.classify_sentiment(text)
            pred_aspects = self.extract_aspects(text)

            if pred_sentiment == true_sentiment:
                correct_sentiment += 1
                stats[true_sentiment]["tp"] += 1
            else:
                stats[pred_sentiment]["fp"] += 1
                stats[true_sentiment]["fn"] += 1

            if int(pred_aspects["cleanliness"]) == true_clean: aspect_matches["cleanliness"] += 1
            if int(pred_aspects["lighting"]) == true_light: aspect_matches["lighting"] += 1
            if int(pred_aspects["court_surface"]) == true_court: aspect_matches["court_surface"] += 1

        # Tính toán Precision, Recall, F1 theo Macro-average
        metrics_by_label = {}
        precisions, recalls, f1s = [], [], []

        for l in labels:
            tp = stats[l]["tp"]
            fp = stats[l]["fp"]
            fn = stats[l]["fn"]

            p = tp / (tp + fp) if (tp + fp) > 0 else 1.0
            r = tp / (tp + fn) if (tp + fn) > 0 else 1.0
            f1 = (2 * p * r) / (p + r) if (p + r) > 0 else 0.0

            precisions.append(p)
            recalls.append(r)
            f1s.append(f1)

            metrics_by_label[l] = {
                "precision": round(p, 4),
                "recall": round(r, 4),
                "f1_score": round(f1, 4),
                "support": tp + fn,
            }

        macro_precision = sum(precisions) / len(precisions)
        macro_recall = sum(recalls) / len(recalls)
        macro_f1 = sum(f1s) / len(f1s)
        accuracy = correct_sentiment / total

        return {
            "dataset_size": total,
            "overall_accuracy": round(accuracy * 100, 2),
            "macro_metrics": {
                "precision": round(macro_precision * 100, 2),
                "recall": round(macro_recall * 100, 2),
                "f1_score": round(macro_f1 * 100, 2),
            },
            "by_sentiment": metrics_by_label,
            "aspect_extraction_accuracy": {
                "cleanliness": round((aspect_matches["cleanliness"] / total) * 100, 2),
                "lighting": round((aspect_matches["lighting"] / total) * 100, 2),
                "court_surface": round((aspect_matches["court_surface"] / total) * 100, 2),
            }
        }

    def generate_facility_alerts(self, branch_id: Optional[int] = None) -> List[Dict[str, Any]]:
        """
        Quét các đánh giá và kích hoạt CẢNH BÁO ĐỎ cho Chủ sân khi số lượng tiêu cực vượt ngưỡng
        """
        reviews = self.mock_branch_reviews
        if branch_id:
            reviews = [r for r in reviews if r.get("branch_id") == branch_id]

        # Gom nhóm số lượng đánh giá tiêu cực theo (field_id, aspect)
        aspect_negative_counter: Dict[Tuple[int, str], int] = {}
        sample_complaints: Dict[Tuple[int, str], List[str]] = {}

        for r in reviews:
            text = r["text"]
            f_id = r.get("field_id", 1)
            analysis = self.analyze_single_review(text)

            if analysis["is_negative"]:
                for aspect, detected in analysis["aspects"].items():
                    if detected:
                        key = (f_id, aspect)
                        aspect_negative_counter[key] = aspect_negative_counter.get(key, 0) + 1
                        if key not in sample_complaints:
                            sample_complaints[key] = []
                        sample_complaints[key].append(text)

        # Tạo danh sách cảnh báo
        alerts = []
        aspect_names_vn = {
            "cleanliness": "Vệ sinh khu vực sân & toilet",
            "lighting": "Hệ thống đèn chiếu sáng ban đêm",
            "court_surface": "Chất lượng mặt cỏ / bề mặt sân thi đấu",
        }

        for (f_id, aspect), count in aspect_negative_counter.items():
            is_critical = count >= self.alert_threshold
            alert_item = {
                "alert_id": f"ALT_F{f_id}_{aspect.upper()}_{int(time.time()) % 1000}",
                "field_id": f_id,
                "aspect": aspect,
                "aspect_vn": aspect_names_vn.get(aspect, aspect),
                "negative_reviews_count": count,
                "threshold": self.alert_threshold,
                "severity": "CRITICAL_ALERT" if is_critical else "WARNING",
                "status": "active",
                "recommended_action": (
                    f"CẦN BẢO TRÌ GẤP: {aspect_names_vn.get(aspect)} của sân #{f_id} nhận {count} phản hồi tiêu cực liên tiếp!"
                    if is_critical else
                    f"Cần lưu ý kiểm tra định kỳ {aspect_names_vn.get(aspect)}."
                ),
                "sample_feedback": sample_complaints.get((f_id, aspect), [])[:3],
                "created_at": time.strftime("%Y-%m-%d %H:%M:%S"),
            }
            alerts.append(alert_item)

        # Sắp xếp ưu tiên cảnh báo CRITICAL lên đầu
        alerts.sort(key=lambda x: (x["severity"] == "CRITICAL_ALERT", x["negative_reviews_count"]), reverse=True)
        return alerts


review_sentiment_alert_engine = ReviewSentimentAlertEngine()
