"""Verify the customer chat, Vite proxy and Booking quote API without creating a hold."""

import argparse
import json
import time
from datetime import datetime, timedelta
from pathlib import Path
from zoneinfo import ZoneInfo

import httpx


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--web-url", default="http://127.0.0.1:5173")
    parser.add_argument("--booking-url", default="http://127.0.0.1:5002")
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    report = {"date": None, "web_url": args.web_url, "booking_url": args.booking_url, "checks": []}
    with httpx.Client(base_url=args.web_url, timeout=60, trust_env=False) as web, httpx.Client(
        base_url=args.booking_url, timeout=10, trust_env=False
    ) as booking:
        def turn(message, session=None, proposal_id=None):
            started = time.perf_counter()
            response = web.post("/api/ai/chat", json={
                "message": message, "session_id": session, "proposal_id": proposal_id,
            }).raise_for_status().json()
            assert not response.get("hold"), message
            return response, round((time.perf_counter() - started) * 1000, 2)

        def verified_offers(response, date, start, end):
            offers = response.get("options") or ([response["proposal"]] if response.get("proposal") else [])
            assert offers and not response.get("error"), response.get("error") or response.get("route")
            evidence = []
            for item in offers:
                query = {"fieldId": item["fieldId"], "date": date, "startTime": start, "endTime": end}
                direct = booking.get("/api/internal/bookings/quote", params=query).raise_for_status().json()
                assert all(item[key] == value for key, value in query.items())
                prices = [hour["finalSlotPrice"] for hour in direct["slotBreakdown"]]
                assert direct["available"] and len(prices) == 2 and direct["total"] == sum(prices) == item["total"]
                evidence.append({**query, "hourly_prices": prices, "total": item["total"]})
            return evidence

        assert web.get("/").is_success
        sports, took = turn("Tôi mới tập tennis, cần chuẩn bị gì?")
        assert sports["route"] == "SPORTS_KNOWLEDGE" and sports["source"] == "local_llm" and sports["ollama_used"]
        assert not (sports.get("proposal") or sports.get("options"))
        report["checks"].append({"case": "tennis knowledge", "model": sports["ollama_model_requested"], "ms": took})
        policy, took = turn("Chính sách hủy sân trước bao lâu?")
        assert policy["route"] == "FAQ_POLICY"
        citations = [citation["id"] for citation in policy["citations"]]
        assert "POLICY_CANCEL_ADVANCE" in citations
        report["checks"].append({"case": "policy source", "citations": citations, "source": policy["source"], "ms": took})
        date = (datetime.now(ZoneInfo("Asia/Ho_Chi_Minh")).date() + timedelta(days=25)).isoformat()
        report["date"] = date
        request = f"Tìm sân cầu lông Thủ Đức ngày {date} từ 18h đến 20h"
        first, took = turn(request)
        sid = first["session_id"]
        report["checks"].append({"case": "initial quote", "offers": verified_offers(first, date, "18:00", "20:00"), "ms": took})
        changed, took = turn("Đổi sang 19h", sid)
        report["checks"].append({"case": "revised quote", "offers": verified_offers(changed, date, "19:00", "21:00"), "ms": took})
        choices = changed.get("options") or []
        assert len(choices) >= 2, "The local catalog needs at least two vacant courts for the ordinal check"
        selection, took = turn("Chọn sân thứ hai", sid)
        proposal = selection["proposal"]
        assert proposal and proposal["fieldId"] == choices[1]["fieldId"]
        report["checks"].append({"case": "second displayed court", "fieldId": proposal["fieldId"], "ms": took})
        for message in ("Không đồng ý", "chưa đặt đâu", "đừng giữ sân"):
            if message != "Không đồng ý":
                first, _ = turn(request)
                sid = first["session_id"]
                selection, _ = turn("Chọn sân 1", sid)
                proposal = selection["proposal"]
            declined, took = turn(message, sid, proposal["id"])
            assert not (declined.get("options") or declined.get("proposal"))
            report["checks"].append({"case": message, "proposal_cleared": True, "hold": False, "ms": took})
        rejected = web.post("/api/ai/chat", json={"message": "Xin chào"}, headers={"Authorization": "Bearer invalid"})
        assert rejected.status_code == 401
        report["checks"].append({"case": "invalid credentials", "http": rejected.status_code})
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"{len(report['checks'])} live checks passed using {args.web_url}")


if __name__ == "__main__":
    main()
