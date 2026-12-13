"""Build and validate the reviewed SPORTY customer SFT corpus."""

import argparse
import hashlib
import json
import random
import re
import statistics
from collections import Counter
from difflib import SequenceMatcher
from pathlib import Path

from app.booking_agent.booking_faq import POLICY_DIR, load_documents
from app.booking_agent.customer_booking import IntentDecision, normalize, redact
from app.booking_agent.customer_model_prompts import advice_messages, decision_messages, sports_messages
from app.booking_agent.hybrid_policy_rag import _build_grounded_prompt

HERE = Path(__file__).resolve().parent
DEFAULT_DATASET = HERE / "customer_sft_v1"
BASE_MODEL = "Qwen/Qwen2.5-3B-Instruct"
BASE_REVISION = "aa8e72537993ba99e69dfaafa59ed015b17504d1"
TOKENIZER_FILES = {
    "tokenizer.json": "c0382117ea329cdf097041132f6d735924b697924d6f6fc3945713e96ce87539",
    "tokenizer_config.json": "5b5d4f65d0acd3b2d56a35b56d374a36cbc1c8fa5cf3b3febbbfabf22f359583",
}
VERSION = "sporty-customer-v1"
SEED = 20261126
MAX_LENGTH = 768
SPLITS = ("train", "validation")
BOOKING_QUOTE = "GET /api/internal/bookings/quote"
ROUTE_TO_TOOL = {
    "search": BOOKING_QUOTE,
    "price": BOOKING_QUOTE,
    "consult_recommend": BOOKING_QUOTE,
    "policy": "answer_policy_hybrid",
    "select": "BookingChat.select",
    "sports": "BookingChat.infer",
    "compare_options": "BookingChat.synthesize_advice",
    "check_promotions": "BookingAdvisor.get_available_promotions",
    "matchmaking_hint": "BookingAdvisor.find_open_matchmaking",
    "weather_check": "BookingAdvisor.get_weather_advisory",
}
FORBIDDEN = re.compile(r"<\/?(?:thought|think|tool_call)\b|<\|im_(?:start|end)\|>", re.IGNORECASE)


def sha256(path):
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def assemble():
    decisions = json.loads((HERE / "curated_scenarios.json").read_text(encoding="utf-8"))
    answers = json.loads((HERE / "curated_answers.json").read_text(encoding="utf-8"))
    docs = {doc["id"]: doc for doc in load_documents(POLICY_DIR)}
    data = {split: [] for split in SPLITS}
    rng = random.Random(SEED)
    for split, rows in data.items():
        for group, examples in decisions[split].items():
            for index, (message, action, intent, attrs, *extra) in enumerate(examples, start=1):
                context = extra[0] if extra else {}
                calendar = extra[1] if len(extra) > 1 else {}
                today = calendar.get("today", "2027-01-22")
                if "relative_date" in calendar:
                    attrs = {**attrs, "date": calendar["relative_date"]}
                target = IntentDecision.model_validate({"action": action, "intent": intent, **attrs}).model_dump_json(exclude_none=True)
                rows.append({
                    "messages": [*decision_messages(message, context, today, semantic=True), {"role": "assistant", "content": target}],
                    "metadata": {
                        "id": f"{group}-{index:02d}", "group": group, "task": "decision", "scenario": message,
                        "simulated": True, "source": "curated_scenarios.json",
                        "intent": intent, "dispatch_candidate": ROUTE_TO_TOOL.get(action),
                    },
                })
        for group, examples in answers[split].items():
            for index, (task, message, context, target) in enumerate(examples, start=1):
                doc_id = context if task == "policy" else None
                if task == "policy":
                    doc = docs[doc_id]
                    messages = _build_grounded_prompt(message, [{
                        "doc_id": doc_id, "doc_title": doc["title"], "answer": doc["answer"], "text": doc["answer"],
                    }])
                elif task == "advice":
                    messages = advice_messages(message, json.dumps(context, ensure_ascii=False, separators=(",", ":")))
                elif task == "sports":
                    messages = sports_messages(message)
                else:
                    raise ValueError(f"Unknown task: {task}")
                rows.append({
                    "messages": [*messages, {"role": "assistant", "content": target}],
                    "metadata": {
                        "id": f"{group}-{index:02d}", "group": group, "task": task, "scenario": message,
                        "simulated": True, "source": "curated_answers.json", "policy_source": doc_id,
                    },
                })
        rng.shuffle(rows)
    return data


def normalize_query(text):
    return " ".join(re.sub(r"[^a-z0-9 ]", " ", normalize(text)).split())


def similar(query, previous):
    return query == previous or (min(len(previous), len(query)) >= 22 and SequenceMatcher(None, query, previous).ratio() > 0.91)


def validate(data):
    groups = {}
    seen = set()
    queries = []
    for split, rows in data.items():
        if not rows:
            raise ValueError(f"Split is empty: {split}")
        for row in rows:
            meta = row["metadata"]
            identifier = meta["id"]
            group = meta["group"]
            if identifier in seen or groups.setdefault(group, split) != split:
                raise ValueError(f"Duplicate ID or group crosses splits: {identifier}")
            if meta.get("simulated") is not True:
                raise ValueError(f"Missing simulated flag: {identifier}")
            seen.add(identifier)
            messages = row["messages"]
            roles = [item["role"] for item in messages]
            if roles != ["system", "user", "assistant"]:
                raise ValueError(f"Invalid customer prompt roles: {identifier}")
            for item in messages:
                content = item["content"]
                if not content.strip() or redact(content) != content or FORBIDDEN.search(content):
                    raise ValueError(f"Empty or unsafe message in {identifier}")
            query = normalize_query(meta["scenario"])
            for previous, other_split, other_task in queries:
                if query == previous or (
                    split != other_split and other_task == meta["task"] and similar(query, previous)
                ):
                    raise ValueError(f"Duplicate or near-duplicate user message: {identifier}")
            queries.append((query, split, meta["task"]))
            if meta["task"] == "decision":
                decision = IntentDecision.model_validate_json(messages[-1]["content"])
                if decision.intent != meta["intent"] or ROUTE_TO_TOOL.get(decision.action) != meta["dispatch_candidate"]:
                    raise ValueError(f"Intent or tool metadata disagrees with the target: {identifier}")
    return data


def load_dataset(path):
    data = {}
    manifest = json.loads((path / "manifest.json").read_text(encoding="utf-8"))
    if manifest["version"] != VERSION or manifest["base_revision"] != BASE_REVISION:
        raise ValueError("Dataset version or Qwen revision does not match this pipeline")
    for split in SPLITS:
        source = path / f"{split}.jsonl"
        if sha256(source) != manifest["splits"][split]["sha256"]:
            raise ValueError(f"Dataset checksum mismatch: {source}")
        data[split] = [json.loads(line) for line in source.read_text(encoding="utf-8").splitlines()]
        if len(data[split]) != manifest["splits"][split]["count"]:
            raise ValueError(f"Dataset count mismatch: {source}")
    return validate(data)


def lengths(values):
    values = sorted(values)
    return {"min": values[0], "median": statistics.median(values), "p95": values[(95 * len(values) - 1) // 100],
            "max": values[-1]}


def build(path, tokenizer=None):
    data = validate(assemble())
    test_rows = json.loads((HERE / "benchmark_cases.json").read_text(encoding="utf-8"))
    test_flows = json.loads((HERE / "benchmark_flows.json").read_text(encoding="utf-8"))
    held_out = {normalize_query(row[1]) for row in test_rows}
    held_out.update(normalize_query(message) for turns in test_flows.values() for message, _ in turns)
    for rows in data.values():
        for row in rows:
            query = normalize_query(row["metadata"]["scenario"])
            if any(similar(query, held_out_query) for held_out_query in held_out):
                raise ValueError(f"Held-out overlap: {row['metadata']['id']}")
    manifest = {
        "version": VERSION, "seed": SEED, "base_model": BASE_MODEL, "base_revision": BASE_REVISION,
        "source_files": {name: sha256(HERE / name) for name in ("curated_scenarios.json", "curated_answers.json")},
        "policy_sources": {doc_path.name: sha256(doc_path) for doc_path in sorted(POLICY_DIR.glob("*.json"))},
        "review": "Manually authored and reviewed scenario labels and answers for this corpus. No customer history.",
        "test": {
            "path": "../benchmark_cases.json", "sha256": sha256(HERE / "benchmark_cases.json"),
            "semantic_labels_path": "../benchmark_semantic.json", "semantic_labels_sha256": sha256(HERE / "benchmark_semantic.json"),
            "flow_path": "../benchmark_flows.json", "flow_sha256": sha256(HERE / "benchmark_flows.json"),
            "usage": "Held-out benchmark, not read by the trainer.",
        },
        "max_sequence_length": MAX_LENGTH,
        "tokenizer": None,
        "splits": {},
    }
    if tokenizer is not None:
        manifest["tokenizer"] = {
            "vocabulary_size": tokenizer.vocab_size,
            "eos_token_id": tokenizer.eos_token_id,
            "template_sha256": hashlib.sha256(tokenizer.chat_template.encode()).hexdigest(),
            "reference_files_sha256": TOKENIZER_FILES,
        }
    path.mkdir(parents=True, exist_ok=True)
    for split, rows in data.items():
        encoded = [encode_messages(tokenizer, row["messages"]) for row in rows] if tokenizer is not None else None
        entries = path / f"{split}.jsonl"
        entries.write_text(
            "".join(json.dumps(row, ensure_ascii=False, separators=(",", ":")) + "\n" for row in rows),
            encoding="utf-8", newline="\n",
        )
        stats = {
            "count": len(rows), "groups": sorted({row["metadata"]["group"] for row in rows}),
            "tasks": dict(sorted(Counter(row["metadata"]["task"] for row in rows).items())),
            "intents": dict(sorted(Counter(row["metadata"]["intent"] for row in rows if row["metadata"]["task"] == "decision").items())),
            "sha256": sha256(entries),
        }
        if encoded is not None:
            stats["tokens"] = lengths([len(item["input_ids"]) for item in encoded])
            stats["assistant_tokens"] = lengths([sum(value != -100 for value in item["labels"]) for item in encoded])
        manifest["splits"][split] = stats
    (path / "manifest.json").write_text(
        json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8", newline="\n"
    )
    return manifest


def encode_messages(tokenizer, messages):
    template = tokenizer.apply_chat_template
    ids = template(messages, tokenize=True, add_generation_prompt=False, return_dict=False)
    if len(ids) > MAX_LENGTH:
        raise ValueError(f"Conversation has {len(ids)} tokens, maximum {MAX_LENGTH}")
    labels = [-100] * len(ids)
    for index, message in enumerate(messages):
        if message["role"] != "assistant":
            continue
        prefix = template(messages[:index], tokenize=True, add_generation_prompt=True, return_dict=False)
        through_turn = template(messages[:index + 1], tokenize=True, add_generation_prompt=False, return_dict=False)
        if ids[:len(prefix)] != prefix or ids[:len(through_turn)] != through_turn:
            raise ValueError("Qwen chat template token prefixes are not aligned")
        end = len(through_turn) - 1
        while end >= len(prefix) and ids[end] != tokenizer.eos_token_id:
            end -= 1
        if end <= len(prefix):
            raise ValueError("Assistant labels must include non-empty content and template EOS")
        labels[len(prefix):end + 1] = ids[len(prefix):end + 1]
    if all(label == -100 for label in labels):
        raise ValueError("No supervised assistant tokens")
    return {"input_ids": ids, "attention_mask": [1] * len(ids), "labels": labels}


def load_tokenizer(source=BASE_MODEL, *, local_only=False):
    from transformers import AutoTokenizer

    source_path = Path(source)
    if source_path.is_dir():
        for name, expected in TOKENIZER_FILES.items():
            if sha256(source_path / name) != expected:
                raise ValueError(f"Local Qwen tokenizer checksum mismatch: {name}")
    tokenizer = AutoTokenizer.from_pretrained(source, revision=BASE_REVISION, local_files_only=local_only)
    if not tokenizer.chat_template or tokenizer.eos_token != "<|im_end|>" or tokenizer.pad_token_id is None:
        raise ValueError("Expected the official Qwen2.5 Instruct tokenizer and chat template")
    tokenizer.padding_side = "right"
    return tokenizer


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=DEFAULT_DATASET)
    parser.add_argument("--tokenizer", help="Load a Qwen tokenizer directory or the exact Qwen HF model ID")
    parser.add_argument("--local-only", action="store_true")
    args = parser.parse_args()
    tokenizer = load_tokenizer(args.tokenizer, local_only=args.local_only) if args.tokenizer else None
    print(json.dumps(build(args.output, tokenizer), ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
