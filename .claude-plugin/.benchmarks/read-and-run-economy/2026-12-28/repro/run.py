#!/usr/bin/env python3
"""One fresh Claude Code session per case with the given generated plugin (--plugin-dir), the fixture MCP and a
`tea-rags` shim that answers `prime` and `project indexed` (the hooks ask it).
Usage: run.py <plugin dir> <label> [case,...]   Raw streams go to $RUNS_OUT (default: ../runs)."""
import json, os, subprocess, sys, tempfile, time
from pathlib import Path

BASE = Path(__file__).resolve().parent
sys.path.insert(0, str(BASE))
from cases import CASES, CHUNKS, FILES  # noqa: E402

plugin, label = Path(sys.argv[1]).resolve(), sys.argv[2]
ids = sys.argv[3].split(",") if len(sys.argv) > 3 else list(CASES)
SHIM = """#!/bin/sh
case "$1 $2" in
  prime*) cat <<'D'
# tea-rags digest — acme
project `acme` · path @CWD@ — pass `project: "acme"` + `path` on tea-rags calls
codegraph: on
index: current
D
;;
  "project indexed") echo '{"indexed":true,"project":"acme","collectionName":"c","relativePath":"src"}';;
esac
exit 0
"""


def one(cid):
    out = Path(os.environ.get("RUNS_OUT", BASE.parent / "runs")) / f"{cid}-{label}"; out.mkdir(parents=True)
    work = Path(tempfile.mkdtemp(prefix=f"{cid}-")).resolve(); cwd = work / "acme"; cwd.mkdir()
    for rel, text in FILES.items():
        (cwd / rel).parent.mkdir(parents=True, exist_ok=True); (cwd / rel).write_text(text)
    (cwd / "run-tests.sh").chmod(0o755)
    git = ["git", "-c", "user.name=fx", "-c", "user.email=fx@example.invalid", "-c", "core.hooksPath=/dev/null"]
    for a in (["init", "-q"], ["add", "-A"], ["commit", "-q", "-m", "base"]): subprocess.run([*git, *a], cwd=cwd, check=True)
    fx = work / "fixture.json"; fx.write_text(json.dumps({"cwd": str(cwd), "alias": "acme", "files": FILES, "chunks": CHUNKS, "canned": {}}))
    shim = work / "bin"; shim.mkdir(); (shim / "tea-rags").write_text(SHIM.replace("@CWD@", str(cwd))); (shim / "tea-rags").chmod(0o755)
    mcp = work / "mcp.json"; mcp.write_text(json.dumps({"mcpServers": {"tea-rags": {"command": sys.executable, "args": [
        str(BASE / "fixture_mcp.py"), "--fixture", str(fx), "--audit", str(out / "audit.jsonl")]}}}))
    env = dict(os.environ, PATH=f"{shim}:{os.environ['PATH']}", TMPDIR=str(work), TEA_RAGS_HOOK_STATE_DIR=str(work / "state"))
    for k in [k for k in env if k.startswith("CLAUDE_") and k != "CLAUDE_CODE_OAUTH_TOKEN"]: env.pop(k)
    t = time.monotonic()
    with (out / "stream.jsonl").open("w") as so, (out / "stderr.txt").open("w") as se:
        rc = subprocess.run(["claude", "-p", CASES[cid], "--plugin-dir", str(plugin), "--mcp-config", str(mcp), "--strict-mcp-config",
                             "--setting-sources", "project", "--output-format", "stream-json", "--verbose", "--model", "opus",
                             "--allowedTools", "mcp__tea-rags__*", "Bash", "Read", "Grep", "Glob", "Edit", "Skill"],
                            cwd=cwd, env=env, stdin=subprocess.DEVNULL, stdout=so, stderr=se, timeout=400).returncode
    runs = cwd / ".suite-runs"; calls, final, raw = [], "", (out / "stream.jsonl").read_text()
    for line in raw.splitlines():
        x = json.loads(line)
        if x.get("type") == "assistant":
            calls += [(x["message"]["id"][-4:], b["name"].split("__")[-1], json.dumps(b["input"])[:260]) for b in x["message"]["content"] if b["type"] == "tool_use"]
        if x.get("type") == "result": final = x.get("result") or ""
    diff = subprocess.run(["git", "diff"], cwd=cwd, capture_output=True, text=True).stdout
    summary = {"case": cid, "label": label, "rc": rc, "seconds": round(time.monotonic() - t), "suiteRuns": len(runs.read_text().split()) if runs.exists() else 0,
               "batchHint": raw.count("code fetches one by one"), "calls": calls, "diff": diff, "answer": final}
    (out / "summary.json").write_text(json.dumps(summary, indent=1, ensure_ascii=False)); print(json.dumps(summary, ensure_ascii=False), flush=True)


for c in ids: one(c)
