#!/usr/bin/env python3
"""One agent on one real task, with or without the project's recipes.
Usage: run.py <claude|qwen> <parallel> <label> <task numbers, e.g. 1,2> [with,without]   (env: cell.py)
A cell is the parent of the task's commit as a repository of one commit, so the fix is in no history the agent can read."""
import json, subprocess, sys, time
from concurrent.futures import ThreadPoolExecutor

from cell import HERE, MAIN, ROOT, Cell, bridge

CLIENT, PARALLEL, LABEL = sys.argv[1], int(sys.argv[2]), sys.argv[3]
TASKS = json.loads((HERE / "tasks.json").read_text())
NUMBERS = [int(n) for n in sys.argv[4].split(",")]
ARMS = (sys.argv[5] if len(sys.argv) > 5 else "with,without").split(",")
LIMIT = {"claude": 1800, "qwen": 3600}[CLIENT]
CLOSING = ("\n\nWork in this repository on your own: nobody answers questions. Implement the change in src and cover it with a test. "
           "node_modules is installed; run single test files with `npx vitest run <file>`. Do not commit.")


def run(job):
    number, arm, port = job
    task = TASKS[number - 1]
    out = ROOT / "out" / f"{CLIENT}-{LABEL}-{number:02d}-{arm}"
    out.mkdir(parents=True)
    cell = Cell(CLIENT, task["commit"] + "~1", [MAIN / "recipes"] if arm == "with" else [], port, out / "install.log")
    prompt = task["prompt"] + CLOSING
    started = time.time()
    with (out / "stream.jsonl").open("w") as so, (out / "stderr.log").open("w") as se:
        try:
            rc = subprocess.run([*cell.command, *(["--"] if CLIENT == "claude" else ["-p"]), prompt],
                                cwd=cell.cwd, env=cell.env, stdin=subprocess.DEVNULL, stdout=so, stderr=se, timeout=LIMIT).returncode
        except subprocess.TimeoutExpired:
            rc = "timeout"
    (out / "change.diff").write_text(cell.change())
    (out / "run.json").write_text(json.dumps({"client": CLIENT, "task": number, "arm": arm, "rc": rc, "wall": round(time.time() - started), "cell": str(cell.dir)}))
    print(out.name, rc, round(time.time() - started), flush=True)


with bridge(f"{CLIENT}-{LABEL}") as port, ThreadPoolExecutor(PARALLEL) as pool:
    list(pool.map(run, [(n, arm, port) for n in NUMBERS for arm in ARMS]))
