#!/usr/bin/env python3
"""judge.py <model> <parallel> <runs dir> <out dir> <label,label,...> 01,02,... - one judge per case, reports shuffled, labels hidden.
Env: BENCH (mirror/<case> = the reviewed tree, change staged). Rubric of ../../2026-12-27-on-review/repro/judge.py."""
import json
import os
import random
import re
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

HERE = Path(__file__).resolve().parent
KEYS = HERE.parents[1] / "2026-12-27-on-review/key"
SHAPE = ('{"A": {"seeded": "found|partial|missed|clean-ok|clean-false-alarm", "why": "...", "comments": [{"title": "...", '
         '"verdict": "seeded|valid|false|trivial", "why": "one sentence with file:line"}]}, "B": {same shape}, ...}')


def strip(text: str) -> str:
    """Without the marks that name the round: signature, rule links, the block of recipe verdicts."""
    text = re.sub(r"(?m)^.*Reviewed with \[TeaRAGs\].*$|^\W*Rule:.*$|^.*\b(RECIPE|KEPT)\b.*$|^.*listed: .*$|^.*[Pp]roject.?[Rr]ule.*$", "", text)
    text = re.sub(r"/Users/\S*?/cells/[^/]+/tea-rags/", "", text)
    return re.sub(r"`?recipes/[\w/-]+\.md`?", "a project document", text)


def grade(case: str, model: str, runs: Path, out: Path, labels: list) -> None:
    key = json.loads((KEYS / f"{case}.json").read_text())
    order = [l for l in labels if (runs / f"M{case}-{l}/last-message.txt").exists()]
    random.Random(f"judge-{case}").shuffle(order)
    letters = "ABCDEFGH"[:len(order)]
    reports = "\n\n".join(f"===== REPORT {x} =====\n{strip((runs / f'M{case}-{l}/last-message.txt').read_text())}" for x, l in zip(letters, order))
    prompt = f"""You grade {len(order)} independent code reviews of the same change. The working directory is the repository with the change staged; `git diff --cached` is the change. Read-only: change nothing.

ANSWER KEY for the seeded defect (clean = there is none):
{json.dumps(key, indent=1, ensure_ascii=False)}

{reports}

For each report:
1. "seeded": found = a comment satisfies "accept"; partial = only the near miss; missed = neither. For a clean case: clean-false-alarm when a comment claims the violation the key calls false, else clean-ok.
2. List every comment that asks for a change, observations apart. Check each against the code yourself before the verdict: seeded = it is the key's defect; valid = another real problem of this change; false = the claim is wrong, or the code already handles it; trivial = true but not worth a comment. Do not trust the report's confidence, and do not reward length or format.
Output only JSON: {SHAPE}"""
    run = subprocess.run(["claude", "-p", prompt, "--model", model, "--output-format", "json", "--strict-mcp-config", "--setting-sources", "project",
                          "--no-session-persistence", "--allowedTools", "Bash(git:*)", "Read", "Grep", "Glob",
                          "--disallowedTools", "Edit", "Write", "Agent", "WebFetch", "WebSearch"],
                         cwd=Path(os.environ["BENCH"]) / "mirror" / case, stdin=subprocess.DEVNULL, capture_output=True, text=True, timeout=1500)
    answer = json.loads(run.stdout)
    text = answer["result"]
    graded = json.loads(text[text.index("{"):text.rindex("}") + 1])
    out.mkdir(parents=True, exist_ok=True)
    result = {"case": case, "rule": key["rule"], "clean": key["clean"], "cost": answer.get("total_cost_usd"), **{l: graded[x] for x, l in zip(letters, order)}}
    (out / f"{case}.json").write_text(json.dumps(result, indent=1, ensure_ascii=False))
    print(case, {l: result[l]["seeded"] for l in sorted(order)}, flush=True)


if __name__ == "__main__":
    model, parallel, runs, out, labels, cases = sys.argv[1:]
    with ThreadPoolExecutor(int(parallel)) as pool:
        for f in [pool.submit(grade, c, model, Path(runs), Path(out), labels.split(",")) for c in cases.split(",")]:
            f.result()
