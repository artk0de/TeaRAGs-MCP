#!/usr/bin/env python3
"""The recipe step of data-driven-generation on ten tasks of three parts each: old text against new, real find_recipe.
Usage: run_agents.py <out dir> <project path> <arm>=<checkout> [<arm>=<checkout> ...]
A checkout gives the arm both the skill text (Step 1b) and the built server with its tool schema. The actor has no
other tool, so it cannot read the expected answers."""
import json, os, re, subprocess, sys, tempfile, time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

HERE = Path(__file__).resolve().parent
OUT, PROJECT = Path(sys.argv[1]).resolve(), sys.argv[2]
ARMS = dict(a.split("=", 1) for a in sys.argv[3:])
TASKS = json.loads((HERE / "tasks.json").read_text())
MERGED = json.loads((HERE.parents[1] / "2026-12-24-mode/repro/intents/merged.json").read_text())


def run(job):
    arm, n = job
    checkout, task = Path(ARMS[arm]), TASKS[n]
    skill = (checkout / "plugins/tea-rags/skills/data-driven-generation/SKILL.md").read_text()
    step = skill[skill.index("### Step 1b"):skill.index("### Step 2: TEMPLATE")]
    files = sorted(t["path"] for t in task)
    prompt = ("Task: " + " ".join(t["text"] for t in task) + "\n\nFiles to change:\n" + "\n".join(f"- {f}" for f in files) +
              f"\n\nProject alias: tea-rags. Path: {PROJECT}. All files exist (mode edit).\n"
              "Do only the recipe step below for this task and write no code; do not read recipe bodies, choose by `what`.\n"
              "End with one JSON object and nothing after it: each file above -> the recipe path you keep, or \"none\".\n\n" + step)
    d = OUT / f"{arm}-{n + 1:02d}"
    d.mkdir(parents=True)
    cfg = d / "mcp.json"
    cfg.write_text(json.dumps({"mcpServers": {"tea-rags": {"command": "node", "args": [str(checkout / "build/cli/index.js"), "server"]}}}))
    env = {k: v for k, v in os.environ.items() if not k.startswith(("CLAUDE", "AI_AGENT"))}
    t0 = time.monotonic()
    with tempfile.TemporaryDirectory() as cwd, (d / "stream.jsonl").open("w") as so:
        rc = subprocess.run(["claude", "-p", prompt, "--mcp-config", str(cfg), "--strict-mcp-config", "--setting-sources", "project",
                             "--tools", "", "--allowedTools", "mcp__tea-rags__find_recipe", "--output-format", "stream-json",
                             "--verbose", "--model", "sonnet", "--max-turns", "20"], cwd=cwd, env=env, stdin=subprocess.DEVNULL,
                            stdout=so, stderr=subprocess.DEVNULL, timeout=400).returncode
    calls, listed, final, chars = [], [], "", 0
    for line in (d / "stream.jsonl").open():
        x = json.loads(line)
        for c in (x.get("message") or {}).get("content") or []:
            if isinstance(c, dict) and c.get("type") == "tool_use":
                calls.append({"tool": c["name"], **{k: c["input"].get(k) for k in ("intent", "relativePath")}})
            if isinstance(c, dict) and c.get("type") == "tool_result":
                text = json.dumps(c.get("content"))
                chars += len(text)
                listed.append(set(re.findall(r"recipes/[\w/.-]+\.md", text)))
        if x.get("type") == "result":
            final = x.get("result") or ""
    try:
        chosen = json.loads(final[final.rindex("{"):final.rindex("}") + 1])
    except ValueError:
        chosen = {}
    rows = []
    for t in task:
        right = {x for e in [t["expected"], *t.get("also", [])] for x in (e, MERGED.get(e, e))}
        seen = any(Path(r).stem in right for s in listed for r in s)
        pick = chosen.get(t["path"], "missing")
        rows.append({"path": t["path"], "expected": t["expected"], "chosen": pick, "listed": seen, "right": Path(str(pick)).stem in right})
    res = {"arm": arm, "task": n + 1, "rc": rc, "wall": round(time.monotonic() - t0, 1), "calls": calls, "answerChars": chars, "rows": rows}
    (d / "result.json").write_text(json.dumps(res, indent=1, ensure_ascii=False) + "\n")
    return res


jobs = [(a, n) for n in range(len(TASKS)) for a in ARMS]
with ThreadPoolExecutor(4) as pool:
    results = list(pool.map(run, jobs))
for arm in ARMS:
    mine = [r for r in results if r["arm"] == arm]
    rows = [x for r in mine for x in r["rows"]]
    print(arm, "right", f"{sum(x['right'] for x in rows)}/{len(rows)}", "listed", f"{sum(x['listed'] for x in rows)}/{len(rows)}",
          "tasks all right", sum(all(x["right"] for x in r["rows"]) for r in mine), "calls/task", sum(len(r["calls"]) for r in mine) / len(mine),
          "answer chars/task", round(sum(r["answerChars"] for r in mine) / len(mine)), "rc", [r["rc"] for r in mine if r["rc"]],
          "other tools", sorted({c["tool"] for r in mine for c in r["calls"]} - {"mcp__tea-rags__find_recipe"}), "wall", max(r["wall"] for r in mine))
