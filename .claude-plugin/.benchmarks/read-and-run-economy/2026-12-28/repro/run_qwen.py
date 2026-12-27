#!/usr/bin/env python3
"""One fresh Qwen Code session per case with the given generated extension, the fixture MCP and a
`tea-rags` shim that answers `prime` and `project indexed` (the hooks ask it).
Usage: run.py <plugin dir> <label> [case,...]   Raw streams go to $RUNS_OUT (default: ../runs)."""
import json, os, shutil, subprocess, sys, tempfile, time
from pathlib import Path

BASE = Path(__file__).resolve().parent
sys.path.insert(0, str(BASE))
from cases import CASES, CHUNKS, FILES  # noqa: E402

plugin, label = Path(sys.argv[1]).resolve(), sys.argv[2]
ids = sys.argv[3].split(",") if len(sys.argv) > 3 else list(CASES)
QWEN = shutil.which("qwen")
NODE = str(Path(subprocess.check_output(["node", "-p", "process.execPath"], text=True).strip()).parent)  # an asdf shim dies under a foreign HOME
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
    home = work / "home"; (home / ".qwen").mkdir(parents=True); (home / ".qwen/settings.json").write_text("{}")
    ext = work / "ext/tea-rags"; shutil.copytree(plugin, ext); manifest = ext / "qwen-extension.json"; extension = json.loads(manifest.read_text())
    for server in extension["mcpServers"].values():
        server.update(command=sys.executable, args=[str(BASE / "fixture_mcp.py"), "--fixture", str(fx), "--audit", str(out / "audit.jsonl")])
    manifest.write_text(json.dumps(extension))
    env = {k: v for k, v in os.environ.items() if not k.startswith(("CLAUDE", "AI_AGENT"))}
    env.update(PATH=f"{shim}:{NODE}:{os.environ['PATH']}", HOME=str(home), TMPDIR=str(work), TEA_RAGS_HOOK_STATE_DIR=str(work / "state"))
    subprocess.run([QWEN, "extensions", "install", str(ext), "--consent"], cwd=cwd, env=env, stdin=subprocess.DEVNULL, capture_output=True, check=True, timeout=60)
    t = time.monotonic()
    with (out / "stream.jsonl").open("w") as so, (out / "stderr.txt").open("w") as se:
        try:
            rc = subprocess.run([QWEN, "-p", CASES[cid], "-o", "stream-json", "-y", "--auth-type", "openai", "--openai-api-key", "local",
                                 "--openai-base-url", os.environ.get("QWEN_URL", "http://127.0.0.1:8090/v1"), "-m", os.environ.get("QWEN_MODEL", "qwen4-35b-a3b-ultra"),
                                 "--exclude-tools", "web_fetch,web_search,agent"], cwd=cwd, env=env, stdin=subprocess.DEVNULL, stdout=so, stderr=se, timeout=400).returncode
        except subprocess.TimeoutExpired: rc = "timeout"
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
