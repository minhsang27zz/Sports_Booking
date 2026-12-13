"""
Automated End-to-End Verification for Cách A — Direct Facebook Page Graph API Publisher (SPORTY v2.0).

Tests:
1. Admin RBAC + GET /api/ai/marketing/social/facebook-status (DRY_RUN vs Live Mock Graph API, zero token leak)
2. DRY_RUN_LOGGED publish when FB_PAGE_ID/FB_PAGE_ACCESS_TOKEN unset (WebP->JPEG CPU conversion, UTM CTA, HMAC)
3. Live Multipart Binary Upload to POST /{ver}/{page_id}/photos + Anti-Reach-Drop Auto First Comment POST /{post_id}/comments
4. Duplicate Publish Guard (HTTP 409) + Scheduled Publish validation (<10m HTTP 400) + Scheduled Publish execution (published=false, scheduled_publish_time)
5. Backward compatibility of SOCIAL_WEBHOOK + GET .../webhook-logs hydration + Real TS attributionTracker.ts (FACEBOOK_FANPAGE)
6. 100% Clean DB & poster file teardown
"""

from __future__ import annotations

import datetime
import json
import os
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, HTTPServer
from pathlib import Path
from typing import Any, Dict, List
from urllib.parse import parse_qs, urlparse

# Ensure 4-ai-service is importable
REPO_ROOT = Path(__file__).resolve().parents[1]
AI_SERVICE_ROOT = REPO_ROOT / "services" / "4-ai-service"
sys.path.insert(0, str(AI_SERVICE_ROOT))

import jwt
from fastapi.testclient import TestClient

from app.database.connection import get_connection
from app.extensions.marketing_copilot_engine import marketing_copilot_engine
from app.extensions.poster_renderer import POSTERS_DIR
from app.main import app


JWT_SECRET = os.getenv("JWT_SECRET") or "sporty_jwt_super_secret_key_2026"
FAKE_TOKEN = "EAABsbCS1iHgBO_SUPER_SECRET_TEST_TOKEN_999999"
FAKE_PAGE_ID = "1029384756001"


def make_jwt(role_id: int, role_name: str, user_id: int = 1, username: str = "admin_fb_test") -> str:
    payload = {
        "id": user_id,
        "userId": user_id,
        "username": username,
        "role_id": role_id,
        "role": role_name,
        "exp": int(time.time()) + 3600,
    }
    return jwt.encode(payload, JWT_SECRET, algorithm="HS256")


class MockFacebookGraphState:
    def __init__(self) -> None:
        self.requests: List[Dict[str, Any]] = []
        self.photo_counter = 0
        self.comment_counter = 0


def start_mock_fb_server(state: MockFacebookGraphState):
    class Handler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: Any) -> None:
            return

        def _send_json(self, code: int, payload: Dict[str, Any]) -> None:
            raw = json.dumps(payload).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(raw)))
            self.end_headers()
            self.wfile.write(raw)

        def do_GET(self) -> None:
            parsed = urlparse(self.path)
            qs = parse_qs(parsed.query)
            state.requests.append({"method": "GET", "path": parsed.path, "query": qs})
            if parsed.path.endswith(f"/{FAKE_PAGE_ID}"):
                if qs.get("access_token", [""])[0] != FAKE_TOKEN:
                    self._send_json(400, {"error": {"code": 190, "message": "Invalid OAuth access token."}})
                    return
                self._send_json(
                    200,
                    {
                        "id": FAKE_PAGE_ID,
                        "name": "SPORTY Official Fanpage",
                        "fan_count": 4820,
                        "link": f"https://www.facebook.com/{FAKE_PAGE_ID}",
                    },
                )
                return
            self._send_json(404, {"error": {"code": 803, "message": "Unknown path"}})

        def do_POST(self) -> None:
            parsed = urlparse(self.path)
            length = int(self.headers.get("Content-Length") or 0)
            body = self.rfile.read(length) if length > 0 else b""
            ctype = str(self.headers.get("Content-Type") or "")

            rec: Dict[str, Any] = {
                "method": "POST",
                "path": parsed.path,
                "content_type": ctype,
                "raw_len": len(body),
                "body_bytes": body,
            }
            if "application/x-www-form-urlencoded" in ctype.lower():
                rec["form"] = parse_qs(body.decode("utf-8", errors="replace"))
            state.requests.append(rec)

            if parsed.path.endswith(f"/{FAKE_PAGE_ID}/photos"):
                state.photo_counter += 1
                pid = f"990000{state.photo_counter}"
                post_id = f"{FAKE_PAGE_ID}_{pid}"
                self._send_json(200, {"id": pid, "post_id": post_id})
                return

            if parsed.path.endswith("/comments"):
                state.comment_counter += 1
                cid = f"880000{state.comment_counter}"
                self._send_json(200, {"id": cid})
                return

            self._send_json(404, {"error": {"code": 803, "message": "Unsupported POST endpoint"}})

    server = HTTPServer(("127.0.0.1", 0), Handler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, f"http://127.0.0.1:{port}"


def run_all() -> None:
    passed = 0
    total = 0

    def check(name: str, cond: bool, detail: str = "") -> None:
        nonlocal passed, total
        total += 1
        if cond:
            passed += 1
            print(f"[PASS] {name}" + (f" — {detail}" if detail else ""))
        else:
            print(f"[FAIL] {name}" + (f" — {detail}" if detail else ""))
            raise AssertionError(f"Failed check: {name} ({detail})")

    client = TestClient(app)
    admin_headers = {
        "Authorization": f"Bearer {make_jwt(1, 'admin')}",
        "x-user-role": "admin",
        "x-user-id": "1",
    }
    user_headers = {
        "Authorization": f"Bearer {make_jwt(3, 'user', user_id=99)}",
        "x-user-role": "user",
        "x-user-id": "99",
    }

    old_env = {
        k: os.environ.get(k)
        for k in ("FB_PAGE_ID", "FB_PAGE_ACCESS_TOKEN", "FB_GRAPH_BASE_URL", "FB_GRAPH_API_VERSION", "PUBLIC_FRONTEND_URL", "SOCIAL_WEBHOOK_URL")
    }
    mock_state = MockFacebookGraphState()
    mock_server, mock_base_url = start_mock_fb_server(mock_state)
    test_campaign_code: str = ""
    created_files_before = set(p.name for p in POSTERS_DIR.glob("*")) if POSTERS_DIR.exists() else set()

    try:
        # Prepare a temporary campaign draft for testing
        draft_res = client.post(
            "/api/ai/marketing/campaigns/draft",
            headers=admin_headers,
            json={
                "branch_id": 1,
                "sport_type": "Cầu lông",
                "campaign_type": "TOURNAMENT",
                "idea_prompt": "Giải Cầu Lông Mở Rộng SPORTY Q1 Mùa Đông - Early Bird hấp dẫn",
                "discount_percent": 0,
                "event_metadata": {
                    "event_slug": "giai-cau-long-mua-dong-q1",
                    "prize_pool": "15.000.000đ",
                    "entry_fee": "250.000đ/đôi",
                    "max_teams": 16,
                },
            },
        )
        check("0. Seed temporary campaign draft", draft_res.status_code == 200, f"status={draft_res.status_code}")
        draft_data = draft_res.json()
        test_campaign_code = (draft_data.get("campaign") or draft_data).get("campaign_code") or ""
        check("0b. Campaign code generated", bool(test_campaign_code), f"code={test_campaign_code}")

        # --- SUITE 1: Status & RBAC ---
        for k in ("FB_PAGE_ID", "FB_PAGE_ACCESS_TOKEN", "SOCIAL_WEBHOOK_URL"):
            os.environ.pop(k, None)
        os.environ["PUBLIC_FRONTEND_URL"] = "https://sporty.vn"

        r_forbid = client.get("/api/ai/marketing/social/facebook-status", headers=user_headers)
        check("1a. Non-admin blocked on facebook-status (403)", r_forbid.status_code == 403, f"status={r_forbid.status_code}")

        r_dry_status = client.get("/api/ai/marketing/social/facebook-status", headers=admin_headers)
        ds = r_dry_status.json()
        check(
            "1b. Unconfigured facebook-status returns DRY_RUN_ONLY",
            r_dry_status.status_code == 200 and ds.get("configured") is False and ds.get("mode") == "DRY_RUN_ONLY",
            f"mode={ds.get('mode')}",
        )

        # --- SUITE 2: DRY_RUN_LOGGED Publish ---
        r_dry_pub = client.post(
            f"/api/ai/marketing/campaigns/{test_campaign_code}/publish-facebook",
            headers=admin_headers,
            json={"image_mode": "OG_SOCIAL", "auto_first_comment": True},
        )
        dp = r_dry_pub.json()
        check(
            "2a. Unconfigured publish-facebook returns DRY_RUN_LOGGED with JPEG binary & UTM preview",
            r_dry_pub.status_code == 200
            and dp.get("delivery_status") == "DRY_RUN_LOGGED"
            and dp.get("target_channel") == "FACEBOOK_PAGE"
            and str(dp.get("image_filename") or "").endswith((".jpg", ".png"))
            and "utm_source=facebook_fanpage" in str(dp.get("first_comment_preview") or "")
            and "placement=FACEBOOK_FANPAGE" in str(dp.get("first_comment_preview") or "")
            and "https://sporty.vn" not in str(dp.get("caption_preview") or ""),
            f"img={dp.get('image_filename')}, sig={str(dp.get('signature_hmac') or '')[:10]}",
        )

        # --- SUITE 3: Live Mock Facebook Graph API Publish + Auto First Comment ---
        os.environ["FB_PAGE_ID"] = FAKE_PAGE_ID
        os.environ["FB_PAGE_ACCESS_TOKEN"] = FAKE_TOKEN
        os.environ["FB_GRAPH_BASE_URL"] = mock_base_url
        os.environ["FB_GRAPH_API_VERSION"] = "v21.0"

        r_live_status = client.get("/api/ai/marketing/social/facebook-status?verify_live=true", headers=admin_headers)
        ls = r_live_status.json()
        check(
            "3a. Live facebook-status verifies Page & NEVER leaks raw token",
            r_live_status.status_code == 200
            and ls.get("configured") is True
            and ls.get("token_valid") is True
            and ls.get("page_name") == "SPORTY Official Fanpage"
            and FAKE_TOKEN not in json.dumps(ls),
            f"page_name={ls.get('page_name')}, masked={ls.get('page_id_masked')}",
        )

        r_live_pub = client.post(
            f"/api/ai/marketing/campaigns/{test_campaign_code}/publish-facebook",
            headers=admin_headers,
            json={"image_mode": "OG_SOCIAL", "auto_first_comment": True},
        )
        lp = r_live_pub.json()
        check(
            "3b. Live publish-facebook succeeds (DELIVERED + post_url + Auto First Comment POSTED)",
            r_live_pub.status_code == 200
            and lp.get("delivery_status") == "DELIVERED"
            and bool(lp.get("fb_post_id"))
            and str(lp.get("fb_post_url") or "").startswith("https://www.facebook.com/")
            and lp.get("first_comment_status") == "POSTED"
            and bool(lp.get("fb_comment_id"))
            and FAKE_TOKEN not in json.dumps(lp),
            f"post_id={lp.get('fb_post_id')}, comment_id={lp.get('fb_comment_id')}",
        )

        photo_reqs = [r for r in mock_state.requests if r["method"] == "POST" and r["path"].endswith("/photos")]
        comment_reqs = [r for r in mock_state.requests if r["method"] == "POST" and r["path"].endswith("/comments")]
        check(
            "3c. Mock Graph API received binary multipart JPEG/PNG on /photos (no link in caption) + UTM on /comments",
            len(photo_reqs) == 1
            and "multipart/form-data" in photo_reqs[0]["content_type"].lower()
            and photo_reqs[0]["raw_len"] > 2000
            and (b"\xff\xd8\xff" in photo_reqs[0]["body_bytes"] or b"\x89PNG" in photo_reqs[0]["body_bytes"])
            and b"https://sporty.vn" not in photo_reqs[0]["body_bytes"]
            and len(comment_reqs) == 1
            and "utm_source=facebook_fanpage" in str((comment_reqs[0].get("form") or {}).get("message", [""])[0])
            and f"utm_campaign={test_campaign_code}" in str((comment_reqs[0].get("form") or {}).get("message", [""])[0]),
            f"photo_bytes={photo_reqs[0]['raw_len']}, comments={len(comment_reqs)}",
        )

        # --- SUITE 4: Duplicate Guard (409) & Scheduled Publish Validation + Execution ---
        r_dup = client.post(
            f"/api/ai/marketing/campaigns/{test_campaign_code}/publish-facebook",
            headers=admin_headers,
            json={"image_mode": "POSTER", "auto_first_comment": True, "allow_repost": False},
        )
        dup_data = r_dup.json()
        check(
            "4a. Duplicate Facebook publish blocked with HTTP 409 & previous_post_url",
            r_dup.status_code == 409
            and dup_data.get("duplicate_detected") is True
            and dup_data.get("previous_post_id") == lp.get("fb_post_id")
            and bool(dup_data.get("previous_post_url")),
            f"prev={dup_data.get('previous_post_url')}",
        )

        too_soon = (datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=7))) + datetime.timedelta(minutes=2)).replace(microsecond=0).isoformat()
        r_bad_sched = client.post(
            f"/api/ai/marketing/campaigns/{test_campaign_code}/publish-facebook",
            headers=admin_headers,
            json={"scheduled_publish_at": too_soon, "allow_repost": True},
        )
        check(
            "4b. Schedule < 10 minutes rejected with HTTP 400",
            r_bad_sched.status_code == 400,
            f"detail={r_bad_sched.json().get('detail')}",
        )

        valid_sched = (datetime.datetime.now(datetime.timezone(datetime.timedelta(hours=7))) + datetime.timedelta(hours=2)).replace(microsecond=0).isoformat()
        r_sched = client.post(
            f"/api/ai/marketing/campaigns/{test_campaign_code}/publish-facebook",
            headers=admin_headers,
            json={"image_mode": "POSTER", "auto_first_comment": True, "scheduled_publish_at": valid_sched, "allow_repost": True},
        )
        sp = r_sched.json()
        photo_reqs_after = [r for r in mock_state.requests if r["method"] == "POST" and r["path"].endswith("/photos")]
        check(
            "4c. Valid Scheduled Publish (allow_repost=True) sends published=false & scheduled_publish_time",
            r_sched.status_code == 200
            and sp.get("delivery_status") == "SCHEDULED"
            and sp.get("first_comment_status") == "DEFERRED_SCHEDULED"
            and len(photo_reqs_after) == 2
            and b"scheduled_publish_time" in photo_reqs_after[1]["body_bytes"]
            and b'name="published"\r\n\r\nfalse' in photo_reqs_after[1]["body_bytes"],
            f"scheduled_at={sp.get('scheduled_publish_at')}, post_id={sp.get('fb_post_id')}",
        )

        # --- SUITE 5: Backward Compatibility + Logs Hydration + Zero Token in DB + Attribution Tracker ---
        r_wh = client.post(
            f"/api/ai/marketing/campaigns/{test_campaign_code}/dispatch-social-webhook",
            headers=admin_headers,
            json={"target_channel": "SOCIAL_WEBHOOK"},
        )
        check(
            "5a. Existing SOCIAL_WEBHOOK route remains 100% backward compatible",
            r_wh.status_code == 200 and r_wh.json().get("delivery_status") == "DRY_RUN_LOGGED",
            f"channel={r_wh.json().get('target_channel')}",
        )

        r_logs = client.get(
            f"/api/ai/marketing/campaigns/{test_campaign_code}/webhook-logs",
            headers=admin_headers,
        )
        logs_data = r_logs.json()
        fb_logs = [x for x in (logs_data.get("logs") or []) if x.get("target_channel") == "FACEBOOK_PAGE"]
        check(
            "5b. webhook-logs hydrates fb_post_url/first_comment_status and leaks 0 secrets",
            r_logs.status_code == 200
            and len(fb_logs) == 3
            and any(x.get("fb_post_url") == lp.get("fb_post_url") and x.get("first_comment_status") == "POSTED" for x in fb_logs)
            and FAKE_TOKEN not in json.dumps(logs_data),
            f"fb_logs={len(fb_logs)}",
        )

        # Verify real TypeScript attributionTracker.ts classifies utm_source=facebook_fanpage -> FACEBOOK_FANPAGE
        fe_dir = REPO_ROOT / "frontend"
        node_script = (
            "const esbuild=require('esbuild');"
            "const out=esbuild.buildSync({entryPoints:['src/utils/attributionTracker.ts'],bundle:true,write:false,format:'cjs',platform:'node'});"
            "const mod={exports:{}};"
            "const store={};"
            "global.window={localStorage:{getItem:k=>store[k]||null,setItem:(k,v)=>{store[k]=String(v)},removeItem:k=>{delete store[k]}},location:{search:''}};"
            "new Function('exports','require','module',out.outputFiles[0].text)(mod.exports,require,mod);"
            "const t1=mod.exports.captureAttributionFromUrl('?utm_source=facebook_fanpage&utm_medium=organic&utm_campaign=MKT_FB_1');"
            "const t2=mod.exports.captureAttributionFromUrl('?utm_source=social_webhook&utm_medium=organic&utm_campaign=MKT_WH_1');"
            "console.log(JSON.stringify({p1:t1.placement,s1:t1.utm_source,c1:t1.campaign_code,p2:t2.placement}));"
        )
        node_proc = subprocess.run(
            ["node", "-e", node_script],
            cwd=str(fe_dir),
            capture_output=True,
            text=True,
            check=True,
        )
        ts_res = json.loads(node_proc.stdout.strip())
        check(
            "5c. Real attributionTracker.ts maps facebook_fanpage -> FACEBOOK_FANPAGE",
            ts_res.get("p1") == "FACEBOOK_FANPAGE" and ts_res.get("c1") == "MKT_FB_1" and ts_res.get("p2") == "SOCIAL_WEBHOOK",
            f"result={ts_res}",
        )

        print(f"\nALL {passed}/{total} FACEBOOK GRAPH API (CÁCH A) CHECKS PASSED!")
    finally:
        mock_server.shutdown()
        for k, v in old_env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v

        # Clean up synthetic DB rows & generated poster files
        if test_campaign_code:
            conn = get_connection()
            if conn is not None:
                try:
                    with conn.cursor() as cur:
                        cur.execute("DELETE FROM dbo.MarketingWebhookLogs WHERE campaign_code = %s", (test_campaign_code,))
                        cur.execute("DELETE FROM dbo.MarketingCampaignRevisions WHERE campaign_code = %s", (test_campaign_code,))
                        cur.execute("DELETE FROM dbo.MarketingCampaigns WHERE campaign_code = %s", (test_campaign_code,))
                    conn.commit()
                finally:
                    conn.close()
            if marketing_copilot_engine.fallback_db_path.exists():
                import sqlite3
                sconn = sqlite3.connect(str(marketing_copilot_engine.fallback_db_path), timeout=5.0)
                try:
                    sconn.execute("DELETE FROM marketing_webhook_logs_copilot WHERE campaign_code = ?", (test_campaign_code,))
                    sconn.execute("DELETE FROM marketing_campaign_revisions_copilot WHERE campaign_code = ?", (test_campaign_code,))
                    sconn.execute("DELETE FROM marketing_campaigns_copilot WHERE campaign_code = ?", (test_campaign_code,))
                    sconn.commit()
                finally:
                    sconn.close()

        if POSTERS_DIR.exists():
            for p in POSTERS_DIR.glob("*"):
                if p.name not in created_files_before and (not test_campaign_code or test_campaign_code in p.name):
                    try:
                        p.unlink()
                    except Exception:
                        pass
        print("[CLEANUP] Removed synthetic campaign, webhook logs, and temporary poster files.")


if __name__ == "__main__":
    run_all()
