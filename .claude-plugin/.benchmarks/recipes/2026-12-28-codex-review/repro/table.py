#!/usr/bin/env python3
"""table.py <trace json> → per review run: was the needed recipe opened, how many were, RECIPE lines printed, final report head."""
import json
import re
import sys
from pathlib import Path

KEYS = Path(__file__).resolve().parents[2] / "2026-12-27-on-review/key"
for r in json.loads(Path(sys.argv[1]).read_text()):
    key = json.loads((KEYS / f"{r['run'][1:3]}.json").read_text())
    reads = [c for c in r["calls"] if "review_changes" not in c]
    opened = {m for c in reads for m in re.findall(r"recipes/[\w/-]+\.md", c)}
    lines = re.findall(r"(?m)^\W*RECIPE .*$", r["final"])
    titles = re.findall(r"(?m)^\W*\[(?:major|minor)\].*$", r["final"])
    print(f"{r['run']:9} {' '.join(r['flags']):12} {r['wall_s']}s tools={sum(c.startswith('mcp') for c in r['calls'])} "
          f"needed={'yes' if key['rule'] in opened else 'NO':3} opened={len(opened)} RECIPE-lines={len(lines)} clean-case={key['clean']} "
          f"fresh={r['fresh']} first={r['per_response_input_cached'][:1]}")
    for t in titles:
        print("      ", t[:180])
