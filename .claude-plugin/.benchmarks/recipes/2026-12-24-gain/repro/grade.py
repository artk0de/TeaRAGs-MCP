#!/usr/bin/env python3
"""Grades finished runs: grade.py <out folder prefix, e.g. claude-r1> [gold]
Applies each run's src and test change to a fresh checkout, replaces the commit's test files by the real ones and runs
them; the arm is read only after the verdicts. `gold` grades the commits themselves (all must pass). Env as in run.py."""
import json, os, re, shutil, subprocess, sys, tempfile
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO, ROOT, MAIN = HERE.parents[4], Path(os.environ["GAIN_ROOT"]).resolve(), Path(os.environ["GAIN_MAIN"]).resolve()
TASKS = json.loads((HERE / "tasks.json").read_text())
FAILED_HOOK = "This project keeps rules for writing code as recipes"


def checkout(task, cwd):
    archive = subprocess.Popen(["git", "archive", task["commit"] + "~1"], cwd=REPO, stdout=subprocess.PIPE)
    subprocess.run(["tar", "-x", "-C", str(cwd)], stdin=archive.stdout, check=True)
    os.symlink(ROOT / "deps/node_modules", cwd / "node_modules")


def hidden(task, cwd, rewrites):
    """Results of the commit's own test files over the change; `rewrites` are [from, to] pairs, each found exactly once."""
    for test in task["tests"]:
        text = subprocess.check_output(["git", "show", f"{task['commit']}:{test}"], cwd=REPO, text=True)
        for old, new in rewrites:
            assert text.count(old) == 1, old
            text = text.replace(old, new)
        (cwd / test).write_text(text)
    report = cwd / "report.json"
    report.unlink(missing_ok=True)
    subprocess.run(["npx", "vitest", "run", *task["tests"], "--reporter=json", f"--outputFile={report}"], cwd=cwd, capture_output=True, timeout=300)
    return [t for f in json.loads(report.read_text())["testResults"] for t in f["assertionResults"]] if report.exists() else []


def judge(task, diff):
    with tempfile.TemporaryDirectory(dir=ROOT) as tmp:
        cwd = Path(tmp)
        checkout(task, cwd)
        applied = True
        if diff.strip():
            applied = subprocess.run(["git", "apply", "--unsafe-paths", "--whitespace=nowarn", "-"], cwd=cwd, input=diff, text=True, capture_output=True,
                                     env={**os.environ, "GIT_CEILING_DIRECTORIES": str(ROOT)}).returncode == 0
        tests = hidden(task, cwd, [])
        # `loose` drops what the commit's test asks beyond the prompt: one way to abort, to indent, to detect the cap.
        loose = hidden(task, cwd, task["loose"]) if "loose" in task else tests
        types = subprocess.run(["npx", "tsc", "--noEmit"], cwd=cwd, capture_output=True, text=True, timeout=300)
        solved = applied and bool(loose) and all(t["status"] != "failed" for t in loose)
        failed = [t["fullName"] for t in tests if t["status"] == "failed"]
        return {"applied": applied, "tests": len(tests), "failed": failed, "solved": solved, "passed": bool(tests) and not failed and applied, "typeErrors": types.stdout.count("error TS")}


def added(diff, prefix):
    """Added lines of the diff per file under prefix."""
    out, file = {}, None
    for line in diff.split("\n"):
        if line.startswith("+++ "):
            file = line[6:]
        elif line.startswith("+") and file and file.startswith(prefix):
            out.setdefault(file, []).append(line[1:])
    return out


letters = lambda text: re.sub(r"[^a-z]+", "", re.sub(r"\\\\+[nt]", " ", text).lower())


def behaviour(task, stream):
    # The rule's body reached the agent, not only its line in the list: its first paragraph under the title.
    body = (MAIN / task["recipe"]).read_text().split("---", 2)[2].split("\n# ", 1)[1].split("\n", 1)[1].strip()
    bodyMark = letters(body)[:60]
    tools, denied, reminded, cost, turns, tokens, lookups, read = [], 0, 0, None, None, None, 0, False
    for line in stream.read_text().splitlines():
        try:
            x = json.loads(line)
        except ValueError:
            continue
        message = x.get("message")
        for c in (message.get("content") if isinstance(message, dict) else None) or []:
            if not isinstance(c, dict):
                continue
            if c.get("type") == "tool_use":
                # Qwen Code calls an MCP tool through its own `tool_call`.
                name = c["input"].get("name", "") if c["name"] == "tool_call" else c["name"]
                tools.append(name)
                lookups += "find_recipe" in name
            if c.get("type") == "tool_result":
                text = json.dumps(c.get("content"))
                denied += FAILED_HOOK in text
                read |= bodyMark in letters(text)
        reminded += "Your change may break a rule of this project" in line
        if x.get("type") == "result":
            cost, turns = x.get("total_cost_usd"), x.get("num_turns")
            tokens = (x.get("usage") or {}).get("output_tokens")
    return {"turns": turns, "toolCalls": len(tools), "costUsd": cost, "outputTokens": tokens, "lookups": lookups, "ruleRead": read, "denied": denied, "reminded": int(reminded > 0)}


def grade(run):
    meta = json.loads((run / "run.json").read_text())
    task, diff = TASKS[meta["task"] - 1], (run / "change.diff").read_text()
    source = added(diff, "src/")
    return {**meta, **judge(task, diff), "helperUsed": any(task["helper"] in l and not l.strip().startswith(("*", "/", "import")) for ls in source.values() for l in ls),
            "srcFiles": len(source), "srcLines": sum(map(len, source.values())), "ownTest": bool(added(diff, "tests/")), **behaviour(task, run / "stream.jsonl")}


if sys.argv[1] == "gold":
    def gold(task):
        diff = subprocess.check_output(["git", "diff", task["commit"] + "~1", task["commit"], "--", "src"], cwd=REPO, text=True)
        return task["commit"], judge(task, ""), judge(task, diff)
    with ThreadPoolExecutor(3) as pool:
        for commit, before, after in pool.map(gold, TASKS):
            print(commit, "before", len(before["failed"]), "after", len(after["failed"]), "of", after["tests"], "types", after["typeErrors"], "OK" if after["passed"] and after["solved"] and not before["passed"] and not before["solved"] else "BAD", flush=True)
else:
    runs = sorted(p.parent for p in (ROOT / "out").glob(sys.argv[1] + "-*/run.json"))
    with ThreadPoolExecutor(3) as pool:
        rows = list(pool.map(grade, runs))
    (ROOT / f"{sys.argv[1]}.json").write_text(json.dumps(rows, indent=1))
    for r in sorted(rows, key=lambda r: (r["task"], r["arm"])):
        print(r["task"], r["arm"], {k: r[k] for k in ("passed", "solved", "failed", "typeErrors", "helperUsed", "lookups", "ruleRead", "denied", "reminded", "turns", "wall", "costUsd", "srcFiles", "srcLines", "ownTest", "rc")})
