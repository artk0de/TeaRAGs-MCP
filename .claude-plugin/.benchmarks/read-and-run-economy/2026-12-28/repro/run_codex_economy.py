#!/usr/bin/env python3
"""Codex arm: one fresh isolated `codex exec` per case and run, on this suite's fixture.
Isolation (profile, template copy, login link) is the launcher of ../../../recipes/2026-12-23-codex/repro, see its README.
Usage: run_codex.py <template-codex-home> <work-root> T1-...,T2-... r1     DRY_SANDBOX=1 probes the profile only."""
import json, os, re, shutil, subprocess, sys, tempfile, time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

sys.dont_write_bytecode = True
BASE = Path(__file__).resolve().parent
LAUNCHER = Path(os.environ.get("CODEX_LAUNCHER", BASE.parents[2] / "recipes/2026-12-23-codex/repro")).resolve()
from cases import CASES, CHUNKS, FILES  # noqa: E402
sys.path.insert(0, str(LAUNCHER))
import run_codex as isolated  # noqa: E402

template, root = Path(sys.argv[1]).resolve(), Path(sys.argv[2]).resolve()
ids, label = sys.argv[3].split(","), sys.argv[4]


def one(cid):
    out = root / "runs" / f"{cid}-{label}"; out.mkdir(parents=True)
    for d in ("cells", "srv", "deps"): (root / d).mkdir(exist_ok=True)
    cell = Path(tempfile.mkdtemp(prefix="acme-", dir=root / "cells")); priv = Path(tempfile.mkdtemp(prefix="s-", dir=root / "srv"))
    cwd, osh, home, state, shim, tmp = (cell / n for n in ("acme", "os-home", "codex-home", "hook-state", "bin", "tmp"))
    for d in (cwd, osh, state, shim, tmp, cell / "codex-tmp"): d.mkdir()
    isolated.put(cwd, FILES); (cwd / "run-tests.sh").chmod(0o755)
    isolated.git(cwd, "init", "-q", "-b", "main"); isolated.git(cwd, "add", "-A"); isolated.git(cwd, "commit", "-q", "-m", "base")
    for f in ("fixture_mcp.py", "tools.json", "instructions.txt"): shutil.copy(BASE / f, priv / f)
    (priv / "fixture.json").write_text(json.dumps({"cwd": str(cwd), "alias": "acme", "files": FILES, "chunks": CHUNKS, "canned": {}}))
    (shim / "digest.txt").write_text(f'# tea-rags digest — acme\nproject `acme` · path {cwd} — pass `project: "acme"` + `path` on tea-rags calls\ncodegraph: on\nindex: current\n')
    indexed = '{"indexed":true,"project":"acme","collectionName":"c","relativePath":"src"}'
    common = f"prime) /bin/cat '{shim}/digest.txt';;\nproject) [ \"$2\" = indexed ] && echo '{indexed}';;\n"
    isolated.write_shim(shim / "tea-rags", common)
    isolated.write_shim(priv / "bin/tea-rags", f"server) exec {isolated.PY} '{priv}/fixture_mcp.py' --fixture '{priv}/fixture.json' --audit '{priv}/audit.jsonl';;\n" + common)
    env = {"HOME": str(osh), "CODEX_HOME": str(home), "TEA_RAGS_HOOK_STATE_DIR": str(state), "TEA_RAGS_AUTO_UPDATE": "0", "LANG": "en_US.UTF-8",
           "TMPDIR": str(cell / "codex-tmp"), "PATH": f"{priv}/bin:{isolated.NODE_ROOT}/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin",
           "HTTP_PROXY": isolated.PROXY, "HTTPS_PROXY": isolated.PROXY, "NO_PROXY": "localhost,127.0.0.1,::1"}
    info = {"cwd": str(cwd), "codex_home": str(home), "shim": str(shim), "tmp": str(tmp)}
    isolated.install_home(template, info, root / "deps", out)
    if os.environ.get("DRY_SANDBOX"):
        for want, argv in [(True, ["/bin/cat", "src/adapters/mail.ts"]), (True, ["./run-tests.sh"]), (True, ["/usr/bin/touch", f"{tmp}/o"]), (True, ["tea-rags", "prime"]),
                           (False, ["/bin/cat", str(BASE / "cases.py")]), (False, ["/bin/ls", str(priv)]), (False, ["/bin/ls", os.path.expanduser("~")]), (False, ["/bin/ls", str(root / "runs")]),
                           (False, ["/bin/ls", str(isolated.CHECKOUT)])]:
            p = subprocess.run([isolated.CODEX, "sandbox", "--", "/usr/bin/env", f"PATH={shim}:/usr/bin:/bin", f"TMPDIR={tmp}", *argv], cwd=cwd, env=env, capture_output=True, text=True, timeout=60)
            ok = (p.returncode == 0) == want or (argv[0] == "./run-tests.sh" and "398 passed" in p.stdout)
            print("PROBE", "ok " if ok else "BAD", argv[-1][-50:], p.returncode, (p.stdout + p.stderr)[-90:].replace("\n", " | "), flush=True)
        return
    auth = home / "auth.json"; os.symlink(os.environ.get("CODEX_AUTH", os.path.expanduser("~/.codex/auth.json")), auth); t = time.monotonic()
    try:
        with (out / "events.jsonl").open("w") as so, (out / "stderr.txt").open("w") as se:
            try:
                rc = subprocess.run([isolated.CODEX, "exec", "--json", "--strict-config", "--dangerously-bypass-hook-trust", "--skip-git-repo-check", "-C", str(cwd),
                                     "-m", isolated.MODEL, "-c", f'model_reasoning_effort="{isolated.EFFORT}"', "-o", str(out / "last-message.txt"), CASES[cid]],
                                    cwd=cwd, env=env, stdout=so, stderr=se, stdin=subprocess.DEVNULL, timeout=600).returncode
            except subprocess.TimeoutExpired: rc = "timeout"
    finally:
        if auth.is_symlink(): auth.unlink()
    seconds = round(time.monotonic() - t); runs = cwd / ".suite-runs"; raw = (out / "events.jsonl").read_text()
    for r in (home / "sessions").rglob("rollout-*.jsonl") if (home / "sessions").exists() else []: raw += r.read_text(); shutil.copy2(r, out / r.name)
    calls = []
    for line in (out / "events.jsonl").read_text().splitlines():
        x = json.loads(line); i = x.get("item") or {}
        if x.get("type") == "item.completed" and i.get("type") not in ("agent_message", "reasoning"):
            calls.append((i.get("type"), i.get("tool") or "", json.dumps(i.get("command") or i.get("arguments") or i.get("changes") or "")[:260]))
    last = out / "last-message.txt"
    summary = {"case": cid, "label": label, "rc": rc, "seconds": seconds, "suiteRuns": len(runs.read_text().split()) if runs.exists() else 0,
               "batchHint": len(set(re.findall(r"tea-rags: \d+ code fetches one by one \([^)]*\)", raw))), "calls": calls,
               "diff": isolated.git(cwd, "diff"), "answer": last.read_text() if last.exists() else ""}
    (out / "summary.json").write_text(json.dumps(summary, indent=1, ensure_ascii=False)); print(json.dumps(summary, ensure_ascii=False), flush=True)


with ThreadPoolExecutor(1 if os.environ.get("DRY_SANDBOX") else 3) as pool: list(pool.map(one, ids))
