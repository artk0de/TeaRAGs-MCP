#!/usr/bin/env python3
"""Which rules an agent keeps: ten tasks, the recipe step before and after. Five tasks of the held-out set with
component-wide rules, five of blind set D whose project has none. Usage, from the repository root after a build:
run_choice.py <out dir> <vector cache> [label] [arms] [task numbers]. Env: CHOICE_SET=tune|fresh, CHOICE_CLIENT=claude|qwen
CHOICE_TASKS=<file>: tasks of this project
with `must` and `may` rules instead of a set, RECIPE_REF=<commit>: its recipes as of that commit, RECIPE_LIMIT=<n>: rules by intent. (qwen: Qwen Code with the local model, one run at a time, its own HOME, find_recipe the only useful tool)."""
import json, os, re, subprocess, sys, tempfile, time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[4]
OUT, CACHE = Path(sys.argv[1]).resolve(), Path(sys.argv[2]).resolve()
LABEL = sys.argv[3] if len(sys.argv) > 3 else "r1"
BASE = "dc496e120"  # the release before
SKILL = "plugins/tea-rags/skills/data-driven-generation/SKILL.md"
shown = lambda path: subprocess.run(["git", "show", f"{BASE}:{path}"], cwd=ROOT, capture_output=True, text=True, check=True).stdout
step_of = lambda skill: skill[skill.index("### Step 1b"):skill.index("### Step 2: TEMPLATE")]
STEPS = {"before": step_of(shown(SKILL)), "after": step_of((ROOT / SKILL).read_text())}
OLD_DESCRIPTION = "".join(re.findall(r'^\s+"(.*?)"[ ,+]*$', re.search(r"description:\n(.*?)inputSchema", shown("src/core/api/tools/find-recipe.ts"), re.S)[1], re.M))
MERGED = json.loads((HERE.parents[1] / "2026-12-24-mode/repro/intents/merged.json").read_text())

RULES = os.environ.get("CHOICE_RULES", "data2")  # data3: `when` of the component rules written by the shipped skill
rules = {r["id"]: r for r in json.loads((HERE / RULES / "rules.json").read_text())}
wide = json.loads((HERE / "data2/tasks.json").read_text())
# Picked by position, not by content. `tune`: the texts were written looking at these; `fresh`: run once, afterwards.
SETS = {"tune": (("repository", "create"), ("handler", "extend"), ("store", "fix"), ("pipeline", "remove"), ("migration", "create")),
        "fresh": (("store", "create"), ("pipeline", "extend"), ("handler", "fix"), ("repository", "refactor"), ("handler", "remove")),
        # `held`: the last task of a pair, frozen before anyone read it.
        "held": (("repository", "fix"), ("repository", "extend"), ("handler", "create"), ("handler", "refactor"), ("store", "extend"),
                 ("store", "remove"), ("pipeline", "create"), ("pipeline", "fix"), ("pipeline", "rename"), ("migration", "create"))}
SET = os.environ.get("CHOICE_SET", "tune")
CLIENT = os.environ.get("CHOICE_CLIENT", "claude")
NODE = Path(subprocess.check_output(["node", "-p", "process.execPath"], text=True).strip()).parent  # a version-manager shim needs the operator's HOME
QWEN = ["--auth-type", "openai", "--openai-base-url", "http://127.0.0.1:8090/v1", "--openai-api-key", "local", "-m", "qwen4-35b-a3b-ultra", "-y", "-o", "stream-json",
        "--exclude-tools", "run_shell_command,read_file,write_file,edit,glob,grep_search,list_directory,web_fetch,web_search,agent,skill,todo_write,notebook_edit,save_memory"]
picked = []
for layer, kind in SETS[SET]:
    t = [t for t in wide if (t["layer"], t["kind"]) == (layer, kind)][-1 if SET == "held" else 0]
    must = [r["id"] for r in rules.values() if r["wide"] and r["layer"] == layer and kind in r["kinds"]]
    picked.append({"project": "acme", "text": t["task"], "path": t["path"], "mode": "create" if kind == "create" else "edit", "must": must, "kind": f"{layer}/{kind}"})
blind = json.loads((HERE.parents[1] / "2026-12-24-mode/repro/intents/intents-D.json").read_text())
other = [t for t in blind if bool(t["expected"]) == (SET == "tune")]  # fresh: tasks no rule governs
for t in [] if SET == "held" else other[::len(other) // 5][:5]:
    must = [MERGED.get(t["expected"], t["expected"])] if t["expected"] else []
    picked.append({"project": "tea-rags", "text": t["text"], "path": t["path"], "mode": "edit", "must": must, "kind": "situation" if must else "no rule"})

if os.environ.get("CHOICE_TASKS"):
    picked = [{**t, "project": "tea-rags", "kind": "/".join(t["path"].split("/")[1:5])} for t in json.loads(Path(os.environ["CHOICE_TASKS"]).read_text())]


def run(job):
    arm, n = job
    t = picked[n]
    prompt = (f"Task: {t['text']}\n\nFile to change: {t['path']} ({'a new file' if t['mode'] == 'create' else 'it exists'})\n"
              f"Project alias: {t['project']}. Path: /repo. The {'CREATE' if t['mode'] == 'create' else 'MODIFY'} mode is settled.\n"
              "Do only the recipe step below for this task and write no code; do not read recipe bodies.\n"
              'End with one JSON object and nothing after it: {"kept": [<path of every recipe you keep>]}.\n\n' + STEPS[arm])
    d = OUT / f"{arm}-{n + 1:02d}-{LABEL}"
    d.mkdir(parents=True)
    env = {k: v for k, v in os.environ.items() if not k.startswith(("CLAUDE", "AI_AGENT"))}
    (d / "mcp.json").write_text(json.dumps({"mcpServers": {"tea-rags": {"command": "node", "args": [str(HERE / "scripts/recipe-server.mjs"), str(ROOT), str(CACHE)], "env": {"RECIPE_RULES": RULES, "RECIPE_ARM": arm, "RECIPE_DESCRIPTION": OLD_DESCRIPTION, "RECIPE_REF": os.environ.get("RECIPE_REF", ""), "RECIPE_LIMIT": os.environ.get("RECIPE_LIMIT", "")}}}}))
    with tempfile.TemporaryDirectory() as cwd, tempfile.TemporaryDirectory() as home, (d / "stream.jsonl").open("w") as so:
        command = ["claude", "-p", prompt, "--mcp-config", str(d / "mcp.json"), "--strict-mcp-config", "--setting-sources", "project", "--tools", "",
                             "--allowedTools", "mcp__tea-rags__find_recipe", "--output-format", "stream-json", "--verbose", "--model", "sonnet", "--max-turns", "12"]
        if CLIENT == "qwen":
            (Path(home) / ".qwen").mkdir()
            env = {**{k: v for k, v in env.items() if not k.upper().endswith("_PROXY")}, "HOME": home, "PATH": f"{NODE}:{env['PATH']}", "NO_PROXY": "127.0.0.1,localhost"}
            # The server reads the embedding model from the operator's HOME.
            settings = {**json.loads((Path.home() / ".qwen/settings.json").read_text()), "tools": {"approvalMode": "yolo"}, **json.loads((d / "mcp.json").read_text())}
            settings["mcpServers"]["tea-rags"]["env"]["HOME"] = str(Path.home())
            (Path(home) / ".qwen/settings.json").write_text(json.dumps(settings))
            command = ["qwen", prompt, *QWEN]  # last, --exclude-tools would swallow it
        with (d / "stderr.txt").open("w") as se:
            rc = subprocess.run(command, cwd=cwd, env=env, stdin=subprocess.DEVNULL, stdout=so, stderr=se, timeout=900).returncode
    calls, final, listed = [], "", set()
    for line in (d / "stream.jsonl").open():
        x = json.loads(line)
        for c in (x.get("message") or {}).get("content") or []:
            if isinstance(c, dict) and c.get("type") == "tool_use":
                calls.append(c["input"])
            if isinstance(c, dict) and c.get("type") == "tool_result":
                listed |= {Path(p).stem for p in re.findall(r"recipes/[\w/.-]+\.md", json.dumps(c.get("content")))}
        if x.get("type") == "result":
            final = x.get("result") or ""
    try:
        kept = [Path(p).stem for p in json.loads(final[final.rindex("{"):final.rindex("}") + 1])["kept"]]
    except (ValueError, KeyError):
        kept = ["UNREADABLE"]
    res = {"arm": arm, "task": n + 1, "kind": t["kind"], "text": t["text"], "path": t["path"], "rc": rc, "calls": calls, "must": t["must"], "listed": len(listed),
           "mustListed": len(listed & set(t["must"])), "mustKept": len(set(kept) & set(t["must"])), "extra": sorted(set(kept) - set(t["must"]) - set(t.get("may", []))), "lost": sorted(set(t["must"]) - set(kept))}
    (d / "result.json").write_text(json.dumps(res, indent=1, ensure_ascii=False) + "\n")
    return res


if __name__ == "__main__":
    with ThreadPoolExecutor(1 if CLIENT == "qwen" else 5) as pool:
        arms = sys.argv[4].split(",") if len(sys.argv) > 4 else list(STEPS)
        numbers = [int(n) - 1 for n in sys.argv[5].split(",")] if len(sys.argv) > 5 else range(len(picked))
        results = list(pool.map(run, [(a, n) for n in numbers for a in arms]))
    for r in results:
        print(f"{r['arm']:6} {r['kind']:18} must {len(r['must'])} listed {r['mustListed']} kept {r['mustKept']} of {r['listed']} rows; extra {r['extra']} lost {r['lost']} rc {r['rc']} calls {len(r['calls'])}")
