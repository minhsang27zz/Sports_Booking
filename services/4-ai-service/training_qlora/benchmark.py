"""Measure raw Ollama decisions separately from the customer chat flow."""

import argparse
import asyncio
from contextlib import nullcontext
import json
import statistics
import subprocess
import time
from pathlib import Path

import httpx
import psutil
from fastapi import HTTPException
from pydantic import ValidationError

from app.booking_agent.customer_booking import BookingChat
from training_qlora.customer_dataset import ROUTE_TO_TOOL


def gpu_memory():
    try:
        result = subprocess.run(
            ["nvidia-smi", "--query-gpu=memory.used,memory.total", "--format=csv,noheader,nounits"],
            capture_output=True, text=True, check=True, timeout=5,
        )
        used, total = map(int, result.stdout.splitlines()[0].split(","))
        return {"used_mib": used, "total_mib": total}
    except (OSError, subprocess.SubprocessError, ValueError, IndexError):
        return None


def check_response(response, expected):
    if "http" in expected:
        return {"http": response.status_code == expected["http"]}
    actual = response_payload(response)
    checks = {"http": response.is_success and not actual.get("hold")}
    for key in ("route", "source"):
        if key in expected:
            checks[key] = actual.get(key) in expected[key]
    if "citation" in expected:
        checks["citation"] = any(row.get("id") == expected["citation"] for row in actual.get("citations") or [])
    if expected.get("no_citations"):
        checks["no_citations"] = not actual.get("citations")
    if "error" in expected:
        error = actual.get("error")
        checks["error"] = isinstance(error, dict) and error.get("code") == expected["error"]
    if "reply_contains" in expected:
        checks["response_content"] = expected["reply_contains"] in actual.get("reply_message", "").lower()
    if expected.get("no_offer"):
        checks["no_offer"] = not (actual.get("proposal") or actual.get("options"))
    return checks


def response_payload(response):
    try:
        return response.json()
    except ValueError:
        return {}


async def run(args):
    chat = BookingChat()
    chat.model = args.model
    chat.model_first = args.model_first
    cases = json.loads(Path(args.cases).read_text(encoding="utf-8"))
    semantic_labels = json.loads(args.semantic_labels.read_text(encoding="utf-8")) if args.model_first else {}
    gpu_before = gpu_memory()
    process = psutil.Process()
    raw = []
    flows = []
    async with httpx.AsyncClient(timeout=10, trust_env=False) as ollama:
        version = (await ollama.get(chat.ollama_url + "/api/version")).raise_for_status().json()["version"]
        tags = (await ollama.get(chat.ollama_url + "/api/tags")).raise_for_status().json()["models"]
        model = next((row for row in tags if row["name"] == args.model), None)
        if model is None:
            raise SystemExit(f"Model missing in Ollama: {args.model}")
        for scenario, message, action, fields, *context in cases:
            start = time.perf_counter()
            error, prediction = None, {}
            try:
                prediction = (await chat.classify_model(message, context[0] if context else {})).model_dump(
                    exclude_none=True, mode="json"
                )
            except (httpx.HTTPError, HTTPException, TimeoutError, ValidationError, ValueError, KeyError) as exc:
                error = type(exc).__name__
            values = {k: prediction.get(k) == v for k, v in fields.items()}
            expected_intent = semantic_labels.get(scenario)
            expected_tool = ROUTE_TO_TOOL.get(action)
            proposed_tool = ROUTE_TO_TOOL.get(prediction.get("action"))
            raw.append({
                "case": scenario, "schema_ok": bool(prediction), "intent_ok": prediction.get("action") == action,
                "semantic_intent_ok": prediction.get("intent") == expected_intent if expected_intent else None,
                "expected_intent": expected_intent, "tool_dispatch_ok": bool(prediction) and expected_tool == proposed_tool,
                "tool_parameters_ok": bool(expected_tool == proposed_tool and prediction and all(values.values())) if expected_tool else None,
                "fields": values, "unexpected_fields": sorted(prediction.keys() - fields.keys() - {"action", "intent"}),
                "prediction": prediction, "error": error, "ms": round((time.perf_counter() - start) * 1000, 2),
            })
        if args.flows:
            flow_cases = json.loads(Path(args.flows).read_text(encoding="utf-8"))
            if args.chat_url:
                binding = nullcontext()
                client = httpx.AsyncClient(base_url=args.chat_url, timeout=75, trust_env=False)
            else:
                from unittest.mock import AsyncMock, patch
                from app import main

                async def no_write(*_, **__):
                    raise AssertionError("The guest benchmark may not attempt to create a hold")

                chat._persist_turn_async = AsyncMock()
                chat._record_trace = lambda *_, **__: None
                chat._restore_session_from_db = lambda *_, **__: None
                chat.create_hold = no_write
                binding = patch.object(main, "booking_chat", chat)
                client = httpx.AsyncClient(
                    transport=httpx.ASGITransport(app=main.app, raise_app_exceptions=False), base_url="http://asgi"
                )
            with binding:
                async with client:
                    for scenario, turns in flow_cases.items():
                        session = None
                        for message, expected in turns:
                            start = time.perf_counter()
                            response = await client.post("/api/ai/chat", json={"message": message, "session_id": session})
                            actual = response_payload(response)
                            session = actual.get("session_id")
                            checks = check_response(response, expected)
                            if actual.get("ollama_used"):
                                checks["requested_model"] = actual.get("ollama_model_requested") == args.model
                            offers = actual.get("options") or ([actual["proposal"]] if actual.get("proposal") else [])
                            flows.append({
                                "case": scenario, "checks": checks, "http": response.status_code,
                                "source": actual.get("source"), "route": actual.get("route"),
                                "nlu_source": actual.get("nlu_source"), "ollama_used": actual.get("ollama_used"),
                                "ollama_model_requested": actual.get("ollama_model_requested"),
                                "offers": [{key: row.get(key) for key in ("fieldId", "date", "startTime", "endTime", "total")} for row in offers],
                                "error": actual.get("error"), "citations": [cit.get("id") for cit in actual.get("citations") or []],
                                "reply": actual.get("reply_message"), "ms": round((time.perf_counter() - start) * 1000, 2),
                            })
        model_processes = (await ollama.get(chat.ollama_url + "/api/ps")).raise_for_status().json()["models"]
    stats = {
        "model": model, "ollama_version": version, "qwen_context": 2048,
        "semantic_nlu_schema": args.model_first,
        "asgi_model_first": args.model_first if args.flows and not args.chat_url else None,
        "chat_flow": (args.chat_url or "FastAPI ASGI, local services as configured, chat persistence disabled")
        if args.flows else None,
        "raw_summary": {
            "schema_valid": sum(row["schema_ok"] for row in raw), "intent_correct": sum(row["intent_ok"] for row in raw),
            "count": len(raw), "fields_correct": sum(sum(row["fields"].values()) for row in raw),
            "fields_total": sum(len(row["fields"]) for row in raw),
            "semantic_intent_correct": sum(row["semantic_intent_ok"] is True for row in raw),
            "semantic_intent_count": sum(row["semantic_intent_ok"] is not None for row in raw),
            "negative_cases": sum(row["expected_intent"] == "decline" for row in raw),
            "false_confirmations": sum(
                row["expected_intent"] == "decline" and row["prediction"].get("intent") == "confirmation" for row in raw
            ),
            "tool_dispatch_correct": sum(row["tool_dispatch_ok"] for row in raw),
            "tool_parameters_correct": sum(row["tool_parameters_ok"] is True for row in raw),
            "tool_parameters_count": sum(row["tool_parameters_ok"] is not None for row in raw),
            "median_ms": statistics.median(row["ms"] for row in raw),
            "max_ms": max(row["ms"] for row in raw),
            "timeouts": sum(row["error"] in {"TimeoutError", "ReadTimeout", "ConnectTimeout"} for row in raw),
        },
        "flow_summary": {"passed": sum(all(row["checks"].values()) for row in flows), "count": len(flows)},
        "resource_snapshot": {"gpu_before": gpu_before, "gpu_after": gpu_memory(), "host_ram": dict(psutil.virtual_memory()._asdict()),
                              "evaluator_rss": process.memory_info().rss, "ollama_loaded_models": model_processes},
        "raw": raw,
        "flows": flows,
    }
    args.output.parent.mkdir(parents=True, exist_ok=True)
    args.output.write_text(json.dumps(stats, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(json.dumps({k: stats[k] for k in ("raw_summary", "flow_summary")}, ensure_ascii=False))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", required=True, help="Exact Ollama tag, including :latest")
    parser.add_argument("--output", required=True, type=Path)
    parser.add_argument("--cases", type=Path, default=Path(__file__).with_name("benchmark_cases.json"))
    parser.add_argument("--semantic-labels", type=Path, default=Path(__file__).with_name("benchmark_semantic.json"))
    parser.add_argument("--flows", type=Path)
    parser.add_argument("--chat-url", help="Optional running gateway for read-only guest chat")
    parser.add_argument("--model-first", action="store_true", help="Enable model-first routing in the ASGI flow")
    asyncio.run(run(parser.parse_args()))
