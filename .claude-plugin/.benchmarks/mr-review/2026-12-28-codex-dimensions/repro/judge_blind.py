#!/usr/bin/env python3
"""Same arguments, env and rubric as ../../../recipes/2026-12-28-codex-review/repro/judge.py; also hides what tells the two wordings apart."""
import re
import sys
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.dont_write_bytecode = True
sys.path[:0] = [str(HERE), str(HERE.parents[2] / "recipes/2026-12-28-codex-review/repro")]
import judge  # noqa: E402
from dimensions import SKIPPED  # noqa: E402

plain = judge.strip


def strip(text: str) -> str:
    text = re.sub(r"(?ms)^### Checks\s*$.*?(?=^#|\Z)", "", text)
    return "\n".join(l for l in plain(text).splitlines() if not SKIPPED.search(l) and not re.match(r"\W*(Review )?limitations?\b", l, re.I))


judge.strip = strip
if __name__ == "__main__":
    model, parallel, runs, out, labels, cases = sys.argv[1:]
    with ThreadPoolExecutor(int(parallel)) as pool:
        for f in [pool.submit(judge.grade, c, model, Path(runs), Path(out), labels.split(",")) for c in cases.split(",")]:
            f.result()
