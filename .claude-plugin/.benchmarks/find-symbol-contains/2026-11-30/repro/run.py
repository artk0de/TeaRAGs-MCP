#!/usr/bin/env python3
"""One fresh Claude Code actor session per case: the CURRENT generated Claude
plugin package (.claude-plugin/tea-rags) via --plugin-dir, so its SessionStart
hook injects rules/core.md; fixture MCP (real tool schemas + real compiled
server instructions) via --strict-mcp-config; `tea-rags prime` shimmed to a
minimal digest. Workspace = a real git repo holding the case's files.
Usage: run.py C1-literal-error,C2-id-alternation [run-label]"""
import json
import os
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from cases import CASES, CHUNKS, FILES  # noqa: E402

BASE = Path(__file__).resolve().parent
OUT = BASE.parent
ROOT = BASE.parents[4]
PLUGIN = ROOT / ".claude-plugin/tea-rags"
ids = sys.argv[1].split(",")
label = sys.argv[2] if len(sys.argv) > 2 else "r1"
stamp = time.strftime("%Y%m%d-%H%M%S")
GIT_ENV = dict(os.environ, GIT_AUTHOR_NAME="fx", GIT_AUTHOR_EMAIL="fx@x",
               GIT_COMMITTER_NAME="fx", GIT_COMMITTER_EMAIL="fx@x")

for cid in ids:
    out = OUT / "runs" / f"{cid}-{label}"
    out.mkdir(parents=True)
    work = Path("/tmp/fs-contains-eval") / f"{cid}-{label}-{stamp}"
    cwd = work / "workspace"
    cwd.mkdir(parents=True)
    for rel, text in FILES.items():
        (cwd / rel).parent.mkdir(parents=True, exist_ok=True)
        (cwd / rel).write_text(text)
    for args in (["init", "-q", "-b", "main"], ["add", "-A"], ["commit", "-q", "-m", "base"]):
        subprocess.run(["git", *args], cwd=cwd, check=True, capture_output=True, env=GIT_ENV)
    alias = "acme"
    (out / "fixture.json").write_text(json.dumps({"cwd": str(cwd), "alias": alias, "files": FILES, "chunks": CHUNKS}, indent=1))
    shim = work / "bin"
    shim.mkdir()
    prime = (f"# tea-rags digest — {alias}\nproject `{alias}` · path {cwd} — pass `project: \"{alias}\"` + `path` on tea-rags calls\n"
             "codegraph: on\nindex: current\n")
    (shim / "tea-rags").write_text("#!/bin/sh\ncase \"$1\" in\n  prime) /bin/cat <<'DIGEST'\n" + prime + "DIGEST\n;;\n  *) exit 0;;\nesac\n")
    (shim / "tea-rags").chmod(0o755)
    mcp = {"mcpServers": {"tea-rags": {"command": "/opt/homebrew/bin/python3",
                                       "args": [str(BASE / "fixture_mcp.py"), "--fixture", str(out / "fixture.json"),
                                                "--audit", str(out / "fixture-tool-audit.jsonl")]}}}
    (out / "mcp.json").write_text(json.dumps(mcp))
    (out / "actor-input.txt").write_text(CASES[cid])
    env = dict(os.environ, PATH=str(shim) + ":" + os.environ["PATH"])
    env.pop("CLAUDE_PROJECT_DIR", None)
    cmd = ["claude", "-p", CASES[cid], "--plugin-dir", str(PLUGIN), "--mcp-config", str(out / "mcp.json"),
           "--strict-mcp-config", "--setting-sources", "project", "--output-format", "stream-json", "--verbose",
           "--model", "opus", "--allowedTools", "mcp__tea-rags__*", "Bash", "Read", "Grep", "Glob",
           "ReadMcpResourceTool", "ListMcpResourcesTool"]
    started = time.monotonic()
    with (out / "stream.jsonl").open("w") as so, (out / "stderr.txt").open("w") as se:
        rc = subprocess.run(cmd, cwd=cwd, env=env, stdout=so, stderr=se, timeout=900).returncode
    (out / "status.json").write_text(json.dumps({"case": cid, "run": label, "rc": rc,
                                                 "wall_seconds": round(time.monotonic() - started, 1),
                                                 "plugin": str(PLUGIN), "cwd": str(cwd)}))
    print("CASE", cid, label, rc, flush=True)
