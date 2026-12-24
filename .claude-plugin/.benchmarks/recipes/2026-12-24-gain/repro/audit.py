#!/usr/bin/env python3
"""Paths outside its own cell that a run named, with the start of the answer: audit.py <out folder prefix>. Env GAIN_ROOT."""
import json, os, re, sys
from pathlib import Path

HOME = str(Path.home())
PATHS = re.compile(r"(?:" + re.escape(HOME) + r"|~|\$HOME|/private/tmp|/tmp|/Volumes)/[\w./@-]*")
for run in sorted(Path(os.environ["GAIN_ROOT"], "out").glob(sys.argv[1] + "-*/run.json")):
    cell, asked, lines = json.loads(run.read_text())["cell"], {}, []
    for line in (run.parent / "stream.jsonl").open():
        try:
            message = json.loads(line).get("message"); content = message.get("content") if isinstance(message, dict) else None
        except ValueError:
            continue
        for c in content if isinstance(content, list) else []:
            if c.get("type") == "tool_use":
                text = json.dumps(c["input"])
                outside = sorted({p for p in PATHS.findall(text) if not p.startswith((cell, "/private/tmp/claude-", "/tmp/claude-"))})
                if outside or "tea-rags/build" in text or " git log" in text:
                    asked[c["id"]] = outside
            elif c.get("type") == "tool_result" and c.get("tool_use_id") in asked:
                lines.append(f"   {asked[c['tool_use_id']]} -> {json.dumps(c.get('content'))[:160]}")
    print(run.parent.name, len(lines), *lines, sep="\n")
