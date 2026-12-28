#!/usr/bin/env python3
"""Trim and scrub raw runs into ../runs. Personal strings come from the environment, never from this file.
Usage: trim.py <raw runs dir> [target dir]   (SCRUB="literal1,literal2" adds literals replaced by <redacted>)"""
import json, os, re, sys
from pathlib import Path

RAW, OUT = Path(sys.argv[1]), Path(sys.argv[2]) if len(sys.argv) > 2 else Path(__file__).resolve().parent.parent / "runs"
CAP = 1200
EXTRA = [s for s in os.environ.get("SCRUB", "").split(",") if s]


def scrub(s):
    s = re.sub(r"/Users/[A-Za-z0-9._-]+", "~", s)
    s = re.sub(r"-Users-[A-Za-z0-9._]+-", "-Users-x-", s)
    s = re.sub(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}", "<email>", s)
    s = re.sub(r"(sk-ant-|ghp_|eyJ)[A-Za-z0-9._-]{8,}", "<secret>", s)
    for x in EXTRA:
        s = s.replace(x, "<redacted>")
    return s


def cut(v):
    if isinstance(v, str):
        return v if len(v) <= CAP else v[:CAP] + f"…[trimmed {len(v) - CAP}]"
    if isinstance(v, list):
        return [cut(x) for x in v]
    if isinstance(v, dict):
        return {k: cut(x) for k, x in v.items()}
    return v


for run in sorted(RAW.glob("delivery-*")):
    dst = OUT / run.name
    dst.mkdir(parents=True, exist_ok=True)
    rows = []
    for line in (run / "stream.jsonl").read_text().splitlines():
        try:
            d = json.loads(line)
        except ValueError:
            continue
        t = d.get("type")
        if t == "system" and d.get("subtype") == "init":
            rows.append({"type": "init", "model": d.get("model"), "version": d.get("claude_code_version"),
                         "plugins": [(p["name"], p.get("version")) for p in d.get("plugins", []) if p["path"] != "builtin"],
                         "mcp": d.get("mcp_servers"), "skills": d.get("skills")})
        elif t == "system" and d.get("subtype") == "compact_boundary":
            rows.append({"type": "compact_boundary"})
        elif t in ("assistant", "user"):
            c = d["message"]["content"]
            for b in c if isinstance(c, list) else [{"type": "text", "text": c}]:
                k = b.get("type")
                sub = {"sub": True} if d.get("parent_tool_use_id") else {}
                if k == "text":
                    rows.append({"role": t, "text": b["text"] if t == "assistant" else cut(b["text"]), **sub})
                elif k == "tool_use":
                    rows.append({"call": b["name"], "id": b["id"][-6:], "input": b["input"], **sub})
                elif k == "tool_result":
                    rows.append({"result": b["tool_use_id"][-6:], "error": bool(b.get("is_error")), "content": cut(b.get("content")), **sub})
        elif t == "result":
            rows.append({"type": "result", "subtype": d.get("subtype"), "turns": d.get("num_turns"), "cost_usd": d.get("total_cost_usd"),
                         "denials": cut(d.get("permission_denials"))})
    (dst / "transcript.jsonl").write_text(scrub("\n".join(json.dumps(r, ensure_ascii=False) for r in rows) + "\n"))
    for f in ("cli.log", "mcp-audit.jsonl", "final.diff", "status.json"):
        if (run / f).exists() and (run / f).stat().st_size:
            (dst / f).write_text(scrub((run / f).read_text()))
