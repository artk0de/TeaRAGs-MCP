"""run.py <model> <parallel> <case:arm> ... — one headless review per cell. Env: BENCH (work dir), NEW, BASE (built checkouts)."""
import json, os, shutil, subprocess, sys, time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
B, NEW, BASE = (Path(os.environ[k]).resolve() for k in ("BENCH", "NEW", "BASE"))
HERE, USER, MAP = Path(__file__).resolve().parent, Path.home(), json.loads((B / "map.json").read_text())
NODE = Path(subprocess.check_output(["node", "-p", "process.execPath"], text=True).strip()).parent
PROMPT = "Use the tea-rags:mr-review skill to review the current branch against main. Local review: report in chat, post nothing, ask nothing."
READ_TOOLS = ("find_", "get_", "semantic_search", "hybrid_search", "rank_chunks", "trace_path", "list_projects", "review_changes")
def sh(*a, cwd, env=None): return subprocess.run(a, cwd=cwd, env=env, check=True, capture_output=True, text=True).stdout
def cell(spec, port, model):
    case, arm = spec.split(":"); out = B / "out" / f"{case}-{arm}"; shutil.rmtree(out, ignore_errors=True); out.mkdir(parents=True)
    c = Path(subprocess.check_output(["mktemp", "-d", "/private/tmp/rev-XXXXXXXX"], text=True).strip()); cwd = c / "tea-rags"
    for d in (cwd, c / "bin", c / "tmp"): d.mkdir()
    env = {k: v for k, v in os.environ.items() if not k.startswith(("CLAUDE", "AI_AGENT", "BENCH")) and k not in ("NEW", "BASE")}
    env.update(PATH=f"{c/'bin'}:{NODE}:{os.environ['PATH']}", TMPDIR=str(c / "tmp"), GIT_CONFIG_GLOBAL="/dev/null", GIT_CONFIG_COUNT="1", GIT_CONFIG_KEY_0="core.excludesFile",
               GIT_CONFIG_VALUE_0="/dev/null", CELL_CWD=str(cwd), CELL_ARM=arm, CELL_BRIDGE=str(port), CELL_CASE=case, CELL_TOOLS=str(c / "tools.json"))
    def lay(rev, at):
        ar = subprocess.Popen(["git", "archive", rev, "--", ":/", ":(top,exclude).claude-plugin/.benchmarks"], cwd=at, stdout=subprocess.PIPE)
        subprocess.run(["tar", "-x", "-C", str(cwd)], stdin=ar.stdout, check=True)
    lay(MAP[case] + "^1", BASE)
    git = lambda *a: sh("git", "-c", "user.name=dev", "-c", "user.email=dev@example.invalid", "-c", "core.hooksPath=/dev/null", *a, cwd=cwd, env=env)
    git("init", "-q", "-b", "main"); git("add", "-A"); git("commit", "-q", "-m", "base"); git("checkout", "-q", "-b", "feature")
    git("rm", "-rqf", "."); lay("HEAD", B / "mirror" / case); git("add", "-A")
    git("commit", "-q", "-m", (B / "cases" / f"{case}.title").read_text().strip())
    tools = [t for t in json.loads((B / f"tools-{arm}.json").read_text()) if t["name"].startswith(READ_TOOLS)]
    (c / "tools.json").write_text(json.dumps(tools)); shutil.copy(HERE / "stub.py", c / "stub.py")
    cli = c / "bin/tea-rags"; cli.write_text(f"#!/bin/sh\nexec /opt/homebrew/bin/python3 '{c}/stub.py' \"$@\"\n"); cli.chmod(0o755)
    shutil.copytree((NEW if arm == "with" else BASE) / ".claude-plugin/tea-rags", c / "plugin/tea-rags")
    (c / "mcp.json").write_text(json.dumps({"mcpServers": {"tea-rags": {"command": "/opt/homebrew/bin/python3", "args": [str(c / "stub.py"), "server"], "env": {k: env[k] for k in env if k.startswith("CELL_")}}}}))
    q = json.dumps; shut = [B, *(USER / d for d in ("Dev", "Downloads", "Documents", "Desktop", ".tea-rags", ".codex", ".claude/jobs", ".claude/plans", ".claude/CLAUDE.md", ".claude/rules"))]
    (c / "profile.sb").write_text("\n".join(["(version 1)", "(allow default)", "(deny file-read* " + " ".join(f"(subpath {q(str(p))})" for p in shut) + ")",
        f'(deny file-read* (regex #"^{USER}/.claude/projects/-Users-") (regex #"^/private/tmp/claude-[0-9]+/-Users-") (regex #"^/private/tmp/rev-") (subpath "/private/tmp/cc-socks"))',
        f"(allow file-read* (subpath {q(str(c))}))", '(deny file-write* (subpath "/private/tmp"))', f'(allow file-write* (subpath {q(str(c))}) (regex #"^/private/tmp/claude-"))', ""]))
    sb = ["sandbox-exec", "-f", str(c / "profile.sb")]
    for p in (USER / "Dev", B / "key", B / "cases", BASE / "recipes", USER / "Downloads"):
        assert subprocess.run([*sb, "ls", str(p)], capture_output=True, cwd=cwd).returncode, f"sandbox leaks {p}"
    cmd = [*sb, "claude", "-p", PROMPT, "--strict-mcp-config", "--mcp-config", str(c / "mcp.json"), "--plugin-dir", str(c / "plugin/tea-rags"), "--setting-sources", "project", "--no-session-persistence",
           "--output-format", "stream-json", "--verbose", "--model", model, "--permission-mode", "acceptEdits", "--disallowedTools", "WebFetch", "WebSearch", "Agent", "Edit", "Write", "NotebookEdit", "Bash(mdfind:*)",
           "--allowedTools", "mcp__tea-rags__*", "Bash", "Read", "Grep", "Glob", "Skill"]
    t = time.time()
    with (out / "transcript.jsonl").open("w") as o, (out / "stderr").open("w") as e:
        try: code = subprocess.run(cmd, cwd=cwd, env=env, stdin=subprocess.DEVNULL, stdout=o, stderr=e, timeout=2400).returncode
        except subprocess.TimeoutExpired: code = "timeout"
    ev = [json.loads(l) for l in (out / "transcript.jsonl").read_text().splitlines() if l.startswith("{")]
    res = next((x for x in reversed(ev) if x.get("type") == "result"), {}); (out / "report.md").write_text(res.get("result") or "")
    calls = [b for x in ev if x.get("type") == "assistant" for b in x["message"]["content"] if b.get("type") == "tool_use"]
    meta = {"case": case, "arm": arm, "exit": code, "seconds": round(time.time() - t), "turns": res.get("num_turns"), "cost": res.get("total_cost_usd"), "calls": len(calls),
            "recipes_read": sorted({w for b in calls for w in __import__("re").findall(r"recipes/[\w/-]+\.md", json.dumps(b["input"]))}), "dir": str(c)}
    (out / "meta.json").write_text(json.dumps(meta, indent=1)); print(json.dumps({k: v for k, v in meta.items() if k != "dir"}), flush=True); shutil.rmtree(c, ignore_errors=True)
model, parallel, *specs = sys.argv[1:]
port = B / "port"; port.unlink(missing_ok=True)
bridge = subprocess.Popen(["node", str(HERE / "scripts/bridge.mjs"), str(NEW), str(BASE), str(B), str(port), str(B / "bridge.jsonl")], stderr=(B / "bridge.err").open("w"))
try:
    while not port.exists(): assert bridge.poll() is None, (B / "bridge.err").read_text(); time.sleep(0.2)
    with ThreadPoolExecutor(int(parallel)) as pool: list(pool.map(lambda s: cell(s, port.read_text(), model), specs))
finally: bridge.terminate()
