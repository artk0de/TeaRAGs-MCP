#!/usr/bin/env python3
"""dimensions.py <trace json> [label,...] - per review run: calls made for each scan dimension, and what the report says it skipped.

Input is the --json output of ../../../recipes/2026-12-23-codex/repro/trace_codex.py."""
import json
import re
import sys
from pathlib import Path

RULES = {
    "callers": lambda n, a: n == "get_callers",
    "ripple": lambda n, a: n == "find_symbol" and a.get("rerank") == "blastRadius",
    "similar": lambda n, a: n == "find_similar",
    "documents": lambda n, a: n in ("semantic_search", "hybrid_search") and a.get("documentation") == "only",
    "cycles": lambda n, a: n == "find_cycles",
    "tests": lambda n, a: a.get("testFile") == "only" or str(a.get("chunkType", "")).startswith("test")
    or (n == "find_symbol" and re.search(r"tests?/|\.test\.", json.dumps([a.get("symbols"), a.get("relativePath")])) is not None),
    "naming": lambda n, a: n == "review_changes" and a.get("sections") == ["naming"],
    "diff": lambda n, a: n == "review_changes" and a.get("sections") != ["naming"],
}
SKIPPED = re.compile(r"not (?:\w+ ){0,3}(?:assessed|completed|verified)|partial(?:ly)? review|review (?:coverage )?is (?:partial|incomplete)|not run separately", re.I)


def calls(run: dict):
    for line in run["calls"]:
        m = re.match(r"mcp   (\S+) (\{.*\})( \[\w+\])?$", line, re.S)
        if m:
            yield m[1], json.loads(m[2]), bool(m[3])


def main() -> None:
    labels = sys.argv[2].split(",") if len(sys.argv) > 2 else None
    total = {}
    for r in json.loads(Path(sys.argv[1]).read_text()):
        label = r["run"].split("-")[1]
        if labels and label not in labels:
            continue
        made = [(n, a) for n, a, failed in calls(r) if not failed]
        count = {d: sum(1 for n, a in made if rule(n, a)) for d, rule in RULES.items()}
        # A test file read in the shell is a look at the tests too: tests-as-context allows it for a known path.
        count["tests"] += sum(1 for c in r["calls"] if re.match(r"shell \[exit 0\] .*(sed|cat|head|rg) .*\.test\.", c))
        skipped = [s.strip()[:230] for s in r["final"].splitlines() if SKIPPED.search(re.sub(r"(?i)[^.;]*test[- ](file|name|declaration)[^.;]*[.;]?", "", s))]
        print(f"{r['run']:8}{' '.join(r['flags'])} {r['wall_s']}s calls={len(made)} fresh={r['fresh']} out={r['output']} "
              + " ".join(f"{d}={n}" for d, n in count.items()))
        for s in skipped:
            print("        -", s)
        t = total.setdefault(label, {"runs": 0, "admits": 0, "all": 0, **dict.fromkeys(RULES, 0)})
        t["runs"] += 1
        t["admits"] += bool(skipped)
        t["all"] += all(count.values())
        for d, n in count.items():
            t[d] += n > 0
    for label, t in total.items():
        print(label, t)


if __name__ == "__main__":
    main()
