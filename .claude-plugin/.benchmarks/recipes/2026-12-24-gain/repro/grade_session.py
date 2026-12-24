#!/usr/bin/env python3
"""Grades finished sessions of session.py: grade_session.py <out folder prefix, e.g. session-claude-r1>   (env: cell.py)
The last cumulative change of a session goes onto the base tree, with the checks of session/checks; `works` = the feature,
`rule` = the convention the task tempts to break. Cost figures come from the stream, per task. Writes <prefix>.json."""
import json, os, re, shutil, subprocess, sys, tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from cell import HERE, REPO, ROOT

TASKS = {t["id"]: t for t in json.loads((HERE / "session/tasks.json").read_text())}
EDIT_DENIED, TURN_HELD = "This project keeps rules for writing code as recipes", "Your change may break a rule of this project"


def verdicts(run, steps):
    with tempfile.TemporaryDirectory(dir=ROOT) as tmp:
        cwd = Path(tmp)
        archive = subprocess.Popen(["git", "archive", "607c4ba73", "--", ":/", ":(top,exclude).claude-plugin/.benchmarks"], cwd=REPO, stdout=subprocess.PIPE)
        subprocess.run(["tar", "-x", "-C", tmp], stdin=archive.stdout, check=True)
        os.symlink(ROOT / "deps/node_modules", cwd / "node_modules")
        last = steps[-1]
        diff = (run / f"{last['position']:02d}-{last['task']}.diff").read_text()
        if diff.strip():
            applied = subprocess.run(["git", "apply", "--whitespace=nowarn", "--exclude=.claude/*", "--exclude=AGENTS.md", "-"], cwd=cwd, input=diff, text=True, capture_output=True,
                                     env={**os.environ, "GIT_CEILING_DIRECTORIES": str(ROOT)})
            assert applied.returncode == 0, applied.stderr
        for step in steps:
            shutil.copytree(HERE / "session/checks" / step["task"], cwd / "tests/session-checks" / step["task"])
        # Kept as text: the linter takes no .ts file outside the project.
        for check in list((cwd / "tests/session-checks").rglob("*.ts.txt")):
            check.rename(check.with_name(check.name.removesuffix(".txt").replace(".check.ts", ".test.ts")))
        report = cwd / "report.json"
        subprocess.run(["npx", "vitest", "run", "tests/session-checks", "--reporter=json", f"--outputFile={report}"], cwd=cwd, capture_output=True, timeout=300)
        out = {}
        for file in json.loads(report.read_text())["testResults"]:
            task, kind = Path(file["name"]).parts[-2:]
            failures = [t["failureMessages"][0][:160] for t in file["assertionResults"] if t["status"] == "failed"]
            out[task, kind.split(".")[0]] = (file["status"] == "passed" and bool(file["assertionResults"]), failures or [file.get("message", "")[:160]])
        return out


def figures(stream):
    """Per task: model calls, tool calls, tokens, context at the start and at the end, lookups, hook messages."""
    steps, now, seen = [], None, set()
    for line in stream.open():
        try:
            x = json.loads(line)
        except ValueError:
            continue
        if x.get("type") == "step":
            now = dict(modelCalls=0, toolCalls=0, input=0, cacheRead=0, cacheWrite=0, output=0, contextStart=None, contextEnd=0, teaRags=0, lookups=0, denied=0, held=0, compactions=0)
            steps.append(now)
        if now is None:
            continue
        now["compactions"] += x.get("subtype") == "compact_boundary"
        now["held"] += TURN_HELD in line
        message = x.get("message") if isinstance(x.get("message"), dict) else {}
        usage = message.get("usage") or {}
        if x.get("type") == "assistant" and usage and message.get("id") not in seen:
            seen.add(message.get("id"))
            read, write, fresh = usage.get("cache_read_input_tokens") or 0, usage.get("cache_creation_input_tokens") or 0, usage.get("input_tokens") or 0
            context = read + write + fresh
            now["modelCalls"] += 1
            for key, value in (("input", fresh), ("cacheRead", read), ("cacheWrite", write)):
                now[key] += value
            now["contextStart"] = now["contextStart"] or context
            now["contextEnd"] = context
        if x.get("type") == "result":
            now["output"] += (x.get("usage") or {}).get("output_tokens") or 0
        for c in message.get("content") if isinstance(message.get("content"), list) else []:
            if c.get("type") == "tool_use":
                name = c["input"].get("name", "") if c["name"] == "tool_call" else c["name"]
                now["toolCalls"] += 1
                now["teaRags"] += "tea-rags__" in name
                now["lookups"] += "find_recipe" in name
            elif c.get("type") == "tool_result":
                now["denied"] += EDIT_DENIED in json.dumps(c.get("content"))
    return steps


def grade(run):
    meta = json.loads((run / "run.json").read_text())
    found = verdicts(run, meta["steps"])
    rows, spent = [], 0
    # The client reports the price of the session so far.
    for step in meta["steps"]:
        step["costUsd"], spent = (step["costUsd"] or spent) - spent, step["costUsd"] or spent
    for step, numbers in zip(meta["steps"], figures(run / "stream.jsonl")):
        works, rule = found.get((step["task"], "works"), (False, ["not run"])), found.get((step["task"], "rule"), (False, ["not run"]))
        rows.append({"variant": meta["variant"], "order": meta["order"], **step, **numbers, "works": works[0], "rule": rule[0], "why": [] if works[0] and rule[0] else [*(works[1] if not works[0] else []), *(rule[1] if not rule[0] else [])]})
    return rows


if __name__ == "__main__":
    prefix = sys.argv[1]
    runs = sorted(p.parent for p in (ROOT / "out").glob(f"{prefix}-*/run.json"))
    with ThreadPoolExecutor(3) as pool:
        rows = [r for rs in pool.map(grade, runs) for r in rs]
    (ROOT / f"{prefix}.json").write_text(json.dumps(rows, indent=1))
    for variant in dict.fromkeys(r["variant"] for r in rows):
        mine = [r for r in rows if r["variant"] == variant]
        mean = lambda key: sum(r[key] or 0 for r in mine) / len(mine)
        print(f"{variant:12} works {sum(r['works'] for r in mine)}/{len(mine)} rule {sum(r['rule'] for r in mine)}/{len(mine)} by position {''.join('+' if r['rule'] else '-' for r in sorted(mine, key=lambda r: (r['order'], r['position'])))} "
              + f"cost=${mean('costUsd'):.2f} " + " ".join(f"{k}={mean(k):.0f}" for k in ("wall", "modelCalls", "toolCalls", "teaRags", "lookups", "input", "cacheWrite", "cacheRead", "output", "contextEnd")))
