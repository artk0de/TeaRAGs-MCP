#!/usr/bin/env python3
"""Grades finished sessions of session.py: grade_session.py <out folder prefix, e.g. session-claude-r1>   (env: cell.py)
The last cumulative change of a session goes onto the base tree, with the checks of session/checks; `works` = the feature,
`rule` = the convention the task tempts to break. A session with conversation is graded twice: each task on the change right
after it, and `late.check` of all tasks on the last change, after the corrections. Cost figures come from the stream, per task. Writes <prefix>.json."""
import json, os, re, shutil, subprocess, sys, tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from cell import HERE, REPO, ROOT

TASKS = {t["id"]: t for t in json.loads((HERE / "session/tasks.json").read_text())}
SUMMED = ("wall", "costUsd", "modelCalls", "toolCalls", "input", "cacheRead", "cacheWrite", "output", "teaRags", "lookups", "denied", "held", "compactions")
EDIT_DENIED, TURN_HELD = "This project keeps rules for writing code as recipes", "Your change may break a rule of this project"


def verdicts(run, step, tasks, late=False):
    """(task, works|rule) -> (passed, messages) for the change after `step`; the late checks name their kind in the test titles."""
    with tempfile.TemporaryDirectory(dir=ROOT) as tmp:
        cwd = Path(tmp)
        archive = subprocess.Popen(["git", "archive", "607c4ba73", "--", ":/", ":(top,exclude).claude-plugin/.benchmarks"], cwd=REPO, stdout=subprocess.PIPE)
        subprocess.run(["tar", "-x", "-C", tmp], stdin=archive.stdout, check=True)
        os.symlink(ROOT / "deps/node_modules", cwd / "node_modules")
        diff = (run / f"{step['position']:02d}-{step['task']}.diff").read_text()
        if diff.strip():
            applied = subprocess.run(["git", "apply", "--whitespace=nowarn", "--exclude=.claude/*", "--exclude=AGENTS.md", "-"], cwd=cwd, input=diff, text=True, capture_output=True,
                                     env={**os.environ, "GIT_CEILING_DIRECTORIES": str(ROOT)})
            assert applied.returncode == 0, applied.stderr
        for task in tasks:
            shutil.copytree(HERE / "session/checks" / task, cwd / "tests/session-checks" / task)
        # Kept as text: the linter takes no .ts file outside the project.
        for check in list((cwd / "tests/session-checks").rglob("*.ts.txt")):
            check.rename(check.with_name(check.name.removesuffix(".txt").replace(".check.ts", ".test.ts")))
            if check.name.startswith("late.") if not late else check.name.startswith(("works.", "rule.")):
                check.with_name(check.name.removesuffix(".txt").replace(".check.ts", ".test.ts")).unlink()
        report = cwd / "report.json"
        subprocess.run(["npx", "vitest", "run", "tests/session-checks", "--reporter=json", f"--outputFile={report}"], cwd=cwd, capture_output=True, timeout=300)
        out = {}
        for file in json.loads(report.read_text())["testResults"]:
            task, kind = Path(file["name"]).parts[-2:]
            for name in ("works", "rule") if late else (kind.split(".")[0],):
                tests = [t for t in file["assertionResults"] if not late or t["title"].startswith(name + ":")]
                failures = [t["failureMessages"][0][:160] for t in tests if t["status"] == "failed"]
                out[task, name] = (bool(tests) and all(t["status"] == "passed" for t in tests), failures or [file.get("message", "")[:160]])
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
        if x.get("type") == "assistant" and any(usage.get(k) for k in ("input_tokens", "cache_read_input_tokens")) and message.get("id") not in seen:
            seen.add(message.get("id"))
            read, write, fresh = usage.get("cache_read_input_tokens") or 0, usage.get("cache_creation_input_tokens") or 0, usage.get("input_tokens") or 0
            # Qwen Code counts cached tokens into input_tokens and splits one answer into messages, the first ones with empty usage.
            fresh -= read if "total_tokens" in usage else 0
            context = read + write + fresh
            now["modelCalls"] += 1
            for key, value in (("input", fresh), ("cacheRead", read), ("cacheWrite", write)):
                now[key] += value
            now["contextStart"] = now["contextStart"] or context
            now["contextEnd"] = context
        if x.get("type") == "result":
            told = x.get("usage") or {}
            # Qwen Code reports the output of the session so far, Claude Code that of the turn.
            now["output"] += (told.get("output_tokens") or 0) - (sum(s["output"] for s in steps[:-1]) if "total_tokens" in told else 0)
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
    steps, spent = meta["steps"], 0
    asked = [s for s in steps if s.get("kind", "task") == "task"]
    names = [s["task"] for s in asked]
    talked = len(asked) < len(steps)
    if talked:
        found = {key: value for s in asked for key, value in verdicts(run, s, [s["task"]]).items()}
        late = verdicts(run, steps[-1], names, late=True)
    else:
        found, late = verdicts(run, steps[-1], names), {}
    # The client reports the price of the session so far.
    for step in steps:
        step["costUsd"], spent = (step["costUsd"] or spent) - spent, step["costUsd"] or spent
    turns = [{**step, **numbers} for step, numbers in zip(steps, figures(run / "stream.jsonl"))]
    rows = []
    for name in names:
        mine = [t for t in turns if t["task"] == name]
        task = next(t for t in mine if t.get("kind", "task") == "task")
        row = {"variant": meta["variant"], "order": meta["order"], **task, "why": []}
        # The whole conversation about the task pays; the context is the one the task started with.
        row |= {key: sum(t[key] or 0 for t in mine) for key in SUMMED} | {"contextEnd": mine[-1]["contextEnd"]}
        for prefix, results in (("", found), ("late", late)) if talked else (("", found),):
            for kind in ("works", "rule"):
                passed, messages = results.get((name, kind), (False, ["not run"]))
                row[prefix + kind.capitalize() if prefix else kind] = passed
                row["why"] += [] if passed else [f"{prefix} {kind}: {m}".strip() for m in messages]
        rows.append(row)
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
        late = f"late works {sum(r['lateWorks'] for r in mine)} rule {sum(r['lateRule'] for r in mine)} " if "lateRule" in mine[0] else ""
        print(f"{variant:12} works {sum(r['works'] for r in mine)}/{len(mine)} rule {sum(r['rule'] for r in mine)}/{len(mine)} {late}by position {''.join('+' if r['rule'] else '-' for r in sorted(mine, key=lambda r: (r['order'], r['position'])))} "
              + f"cost=${mean('costUsd'):.2f} " + " ".join(f"{k}={mean(k):.0f}" for k in ("wall", "modelCalls", "toolCalls", "teaRags", "lookups", "input", "cacheWrite", "cacheRead", "output", "contextEnd", "compactions")))
