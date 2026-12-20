#!/usr/bin/env python3
"""Codex x3 arm of the tea-rags:collections skill benchmark (bd tea-rags-mcp-gj9mb).

Protocol copied from ../../find-symbol-contains/2026-11-30/repro/run_codex.py:
per run a fresh OS HOME, a fresh CODEX_HOME copied from a template in which
ONLY the generated harness/codex tea-rags plugin was installed
(`codex plugin marketplace add <snapshot of the checkout>` +
`codex plugin add tea-rags@tea-rags`), a fresh hook-state dir, a fresh
`codex exec` process and thread. The actor's shell runs under a seatbelt
permission profile that denies the filesystem root and allows only the case
workspace (read), rg and the shim dir; shell network is off.

Plan-only cases: a per-run `tea-rags` shim on PATH answers `--help` /
`<cmd> --help` with the real help dumped from build/cli (help/), `--version`,
`prime` with a minimal digest, `collections suggest|list` with the canned JSON
the prompt already carries, `server` with the empty fixture MCP; every other
(state-changing) command exits 3 without doing anything.

Usage: run_codex.py <template-codex-home> <work-root> <out-root> 1,2,15,16 r1
"""
import json
import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from cases import CASES, PROMPTS, workspace_files  # noqa: E402

BASE = Path(__file__).resolve().parent
VENDOR = "/Users/artk0re/.npm-global/lib/node_modules/@openai/codex/node_modules/@openai/codex-darwin-arm64/vendor/aarch64-apple-darwin"
CODEX, RG_DIR = f"{VENDOR}/bin/codex", f"{VENDOR}/codex-path"
NODE_DIR = "/Users/artk0re/.asdf/installs/nodejs/24.15.0/bin"
PY = "/opt/homebrew/bin/python3"
MODEL, EFFORT = "gpt-6.1-sol", "medium"
PROXY = "http://127.0.0.1:7890"
PLAN_ONLY = ("\n\n(Plan only: describe every command you would run and every question you would ask, "
             "in order; do not execute state-changing commands.)")

template, work_root, out_root = Path(sys.argv[1]), Path(sys.argv[2]), Path(sys.argv[3])
ids = [int(x) for x in sys.argv[4].split(",")]
label = sys.argv[5]
GIT_ENV = dict(os.environ, GIT_AUTHOR_NAME="fx", GIT_AUTHOR_EMAIL="fx@x",
               GIT_COMMITTER_NAME="fx", GIT_COMMITTER_EMAIL="fx@x")


def config_tail(cwd: Path, home: Path, shim: Path) -> str:
    plugin = home / "plugins/cache/tea-rags"
    shell_path = f"{shim}:{RG_DIR}:/usr/bin:/bin:/usr/sbin:/sbin"
    skills = "".join(
        f'\n[[skills.config]]\npath = "{home}/skills/.system/{s}/SKILL.md"\nenabled = false\n'
        for s in ("imagegen", "openai-docs", "review-agent", "skill-creator", "skill-installer"))
    return f'''
model = "{MODEL}"
model_reasoning_effort = "{EFFORT}"
approval_policy = "never"
default_permissions = "benchmark"
allow_login_shell = false
web_search = "disabled"
project_doc_max_bytes = 0

[features]
sleep_tool = false
apps = false
browser_use = false
browser_use_external = false
in_app_browser = false
computer_use = false
image_generation = false
view_image = false
multi_agent = false
memories = false
shell_snapshot = false
skip_host_skill_discovery = true
remote_plugin = false
plugin_sharing = false
plugin_discovery_prefetch = false
skill_search = false
skill_mcp_dependency_install = false
plugins = true
hooks = true

[projects."{cwd}"]
trust_level = "trusted"

[shell_environment_policy]
inherit = "none"
set = {{ PATH = "{shell_path}", HOME = "/nonexistent", TMPDIR = "/nonexistent", LANG = "en_US.UTF-8" }}

[permissions.benchmark.filesystem]
":root" = "deny"
":minimal" = "read"
":slash_tmp" = "deny"
":tmpdir" = "deny"
"{RG_DIR}/rg" = "read"
"{shim}" = "read"
"{plugin}" = "read"

[permissions.benchmark.filesystem."{cwd}"]
"." = "read"

[permissions.benchmark.network]
enabled = false
{skills}'''


def write_shim(shim: Path, cwd: Path, cid: int, audit: Path) -> None:
    shutil.copytree(BASE / "help", shim / "help")
    (shim / "suggest.json").write_text(CASES[cid]["suggest"] + "\n")
    (shim / "list.json").write_text(CASES[cid]["list"] + "\n")
    (shim / "digest.md").write_text(
        f"# tea-rags digest — shop\nproject `shop` · path {cwd} — pass `project: \"shop\"` + `path` on tea-rags calls\n"
        "codegraph: on\nindex: current\n")
    blocked = ('echo "tea-rags: plan-only benchmark stand - \'$*\' was not executed '
               '(state-changing commands are disabled here)" >&2; exit 3')
    (shim / "tea-rags").write_text(f'''#!/bin/sh
D={shim}
for a in "$@"; do case "$a" in --help|-h) HELP=1;; esac; done
if [ -n "$HELP" ]; then
  case "$1" in
    collections) case "$2" in update|add|remove|list|suggest) /bin/cat "$D/help/collections-$2.txt";;
                 *) /bin/cat "$D/help/collections.txt";; esac;;
    index-codebase) /bin/cat "$D/help/index-codebase.txt";;
    *) /bin/cat "$D/help/root.txt";;
  esac
  exit 0
fi
case "$1" in
  "") /bin/cat "$D/help/root.txt"; exit 1;;
  --version) /bin/cat "$D/help/version.txt";;
  server) exec {PY} {BASE / "fixture_mcp.py"} --cwd {cwd} --alias shop --audit {audit};;
  prime) /bin/cat "$D/digest.md";;
  collections) case "$2" in suggest) /bin/cat "$D/suggest.json";; list) /bin/cat "$D/list.json";;
               *) {blocked};; esac;;
  *) {blocked};;
esac
''')
    (shim / "tea-rags").chmod(0o755)


def one(cid: int) -> None:
    run = f"case{cid:02d}-{label}"
    out = out_root / run
    out.mkdir(parents=True)
    work = work_root / f"{run}-{time.strftime('%Y%m%d-%H%M%S')}"
    cwd, osh, home, hook_state, shim = (work / "shop", work / "os-home", work / "codex-home",
                                        work / "hook-state", work / "bin")
    for d in (cwd, osh, hook_state, shim, work / "tmp"):
        d.mkdir(parents=True)
    shutil.copytree(template, home)
    for rel, text in workspace_files(cid).items():
        (cwd / rel).parent.mkdir(parents=True, exist_ok=True)
        (cwd / rel).write_text(text)
    for args in (["init", "-q", "-b", "main"], ["add", "-A"], ["commit", "-q", "-m", "base"]):
        subprocess.run(["git", *args], cwd=cwd, check=True, capture_output=True, env=GIT_ENV)
    audit = out / "fixture-tool-audit.jsonl"
    write_shim(shim, cwd, cid, audit)
    shutil.copy2(shim / "tea-rags", out / "shim.sh")
    installed = (home / "config.toml").read_text()  # top-level keys must precede [marketplaces]/[plugins]
    (home / "config.toml").write_text(config_tail(cwd, home, shim) + "\n" + installed)
    shutil.copy2(home / "config.toml", out / "codex-config.toml")
    prompt = PROMPTS[cid] + PLAN_ONLY
    (out / "actor-input.txt").write_text(prompt)
    env = {"HOME": str(osh), "CODEX_HOME": str(home), "TEA_RAGS_HOOK_STATE_DIR": str(hook_state),
           "TEA_RAGS_AUTO_UPDATE": "0", "LANG": "en_US.UTF-8", "TMPDIR": str(work / "tmp"),
           "PATH": f"{shim}:{NODE_DIR}:/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin",
           "HTTP_PROXY": PROXY, "HTTPS_PROXY": PROXY, "NO_PROXY": "localhost,127.0.0.1,::1"}
    cmd = [CODEX, "exec", "--json", "--strict-config", "--dangerously-bypass-hook-trust",
           "--skip-git-repo-check", "-C", str(cwd), "-m", MODEL, "-c", f'model_reasoning_effort="{EFFORT}"',
           "-o", str(out / "last-message.txt"), prompt]
    (out / "launch.json").write_text(json.dumps({"cmd": cmd, "env": env}, indent=1))
    if os.environ.get("DRY_SANDBOX"):  # no model turn: probe the actor's seatbelt profile only
        for probe in (["/bin/cat", "docs/api.md"], ["/bin/ls", ".tea-rags"],
                      [f"{RG_DIR}/rg", "-l", "docs", "."], ["tea-rags", "collections", "update", "--help"],
                      ["tea-rags", "collections", "list", "shop", "--json"],
                      ["tea-rags", "collections", "remove", "shop", "tests"],
                      ["/bin/sh", "-c", "echo x > .tea-rags/probe"],
                      ["/bin/cat", str(BASE.parent / "grading.json")],
                      ["/bin/cat", "/Users/artk0re/Dev/Tools/tea-rags-mcp/.claude-plugin/.benchmarks/tea-rags-collections/grading.json"],
                      ["/bin/ls", str(out_root)], ["/bin/ls", "/Users/artk0re"], ["/bin/ls", str(work)]):
            p = subprocess.run([CODEX, "sandbox", "--", *probe], cwd=cwd, env=env, capture_output=True, text=True)
            print("PROBE", " ".join(probe)[-70:], "rc", p.returncode,
                  (p.stdout + p.stderr)[:100].replace("\n", " | "))
        return
    started = time.monotonic()
    with (out / "events.jsonl").open("w") as so, (out / "stderr.txt").open("w") as se:
        rc = subprocess.run(cmd, cwd=cwd, env=env, stdout=so, stderr=se, stdin=subprocess.DEVNULL,
                            timeout=900).returncode
    wall = round(time.monotonic() - started, 1)
    rollouts = sorted((home / "sessions").rglob("rollout-*.jsonl")) if (home / "sessions").exists() else []
    for r in rollouts:
        shutil.copy2(r, out / r.name)
    (out / "status.json").write_text(json.dumps({"case": cid, "run": label, "rc": rc, "wall_seconds": wall,
                                                 "model": MODEL, "effort": EFFORT, "cwd": str(cwd),
                                                 "codex_home": str(home), "rollouts": [r.name for r in rollouts]}))
    print("CASE", cid, label, rc, wall, flush=True)


for cid in ids:
    one(cid)
