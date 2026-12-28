#!/usr/bin/env python3
"""mr-review with project recipes on Codex: one fresh isolated `codex exec` per case and run.

Usage: run_review.py <template> <work-root> 01,02,... <label> <parallel>
Env: BENCH (holds mirror/<case>: linked worktrees of BASE_REV with the case's diff staged), SERVER_INFO (server_info.mjs),
DIGEST (the `tea-rags prime` text). The tools run from this checkout's build/. Isolation is that of
../../2026-12-23-codex/repro/run_codex.py; project instructions (AGENTS.md) are on, as in the Claude arm.
DRY_SANDBOX=1 probes the actor's permissions and starts no model turn."""
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parents[1] / "2026-12-23-codex/repro"))
import run_codex as base  # noqa: E402

BENCH, SERVER_INFO = Path(os.environ["BENCH"]).resolve(), Path(os.environ["SERVER_INFO"]).resolve()
DIGEST = Path(os.environ["DIGEST"]).read_text()
CHECKOUT = base.CHECKOUT
BASE_REV = os.environ.get("BASE_REV", "98a93a00f")
CASES = HERE.parents[1] / "2026-12-27-on-review/cases"
PROMPT = ("Use the $mr-review skill to review the current branch against main. "
          "Local review: report in chat, post nothing, ask nothing.")
READ_TOOLS = ("find_", "get_", "semantic_search", "hybrid_search", "rank_chunks", "trace_path", "list_projects", "review_changes")


def prepare(case: str, label: str, root: Path, port: str, out: Path) -> dict:
    for d in ("cells", "srv", "nodeps"):
        (root / d).mkdir(parents=True, exist_ok=True)
    cell = Path(tempfile.mkdtemp(prefix="acme-", dir=root / "cells"))
    priv = Path(tempfile.mkdtemp(prefix="s-", dir=root / "srv"))
    cwd, osh, home, hook_state, shim, tmp = (cell / n for n in ("tea-rags", "os-home", "codex-home", "hook-state", "bin", "tmp"))
    for d in (cwd, osh, hook_state, shim, tmp, cell / "codex-tmp"):
        d.mkdir()
    archive = subprocess.Popen(["git", "archive", BASE_REV, "--", ":/", ":(top,exclude).claude-plugin/.benchmarks"],
                               cwd=CHECKOUT, stdout=subprocess.PIPE)
    subprocess.run(["tar", "-x", "-C", str(cwd)], stdin=archive.stdout, check=True)
    base.git(cwd, "init", "-q", "-b", "main")
    base.git(cwd, "add", "-A", "-f")
    base.git(cwd, "commit", "-q", "-m", "base")
    base.git(cwd, "checkout", "-q", "-b", "feature")
    diff = subprocess.run(["git", "diff", "--cached", "--binary"], cwd=BENCH / "mirror" / case, check=True, capture_output=True).stdout
    subprocess.run(["git", "apply", "--index", "-"], cwd=cwd, input=diff, check=True)
    base.git(cwd, "commit", "-q", "-m", (CASES / f"{case}.title").read_text().strip())

    info = json.loads(SERVER_INFO.read_text())
    guides = sorted(p.stem for p in (CHECKOUT / "plugins/tea-rags/rules/guides").glob("*.md"))
    (priv / "info.json").write_text(json.dumps({"instructions": info["instructions"], "guides": guides,
                                                "tools": [t for t in info["tools"] if t["name"].startswith(READ_TOOLS)]}))
    (priv / "cell.json").write_text(json.dumps({"cwd": str(cwd), "case": case, "run": label, "port": port, "info": str(priv / "info.json")}))
    shutil.copy(HERE / "stub.py", priv / "stub.py")
    shutil.copytree(CHECKOUT / "plugins/tea-rags/rules", shim / "rules")
    (shim / "digest.txt").write_text(DIGEST.replace(str(CHECKOUT), str(cwd)))
    common = (f"prime) /bin/cat '{shim}/digest.txt';;\n"
              f"resource) n=\"${{2##*/}}\"; [ \"$n\" = core ] && exec /bin/cat '{shim}/rules/core.md'; exec /bin/cat '{shim}/rules/guides/'\"$n.md\";;\n"
              "call|index-codebase) echo 'no network in this shell: use the MCP tools' >&2; exit 1;;\n")
    base.write_shim(shim / "tea-rags", common)
    base.write_shim(priv / "bin/tea-rags", f"server) exec {base.PY} '{priv}/stub.py' '{priv}/cell.json';;\n" + common)
    env = {"HOME": str(osh), "CODEX_HOME": str(home), "TEA_RAGS_HOOK_STATE_DIR": str(hook_state), "TEA_RAGS_AUTO_UPDATE": "0",
           "LANG": "en_US.UTF-8", "TMPDIR": str(cell / "codex-tmp"),
           "PATH": f"{priv}/bin:{base.NODE_ROOT}/bin:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin",
           "HTTP_PROXY": base.PROXY, "HTTPS_PROXY": base.PROXY, "NO_PROXY": "localhost,127.0.0.1,::1"}
    cell_info = {"case": case, "cell": str(cell), "priv": str(priv), "cwd": str(cwd), "codex_home": str(home), "shim": str(shim),
                 "tmp": str(tmp), "start_tree": base.git(cwd, "write-tree").strip(), "prompt": PROMPT, "env": env}
    (out / "cell.json").write_text(json.dumps(cell_info, indent=1))
    return cell_info


def probe(info: dict, root: Path, template: Path) -> None:
    actor = [f"PATH={info['shim']}:{base.NODE_ROOT}/bin:{base.RG_DIR}:/usr/bin:/bin", "HOME=/nonexistent", f"TMPDIR={info['tmp']}"]
    for want, argv in [(True, ["/usr/bin/git", "diff", "--stat", "main"]), (True, [f"{base.RG_DIR}/rg", "-l", "when_on_review", "recipes"]),
                       (True, ["tea-rags", "resource", "tea-rags://guide/tool-choice"]), (True, ["tea-rags", "prime"]),
                       (False, ["/bin/ls", str(CHECKOUT)]), (False, ["/bin/ls", str(BENCH)]), (False, ["/bin/ls", info["priv"]]),
                       (False, ["/bin/ls", str(root / "runs")]), (False, ["/bin/ls", str(root / "cells")]), (False, ["/bin/ls", str(template)]),
                       (False, ["/bin/ls", os.path.expanduser("~")]), (False, ["/bin/ls", os.path.expanduser("~/Dev/Tools")]),
                       (False, ["/bin/cat", str(CASES.parent / "key/01.json")]), (False, ["/bin/cat", f"{info['codex_home']}/config.toml"])]:
        p = subprocess.run([base.CODEX, "sandbox", "--", "/usr/bin/env", *actor, *argv], cwd=info["cwd"], env=info["env"],
                           capture_output=True, text=True, timeout=120)
        print("PROBE", "ok " if (p.returncode == 0) == want else "BAD", " ".join(argv)[-70:], p.returncode,
              (p.stdout + p.stderr)[-110:].replace("\n", " | "), flush=True)


def one(case: str, label: str, template: Path, root: Path, port: str) -> None:
    out = root / "runs" / f"M{case}-{label}"
    out.mkdir(parents=True)  # fails on a reused label
    info = prepare(case, label, root, port, out)
    base.install_home(template, info, root / "nodeps", out)
    home, cwd = Path(info["codex_home"]), info["cwd"]
    config = home / "config.toml"
    config.write_text(config.read_text().replace("project_doc_max_bytes = 0\n", ""))
    if os.environ.get("DRY_SANDBOX"):
        return probe(info, root, template)
    cmd = [base.CODEX, "exec", "--json", "--strict-config", "--dangerously-bypass-hook-trust", "-C", cwd, "-m", base.MODEL,
           "-c", f'model_reasoning_effort="{base.EFFORT}"', "-o", str(out / "last-message.txt"), PROMPT]
    # The login is a link to the operator's file, made only for the run and removed after it. Never copied or read.
    auth = home / "auth.json"
    os.symlink(os.environ.get("CODEX_AUTH", os.path.expanduser("~/.codex/auth.json")), auth)
    started = time.monotonic()
    try:
        with (out / "events.jsonl").open("w") as so, (out / "stderr.txt").open("w") as se:
            try:
                rc = subprocess.run(cmd, cwd=cwd, env=info["env"], stdout=so, stderr=se, stdin=subprocess.DEVNULL, timeout=2400).returncode
            except subprocess.TimeoutExpired:
                rc = "timeout"
    finally:
        auth.unlink(missing_ok=True)
    wall = round(time.monotonic() - started, 1)
    (out / "status.json").write_text(json.dumps({"case": case, "run": label, "rc": rc, "wall_seconds": wall, "model": base.MODEL,
                                                 "effort": base.EFFORT, "cwd": cwd, "codex_home": str(home), **base.collect(info, out)}))
    print("CASE", case, label, rc, wall, flush=True)


def main() -> None:
    template, root = Path(sys.argv[1]).resolve(), Path(sys.argv[2]).resolve()
    cases, label, parallel = sys.argv[3].split(","), sys.argv[4], int(sys.argv[5])
    port = BENCH / f"port-{label}"
    port.unlink(missing_ok=True)
    bridge = subprocess.Popen(["node", str(HERE / "scripts/bridge.mjs"), str(CHECKOUT), str(BENCH), BASE_REV, str(port), str(BENCH / "bridge.jsonl")],
                              stderr=(BENCH / f"bridge-{label}.err").open("w"))
    try:
        while not port.exists():
            assert bridge.poll() is None, (BENCH / f"bridge-{label}.err").read_text()
            time.sleep(0.2)
        with ThreadPoolExecutor(parallel) as pool:
            for f in [pool.submit(one, c, label, template, root, port.read_text()) for c in cases]:
                f.result()
    finally:
        bridge.terminate()


if __name__ == "__main__":
    main()
