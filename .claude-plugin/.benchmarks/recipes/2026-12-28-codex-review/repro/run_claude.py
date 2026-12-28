#!/usr/bin/env python3
"""The same reviews on Claude Code, one run per case: run_claude.py <model> <parallel> <work-root> 01,02,... <label>
Env as run_review.py. Sandbox and flags of ../../2026-12-27-on-review/repro/run.py; cells, bridge and tools of run_review.py."""
import json
import os
import subprocess
import sys
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import run_review as rr

USER = Path.home()
PROMPT = "Use the tea-rags:mr-review skill to review the current branch against main. Local review: report in chat, post nothing, ask nothing."


def one(case: str, label: str, model: str, root: Path, port: str) -> None:
    out = root / "runs" / f"M{case}-{label}"
    out.mkdir(parents=True)
    info = rr.prepare(case, label, root, port, out)
    cell, priv, cwd = Path(info["cell"]), Path(info["priv"]), Path(info["cwd"])
    plugin = rr.CHECKOUT / ".claude-plugin/tea-rags"
    subprocess.run(["cp", "-R", str(plugin), str(cell / "plugin")], check=True)
    (cell / "mcp.json").write_text(json.dumps({"mcpServers": {"tea-rags": {"command": rr.base.PY, "args": [str(priv / "stub.py"), str(priv / "cell.json")]}}}))
    env = {k: v for k, v in os.environ.items() if not k.startswith(("CLAUDE", "AI_AGENT", "BENCH")) and k not in ("SERVER_INFO", "DIGEST")}
    env.update(PATH=f"{info['shim']}:{rr.base.NODE_ROOT}/bin:{os.environ['PATH']}", TMPDIR=info["tmp"], GIT_CONFIG_GLOBAL="/dev/null",
               GIT_CONFIG_COUNT="1", GIT_CONFIG_KEY_0="core.excludesFile", GIT_CONFIG_VALUE_0="/dev/null")
    q = json.dumps
    shut = [rr.BENCH, root, *(USER / d for d in ("Dev", "Downloads", "Documents", "Desktop", ".tea-rags", ".codex", ".cache/acme-stand",
                                                ".claude/jobs", ".claude/plans", ".claude/CLAUDE.md", ".claude/rules"))]
    # The stub runs inside the sandbox, so its own files are readable; they hold tool schemas and a port, no answers.
    (cell / "profile.sb").write_text("\n".join([
        "(version 1)", "(allow default)", "(deny file-read* " + " ".join(f"(subpath {q(str(p))})" for p in shut) + ")",
        f'(deny file-read* (regex #"^{USER}/.claude/projects/-Users-") (regex #"^/private/tmp/claude-[0-9]+/-Users-") (subpath "/private/tmp/cc-socks"))',
        "(allow file-read-metadata " + " ".join(f"(literal {q(str(p))})" for p in [*cell.parents, priv.parent]) + ")",
        f"(allow file-read* (subpath {q(str(cell))}) (subpath {q(str(priv))}))",
        f'(allow file-read* (regex #"^/private/tmp/claude-[0-9]+/[^/]*{cell.name.replace("_", "-")}"))', ""]))
    sandbox = ["sandbox-exec", "-f", str(cell / "profile.sb")]
    for p in (USER / "Dev", rr.BENCH, root / "runs", root / "cells", rr.CASES, USER / "Downloads"):
        assert subprocess.run([*sandbox, "ls", str(p)], capture_output=True, cwd=cwd).returncode, f"sandbox leaks {p}"
    cmd = [*sandbox, "claude", "-p", PROMPT, "--strict-mcp-config", "--mcp-config", str(cell / "mcp.json"), "--plugin-dir", str(cell / "plugin"),
           "--setting-sources", "project", "--no-session-persistence", "--output-format", "stream-json", "--verbose", "--model", model,
           "--permission-mode", "acceptEdits", "--disallowedTools", "WebFetch", "WebSearch", "Agent", "Edit", "Write", "NotebookEdit", "Bash(mdfind:*)",
           "--allowedTools", "mcp__tea-rags__*", "Bash", "Read", "Grep", "Glob", "Skill"]
    started = time.monotonic()
    with (out / "transcript.jsonl").open("w") as so, (out / "stderr.txt").open("w") as se:
        try:
            rc = subprocess.run(cmd, cwd=cwd, env=env, stdin=subprocess.DEVNULL, stdout=so, stderr=se, timeout=1500).returncode
        except subprocess.TimeoutExpired:
            rc = "timeout"
    events = [json.loads(l) for l in (out / "transcript.jsonl").read_text().splitlines() if l.startswith("{")]
    result = next((e for e in reversed(events) if e.get("type") == "result"), {})
    (out / "last-message.txt").write_text(result.get("result") or "")
    calls = [b for e in events if e.get("type") == "assistant" for b in e["message"]["content"] if b.get("type") == "tool_use"]
    key = json.loads((rr.CASES.parent / f"key/{case}.json").read_text())
    opened = [b for b in calls if key["rule"] in json.dumps(b["input"])]
    meta = {"case": case, "rc": rc, "seconds": round(time.monotonic() - started), "cost": result.get("total_cost_usd"), "calls": len(calls), "needed": bool(opened)}
    (out / "status.json").write_text(json.dumps(meta))
    print(json.dumps(meta), flush=True)


if __name__ == "__main__":
    model, parallel, root, cases, label = sys.argv[1], int(sys.argv[2]), Path(sys.argv[3]).resolve(), sys.argv[4].split(","), sys.argv[5]
    port = rr.BENCH / f"port-{label}"
    port.unlink(missing_ok=True)
    bridge = subprocess.Popen(["node", str(rr.HERE / "scripts/bridge.mjs"), str(rr.CHECKOUT), str(rr.BENCH), rr.BASE_REV, str(port), str(rr.BENCH / "bridge.jsonl")])
    try:
        while not port.exists():
            assert bridge.poll() is None
            time.sleep(0.2)
        with ThreadPoolExecutor(parallel) as pool:
            for f in [pool.submit(one, c, label, model, root, port.read_text()) for c in cases]:
                f.result()
    finally:
        bridge.terminate()
