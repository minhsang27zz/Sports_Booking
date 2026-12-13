"""Live regression against a local Booking Service and SQL Server.

Run from services/4-ai-service with a dedicated local test JWT in SPORTY_TEST_JWT.
The SQL fixture uses an unused future date. No bank transfer is initiated.
"""
import asyncio
import os
from datetime import date, timedelta
from uuid import uuid4

import httpx

from app.database.connection import get_connection
from app.main import app, booking_chat


async def main():
    booking_url = os.getenv("SPORTY_TEST_BOOKING_URL", "http://127.0.0.1:5002")
    ai_url = os.getenv("SPORTY_TEST_AI_URL")
    payment_url = os.getenv("SPORTY_TEST_PAYMENT_URL")
    token = os.environ["SPORTY_TEST_JWT"]
    booking_chat.booking_url = booking_url
    day = (date.today() + timedelta(days=1000 + int(uuid4().hex[:4], 16) % 200)).isoformat()
    query = {"fieldId": 3, "date": day, "startTime": "18:00", "endTime": "20:00"}
    auth = {"Authorization": f"Bearer {token}"}
    book_id = None
    held = None
    active_price_id = None
    conn = get_connection(os.getenv("BOOKING_DB_NAME", "sporty_booking_db"))
    if not conn:
        raise RuntimeError("Local SQL Server is unavailable")
    cursor = conn.cursor()
    async with httpx.AsyncClient(base_url=booking_url, timeout=20) as booking, httpx.AsyncClient(
        transport=None if ai_url else httpx.ASGITransport(app=app), base_url=ai_url or "http://test", timeout=60,
        trust_env=False,
    ) as ai:
        async def quote(**overrides):
            response = await booking.get("/api/internal/bookings/quote", params={**query, **overrides})
            response.raise_for_status()
            return response.json()

        async def turn(message, session=None):
            response = await ai.post("/api/ai/chat", json={"message": message, "session_id": session}, headers=auth)
            response.raise_for_status()
            return response.json()

        async def selected(session=None):
            result = await turn(f"Tìm sân cầu lông Thủ Đức ngày {day} từ 18h đến 20h", session)
            if result.get("options"):
                index = next(i for i, option in enumerate(result["options"], 1) if option["fieldId"] == 3)
                result = await turn(f"Chọn sân {index}", result["session_id"])
            assert result["proposal"] and result["proposal"]["fieldId"] == 3, result
            return result

        try:
            guest = await ai.post("/api/ai/chat", json={"message": "Xin chào"})
            assert guest.status_code == 200 and not guest.json().get("hold")
            rejected = await ai.post(
                "/api/ai/chat", json={"message": "Xin chào"},
                headers={"Authorization": "Bearer invalid", "x-user-id": "9", "x-user-role": "admin"},
            )
            assert rejected.status_code == 401
            if expired := os.getenv("SPORTY_TEST_EXPIRED_JWT"):
                rejected = await ai.post("/api/ai/chat", json={"message": "Xin chào"},
                                         headers={"Authorization": f"Bearer {expired}"})
                assert rejected.status_code == 401
            print("PASS guest access and rejected invalid JWT" + ("/expired JWT" if expired else ""), flush=True)
            staged = await turn(f"Tìm sân cầu lông Thủ Đức ngày {day} buổi tối")
            assert not staged.get("hold") and not staged.get("error"), staged
            continued = await turn("7 đến 9, tổng dưới 150.000đ", staged["session_id"])
            items = continued.get("options") or [continued.get("proposal")]
            assert all(row and row["startTime"] == "19:00" and row["endTime"] == "21:00"
                       and row["total"] <= 150000 for row in items), continued
            print("PASS natural multi-turn evening and total budget", flush=True)
            first = await quote()
            assert first["available"] and first["total"] == 100000, first
            assert [item["effectivePrice"] for item in first["slotBreakdown"]] == [50000, 50000], first
            print("PASS live 18:00-20:00: 50000 + 50000 = 100000 VND", flush=True)
            proposal = await selected()
            sid = proposal["session_id"]
            old = {"session_id": sid, "proposal_id": proposal["proposal"]["id"]}
            if other := os.getenv("SPORTY_TEST_OTHER_JWT"):
                other_auth = {"Authorization": f"Bearer {other}", "x-user-id": "9"}
                rejected = await ai.get(f"/api/ai/conversations/{sid}", headers=other_auth)
                assert rejected.status_code == 404
                rejected = await ai.post("/api/ai/chat", headers=other_auth, json={"session_id": sid, "message": "Đồng ý"})
                assert rejected.status_code == 404
                rejected = await ai.post("/api/ai/agent/confirm-hold", headers=other_auth, json=old)
                assert rejected.status_code == 404
                print("PASS cross-account history, continuation and confirmation", flush=True)
            if staff := os.getenv("SPORTY_TEST_STAFF_JWT"):
                rejected = await booking.post("/api/internal/bookings/checkout",
                    headers={"Authorization": f"Bearer {staff}", "x-user-role": "user"}, json={})
                assert rejected.status_code == 403
                print("PASS staff cannot check out as customer", flush=True)
            declined = await turn("Không đồng ý", sid)
            assert not declined.get("hold") and (await quote())["available"]
            stale = await ai.post("/api/ai/agent/confirm-hold", json=old, headers=auth)
            assert stale.status_code == 409
            print("PASS negative consent and stale proposal", flush=True)

            proposal = await selected(sid)
            selection = {"session_id": sid, "proposal_id": proposal["proposal"]["id"]}
            holds = await asyncio.gather(*[
                ai.post("/api/ai/agent/confirm-hold", json=selection, headers=auth) for _ in range(2)
            ])
            for response in holds:
                response.raise_for_status()
            held = holds[0].json()["hold"]["holdToken"]
            assert held == holds[1].json()["hold"]["holdToken"]
            for start, end in [("18:00", "20:00"), ("17:00", "19:00"), ("19:00", "21:00")]:
                assert not (await quote(startTime=start, endTime=end))["available"]
            assert (await quote(startTime="20:00", endTime="21:00"))["available"]
            print("PASS idempotent hold; full, partial and adjacent availability", flush=True)
            cursor.execute("UPDATE booking_holds SET expires_at = DATEADD(second, -1, GETDATE()) WHERE hold_token = %s OR lock_token IN (SELECT lock_token FROM booking_holds WHERE hold_token = %s)", (held, held))
            conn.commit()
            assert (await quote())["available"]
            expired = await ai.post("/api/ai/agent/checkout", json=selection, headers=auth)
            assert expired.status_code == 410
            print("PASS expired hold releases slot and blocks checkout", flush=True)
            proposal = await selected(sid)
            selection["proposal_id"] = proposal["proposal"]["id"]
            response = await ai.post("/api/ai/agent/confirm-hold", json=selection, headers=auth)
            response.raise_for_status()
            held = response.json()["hold"]["holdToken"]
            checkouts = await asyncio.gather(*[
                ai.post("/api/ai/agent/checkout", json=selection, headers=auth) for _ in range(2)
            ])
            for response in checkouts:
                response.raise_for_status()
            checkout = checkouts[0].json()
            book_id = checkout["bookingId"]
            assert checkout["paymentPath"] == "/payment" and checkout["finalPrice"] == 100000
            assert book_id == checkouts[1].json()["bookingId"]
            assert not (await quote(startTime="19:00", endTime="21:00"))["available"]
            print("PASS real booking, idempotent checkout, server payment path and booking overlap", flush=True)
            if payment_url:
                async with httpx.AsyncClient(base_url=payment_url, timeout=20, trust_env=False) as payment:
                    terms = await payment.post("/api/payment/request", headers=auth, json={
                        "bookingId": book_id, "amount": 1, "bookingCode": "IGNORED_LOCAL_TEST",
                    })
                    terms.raise_for_status()
                    result = terms.json()
                    assert result["amount"] == 100000, result
                    assert result["bookingCode"] == checkout["bookingCode"], result
                    assert result["qrUrl"].startswith("https://img.vietqr.io/"), result
                    if other:
                        forbidden = await payment.post("/api/payment/request", headers=other_auth, json={"bookingId": book_id})
                        assert forbidden.status_code in (403, 404), forbidden.status_code
                    print("PASS real Payment Service uses authoritative booking amount, code and owner", flush=True)
            response = await booking.post(f"/api/payment/cancel-booking/{book_id}", headers=auth)
            response.raise_for_status()
            book_id = None
            assert (await quote())["available"]
            astroturf = await turn(f"Tìm sân bóng đá Quận 7 cỏ nhân tạo 5 người ngày {day} 18h–20h dưới 400k")
            if astroturf.get("proposal"):
                assert astroturf["proposal"]["fieldId"] == 7, astroturf
            else:
                # The catalog description certifies the format but omits the surface for this venue.
                assert astroturf.get("error", {}).get("code") == "ATTRIBUTE_UNVERIFIED", astroturf
            five = await turn(f"Tìm sân bóng đá Quận 7 sân 5 người ngày {day} 18h–20h dưới 400k")
            assert five["proposal"]["fieldId"] == 7 and five["proposal"]["total"] == 360000, five
            too_low = await turn(f"Tìm sân bóng đá sân 5 người ngày {day} 18h–20h tổng dưới 10k")
            assert not (too_low.get("proposal") or too_low.get("hold")), too_low
            assert "10.000" in too_low["reply_message"], too_low
            print("PASS court size, branch, budget and uncatalogued surface", flush=True)
            old_quote = await selected(sid)
            cursor.execute("""
                INSERT dbo.ActiveSlotPrices (field_id, branch_id, booking_date, start_time, end_time,
                    base_price, effective_price, change_percent, proposal_code, version_tag)
                OUTPUT INSERTED.id
                VALUES (3, 3, %s, '19:00', '20:00', 50000, 55000, 10, 'LOCAL_CHAT_TEST', 'local-test')
                """, (day,))
            active_price_id = cursor.fetchone()["id"]
            conn.commit()
            changed = await quote()
            assert changed["total"] == 105000
            assert [item["effectivePrice"] for item in changed["slotBreakdown"]] == [50000, 55000]
            response = await ai.post("/api/ai/agent/confirm-hold", headers=auth,
                json={"session_id": sid, "proposal_id": old_quote["proposal"]["id"]})
            response.raise_for_status()
            updated = response.json()
            assert not updated.get("hold")
            options = updated.get("options") or [updated["proposal"]]
            assert any(option["fieldId"] == 3 and option["total"] == 105000 for option in options), updated
            print("PASS changed slot pricing totals 105000 VND and requires fresh confirmation", flush=True)
        finally:
            if active_price_id:
                cursor.execute("DELETE FROM dbo.ActiveSlotPrices WHERE id = %s AND proposal_code = 'LOCAL_CHAT_TEST'", (active_price_id,))
                conn.commit()
            if book_id:
                response = await booking.post(f"/api/payment/cancel-booking/{book_id}", headers=auth)
                response.raise_for_status()
                print("Fixture booking cancelled", flush=True)
            if held:
                cursor.execute("UPDATE booking_holds SET expires_at = DATEADD(second, -1, GETDATE()) WHERE hold_token = %s OR lock_token IN (SELECT lock_token FROM booking_holds WHERE hold_token = %s)", (held, held))
                conn.commit()
            conn.close()


if __name__ == "__main__":
    asyncio.run(main())
